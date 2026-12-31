-- #9704: sæsonskiftet kører kl. 17 uden at røre træningen.
--
-- Ejerens regel (22/12): spillerne bestemmer selv, hvornår de træner. Skiftet må derfor
-- hverken tvinge, standse eller vente på træning. Træningen er kun lukket, mens skiftet
-- selv kører (fra claim til den nye sæson er åben).
--
-- 1. Låsen: `require_published_season_for_training` afviser nu også den gamle sæson,
--    fra claim til `opened_at`, og dækker alle opdateringer (ikke kun nye rækker).
--    Låsen er rækken i season_cutover_readiness, ikke processen: dør arbejderen,
--    forbliver træningen lukket, til skiftet er genoptaget og åbnet.
--    Claim tager nøglen `season-cutover:<sæson>` eksklusivt, og hver træningsskrivning
--    tager den delt. Claim venter altså på træning i gang, og en senere skrivning ser
--    altid rækken.
-- 2. Nyt udgangspunkt: nulstillingen af form, træthed og skader sker i skiftet. En dato,
--    der endnu ikke er regnet færdig, regnes derfor færdig fra den nye tilstand. Uden det
--    ville afregningen afvise rytterne (unsafe_current_state). Kvitteringer røres ikke.
--    En rytter med "Træn nu" har en foreløbig form og træthed (udgangspunkt + dagens
--    belastning). Den rulles tilbage til udgangspunktet, FØR nulstillingen regner. Ellers
--    ville dagens belastning tælle med to gange. Resultatet er det samme, uanset om og
--    hvornår han trykkede.
-- 3. Rækkefølgen: en dato i den nye sæson registreres først, når holdets (og dets rytteres)
--    datoer i den gamle er lukket. Samme fejl som gårsdagens åbne dato:
--    `training_previous_date_open`.
-- 4. `training_cutover_state()`: læses af backend. Funktionens eksistens er samtidig beviset
--    for, at punkt 1-3 ligger i databasen; uden den beholder skiftet de gamle spærrer.
--
-- Intet ændrer sig, før et skifte har et claim: uden en række i season_cutover_readiness
-- svarer alle regler præcis som før.
--
-- Kræver 2026-12-22-9588-midnight-safe-read.sql (`training_safe_timestamptz`), som køres før denne.
--
-- Idempotent: CREATE OR REPLACE. Én transaktion. Ingen rækker ændres af migrationen selv.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.training_cutover_state()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('supported', true) || COALESCE((
    SELECT jsonb_build_object(
      'from_season_id', previous.id, 'from_number', previous.number,
      'to_season_id', next.id, 'to_number', next.number,
      'opened_at', cutover.opened_at, 'locked', cutover.opened_at IS NULL)
    FROM public.season_cutover_readiness AS cutover
    JOIN public.seasons AS previous ON previous.id = cutover.from_season_id
    JOIN public.seasons AS next ON next.id = cutover.to_season_id
    ORDER BY next.number DESC
    LIMIT 1
  ), '{}'::jsonb);
$$;

REVOKE ALL ON FUNCTION public.training_cutover_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_cutover_state() TO service_role;

-- Has the outgoing season still training to settle for this team, before `p_tick_date` in the
-- incoming season may freeze its opening condition?
CREATE OR REPLACE FUNCTION public.training_outgoing_season_open(p_team_id uuid, p_season_id uuid, p_tick_date date)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_from uuid; v_final date; v_start timestamptz; v_end timestamptz; v_cutoff timestamptz;
  v_ai_frozen boolean; v_ai_frozen_on date;
