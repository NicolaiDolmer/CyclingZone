-- Refs #9302. Atomic publication and resumable condition reset receipts.
-- The preceding rank rollover migration supplies the idempotent rank function.
-- data-api-access: {"table":"public.season_cutover_readiness","roles":{"anon":[],"authenticated":[],"service_role":[]},"reason":"Preparation evidence is private; season opening is exposed by a read-only RPC"}
BEGIN;

CREATE TABLE IF NOT EXISTS public.season_cutover_readiness (
  from_season_id uuid PRIMARY KEY REFERENCES public.seasons (id),
  to_season_id uuid NOT NULL UNIQUE REFERENCES public.seasons (id),
  season_end_completed_at timestamptz,
  fatigue_reset_at timestamptz,
  injury_reset_at timestamptz,
  form_reset_at timestamptz,
  plans_carried_at timestamptz,
  opened_at timestamptz,
  CHECK (from_season_id <> to_season_id)
);
ALTER TABLE public.season_cutover_readiness ADD COLUMN IF NOT EXISTS start_completed_at timestamptz;
ALTER TABLE public.season_cutover_readiness ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.season_cutover_readiness FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.read_season_cutover_preparation(p_from_season_id uuid, p_to_season_id uuid)
RETURNS public.season_cutover_readiness
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT readiness.* FROM public.season_cutover_readiness AS readiness
  WHERE from_season_id = p_from_season_id AND to_season_id = p_to_season_id;
$$;

