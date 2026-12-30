-- #9727: en ny gruppe træner fra den dag, den bliver oprettet (ejer 22/12).
--
-- Databasen afgør selv, om holdets forrige dato stadig er åben, før en ny dato må begynde. Den
-- regnede kun med datoer, hvor gruppen havde en etape. Et tryk på Træn nu lige efter midnat ville
-- derfor starte den nye dato for et hold i en ny gruppe, før natten havde trænet den forrige, og
-- den forrige kunne ikke længere afregnes.
--
-- 1. `training_pool_has_fixed_date`: samme regel som backend/lib/trainingFixedDateDays9727.js.
--    Fra sæson 7 har en gruppe træning på hver af sæsonens 27 løbsdatoer fra sin oprettelse
--    (tidligste races.created_at). En ekstragruppe uden løb blev oprettet på sæsonens sidste
--    løbsdato og har kun den.
-- 2. `training_previous_date_open` (fra 2026-12-22-9588) og `training_outgoing_season_open` (fra
--    2026-12-22-9704): kroppene er uændrede på nær, at de også spørger punkt 1.
--
-- Kræver 2026-12-08-9307 (overflow_season_id), 2026-12-22-9588 og 2026-12-22-9704. Ingen rækker
-- ændres. Idempotent: CREATE OR REPLACE med samme signaturer og rettigheder. Én transaktion.

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

BEGIN;