BEGIN
  SELECT from_season_id INTO v_from FROM public.season_cutover_readiness
    WHERE to_season_id = p_season_id AND opened_at IS NOT NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- An AI team with the frozen state on does not train (#8614), so nothing may wait for it. The
  -- exception is the sweep's own (skipsFrozenAiTeamTick): registered work still settles on a date
  -- that was open when the switch was turned on. An unknown time counts as open.
  SELECT (updated_at AT TIME ZONE 'Europe/Copenhagen')::date INTO v_ai_frozen_on
    FROM public.app_config WHERE key = 'ai_team_frozen_state_8614' AND value #>> '{}' = 'on';
  v_ai_frozen := FOUND;

  -- The team's own open dates, and dates where another team still settles one of its riders
  -- (training follows the rider, #6439). A sold rider's old date would otherwise be written
  -- after his new team froze his opening.
  IF EXISTS (
    SELECT 1 FROM public.training_date_work AS work
    JOIN public.teams AS owner ON owner.id = work.team_id
    WHERE work.season_id = v_from AND work.status IN ('pending', 'partial')
      AND NOT (owner.is_ai IS TRUE AND v_ai_frozen AND COALESCE(work.tick_date > v_ai_frozen_on, false))
      AND (work.team_id = p_team_id OR EXISTS (
        SELECT 1 FROM public.riders AS rider
        WHERE rider.team_id = p_team_id AND rider.id = ANY (work.expected_rider_ids)
          AND NOT rider.id = ANY (work.quarantined_rider_ids)
          AND NOT EXISTS (SELECT 1 FROM public.training_condition_settlements AS settled
            WHERE settled.rider_id = rider.id AND settled.season_id = v_from AND settled.tick_date = work.tick_date)))
  ) THEN
    RETURN true;
  END IF;

  -- The final date without a row: open only when the settlement will register it. Same rule as
  -- training_previous_date_open's final-date branch, which only answers for midnight dates.
  -- Bounded to the day right after, so a date nobody settles can never hold a team back longer.
  SELECT (max(stage.scheduled_at) AT TIME ZONE 'Europe/Copenhagen')::date INTO v_final
    FROM public.race_stage_schedule AS stage JOIN public.races AS race ON race.id = stage.race_id
    WHERE race.season_id = v_from AND stage.scheduled_at IS NOT NULL;
  IF v_final IS NULL OR p_tick_date <> v_final + 1
      OR EXISTS (SELECT 1 FROM public.training_date_work WHERE team_id = p_team_id AND season_id = v_from AND tick_date = v_final) THEN
    RETURN false;
  END IF;
  v_start := v_final::timestamp AT TIME ZONE 'Europe/Copenhagen';
  v_end := (v_final + 1)::timestamp AT TIME ZONE 'Europe/Copenhagen';
  -- The earliest of the season-end claim and the transition's own instant, as in #9435 and in the
  -- settlement (finalDateCutoff in trainingCutoverState9704.ts).
  SELECT COALESCE(min(mark.at), v_end) INTO v_cutoff FROM (
    SELECT claimed_at AS at FROM public.season_end_claims WHERE season_id = v_from
    UNION ALL
    -- A broken timestamp counts as no timestamp (#9588); a plain cast would stop every registration.
    SELECT public.training_safe_timestamptz(log.meta ->> 'transition_at') FROM public.admin_log AS log
      WHERE log.meta @> jsonb_build_object('from_season_id', v_from)
        AND log.meta ->> 'transition_at' ~ '^\d{4}-\d{2}-\d{2}T'
  ) AS mark WHERE mark.at >= v_start AND mark.at < v_end;
  RETURN EXISTS (
    SELECT 1 FROM public.teams AS team
    LEFT JOIN public.season_standings AS standing ON standing.team_id = team.id AND standing.season_id = v_from
    WHERE team.id = p_team_id
      AND team.is_bank IS NOT TRUE AND team.is_frozen IS NOT TRUE AND team.is_test_account IS NOT TRUE
      AND NOT (team.is_ai IS TRUE AND v_ai_frozen)
      AND (team.parked_at IS NULL OR team.parked_at >= v_cutoff)
      AND (team.created_at IS NULL OR team.created_at < v_cutoff)
      AND (team.comeback_at IS NULL OR team.comeback_at < v_cutoff)
      AND EXISTS (SELECT 1 FROM public.riders AS rider WHERE rider.team_id = team.id AND rider.is_retired IS NOT TRUE
        AND (rider.created_at IS NULL OR rider.created_at < v_cutoff)
        AND (rider.acquired_at IS NULL OR rider.acquired_at < v_end))
      AND EXISTS (SELECT 1 FROM public.race_stage_schedule AS stage JOIN public.races AS race ON race.id = stage.race_id
        WHERE race.season_id = v_from
          AND race.league_division_id = COALESCE(standing.league_division_id, team.league_division_id)
          AND stage.scheduled_at >= v_start AND stage.scheduled_at < v_end));
END;
$$;

REVOKE ALL ON FUNCTION public.training_outgoing_season_open(uuid, uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_outgoing_season_open(uuid, uuid, date) TO service_role;

CREATE OR REPLACE FUNCTION public.require_published_season_for_training()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- #9704: wait for a claim that is being written, and make a new claim wait for this write.
  -- The cutover's own rebaseline skips the wait (it runs inside the opening transaction and
  -- could otherwise deadlock with a second worker's claim); it never skips the check below.
  IF COALESCE(current_setting('training.cutover_handoff', true), '') <> 'on' THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('season-cutover:' || NEW.season_id::text, 0));
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.seasons AS season
    LEFT JOIN public.season_cutover_readiness AS cutover ON cutover.to_season_id = season.id
    WHERE season.id = NEW.season_id AND season.number >= 7 AND cutover.opened_at IS NULL
  ) OR EXISTS (
    -- #9704: the outgoing season is locked from the claim until the next season is open.
    SELECT 1 FROM public.season_cutover_readiness AS leaving
    WHERE leaving.from_season_id = NEW.season_id AND leaving.opened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Training is waiting for season publication' USING ERRCODE = '55000';
  END IF;
  -- #9704/#8531: a training run saves finished ability levels computed from what it read. The
  -- cutover lowers abilities while training is closed, so a run that started before the opening
  -- (created_at is the run's start) would write the old levels back. Refuse the whole save; it is
  -- computed again from the new levels. Only a new receipt: an old one may still be updated.
  IF TG_TABLE_NAME = 'training_rider_ticks' AND TG_OP = 'INSERT' AND EXISTS (
    SELECT 1 FROM public.season_cutover_readiness AS leaving
    WHERE leaving.from_season_id = NEW.season_id
      AND (to_jsonb(NEW) ->> 'created_at')::timestamptz < leaving.opened_at
  ) THEN
    RAISE EXCEPTION 'Training is waiting for season publication' USING ERRCODE = '55000';
  END IF;
  -- #9704: the outgoing season's dates close before the incoming season's first date opens.
  IF TG_TABLE_NAME = 'training_date_work' AND TG_OP = 'INSERT'
      AND public.training_outgoing_season_open(
        (to_jsonb(NEW) ->> 'team_id')::uuid, NEW.season_id, (to_jsonb(NEW) ->> 'tick_date')::date) THEN
    RAISE EXCEPTION 'training_previous_date_open';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_published_season_for_training()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER training_date_work_requires_published_season
  BEFORE INSERT OR UPDATE ON public.training_date_work
  FOR EACH ROW EXECUTE FUNCTION public.require_published_season_for_training();

CREATE OR REPLACE TRIGGER training_press_requires_published_season
  BEFORE INSERT OR UPDATE ON public.training_train_now_locks
  FOR EACH ROW EXECUTE FUNCTION public.require_published_season_for_training();

CREATE OR REPLACE TRIGGER training_tick_requires_published_season
  BEFORE INSERT OR UPDATE ON public.training_rider_ticks
  FOR EACH ROW EXECUTE FUNCTION public.require_published_season_for_training();

-- The cutover's two handovers with training, each in the same transaction as the receipt
-- that proves the step, so a restart can neither skip nor repeat one.
CREATE OR REPLACE FUNCTION public.season_cutover_training_handoff()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Before the condition resets (they require this receipt): undo the provisional form and
  -- fatigue of riders whose "Train now" date is still open. updated_at stays, as when the
  -- press wrote them. The oldest open date holds the state before any of the presses.
  IF OLD.season_end_completed_at IS NULL AND NEW.season_end_completed_at IS NOT NULL AND NEW.opened_at IS NULL THEN
    WITH pressed AS (
      SELECT DISTINCT ON (member.rider_id) member.rider_id,
        work.opening_conditions -> (member.rider_id::text) AS opening
      FROM public.training_date_work AS work
      CROSS JOIN LATERAL unnest(work.expected_rider_ids) AS member (rider_id)
      JOIN public.training_train_now_locks AS press ON press.rider_id = member.rider_id
        AND press.tick_date = work.tick_date AND press.instant_at IS NOT NULL
      WHERE work.season_id = NEW.from_season_id AND work.status IN ('pending', 'partial')
        AND NOT member.rider_id = ANY (work.quarantined_rider_ids)
        AND work.opening_conditions ? (member.rider_id::text)
        AND NOT EXISTS (SELECT 1 FROM public.training_condition_settlements AS settled
          WHERE settled.rider_id = member.rider_id AND settled.tick_date >= work.tick_date)
      ORDER BY member.rider_id, work.tick_date
    )
    UPDATE public.rider_condition AS condition
    SET form = (pressed.opening ->> 'form')::smallint, fatigue = (pressed.opening ->> 'fatigue')::smallint
    FROM pressed
    WHERE condition.rider_id = pressed.rider_id
      AND (condition.form, condition.fatigue) IS DISTINCT FROM
        ((pressed.opening ->> 'form')::smallint, (pressed.opening ->> 'fatigue')::smallint);
  END IF;

  -- At the opening: every date that is not settled yet settles from the state the season
  -- begins with. Receipts stay; riders in quarantine or already settled are not touched.
  IF OLD.opened_at IS NULL AND NEW.opened_at IS NOT NULL THEN
    PERFORM set_config('training.cutover_handoff', 'on', true);
    UPDATE public.training_date_work AS work
    SET opening_conditions = work.opening_conditions || fresh.openings, updated_at = NEW.opened_at
    FROM (
      SELECT open_work.team_id, open_work.tick_date,
        jsonb_object_agg(condition.rider_id::text, to_jsonb(condition)) AS openings
      FROM public.training_date_work AS open_work
      JOIN public.rider_condition AS condition ON condition.rider_id = ANY (open_work.expected_rider_ids)
      WHERE open_work.season_id = NEW.from_season_id AND open_work.status IN ('pending', 'partial')
        AND NOT condition.rider_id = ANY (open_work.quarantined_rider_ids)
        AND NOT EXISTS (SELECT 1 FROM public.training_condition_settlements AS settled
          WHERE settled.rider_id = condition.rider_id AND settled.season_id = open_work.season_id
            AND settled.tick_date = open_work.tick_date)
      GROUP BY open_work.team_id, open_work.tick_date
    ) AS fresh
    WHERE work.season_id = NEW.from_season_id AND work.team_id = fresh.team_id AND work.tick_date = fresh.tick_date;
    PERFORM set_config('training.cutover_handoff', '', true);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.season_cutover_training_handoff()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER season_cutover_training_handoff
  AFTER UPDATE ON public.season_cutover_readiness
  FOR EACH ROW EXECUTE FUNCTION public.season_cutover_training_handoff();

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Post-verify (efter auto-migrate): SELECT public.training_cutover_state();  -- {"supported": true}