REVOKE ALL ON FUNCTION public.read_season_cutover_preparation(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_season_cutover_preparation(uuid, uuid) TO service_role;

-- Condition changes and the completion receipt share one transaction.
-- A stale rider snapshot aborts the entire phase so a retry can recompute it.
CREATE OR REPLACE FUNCTION public.commit_season_cutover_reset(
  p_from_season_id uuid, p_to_season_id uuid, p_phase text, p_now timestamptz, p_updates jsonb, p_skip boolean
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  readiness public.season_cutover_readiness%ROWTYPE;
  matched_count bigint;
BEGIN
  IF p_phase IS NULL OR p_phase NOT IN ('fatigue', 'injury', 'form')
      OR p_now IS NULL OR p_skip IS NULL OR jsonb_typeof(p_updates) IS DISTINCT FROM 'array'
      OR (p_skip AND jsonb_array_length(p_updates) <> 0) THEN
    RAISE EXCEPTION 'Invalid season reset phase or changes' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO readiness FROM public.season_cutover_readiness
    WHERE from_season_id = p_from_season_id AND to_season_id = p_to_season_id FOR UPDATE;
  IF NOT FOUND OR readiness.season_end_completed_at IS NULL
      OR p_now < readiness.season_end_completed_at THEN
    RAISE EXCEPTION 'Season end must be complete before resetting condition' USING ERRCODE = '55000';
  END IF;
  IF (CASE p_phase
      WHEN 'fatigue' THEN readiness.fatigue_reset_at
      WHEN 'injury' THEN readiness.injury_reset_at
      ELSE readiness.form_reset_at
     END) IS NOT NULL THEN
    RETURN 'already_applied';
  END IF;
  IF readiness.opened_at IS NOT NULL
      OR (p_phase IN ('injury', 'form') AND readiness.fatigue_reset_at IS NULL)
      OR (p_phase = 'form' AND readiness.injury_reset_at IS NULL) THEN
    RAISE EXCEPTION 'Season reset is out of order' USING ERRCODE = '55000';
  END IF;

  IF NOT p_skip THEN
    LOCK TABLE public.rider_condition IN SHARE ROW EXCLUSIVE MODE;
    SELECT count(DISTINCT condition.rider_id) INTO matched_count
    FROM public.rider_condition AS condition
    JOIN jsonb_to_recordset(p_updates) AS snapshot (rider_id uuid, expected_updated_at timestamptz, expected jsonb)
      ON condition.rider_id = snapshot.rider_id AND condition.updated_at = snapshot.expected_updated_at
      AND to_jsonb(condition) @> snapshot.expected;
    IF matched_count <> jsonb_array_length(p_updates)
        OR matched_count <> (SELECT count(*) FROM public.rider_condition) THEN
      RAISE EXCEPTION 'Rider condition changed during season reset preparation' USING ERRCODE = '40001';
    END IF;

    UPDATE public.rider_condition AS condition
    SET fatigue = CASE WHEN p_phase = 'fatigue' THEN changes.fatigue ELSE condition.fatigue END,
        form = CASE WHEN p_phase = 'form' THEN changes.form ELSE condition.form END,
        injured_until = CASE WHEN p_phase = 'injury' THEN changes.injured_until ELSE condition.injured_until END,
        injury_cause = CASE WHEN p_phase = 'injury' THEN changes.injury_cause ELSE condition.injury_cause END,
        injury_end_game_day = CASE WHEN p_phase = 'injury' THEN changes.injury_end_game_day ELSE condition.injury_end_game_day END,
        injury_season_id = CASE WHEN p_phase = 'injury' THEN changes.injury_season_id ELSE condition.injury_season_id END,
        injury_race_days_left = CASE WHEN p_phase = 'injury' THEN changes.injury_race_days_left ELSE condition.injury_race_days_left END,
        updated_at = p_now
    FROM jsonb_to_recordset(p_updates) AS changes (
      rider_id uuid, changed boolean, fatigue smallint, form smallint,
      injured_until date, injury_cause text, injury_end_game_day integer,
      injury_season_id uuid, injury_race_days_left integer
    )
    WHERE condition.rider_id = changes.rider_id AND changes.changed;
  END IF;

  UPDATE public.season_cutover_readiness
  SET fatigue_reset_at = CASE WHEN p_phase = 'fatigue' THEN p_now ELSE fatigue_reset_at END,
      injury_reset_at = CASE WHEN p_phase = 'injury' THEN p_now ELSE injury_reset_at END,
      form_reset_at = CASE WHEN p_phase = 'form' THEN p_now ELSE form_reset_at END
  WHERE from_season_id = p_from_season_id;
  RETURN 'applied';
END;
$$;

REVOKE ALL ON FUNCTION public.commit_season_cutover_reset(uuid, uuid, text, timestamptz, jsonb, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_season_cutover_reset(uuid, uuid, text, timestamptz, jsonb, boolean) TO service_role;

-- S0-S5 retain their legacy activation order. The first atomic cutover
-- covers outgoing S6 and every subsequently activated season.
CREATE UNIQUE INDEX IF NOT EXISTS seasons_one_active_cutover
  ON public.seasons (status) WHERE status = 'active' AND number >= 6;

CREATE OR REPLACE FUNCTION public.publish_prepared_season_cutover(
  p_from_season_id uuid, p_to_season_id uuid, p_now timestamptz
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  readiness public.season_cutover_readiness%ROWTYPE;
  outgoing public.seasons%ROWTYPE;
  incoming public.seasons%ROWTYPE;
BEGIN
  -- Same ordering for the status change and rank publication, including rank refresh jobs.
  PERFORM pg_advisory_xact_lock(hashtextextended('cz-ranking-refresh', 0));
  SELECT * INTO readiness FROM public.season_cutover_readiness
    WHERE from_season_id = p_from_season_id AND to_season_id = p_to_season_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No preparation record for this cutover' USING ERRCODE = '55000';
  END IF;
  IF readiness.opened_at IS NOT NULL THEN
    RETURN 'already_applied';
  END IF;
  IF p_now IS NULL OR readiness.season_end_completed_at IS NULL OR readiness.start_completed_at IS NULL
      OR readiness.fatigue_reset_at IS NULL OR readiness.injury_reset_at IS NULL
      OR readiness.form_reset_at IS NULL THEN
    RAISE EXCEPTION 'Cutover preparation is incomplete' USING ERRCODE = '55000';
  END IF;

  -- Lock both season rows before validating their current states.
  PERFORM id FROM public.seasons WHERE id IN (p_from_season_id, p_to_season_id) ORDER BY id FOR UPDATE;
  SELECT * INTO outgoing FROM public.seasons WHERE id = p_from_season_id;
  SELECT * INTO incoming FROM public.seasons WHERE id = p_to_season_id;
  IF outgoing.status IS DISTINCT FROM 'active' OR incoming.status IS DISTINCT FROM 'upcoming'
      OR incoming.number < 7 OR incoming.number <> outgoing.number + 1
      OR incoming.start_date IS NULL OR extract(isodow FROM incoming.start_date) <> 7 THEN
    RAISE EXCEPTION 'Cutover requires an active predecessor and a prepared Sunday successor'
      USING ERRCODE = '55000';
  END IF;

  -- Preserve the season-end escrow gate for every publication caller.
  IF EXISTS (SELECT 1 FROM public.sale_escrows WHERE status = 'held') THEN
    RAISE EXCEPTION 'Season cutover is waiting for held sales' USING ERRCODE = '55000';
  END IF;

  -- Count persisted stage positions, including rows that share a game_day.
  -- Stabilize the input until the season status and rank have been published.
  LOCK TABLE public.races, public.race_stage_schedule IN SHARE MODE;
  IF EXISTS (
    SELECT 1
    FROM public.races AS race
    JOIN public.race_stage_schedule AS stage ON stage.race_id = race.id
    WHERE race.season_id = incoming.id AND race.league_division_id IS NOT NULL
    GROUP BY race.league_division_id, (stage.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date
    HAVING count(*) > 5
  ) THEN
    RAISE EXCEPTION 'Season calendar has more than five stage positions in a pool on one date'
      USING ERRCODE = '23514';
  END IF;

  -- Use the last source selection, including rest. Existing target-season
  -- selections take precedence. Match carryTrainingPlans' human-team filter.
  LOCK TABLE public.training_plans IN SHARE ROW EXCLUSIVE MODE;
  INSERT INTO public.training_plans (team_id, rider_id, season_id, focus, intensity)
    SELECT plan.team_id, plan.rider_id, p_to_season_id, plan.focus, plan.intensity
    FROM public.training_plans AS plan
    JOIN public.riders AS rider ON rider.id = plan.rider_id AND rider.team_id = plan.team_id
    JOIN public.teams AS team ON team.id = plan.team_id
    WHERE plan.season_id = p_from_season_id AND rider.is_retired IS NOT TRUE
      AND team.is_ai = false AND team.is_bank = false AND team.is_frozen = false AND team.is_test_account = false
    ON CONFLICT (team_id, rider_id, season_id) DO NOTHING;

  UPDATE public.seasons SET status = 'completed', end_date = incoming.start_date - 1
    WHERE id = p_from_season_id;
  UPDATE public.seasons SET status = 'active' WHERE id = p_to_season_id;
  PERFORM public.apply_global_rank_season_rollover(p_from_season_id);
  UPDATE public.season_cutover_readiness SET opened_at = p_now, plans_carried_at = p_now
    WHERE from_season_id = p_from_season_id;
  RETURN 'applied';
END;
$$;

REVOKE ALL ON FUNCTION public.publish_prepared_season_cutover(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_season_training_open(p_season_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.seasons AS season
    LEFT JOIN public.season_cutover_readiness AS cutover ON cutover.to_season_id = season.id
    WHERE season.id = p_season_id AND season.status = 'active'
      AND (season.number < 7 OR cutover.opened_at IS NOT NULL)
  );
$$;

REVOKE ALL ON FUNCTION public.is_season_training_open(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_season_training_open(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.require_published_season_for_training()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.seasons AS season
    LEFT JOIN public.season_cutover_readiness AS cutover ON cutover.to_season_id = season.id
    WHERE season.id = NEW.season_id AND season.number >= 7 AND cutover.opened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Training is waiting for season publication' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_published_season_for_training()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER training_date_work_requires_published_season
  BEFORE INSERT OR UPDATE OF season_id ON public.training_date_work
  FOR EACH ROW EXECUTE FUNCTION public.require_published_season_for_training();

CREATE OR REPLACE TRIGGER training_press_requires_published_season
  BEFORE INSERT OR UPDATE OF season_id ON public.training_train_now_locks
  FOR EACH ROW EXECUTE FUNCTION public.require_published_season_for_training();

CREATE OR REPLACE TRIGGER training_tick_requires_published_season
  BEFORE INSERT OR UPDATE OF season_id ON public.training_rider_ticks
  FOR EACH ROW EXECUTE FUNCTION public.require_published_season_for_training();

CREATE OR REPLACE FUNCTION public.publish_ready_season_cutover(
  p_from_season_id uuid, p_to_season_id uuid, p_now timestamptz, p_check_only boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  selected public.season_cutover_readiness%ROWTYPE;
  outcome text;
BEGIN
  SELECT cutover.* INTO selected
  FROM public.season_cutover_readiness AS cutover
  JOIN public.seasons AS previous ON previous.id = cutover.from_season_id
  JOIN public.seasons AS next ON next.id = cutover.to_season_id
  WHERE (p_from_season_id IS NULL OR cutover.from_season_id = p_from_season_id)
    AND (p_to_season_id IS NULL OR cutover.to_season_id = p_to_season_id)
    AND (cutover.opened_at IS NOT NULL AND (
      next.status = 'active' OR p_from_season_id IS NOT NULL OR p_to_season_id IS NOT NULL
    ) OR (
      previous.status = 'active' AND next.status = 'upcoming'
      AND greatest(cutover.season_end_completed_at, cutover.fatigue_reset_at, cutover.injury_reset_at,
        cutover.form_reset_at, cutover.start_completed_at) <= p_now
      AND cutover.season_end_completed_at IS NOT NULL AND cutover.fatigue_reset_at IS NOT NULL
      AND cutover.injury_reset_at IS NOT NULL AND cutover.form_reset_at IS NOT NULL
      AND cutover.start_completed_at IS NOT NULL
    ))
  ORDER BY (cutover.opened_at IS NULL) DESC, next.number DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'waiting');
  END IF;

  IF p_check_only AND selected.opened_at IS NULL THEN
    RETURN jsonb_build_object(
      'status', 'ready', 'from_season_id', selected.from_season_id,
      'to_season', (SELECT jsonb_build_object('id', id, 'number', number, 'start_date', start_date)
        FROM public.seasons WHERE id = selected.to_season_id)
    );
  ELSIF p_check_only THEN
    RETURN jsonb_build_object(
      'status', 'already_published', 'from_season_id', selected.from_season_id, 'to_season_id', selected.to_season_id
    );
  END IF;

  outcome := public.publish_prepared_season_cutover(selected.from_season_id, selected.to_season_id, p_now);
  RETURN jsonb_build_object(
    'status', CASE outcome WHEN 'applied' THEN 'published' ELSE 'already_published' END,
    'from_season_id', selected.from_season_id, 'to_season_id', selected.to_season_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.publish_ready_season_cutover(uuid, uuid, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_ready_season_cutover(uuid, uuid, timestamptz, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
