-- Refs #9302. Proposal for review and local PG17 rehearsal.
-- Coordinate promotion with the rollover claim proposal, both season status writers,
-- and durable preparation producers. Legacy status writes cannot use this index.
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
ALTER TABLE public.season_cutover_readiness ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.season_cutover_readiness FROM PUBLIC, anon, authenticated, service_role;

CREATE UNIQUE INDEX IF NOT EXISTS seasons_one_active_cutover
  ON public.seasons (status) WHERE status = 'active';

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
  IF p_now IS NULL OR readiness.season_end_completed_at IS NULL
      OR readiness.fatigue_reset_at IS NULL OR readiness.injury_reset_at IS NULL
      OR readiness.form_reset_at IS NULL OR readiness.plans_carried_at IS NULL THEN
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

  UPDATE public.seasons SET status = 'completed', end_date = incoming.start_date - 1
    WHERE id = p_from_season_id;
  UPDATE public.seasons SET status = 'active' WHERE id = p_to_season_id;
  PERFORM public.apply_global_rank_season_rollover(p_from_season_id);
  UPDATE public.season_cutover_readiness SET opened_at = p_now
    WHERE from_season_id = p_from_season_id;
  RETURN 'applied';
END;
$$;

REVOKE ALL ON FUNCTION public.publish_prepared_season_cutover(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_prepared_season_cutover(uuid, uuid, timestamptz) TO service_role;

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
GRANT EXECUTE ON FUNCTION public.is_season_training_open(uuid) TO authenticated, service_role;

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

NOTIFY pgrst, 'reload schema';

COMMIT;
