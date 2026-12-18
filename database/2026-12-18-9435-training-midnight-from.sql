-- #9435 pakke 0 · Daglig træningsafregning kl. 24 i stedet for kl. 20.
--
-- 1. Kontakten `training_midnight_from` i app_config: "off" (slukket) eller en dato
--    "YYYY-MM-DD". Datoer fra og med den dato er åbne til 24.00 og afregnes fra 00.01.
--    Startstadiet er "off": ingen spiller mærker noget, når migrationen er lagt på.
--    Backend læser kontakten strengt (backend/lib/trainingMidnight.js).
-- 2. `training_midnight_settled_date(date)`: samme regel i databasen. En ugyldig værdi
--    kaster, så en dato aldrig afregnes efter et gæt.
-- 3. `register_training_date_work`: nye ryttere får fælles start (50/20) også når datoen
--    først registreres efter 24.00 og før fristen 02.00, men kun for datoer, der
--    afregnes kl. 24. Med kontakten slukket er funktionen uændret (#8089).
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
DECLARE v_raw text; v_from date;
BEGIN
  SELECT value #>> '{}' INTO v_raw FROM public.app_config WHERE key='training_midnight_from';
  IF v_raw IS NULL OR v_raw='off' THEN RETURN false; END IF;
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