CREATE OR REPLACE FUNCTION public.training_pool_has_fixed_date(p_division_id bigint, p_season_id uuid, p_date date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS(SELECT 1 FROM public.seasons s
    WHERE s.id=p_season_id AND s.number>=7
      -- The day after the transition Sunday, and 27 race dates in all.
      AND p_date>s.start_date::date AND p_date<=s.start_date::date+27
      AND (EXISTS(SELECT 1 FROM public.races r WHERE r.season_id=s.id AND r.league_division_id=p_division_id
          AND r.created_at<((p_date+1)::timestamp AT TIME ZONE 'Europe/Copenhagen'))
        OR (p_date=s.start_date::date+27
          AND EXISTS(SELECT 1 FROM public.league_divisions d WHERE d.id=p_division_id AND d.overflow_season_id=s.id)
          AND NOT EXISTS(SELECT 1 FROM public.races r WHERE r.season_id=s.id AND r.league_division_id=p_division_id))));
$function$;

REVOKE ALL ON FUNCTION public.training_pool_has_fixed_date(bigint,uuid,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_pool_has_fixed_date(bigint,uuid,date) TO service_role;

CREATE OR REPLACE FUNCTION public.training_previous_date_open(p_team_id uuid, p_tick_date date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_prev date:=p_tick_date-1; v_start timestamptz; v_end timestamptz; v_season public.seasons%ROWTYPE; v_prev_end date;
  v_done public.seasons%ROWTYPE; v_final date; v_cutoff timestamptz;
BEGIN
  IF NOT public.training_midnight_settled_date(v_prev) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.training_date_work w WHERE w.team_id=p_team_id AND w.tick_date=v_prev) THEN
    RETURN EXISTS(SELECT 1 FROM public.training_date_work w WHERE w.team_id=p_team_id AND w.tick_date=v_prev
      AND w.status NOT IN ('complete','needs_reconciliation'));
  END IF;
  -- No row yet: open only when the night will register the team for the date, the same
  -- rule as the sweep (trainingDateClose): an eligible team with riders and a division,
  -- in the active season, whose division has game days that date. A division has game
  -- days when one of its races has a stage that date, or on a bridge date without any
  -- stage (trainingDateReadiness.bridgeGameDays). Otherwise the night writes no row, so
  -- there is nothing to wait for (kontrol 18/12, P1).
  v_start:=v_prev::timestamp AT TIME ZONE 'Europe/Copenhagen';
  v_end:=(v_prev+1)::timestamp AT TIME ZONE 'Europe/Copenhagen';
  -- The final date of the latest completed season (Opus-dom 18/12, P1). When the season
  -- ends on its final date, the next season is active from 00.00 and holds no stage that
  -- date, yet the night still settles it (trainingDateClose.loadJustCompletedFinalTrainingDate)
  -- for the teams that raced in it: the division in season_standings, else the team's own,
  -- including teams parked by the season-end sweep after the date began.
  -- Like the night, only once the next season is active (the cutover barrier).
  SELECT * INTO v_done FROM public.seasons WHERE status='completed' ORDER BY number DESC LIMIT 1;
  IF FOUND AND EXISTS(SELECT 1 FROM public.seasons n WHERE n.number=v_done.number+1 AND n.status='active') THEN
    SELECT (max(s.scheduled_at) AT TIME ZONE 'Europe/Copenhagen')::date INTO v_final
      FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
      WHERE r.season_id=v_done.id AND s.scheduled_at IS NOT NULL;
    IF v_final=v_prev THEN
      -- The night's cutoff (Opus-genkontrol 18/12, P1): the earliest of the season-end claim
      -- and the transition's own instant within the date, else the date's end. Teams created
      -- or back after it, and riders created after it, belong to the next season.
      SELECT COALESCE(min(m.at),v_end) INTO v_cutoff FROM (
        SELECT c.claimed_at AS at FROM public.season_end_claims c WHERE c.season_id=v_done.id
        UNION ALL
        SELECT public.training_safe_timestamptz(l.meta->>'transition_at') FROM public.admin_log l
          WHERE l.meta @> jsonb_build_object('from_season_id',v_done.id)
            AND l.meta->>'transition_at' ~ '^\d{4}-\d{2}-\d{2}T'
      ) m WHERE m.at>=v_start AND m.at<v_end;
      RETURN EXISTS(SELECT 1 FROM public.teams t
        LEFT JOIN public.season_standings ss ON ss.team_id=t.id AND ss.season_id=v_done.id
        WHERE t.id=p_team_id
          AND t.is_bank IS NOT TRUE AND t.is_frozen IS NOT TRUE AND t.is_test_account IS NOT TRUE
          AND (t.parked_at IS NULL OR t.parked_at>=v_cutoff)
          AND (t.created_at IS NULL OR t.created_at<v_cutoff) AND (t.comeback_at IS NULL OR t.comeback_at<v_cutoff)
          AND EXISTS(SELECT 1 FROM public.riders rr WHERE rr.team_id=t.id AND rr.is_retired IS NOT TRUE
            AND (rr.created_at IS NULL OR rr.created_at<v_cutoff) AND (rr.acquired_at IS NULL OR rr.acquired_at<v_end))
          AND (public.training_pool_has_fixed_date(COALESCE(ss.league_division_id,t.league_division_id),v_done.id,v_prev)
            OR EXISTS(SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
              WHERE r.season_id=v_done.id AND r.league_division_id=COALESCE(ss.league_division_id,t.league_division_id)
                AND s.scheduled_at>=v_start AND s.scheduled_at<v_end)));
    END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.teams t
    WHERE t.id=p_team_id AND t.league_division_id IS NOT NULL
      AND t.is_bank IS NOT TRUE AND t.is_frozen IS NOT TRUE AND t.is_test_account IS NOT TRUE
      AND t.parked_at IS NULL AND (t.comeback_at IS NULL OR t.comeback_at<v_end) AND (t.created_at IS NULL OR t.created_at<v_end)
      AND EXISTS(SELECT 1 FROM public.riders r WHERE r.team_id=t.id AND r.is_retired IS NOT TRUE
        AND (r.created_at IS NULL OR r.created_at<v_end) AND (r.acquired_at IS NULL OR r.acquired_at<v_end))) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_season FROM public.seasons WHERE status='active' LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  -- #9727: a pool without a stage that date still trains it, from the date the pool was created.
  IF EXISTS(SELECT 1 FROM public.teams t WHERE t.id=p_team_id
      AND public.training_pool_has_fixed_date(t.league_division_id,v_season.id,v_prev)) THEN
    RETURN true;
  END IF;
  IF EXISTS(SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
      WHERE r.season_id=v_season.id AND s.scheduled_at>=v_start AND s.scheduled_at<v_end) THEN
    RETURN EXISTS(SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
      JOIN public.teams t ON t.id=p_team_id AND t.league_division_id=r.league_division_id
      WHERE r.season_id=v_season.id AND s.scheduled_at>=v_start AND s.scheduled_at<v_end);
  END IF;
  -- No stage at all that date: a bridge date gives every division game days.
  IF v_season.number>=7 THEN
    RETURN v_prev=v_season.start_date::date;
  END IF;
  SELECT end_date::date INTO v_prev_end FROM public.seasons WHERE number=v_season.number-1;
  RETURN v_prev_end IS NOT NULL AND v_prev>v_prev_end AND v_prev<v_season.start_date::date;
END;
$function$;

REVOKE ALL ON FUNCTION public.training_previous_date_open(uuid,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_previous_date_open(uuid,date) TO service_role;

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
      -- #9727: a pool created on the season's last race date has no races and still trains it.
      AND (public.training_pool_has_fixed_date(COALESCE(standing.league_division_id, team.league_division_id), v_from, v_final)
        OR EXISTS (SELECT 1 FROM public.race_stage_schedule AS stage JOIN public.races AS race ON race.id = stage.race_id
          WHERE race.season_id = v_from
            AND race.league_division_id = COALESCE(standing.league_division_id, team.league_division_id)
            AND stage.scheduled_at >= v_start AND stage.scheduled_at < v_end)));
END;
$$;

REVOKE ALL ON FUNCTION public.training_outgoing_season_open(uuid, uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_outgoing_season_open(uuid, uuid, date) TO service_role;

COMMIT;
