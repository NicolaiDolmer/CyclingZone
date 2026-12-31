-- #9588 punkt 3 · Sikker læsning af tidspunktet i training_previous_date_open.
--
-- Funktionen (2026-12-18-9435-training-midnight-from.sql) finder sæsonskiftets tidspunkt i
-- admin_log.meta.transition_at. Værdien blev kun tjekket på sit præfiks, før den blev lavet
-- om til et tidspunkt. En ødelagt værdi som "2026-12-22Tfoo" fik derfor hele funktionen til
-- at fejle: registreringen, Træn nu og gem-vagten for alle hold.
--
-- 1. `training_safe_timestamptz(text)`: tidspunktet, eller NULL når teksten ikke er et.
-- 2. `training_previous_date_open`: kroppen er uændret fra 2026-12-18-9435 på nær det ene
--    cast. En ugyldig værdi springes over, præcis som natten gør (trainingDateClose
--    instantWithin); de øvrige skæringstider gælder stadig.
--
-- Kontakten `training_midnight_from` røres ikke. Er den slukket, returnerer funktionen
-- false i første linje som før. Idempotent: CREATE OR REPLACE med samme signatur og
-- rettigheder. Én transaktion.

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

BEGIN;

CREATE OR REPLACE FUNCTION public.training_safe_timestamptz(p_value text)
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN p_value::timestamptz;
EXCEPTION WHEN data_exception THEN
  -- Class 22: not a timestamp, a field out of range, or an unknown time zone.
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.training_safe_timestamptz(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_safe_timestamptz(text) TO service_role;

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
          AND EXISTS(SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
            WHERE r.season_id=v_done.id AND r.league_division_id=COALESCE(ss.league_division_id,t.league_division_id)
              AND s.scheduled_at>=v_start AND s.scheduled_at<v_end));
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

COMMIT;
