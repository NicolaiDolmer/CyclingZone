-- #8531 (ejer 16/12 + 22/12): aldringen falder gradvist gennem saesonen i stedet for paa én gang ved
-- saesonskiftet. Ligger bag kontakten gradual_aging_8531, som oprettes 'off'.
--
-- Slukket: ingen plan oprettes, intet falder dagligt, og traeningen gemmer praecis som foer.
-- commit_training_date_tick faar ét nyt tjek: er et point faldet for rytteren inden for den seneste
-- time, skal gemningen vise de evner, den er regnet fra ('observed'). Uden fald aendrer tjekket intet.
--
-- 1) rider_aging_plan: ét punkt pr. raekke (rytter, saeson, evne, nr.) med forfaldsdato. Kun serveren
--    maa laese den: resten af saesonens fald maa aldrig vises.
-- 2) rider_aging_falls: kvittering pr. rytter pr. dato over det fald, der ER sket. Spillerens side
--    laeser kun denne tabel.
-- 3) apply_rider_development_gradual: saesonskiftets skrivning (apply_rider_development, uroert) og
--    planen i én transaktion pr. rytter.
-- 4) apply_due_rider_aging: traekker de forfaldne point relativt (evne minus antal, aldrig under 0)
--    under samme raekkelaas som traeningen, med slid og kvittering i samme transaktion.
-- 5) commit_training_date_tick: kroppen er 2026-12-08-6470 med KUN én tilfoejelse: en gemning, der er
--    regnet fra evner, som er aendret siden laesningen, afvises, og motoren regner om.
--
-- Additiv og idempotent. Ingen eksisterende raekke aendres, intet slettes. Koeres af auto-migrate
-- efter merge (#2642). Backend taaler, at tabellerne mangler, saa laenge kontakten er slukket.
--
-- Tilbage: saet kontakten til 'off'. Point, der ikke er faldet, venter i planen og traekkes ved naeste
-- saesonskifte, saa intet gaar tabt.
--
-- Refs #8531 #9681.

SET lock_timeout = '3s';

BEGIN;

INSERT INTO public.app_config (key, value, description)
VALUES (
  'gradual_aging_8531',
  '"off"'::jsonb,
  '#8531: "on" = the aging computed at the season change is stored as a plan and falls one point at a time through the season, and training refuses a save computed from abilities that changed since they were read. Off = the whole decline at the season change, as before. Owner-only flip, before the season change.'
)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.rider_aging_plan (
  rider_id      uuid        NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  season_id     uuid        NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  season_number integer     NOT NULL,
  ability       text        NOT NULL CHECK (ability IN ('climbing','time_trial','flat','tempo','sprint','acceleration','punch',
    'endurance','recovery','durability','descending','cobblestone','positioning','aggression','tactics')),
  point_no      smallint    NOT NULL CHECK (point_no >= 1),
  due_date      date        NOT NULL,
  adds_wear     boolean     NOT NULL,
  applied_at    timestamptz,
  -- true = evnen faldt et point; false = den stod allerede paa 0, saa intet faldt.
  fell          boolean,
  PRIMARY KEY (rider_id, season_id, ability, point_no),
  CHECK ((applied_at IS NULL) = (fell IS NULL))
);
CREATE INDEX IF NOT EXISTS rider_aging_plan_open_idx ON public.rider_aging_plan (due_date, rider_id) WHERE applied_at IS NULL;
COMMENT ON TABLE public.rider_aging_plan IS
  '#8531: the season''s decline, one row per ability point with its due date. Server-only: the rest of the decline must never reach a player.';

-- data-api-access: {"table":"public.rider_aging_plan","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Hidden future aging plan (#8531); only the backend writes and applies it"}
ALTER TABLE public.rider_aging_plan ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rider_aging_plan FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.rider_aging_plan TO service_role;

CREATE TABLE IF NOT EXISTS public.rider_aging_falls (
  rider_id      uuid        NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  -- Den dato, faldet lukker (det falder ved dagens afslutning).
  fall_date     date        NOT NULL,
  season_id     uuid        NOT NULL REFERENCES public.seasons(id) ON DELETE CASCADE,
  season_number integer     NOT NULL,
  changes       jsonb       NOT NULL CHECK (jsonb_typeof(changes) = 'array'),
  -- Rytterens evner efter faldet, til udviklingskurven.
  abilities     jsonb       NOT NULL CHECK (jsonb_typeof(abilities) = 'object'),
  -- Databasens eget ur: commit_training_date_tick spoerger, om faldet er nyt, og rytterens side, om
  -- faldet eller traeningens billede er senest. Laeses efter laasene, saa det altid er senere end den
  -- traening, faldet ventede paa.
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (rider_id, season_id, fall_date)
);
COMMENT ON TABLE public.rider_aging_falls IS
  '#8531: receipt per rider per date for ability points that HAVE fallen: changes = [{ability, from, to}]. The rider page reads this table, never the plan.';

-- data-api-access: {"table":"public.rider_aging_falls","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Receipts for aging that has happened (#8531); players read them through the backend"}
ALTER TABLE public.rider_aging_falls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rider_aging_falls FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.rider_aging_falls TO service_role;

-- Saesonskiftet for en rytter med plan. false = han var allerede udviklet for saesonen (intet skrevet).
CREATE OR REPLACE FUNCTION public.apply_rider_development_gradual(
  p_rider_id uuid,p_season_id uuid,p_season_number integer,p_ability_patch jsonb,p_rider_patch jsonb,p_log jsonb,p_plan jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
  -- Evner og slid flytter sig foerst, naar pointet falder.
  IF p_ability_patch-'ability_caps'<>'{}'::jsonb THEN RAISE EXCEPTION 'Gradual aging must not write abilities at the season change'; END IF;
  -- Samme raekkelaas som det daglige fald og traeningen.
  PERFORM id FROM public.riders WHERE id=p_rider_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.rider_aging_plan WHERE rider_id=p_rider_id AND season_id<>p_season_id AND applied_at IS NULL) THEN
    RAISE EXCEPTION 'Earlier season aging plan is not finished';
  END IF;
  IF NOT public.apply_rider_development(p_rider_id,p_season_id,p_season_number,p_ability_patch,p_rider_patch,p_log) THEN RETURN false; END IF;
  INSERT INTO public.rider_aging_plan(rider_id,season_id,season_number,ability,point_no,due_date,adds_wear)
    SELECT p_rider_id,p_season_id,p_season_number,x.ability,x.point_no,x.due_date,x.adds_wear
    FROM jsonb_to_recordset(p_plan) AS x(ability text,point_no smallint,due_date date,adds_wear boolean);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_rider_development_gradual(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_rider_development_gradual(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb) TO service_role;

-- Det forfaldne fald for op til p_limit ryttere. p_close_date er den dato, der er slut. Kald igen, til
-- 'riders' er 0. p_before_season = saesonskiftets toemning: alt resterende fra TIDLIGERE saesoner falder,
-- uanset forfaldsdato. Den nye saesons plan roeres ikke, saa et afbrudt skifte kan genoptages.
CREATE OR REPLACE FUNCTION public.apply_due_rider_aging(
  p_close_date date,p_now timestamptz,p_limit integer DEFAULT 100,p_before_season integer DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  v_local timestamp:=p_now AT TIME ZONE 'Europe/Copenhagen';
  v_riders uuid[];v_points integer;
BEGIN
  IF p_before_season IS NULL THEN
    IF p_close_date>=v_local::date THEN RAISE EXCEPTION 'Aging falls only after the date has ended'; END IF;
    -- Aldrig mellem to etaper samme dag. Den lukkede dato skal vaere koert faerdig, og er dagens
    -- foerste etape i gang (eller under 10 minutter vaek), venter faldet, til dagens etaper er koert.
    IF EXISTS(
      SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
      WHERE s.scheduled_at>=(p_close_date::timestamp AT TIME ZONE 'Europe/Copenhagen')
        AND s.scheduled_at<((v_local::date+1)::timestamp AT TIME ZONE 'Europe/Copenhagen')
        AND r.status IS DISTINCT FROM 'completed' AND COALESCE(r.stages_completed,0)<s.stage_number
        AND ((s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date=p_close_date
          OR EXISTS(SELECT 1 FROM public.race_stage_schedule b
            WHERE b.scheduled_at>=(v_local::date::timestamp AT TIME ZONE 'Europe/Copenhagen') AND b.scheduled_at<=p_now+interval '10 minutes'))
    ) THEN RETURN jsonb_build_object('blocked','stages','riders',0,'points',0); END IF;
  END IF;
  -- Datoens traening afregnes foer faldet. Er den ikke afregnet kl. 06, falder pointet alligevel:
  -- en senere afregning laeser den nye evne, saa intet gaar tabt.
  -- Et holds ryttere falder altid i samme bid (p_limit er loftet over hele hold), saa holdets
  -- traening hoejst afvises én gang pr. koersel og ikke én gang pr. bid. En fri rytter er sit eget hold.
  WITH due AS (
    SELECT DISTINCT p.rider_id,COALESCE(r.team_id,p.rider_id) AS team FROM public.rider_aging_plan p JOIN public.riders r ON r.id=p.rider_id
    WHERE p.applied_at IS NULL AND (p.season_number<p_before_season OR(p_before_season IS NULL AND p.due_date<=p_close_date))
      AND (p_before_season IS NOT NULL OR v_local::time>=time '06:00'
        OR NOT EXISTS(SELECT 1 FROM public.riders r JOIN public.teams t ON t.id=r.team_id WHERE r.id=p.rider_id AND t.is_ai IS NOT TRUE)
        OR EXISTS(SELECT 1 FROM public.training_condition_settlements s WHERE s.rider_id=p.rider_id AND s.tick_date=p_close_date))
  ), sized AS (
    SELECT rider_id,count(*) OVER (ORDER BY team) AS riders_so_far,dense_rank() OVER (ORDER BY team) AS team_no FROM due
  )
  SELECT array_agg(rider_id) INTO v_riders FROM sized WHERE team_no=1 OR riders_so_far<=p_limit;
  IF v_riders IS NULL THEN RETURN jsonb_build_object('riders',0,'points',0); END IF;
  PERFORM id FROM public.riders WHERE id=ANY(v_riders) ORDER BY id FOR UPDATE;
  PERFORM rider_id FROM public.rider_derived_abilities WHERE rider_id=ANY(v_riders) ORDER BY rider_id FOR UPDATE;
  -- Foerst under laasene afgoeres, hvad der mangler: en samtidig koersel har enten gemt det hele eller intet.
  WITH due AS (
    SELECT p.rider_id,p.season_id,p.season_number,p.ability,p.point_no,p.adds_wear,(to_jsonb(a)->>p.ability)::integer AS level,
      row_number() OVER (PARTITION BY p.rider_id,p.ability ORDER BY p.season_number,p.due_date,p.point_no) AS nth
    FROM public.rider_aging_plan p LEFT JOIN public.rider_derived_abilities a ON a.rider_id=p.rider_id
    WHERE p.rider_id=ANY(v_riders) AND p.applied_at IS NULL AND (p.season_number<p_before_season OR(p_before_season IS NULL AND p.due_date<=p_close_date))
  ), marked AS (
    UPDATE public.rider_aging_plan p SET applied_at=p_now,fell=COALESCE(due.nth<=due.level,false)
    FROM due WHERE p.rider_id=due.rider_id AND p.season_id=due.season_id AND p.ability=due.ability AND p.point_no=due.point_no
    RETURNING p.rider_id
  ), per_ability AS (
    SELECT rider_id,ability,max(level) AS level,count(*)::integer AS points,count(*) FILTER (WHERE adds_wear)::integer AS wear
    FROM due WHERE nth<=level GROUP BY rider_id,ability
  ), per_rider AS (
    SELECT rider_id,jsonb_object_agg(ability,points) AS drops,
      jsonb_object_agg(ability,wear) FILTER (WHERE wear>0) AS wear,
      jsonb_agg(jsonb_build_object('ability',ability,'from',level,'to',level-points) ORDER BY ability) AS changes
    FROM per_ability GROUP BY rider_id
  ), fallen AS (
    UPDATE public.rider_derived_abilities a SET
      climbing=GREATEST(0,a.climbing-COALESCE((d.drops->>'climbing')::integer,0)),
      time_trial=GREATEST(0,a.time_trial-COALESCE((d.drops->>'time_trial')::integer,0)),
      flat=GREATEST(0,a.flat-COALESCE((d.drops->>'flat')::integer,0)),
      tempo=GREATEST(0,a.tempo-COALESCE((d.drops->>'tempo')::integer,0)),
      sprint=GREATEST(0,a.sprint-COALESCE((d.drops->>'sprint')::integer,0)),
      acceleration=GREATEST(0,a.acceleration-COALESCE((d.drops->>'acceleration')::integer,0)),
      punch=GREATEST(0,a.punch-COALESCE((d.drops->>'punch')::integer,0)),
      endurance=GREATEST(0,a.endurance-COALESCE((d.drops->>'endurance')::integer,0)),
      recovery=GREATEST(0,a.recovery-COALESCE((d.drops->>'recovery')::integer,0)),
      durability=GREATEST(0,a.durability-COALESCE((d.drops->>'durability')::integer,0)),
      descending=GREATEST(0,a.descending-COALESCE((d.drops->>'descending')::integer,0)),
      cobblestone=GREATEST(0,a.cobblestone-COALESCE((d.drops->>'cobblestone')::integer,0)),
      positioning=GREATEST(0,a.positioning-COALESCE((d.drops->>'positioning')::integer,0)),
      aggression=GREATEST(0,a.aggression-COALESCE((d.drops->>'aggression')::integer,0)),
      tactics=GREATEST(0,a.tactics-COALESCE((d.drops->>'tactics')::integer,0))
    FROM per_rider d WHERE a.rider_id=d.rider_id
    RETURNING a.rider_id,to_jsonb(a)-ARRAY['rider_id','ability_caps','ability_progress','hidden_potential','generated_at','formula_version'] AS abilities
  ), season AS (
    SELECT DISTINCT ON (rider_id) rider_id,season_id,season_number FROM due ORDER BY rider_id,season_number DESC
  ), worn AS (
    INSERT INTO public.rider_wear(rider_id,wear,season_id,updated_at)
      SELECT d.rider_id,d.wear,s.season_id,p_now FROM per_rider d JOIN season s USING(rider_id) WHERE d.wear IS NOT NULL
    ON CONFLICT(rider_id) DO UPDATE SET season_id=EXCLUDED.season_id,updated_at=EXCLUDED.updated_at,
      wear=rider_wear.wear||(SELECT jsonb_object_agg(k,COALESCE((rider_wear.wear->>k)::integer,0)+v::integer) FROM jsonb_each_text(EXCLUDED.wear) AS e(k,v))
    RETURNING 1
  ), receipts AS (
    INSERT INTO public.rider_aging_falls(rider_id,fall_date,season_id,season_number,changes,abilities,created_at)
      SELECT d.rider_id,p_close_date,s.season_id,s.season_number,d.changes,f.abilities,clock_timestamp()
      FROM per_rider d JOIN season s USING(rider_id) JOIN fallen f USING(rider_id)
    ON CONFLICT(rider_id,season_id,fall_date) DO UPDATE SET changes=rider_aging_falls.changes||EXCLUDED.changes,
      abilities=EXCLUDED.abilities,created_at=EXCLUDED.created_at
    RETURNING 1
  )
  SELECT count(*) INTO v_points FROM marked;
  RETURN jsonb_build_object('riders',cardinality(v_riders),'points',v_points);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_due_rider_aging(date,timestamptz,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_due_rider_aging(date,timestamptz,integer,integer) TO service_role;

-- Kroppen er 2026-12-08-6470-training-chain-rebaseline.sql uaendret, plus tjekket maerket #8531.
CREATE OR REPLACE FUNCTION public.commit_training_date_tick(
  p_team_id uuid,p_season_id uuid,p_squad text,p_game_day integer,p_tick_date date,p_date_game_days integer[],p_executed_by text,
  p_report jsonb,p_abilities jsonb,p_conditions jsonb,p_history jsonb,p_race_history jsonb,p_scores jsonb,
  p_race_loads jsonb DEFAULT '[]',p_deadline_reached boolean DEFAULT false,p_now timestamptz DEFAULT clock_timestamp()
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  v_work public.training_date_work%ROWTYPE;v_new uuid[];v_rider uuid;v_day integer;v_item jsonb;
  v_assignments text;v_affected integer;v_old_report jsonb;v_report jsonb;v_all boolean;v_final boolean;
  v_missing jsonb;v_payload jsonb;v_status text;v_count integer;v_unsafe uuid[];
  v_instant uuid[]:='{}';v_settling uuid[]:='{}';v_settled_conditions jsonb;v_earlier uuid[]:='{}';v_race_session uuid[]:='{}';v_stamped uuid[]:='{}';
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('training-date-cutover:'||p_tick_date::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('training-date:'||p_team_id::text,0));
  SELECT * INTO STRICT v_work FROM public.training_date_work WHERE team_id=p_team_id AND season_id=p_season_id AND tick_date=p_tick_date FOR UPDATE;
  IF p_date_game_days<>v_work.game_days OR NOT p_game_day=ANY(v_work.game_days) THEN RAISE EXCEPTION 'Registered complete date required'; END IF;
  IF p_deadline_reached AND p_now<v_work.deadline_at THEN RAISE EXCEPTION 'Date deadline not reached'; END IF;
  v_final:=p_game_day=(SELECT max(day) FROM unnest(v_work.game_days) day);
  SELECT report INTO v_old_report FROM public.training_day_runs
    WHERE team_id=p_team_id AND season_id=p_season_id AND COALESCE(squad,'senior')=p_squad AND game_day=p_game_day FOR UPDATE;
  IF FOUND AND v_old_report->>'condition_per_date' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Mixed condition cadence for date'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r WHERE NOT (r->>'rider_id')::uuid=ANY(v_work.expected_rider_ids)) THEN
    RAISE EXCEPTION 'Rider outside frozen date roster';
  END IF;
  IF (SELECT count(DISTINCT r->>'rider_id') FROM jsonb_array_elements(p_report->'riders') r)<>jsonb_array_length(p_report->'riders') THEN RAISE EXCEPTION 'Duplicate rider report'; END IF;
  FOR v_rider IN SELECT (r->>'rider_id')::uuid FROM jsonb_array_elements(p_report->'riders') r ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('training-condition:'||v_rider::text||':'||p_tick_date::text,0));
  END LOOP;
  SELECT COALESCE(array_agg((r->>'rider_id')::uuid),'{}'::uuid[]) INTO v_new FROM jsonb_array_elements(p_report->'riders') r
    WHERE NOT (r->>'rider_id')::uuid=ANY(v_work.quarantined_rider_ids)
      AND NOT EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=(r->>'rider_id')::uuid AND t.season_id=p_season_id AND t.game_day=p_game_day);
  IF cardinality(v_new)=0 THEN RETURN jsonb_build_object('already_ran',true,'report',v_old_report,'work_status',v_work.status); END IF;
  -- #7737: the stamp on the rider's lock row decides, never the switch, so turning the
  -- switch off mid-date is safe: a stamped rider finishes his date the way it began.
  SELECT COALESCE(array_agg(l.rider_id),'{}'::uuid[]) INTO v_instant FROM public.training_train_now_locks l
    WHERE l.tick_date=p_tick_date AND l.instant_at IS NOT NULL AND l.rider_id=ANY(v_new);
  -- #7982: a race session settled at its stage fills the date out of order like a stamped rider:
  -- (a) with the switch on, this tick is his race session (the report says so and the stage load
  -- for this race day is in the ledger), or (b) he already has such a receipt on the date. The
  -- receipt decides the rest of the date, never the switch.
  SELECT COALESCE(array_agg(candidate.rider_key),'{}'::uuid[]) INTO v_race_session FROM unnest(v_new) candidate(rider_key)
    WHERE NOT candidate.rider_key=ANY(v_instant) AND (
      (COALESCE((SELECT value #>> '{}' FROM public.app_config WHERE key='training_settle_race_session'),'off')='on'
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r WHERE (r->>'rider_id')::uuid=candidate.rider_key AND r->>'race_session_7982'='true')
        AND EXISTS(SELECT 1 FROM public.training_race_loads l WHERE l.rider_id=candidate.rider_key AND l.season_id=p_season_id AND l.tick_date=p_tick_date AND l.game_day=p_game_day))
      OR EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=candidate.rider_key AND t.season_id=p_season_id AND t.tick_date=p_tick_date
        AND t.game_day=ANY(v_work.game_days) AND t.report->>'race_session_7982'='true'));
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r WHERE (r->>'rider_id')::uuid=ANY(v_new) AND r->>'race_session_7982'='true'
    AND NOT (r->>'rider_id')::uuid=ANY(v_race_session) AND NOT (r->>'rider_id')::uuid=ANY(v_instant)) THEN
    RAISE EXCEPTION 'Race session settlement requires the switch and the stage load';
  END IF;
  -- #7982 (Fable 15/11): v_stamped is the Train-now stamp alone. Only a stamped rider writes a
  -- provisional condition and skips the opening check; a race session rider fills the date out
  -- of order (v_instant) but writes no condition before his date closes.
  v_stamped:=v_instant;
  v_instant:=v_instant||v_race_session;
  PERFORM id FROM public.riders WHERE id=ANY(v_new) ORDER BY id FOR UPDATE;
  PERFORM rider_id FROM public.rider_condition WHERE rider_id=ANY(v_new) ORDER BY rider_id FOR UPDATE;
  SELECT COALESCE(array_agg(candidate.rider_key),'{}') INTO v_unsafe FROM unnest(v_new) candidate(rider_key)
  LEFT JOIN public.riders r ON r.id=candidate.rider_key LEFT JOIN public.rider_condition c ON c.rider_id=candidate.rider_key
  LEFT JOIN LATERAL(
    SELECT max((s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date) AS injury_date
    FROM public.race_incidents i JOIN public.race_stage_schedule s ON s.race_id=i.race_id AND s.stage_number=i.stage_number
    WHERE i.rider_id=candidate.rider_key AND i.kind='crash' AND (i.outcome='abandon' OR i.injury_days>0)
  ) injury ON true
  -- #6439: the frozen roster decides; a rider who moved mid-date still settles here.
  WHERE r.id IS NULL OR r.team_id IS NULL OR r.is_retired IS TRUE
    OR NOT(v_work.opening_conditions?candidate.rider_key::text)
    -- #7737: a stamped rider's form and fatigue are provisional until his date closes.
    -- The closing settlement is computed from the opening state and the ledger, not from them.
    -- #7982: a race session rider keeps the check; his row stays the opening until the date closes.
    OR (NOT candidate.rider_key=ANY(v_stamped) AND c.form IS DISTINCT FROM (v_work.opening_conditions->candidate.rider_key::text->>'form')::integer)
    OR (NOT candidate.rider_key=ANY(v_stamped) AND c.fatigue IS DISTINCT FROM (v_work.opening_conditions->candidate.rider_key::text->>'fatigue')::integer)
    OR injury.injury_date>p_tick_date
    OR EXISTS(SELECT 1 FROM public.training_condition_settlements newer WHERE newer.rider_id=candidate.rider_key AND (newer.tick_date>p_tick_date OR(newer.tick_date=p_tick_date AND newer.season_id<>p_season_id)))
    OR EXISTS(SELECT 1 FROM public.training_rider_ticks other WHERE other.rider_id=candidate.rider_key AND other.season_id=p_season_id AND other.tick_date=p_tick_date AND other.team_id<>p_team_id)
    OR (public.training_condition_injury_state(to_jsonb(c)) IS DISTINCT FROM public.training_condition_injury_state(v_work.opening_conditions->candidate.rider_key::text)
      AND NOT(COALESCE((c.updated_at AT TIME ZONE 'Europe/Copenhagen')::date=p_tick_date,false)
        OR(c.injury_cause='race_crash' AND COALESCE(injury.injury_date=p_tick_date,false))));
  IF cardinality(v_unsafe)>0 THEN
    PERFORM public.quarantine_training_date_riders(p_team_id,p_season_id,p_tick_date,v_unsafe,'unsafe_current_state',p_now);
    SELECT * INTO STRICT v_work FROM public.training_date_work WHERE team_id=p_team_id AND season_id=p_season_id AND tick_date=p_tick_date;
    SELECT COALESCE(array_agg(id),'{}') INTO v_new FROM unnest(v_new) id WHERE NOT id=ANY(v_unsafe);
  END IF;
  IF cardinality(v_new)=0 THEN RETURN jsonb_build_object('already_ran',true,'report',COALESCE(v_old_report,jsonb_build_object('riders','[]'::jsonb,'condition_per_date',true)),'work_status',v_work.status,'quarantined_rider_ids',to_jsonb(v_unsafe)); END IF;
  -- #7737: who closes his date on this tick? Unstamped riders: the date's last race day,
  -- as always. A stamped rider: the tick that fills his last missing race day.
  SELECT COALESCE(array_agg(candidate.rider_key),'{}'::uuid[]) INTO v_settling FROM unnest(v_new) candidate(rider_key)
    WHERE CASE WHEN candidate.rider_key=ANY(v_instant)
      THEN (SELECT count(*) FROM public.training_rider_ticks t WHERE t.rider_id=candidate.rider_key AND t.season_id=p_season_id AND t.tick_date=p_tick_date
        AND t.game_day=ANY(v_work.game_days) AND t.game_day<>p_game_day)=cardinality(v_work.game_days)-1
      ELSE v_final END;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r JOIN public.rider_condition c ON c.rider_id=(r->>'rider_id')::uuid
    WHERE c.rider_id=ANY(v_new) AND (jsonb_typeof(r->'condition_observed') IS DISTINCT FROM 'object'
      OR public.training_condition_injury_state(to_jsonb(c)) IS DISTINCT FROM public.training_condition_injury_state(r->'condition_observed')
      OR c.updated_at>p_now)) THEN RAISE EXCEPTION 'Condition injury source changed; retry with current injury and frozen date factors'; END IF;
  -- #6470: every receipt is computed from the date's opening. When the opening moved after the
  -- engine read it (regel 1 re-baselined it from a late earlier settlement), the calculation is
  -- stale: retry with the current opening instead of storing it.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r WHERE (r->>'rider_id')::uuid=ANY(v_new)
    AND jsonb_typeof(r->'condition_before_date')='object'
    AND ((r->'condition_before_date'->>'form')::integer IS DISTINCT FROM (v_work.opening_conditions->(r->>'rider_id')->>'form')::integer
      OR (r->'condition_before_date'->>'fatigue')::integer IS DISTINCT FROM (v_work.opening_conditions->(r->>'rider_id')->>'fatigue')::integer
      OR public.training_condition_injury_state(r->'condition_before_date') IS DISTINCT FROM public.training_condition_injury_state(v_work.opening_conditions->(r->>'rider_id')))) THEN
    RAISE EXCEPTION 'Training date opening changed; retry with the current opening';
  END IF;
  -- #7982: the riders with an unsettled earlier date, found in one lookup instead of one
  -- full read per rider. Same rule as before: on the earlier date's roster, not quarantined
  -- there, and no settlement row for that date. The && filter only narrows the rows the index
  -- returns; the per-member conditions decide. The loop below keeps the per-rider check order.
  -- The settlement check is a scalar subquery (not NOT EXISTS) so the planner cannot turn it into
  -- a join over the whole season's settlements; it is always one index probe per rider and date.
  -- Same truth table: a row gives true, no row gives NULL, which COALESCE turns into false.
  SELECT COALESCE(array_agg(DISTINCT member.rider_id),'{}'::uuid[]) INTO v_earlier
    FROM public.training_date_work older CROSS JOIN LATERAL unnest(older.expected_rider_ids) member(rider_id)
    WHERE older.season_id=p_season_id AND older.tick_date<p_tick_date AND older.expected_rider_ids && v_new
      AND member.rider_id=ANY(v_new) AND NOT member.rider_id=ANY(older.quarantined_rider_ids)
      AND NOT COALESCE((SELECT true FROM public.training_condition_settlements s
        WHERE s.rider_id=member.rider_id AND s.season_id=p_season_id AND s.tick_date=older.tick_date LIMIT 1), false);
  FOREACH v_rider IN ARRAY v_new LOOP
    IF v_rider=ANY(v_earlier) THEN
      RAISE EXCEPTION 'Earlier rider date condition settlement is incomplete';
    END IF;
    FOREACH v_day IN ARRAY v_work.game_days LOOP
      IF v_day<p_game_day AND NOT v_rider=ANY(v_instant) AND NOT EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=v_rider AND t.season_id=p_season_id AND t.game_day=v_day AND t.tick_date=p_tick_date) THEN
        RAISE EXCEPTION 'Earlier rider date ticks must commit first';
      END IF;
    END LOOP;
  END LOOP;
  -- Out-of-order slots must be calculated from the receipt state still held
  -- under this transaction's locks. A stale calculation must be retried, never
  -- acknowledged after overwriting another slot's development.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r
    WHERE (r->>'rider_id')::uuid=ANY(v_instant)
      AND (jsonb_typeof(r->'expected_date_receipt_days') IS DISTINCT FROM 'array'
        OR r->'expected_date_receipt_days' IS DISTINCT FROM (
          SELECT COALESCE(jsonb_agg(t.game_day ORDER BY t.game_day),'[]'::jsonb)
          FROM public.training_rider_ticks t
          WHERE t.rider_id=(r->>'rider_id')::uuid AND t.season_id=p_season_id
            AND t.tick_date=p_tick_date AND t.game_day=ANY(v_work.game_days)))) THEN
    RAISE EXCEPTION 'Training receipt snapshot changed; retry with current rider development';
  END IF;
  -- #8531: a point may have fallen since the engine read the abilities. Then the calculation is stale:
  -- refuse the whole save, so the fall is never overwritten. The first save does not say what it was
  -- calculated from, so a fall within the last hour refuses it; the retry sends 'observed', which is
  -- compared exactly. No fall, no extra call and no change.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_abilities) x JOIN public.rider_derived_abilities a ON a.rider_id=(x->>'riderId')::uuid
    WHERE a.rider_id=ANY(v_new) AND CASE WHEN jsonb_typeof(x->'observed')='object' THEN NOT to_jsonb(a) @> (x->'observed')
      ELSE EXISTS(SELECT 1 FROM public.rider_aging_falls f WHERE f.rider_id=a.rider_id AND f.created_at>now()-interval '1 hour') END) THEN
    RAISE EXCEPTION 'Rider abilities changed; retry with current rider development';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r
    CROSS JOIN LATERAL (SELECT public.training_frozen_slot_state((r->>'rider_id')::uuid,p_season_id,p_tick_date,p_game_day) AS state) frozen
    WHERE (r->>'rider_id')::uuid=ANY(v_new)
      AND ((frozen.state IN('pending','pending_race') AND NOT p_deadline_reached)
        OR(frozen.state='pending' AND r->>'intensity' IS DISTINCT FROM 'unknown_pending')
        OR(frozen.state IN('race','pending_race') AND r->>'intensity' IS DISTINCT FROM 'race'))) THEN
    RAISE EXCEPTION 'Frozen training slot requires current race evidence';
  END IF;
  -- Mixed retry batches retain only riders whose atomic receipt is absent.
  SELECT COALESCE(jsonb_agg(x),'[]') INTO p_abilities FROM jsonb_array_elements(p_abilities) x WHERE (x->>'riderId')::uuid=ANY(v_new);
  SELECT COALESCE(jsonb_agg(x),'[]') INTO p_conditions FROM jsonb_array_elements(p_conditions) x WHERE (x->>'rider_id')::uuid=ANY(v_new);
  SELECT COALESCE(jsonb_agg(x),'[]') INTO p_history FROM jsonb_array_elements(p_history) x WHERE (x->>'rider_id')::uuid=ANY(v_new);
  SELECT COALESCE(jsonb_agg(x),'[]') INTO p_race_history FROM jsonb_array_elements(p_race_history) x WHERE (x->>'rider_id')::uuid=ANY(v_new);
  SELECT COALESCE(jsonb_agg(x),'[]') INTO p_scores FROM jsonb_array_elements(p_scores) x WHERE (x->>'rider_id')::uuid=ANY(v_new);
  SELECT COALESCE(jsonb_agg(x),'[]') INTO p_race_loads FROM jsonb_array_elements(p_race_loads) x WHERE (x->>'rider_id')::uuid=ANY(v_new);
  -- #7982 (Fable 15/11): a race session rider never writes a provisional condition. His date's
  -- stage loads are added on top of the opening by every reader, so one would count twice.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_conditions) x WHERE (x->>'rider_id')::uuid=ANY(v_race_session)
    AND x->>'provisional' IS NOT DISTINCT FROM 'true') THEN RAISE EXCEPTION 'Race session writes no provisional condition'; END IF;
  -- #7737: a condition row before the closing tick is only allowed as a stamped rider's
  -- provisional form and fatigue, and a provisional row can never close a date.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_conditions) x WHERE NOT (x->>'rider_id')::uuid=ANY(v_settling)
    AND NOT((x->>'rider_id')::uuid=ANY(v_stamped) AND x->>'provisional'='true')) THEN RAISE EXCEPTION 'Condition writes only at date settlement'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_conditions) x WHERE (x->>'rider_id')::uuid=ANY(v_settling) AND x->>'provisional'='true') THEN
    RAISE EXCEPTION 'Provisional condition cannot settle a date; retry';
  END IF;
  IF cardinality(v_settling)>0 THEN
    IF (SELECT count(DISTINCT x->>'rider_id') FROM jsonb_array_elements(p_conditions) x WHERE (x->>'rider_id')::uuid=ANY(v_settling))<>cardinality(v_settling) THEN RAISE EXCEPTION 'Every final rider receipt needs condition settlement'; END IF;
    IF EXISTS(SELECT 1 FROM public.training_condition_settlements WHERE rider_id=ANY(v_settling) AND season_id=p_season_id AND tick_date=p_tick_date) THEN RAISE EXCEPTION 'Rider condition already settled on this date'; END IF;
    IF EXISTS(
      WITH actual AS(SELECT rider_id,race_id,stage_number,game_day,load FROM public.training_race_loads WHERE season_id=p_season_id AND tick_date=p_tick_date AND rider_id=ANY(v_settling)),
      expected AS(SELECT rider_id,race_id,stage_number,game_day,load FROM jsonb_to_recordset(p_race_loads) AS x(rider_id uuid,race_id uuid,stage_number integer,game_day integer,load numeric) WHERE rider_id=ANY(v_settling))
      (SELECT * FROM actual EXCEPT SELECT * FROM expected) UNION ALL(SELECT * FROM expected EXCEPT SELECT * FROM actual)
    ) THEN RAISE EXCEPTION 'Race load snapshot changed; retry date settlement'; END IF;
  END IF;
  IF NOT p_deadline_reached AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_report->'riders') r WHERE (r->>'rider_id')::uuid=ANY(v_new) AND r->>'intensity'='unknown_pending') THEN
    RAISE EXCEPTION 'Unknown activity is allowed only at date deadline';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_abilities) a JOIN jsonb_array_elements(p_report->'riders') r ON r->>'rider_id'=a->>'riderId'
    WHERE r->>'intensity'='unknown_pending' AND (a->'patch')-'ability_caps'<>'{}'::jsonb) THEN RAISE EXCEPTION 'Unknown activity cannot award ability growth'; END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_abilities) LOOP
    -- #6439: v_new is already inside the frozen roster; only a release stops growth.
    IF NOT EXISTS(SELECT 1 FROM public.riders WHERE id=(v_item->>'riderId')::uuid AND team_id IS NOT NULL) THEN RAISE EXCEPTION 'Rider released during date settlement'; END IF;
    SELECT string_agg(format('%I=incoming.%I',key,key),', ') INTO v_assignments FROM jsonb_object_keys(v_item->'patch') key WHERE key<>'rider_id';
    IF v_assignments IS NOT NULL THEN
      EXECUTE format('UPDATE public.rider_derived_abilities a SET %s FROM jsonb_populate_record(NULL::public.rider_derived_abilities,$1) incoming WHERE a.rider_id=$2',v_assignments)
        USING v_item->'patch',(v_item->>'riderId')::uuid;
      GET DIAGNOSTICS v_affected=ROW_COUNT;
      IF v_affected<>1 THEN RAISE EXCEPTION 'Missing rider ability row'; END IF;
    END IF;
  END LOOP;
  -- #7737: provisional rows touch form and fatigue only. Injury columns and updated_at stay,
  -- so a press can never take a rider out of today's race.
  SELECT COALESCE(jsonb_agg(x),'[]') INTO v_settled_conditions FROM jsonb_array_elements(p_conditions) x WHERE x->>'provisional' IS DISTINCT FROM 'true';
  UPDATE public.rider_condition c SET form=p.form,fatigue=p.fatigue
    FROM jsonb_populate_recordset(NULL::public.rider_condition,(SELECT COALESCE(jsonb_agg(x),'[]') FROM jsonb_array_elements(p_conditions) x WHERE x->>'provisional'='true')) p
    WHERE c.rider_id=p.rider_id AND c.rider_id=ANY(v_stamped);
  INSERT INTO public.rider_condition(rider_id,form,fatigue,injured_until,injury_cause,updated_at,injury_end_game_day,injury_season_id,injury_race_days_left)
  SELECT rider_id,form,fatigue,injured_until,injury_cause,updated_at,injury_end_game_day,injury_season_id,injury_race_days_left FROM jsonb_populate_recordset(NULL::public.rider_condition,v_settled_conditions)
  ON CONFLICT(rider_id) DO UPDATE SET form=EXCLUDED.form,fatigue=EXCLUDED.fatigue,injured_until=EXCLUDED.injured_until,injury_cause=EXCLUDED.injury_cause,
    updated_at=EXCLUDED.updated_at,injury_end_game_day=EXCLUDED.injury_end_game_day,injury_season_id=EXCLUDED.injury_season_id,injury_race_days_left=EXCLUDED.injury_race_days_left;
  INSERT INTO public.rider_derived_ability_history(rider_id,snapshot_date,source,season_number,abilities)
    SELECT rider_id,snapshot_date,source,season_number,abilities FROM jsonb_populate_recordset(NULL::public.rider_derived_ability_history,p_history) ON CONFLICT DO NOTHING;
  INSERT INTO public.rider_ability_race_day_history(rider_id,season_id,game_day,source,season_number,snapshot_date,abilities)
    SELECT rider_id,season_id,game_day,source,season_number,snapshot_date,abilities FROM jsonb_populate_recordset(NULL::public.rider_ability_race_day_history,p_race_history) ON CONFLICT DO NOTHING;
  INSERT INTO public.rider_training_scores(rider_id,team_id,season_id,tick_date,game_day,score,session,day_type,was_race_day,intention,contributions,intensity)
    SELECT rider_id,team_id,season_id,tick_date,game_day,score,session,day_type,was_race_day,intention,contributions,intensity FROM jsonb_populate_recordset(NULL::public.rider_training_scores,p_scores) ON CONFLICT DO NOTHING;
  -- #7982: settled_at is the actual time this receipt was stored; created_at stays the run's start.
  INSERT INTO public.training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report,created_at,settled_at)
    SELECT (r->>'rider_id')::uuid,p_season_id,p_game_day,p_tick_date,p_team_id,r,p_now,clock_timestamp() FROM jsonb_array_elements(p_report->'riders') r WHERE (r->>'rider_id')::uuid=ANY(v_new);
  IF cardinality(v_settling)>0 THEN
    INSERT INTO public.training_condition_settlements(rider_id,season_id,tick_date,team_id,status,opening_condition,applied_condition,missing_evidence)
      SELECT (r->>'rider_id')::uuid,p_season_id,p_tick_date,p_team_id,
        CASE WHEN jsonb_array_length(COALESCE(r->'missing_evidence','[]'))>0 THEN 'needs_reconciliation' ELSE 'complete' END,
        v_work.opening_conditions->(r->>'rider_id'),(SELECT value FROM jsonb_array_elements(p_conditions) WHERE value->>'rider_id'=r->>'rider_id'),COALESCE(r->'missing_evidence','[]')
      FROM jsonb_array_elements(p_report->'riders') r WHERE (r->>'rider_id')::uuid=ANY(v_settling);
    UPDATE public.training_race_loads SET consumed_at=p_now WHERE season_id=p_season_id AND tick_date=p_tick_date AND rider_id=ANY(v_settling);
    -- #6470 regel 1: a later date frozen before this date settled (a late settlement) starts
    -- from the condition this settlement just wrote, in the same transaction. Only when the later
    -- opening is exactly this date's opening (nothing else moved the rider in between), the rider
    -- has no receipt or settlement on the later date and is not quarantined there. Another team's
    -- row that is busy is skipped (SKIP LOCKED, no deadlock); heal_explained_training_quarantine
    -- covers that rider if his later date then quarantines him.
    WITH target AS (
      SELECT later.team_id,later.tick_date FROM public.training_date_work later
      WHERE later.season_id=p_season_id AND later.tick_date>p_tick_date AND later.expected_rider_ids && v_settling
        AND later.status IN('pending','partial')
      ORDER BY later.tick_date,later.team_id FOR UPDATE SKIP LOCKED
    ), patch AS (
      SELECT later.team_id,later.tick_date,jsonb_object_agg(c.rider_id::text,to_jsonb(c)) AS openings
      FROM target JOIN public.training_date_work later ON later.team_id=target.team_id AND later.season_id=p_season_id AND later.tick_date=target.tick_date
      JOIN public.rider_condition c ON c.rider_id=ANY(v_settling) AND c.rider_id=ANY(later.expected_rider_ids)
      WHERE NOT c.rider_id=ANY(later.quarantined_rider_ids)
        AND later.opening_conditions->(c.rider_id::text)=v_work.opening_conditions->(c.rider_id::text)
        AND NOT EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=c.rider_id AND t.season_id=p_season_id AND t.tick_date=later.tick_date)
        AND NOT EXISTS(SELECT 1 FROM public.training_condition_settlements s WHERE s.rider_id=c.rider_id AND s.season_id=p_season_id AND s.tick_date=later.tick_date)
      GROUP BY later.team_id,later.tick_date
    )
    UPDATE public.training_date_work w SET opening_conditions=w.opening_conditions||patch.openings,updated_at=p_now
      FROM patch WHERE w.team_id=patch.team_id AND w.season_id=p_season_id AND w.tick_date=patch.tick_date;
  END IF;
  SELECT count(*) FILTER(WHERE NOT rider_id=ANY(v_work.quarantined_rider_ids))=cardinality(v_work.expected_rider_ids)-cardinality(v_work.quarantined_rider_ids),COALESCE(jsonb_agg(report ORDER BY rider_id),'[]') INTO v_all,v_report
    FROM public.training_rider_ticks WHERE season_id=p_season_id AND game_day=p_game_day AND rider_id=ANY(v_work.expected_rider_ids);
  v_report:=(p_report-'riders')||jsonb_build_object('riders',v_report,'complete',v_all,'partial',NOT v_all,'condition_settled',cardinality(v_settling)>0 AND v_all);
  UPDATE public.training_day_runs SET report=v_report WHERE team_id=p_team_id AND season_id=p_season_id AND COALESCE(squad,'senior')=p_squad AND game_day=p_game_day;
  IF NOT FOUND THEN INSERT INTO public.training_day_runs(team_id,season_id,squad,game_day,tick_date,executed_by,bonus_applied,report)
    VALUES(p_team_id,p_season_id,p_squad,p_game_day,p_tick_date,p_executed_by,false,v_report); END IF;
  SELECT count(*) INTO v_count FROM public.training_rider_ticks WHERE season_id=p_season_id AND tick_date=p_tick_date AND rider_id=ANY(v_work.expected_rider_ids) AND NOT rider_id=ANY(v_work.quarantined_rider_ids);
  SELECT COALESCE(jsonb_agg(e||jsonb_build_object('rider_id',s.rider_id) ORDER BY s.rider_id),'[]') INTO v_missing
    FROM public.training_condition_settlements s CROSS JOIN LATERAL jsonb_array_elements(s.missing_evidence)e
    WHERE s.season_id=p_season_id AND s.tick_date=p_tick_date AND s.rider_id=ANY(v_work.expected_rider_ids);
  SELECT v_missing||COALESCE(jsonb_agg(e-'opening_condition'-'current_condition'),'[]') INTO v_missing FROM jsonb_array_elements(v_work.quarantine_evidence)e;
  v_status:=CASE WHEN v_count=(cardinality(v_work.expected_rider_ids)-cardinality(v_work.quarantined_rider_ids))*5 THEN CASE WHEN jsonb_array_length(v_missing)>0 THEN 'needs_reconciliation' ELSE 'complete' END ELSE 'partial' END;
  UPDATE public.training_date_work SET status=v_status,missing_evidence=v_missing,updated_at=p_now WHERE team_id=p_team_id AND season_id=p_season_id AND tick_date=p_tick_date;
  IF (p_deadline_reached OR cardinality(v_work.quarantined_rider_ids)>0) AND jsonb_array_length(v_missing)>0 THEN
    v_payload:=jsonb_build_object('team_id',p_team_id,'season_id',p_season_id,'tick_date',p_tick_date,'missing_evidence',v_missing,
      'rider_ids',(SELECT jsonb_agg(DISTINCT e->>'rider_id') FROM jsonb_array_elements(v_missing)e));
    INSERT INTO public.training_condition_timeout_outbox(team_id,season_id,tick_date,payload,created_at,updated_at)
      VALUES(p_team_id,p_season_id,p_tick_date,v_payload,p_now,p_now)
    ON CONFLICT(team_id,season_id,tick_date) DO UPDATE SET payload=EXCLUDED.payload,updated_at=EXCLUDED.updated_at,
      delivered_at=CASE WHEN training_condition_timeout_outbox.payload=EXCLUDED.payload THEN training_condition_timeout_outbox.delivered_at ELSE NULL END;
  END IF;
  RETURN jsonb_build_object('already_ran',false,'applied_rider_ids',to_jsonb(v_new),'report',v_report,'work_status',v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.commit_training_date_tick(uuid,uuid,text,integer,date,integer[],text,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,boolean,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commit_training_date_tick(uuid,uuid,text,integer,date,integer[],text,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,boolean,timestamptz) TO service_role;

NOTIFY pgrst,'reload schema';

-- Fejl hellere end at laekke resten af saesonens fald.
DO $$
DECLARE r text;t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH t IN ARRAY ARRAY['public.rider_aging_plan','public.rider_aging_falls'] LOOP
      IF has_table_privilege(r,t,'SELECT') OR has_table_privilege(r,t,'INSERT') OR has_table_privilege(r,t,'UPDATE') OR has_table_privilege(r,t,'DELETE') THEN
        RAISE EXCEPTION '#8531: role % has privileges on % - must be server-only',r,t;
      END IF;
    END LOOP;
    IF has_function_privilege(r,'public.apply_due_rider_aging(date,timestamptz,integer,integer)','EXECUTE')
      OR has_function_privilege(r,'public.apply_rider_development_gradual(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb)','EXECUTE') THEN
      RAISE EXCEPTION '#8531: role % can execute the aging functions - must be service_role only',r;
    END IF;
  END LOOP;
END $$;

COMMIT;
