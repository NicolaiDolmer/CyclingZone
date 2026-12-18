-- #9435 pakke 0 · Daglig træningsafregning kl. 24 i stedet for kl. 20.
--
-- 1. Kontakten `training_midnight_from` i app_config: "off" (slukket) eller en dato
--    "YYYY-MM-DD". Datoer fra og med den dato er åbne til 24.00 og afregnes fra 00.01.
--    Startstadiet er "off": ingen spiller mærker noget, når migrationen er lagt på.
--    Backend læser kontakten strengt (backend/lib/trainingMidnight.js).
-- 2. `training_midnight_settled_date(date)`: samme regel i databasen. En ugyldig værdi
--    kaster, så en dato aldrig afregnes efter et gæt.
-- 3. `training_previous_date_open(team, date)`: er holdets dag før `date` en kl. 24-dato,
--    som endnu ikke er lukket? Holdet har en åben række for dagen, eller ingen række
--    selv om natten registrerer det (samme hold- og trupregel som afregningen,
--    trainingDateReadiness.isTrainingDateTeam). Træn nu viser ventetiden ud fra den.
-- 4. `register_training_date_work`:
--    a. Ny dato for et hold, hvis kl. 24-dag før endnu ikke er lukket, afvises med
--       `training_previous_date_open`. Ellers ville et tryk lige efter midnat fryse dagens
--       udgangspunkt, før gårsdagens ene opdatering af form og træthed er skrevet.
--    b. Nye ryttere får fælles start (50/20) også når en kl. 24-dato først registreres
--       efter 24.00 og før fristen 02.00.
--    Med kontakten slukket er funktionen uændret (#8089).
--
-- Idempotent: ON CONFLICT DO NOTHING og CREATE OR REPLACE. Én transaktion, så
-- funktionerne og deres rettigheder skiftes samlet.

BEGIN;

INSERT INTO public.app_config (key, value, description)
VALUES (
  'training_midnight_from',
  '"off"'::jsonb,
  'Training dates from this date (YYYY-MM-DD, Copenhagen) stay open until 24:00 and settle from 00:01; earlier dates settle from 20:00. "off" keeps 20:00 for every date (#9435).'
)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.training_midnight_settled_date(p_tick_date date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_value jsonb; v_raw text; v_from date;
BEGIN
  SELECT value INTO v_value FROM public.app_config WHERE key='training_midnight_from';
  -- Only a missing row means off. A row with null or a non-string value is invalid.
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_value IS NULL OR jsonb_typeof(v_value)<>'string' THEN RAISE EXCEPTION 'training_midnight_from must be YYYY-MM-DD or off, got %', v_value; END IF;
  v_raw:=v_value #>> '{}';
  IF v_raw='off' THEN RETURN false; END IF;
  IF v_raw !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'training_midnight_from must be YYYY-MM-DD or off, got %', v_raw; END IF;
  BEGIN
    v_from:=v_raw::date;
  EXCEPTION WHEN others THEN
    v_from:=NULL;
  END;
  IF v_from IS NULL OR to_char(v_from,'YYYY-MM-DD')<>v_raw THEN RAISE EXCEPTION 'training_midnight_from must be YYYY-MM-DD or off, got %', v_raw; END IF;
  RETURN p_tick_date>=v_from;
END;
$function$;

REVOKE ALL ON FUNCTION public.training_midnight_settled_date(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.training_midnight_settled_date(date) TO service_role;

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
        SELECT (l.meta->>'transition_at')::timestamptz FROM public.admin_log l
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

CREATE OR REPLACE FUNCTION public.register_training_date_work(p_team_id uuid, p_season_id uuid, p_tick_date date, p_game_days integer[], p_expected_rider_ids uuid[], p_deadline_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_registered_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_days integer[];v_riders uuid[];v_deadline timestamptz;v_work public.training_date_work%ROWTYPE;v_openings jsonb:='{}';
BEGIN
  IF p_expected_rider_ids IS NULL OR array_position(p_expected_rider_ids,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Verified expected rider roster required'; END IF;
  SELECT array_agg(DISTINCT day ORDER BY day) INTO v_days FROM unnest(p_game_days) day;
  SELECT COALESCE(array_agg(DISTINCT rider ORDER BY rider),'{}'::uuid[]) INTO v_riders FROM unnest(p_expected_rider_ids) rider;
  IF cardinality(v_days) IS DISTINCT FROM 5 OR array_position(v_days,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Complete date game days required'; END IF;
  v_deadline:=(p_tick_date+1+time '02:00') AT TIME ZONE 'Europe/Copenhagen';
  IF ((v_deadline-interval '1 hour') AT TIME ZONE 'Europe/Copenhagen')::date=p_tick_date+1
    AND extract(hour FROM (v_deadline-interval '1 hour') AT TIME ZONE 'Europe/Copenhagen')>=2 THEN
    v_deadline:=v_deadline-interval '1 hour';
  END IF;
  IF p_deadline_at IS NOT NULL AND p_deadline_at<>v_deadline THEN RAISE EXCEPTION 'Deadline must be first valid Copenhagen 02:00'; END IF;
  -- Same lock order as commit/quarantine, including the cutover exclusion.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('training-date-cutover:'||p_tick_date::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('training-date:'||p_team_id::text,0));
  -- An existing date is frozen. Do not repair or initialize it as a side effect
  -- of a retry; quarantined/historical riders require explicit reconciliation.
  SELECT * INTO v_work FROM public.training_date_work
    WHERE team_id=p_team_id AND season_id=p_season_id AND tick_date=p_tick_date;
  IF FOUND THEN
    IF v_work.game_days<>v_days OR v_work.deadline_at<>v_deadline THEN RAISE EXCEPTION 'Registered date contract changed'; END IF;
    RETURN to_jsonb(v_work);
  END IF;
  -- #9435: a new date waits until the team's midnight-settled day before is closed.
  IF public.training_previous_date_open(p_team_id,p_tick_date) THEN RAISE EXCEPTION 'training_previous_date_open'; END IF;
  -- #6439: the team that opened the date keeps a rider who moves mid-date. Do not
  -- register him a second time for the same date on his new team.
  SELECT COALESCE(array_agg(rider ORDER BY rider),'{}'::uuid[]) INTO v_riders FROM unnest(v_riders) rider
    WHERE NOT EXISTS(SELECT 1 FROM public.training_date_work o WHERE o.season_id=p_season_id AND o.tick_date=p_tick_date
      AND o.team_id<>p_team_id AND rider=ANY(o.expected_rider_ids) AND NOT rider=ANY(o.quarantined_rider_ids));
  -- First use gets the shared new-rider start (#8089), same as the riders trigger.
  -- Historical state or any prior condition effects are never reconstructed.
  -- #9435: a date settled at midnight is often first registered just after 24.00, before
  -- its 02.00 deadline. Its new riders still get the shared start on that date.
  IF (p_registered_at AT TIME ZONE 'Europe/Copenhagen')::date=p_tick_date
    OR (p_registered_at<=v_deadline AND (p_registered_at AT TIME ZONE 'Europe/Copenhagen')::date=p_tick_date+1
      AND public.training_midnight_settled_date(p_tick_date)) THEN
    PERFORM id FROM public.riders WHERE id=ANY(v_riders) ORDER BY id FOR UPDATE;
    INSERT INTO public.rider_condition(rider_id,form,fatigue,updated_at)
      SELECT r.id,50,20,p_registered_at FROM public.riders r
      WHERE r.id=ANY(v_riders) AND r.team_id=p_team_id AND r.is_retired IS NOT TRUE
        AND NOT EXISTS(SELECT 1 FROM public.rider_condition c WHERE c.rider_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM public.training_condition_settlements s WHERE s.rider_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM public.training_race_loads l WHERE l.rider_id=r.id)
        AND NOT EXISTS(SELECT 1 FROM public.rider_training_seen seen WHERE seen.rider_id=r.id)
      ON CONFLICT(rider_id) DO NOTHING;
  END IF;
  IF p_registered_at<=v_deadline THEN SELECT COALESCE(jsonb_object_agg(rider_id::text,to_jsonb(c)),'{}') INTO v_openings FROM public.rider_condition c WHERE rider_id=ANY(v_riders); END IF;
  INSERT INTO public.training_date_work(team_id,season_id,tick_date,game_days,expected_rider_ids,deadline_at,status,opening_conditions,created_at,updated_at)
  VALUES(p_team_id,p_season_id,p_tick_date,v_days,v_riders,v_deadline,CASE WHEN cardinality(v_riders)=0 THEN 'complete' ELSE 'pending' END,v_openings,p_registered_at,p_registered_at)
  ON CONFLICT(team_id,season_id,tick_date) DO NOTHING;
  SELECT * INTO STRICT v_work FROM public.training_date_work WHERE team_id=p_team_id AND season_id=p_season_id AND tick_date=p_tick_date;
  IF v_work.game_days<>v_days OR v_work.deadline_at<>v_deadline THEN RAISE EXCEPTION 'Registered date contract changed'; END IF;
  RETURN to_jsonb(v_work);
END;
$function$;

REVOKE ALL ON FUNCTION public.register_training_date_work(uuid,uuid,date,integer[],uuid[],timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_training_date_work(uuid,uuid,date,integer[],uuid[],timestamptz,timestamptz) TO service_role;

COMMIT;
