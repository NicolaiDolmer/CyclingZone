-- #6470 / Sentry CYCLINGZONE-A6 ("Training date requires reconciliation"), ejer 7/12: varig rettelse.
--
-- Rodaarsag (prod 7/12): datoen 2026-12-07 blev registreret 11:02 UTC og frøs rytternes
-- form/træthed fra FØR 2026-12-06 var afregnet. 6/12 blev afregnet sent (13:30, efter #9256) og
-- skrev ny tilstand. Ved 7/12's afregning var nu <> frosset, og tre ryttere gik i karantæne
-- (unsafe_current_state), selvom den eneste forskel var 6/12's egen kvittering.
--
-- Denne migration:
-- 1) commit_training_date_tick: kroppen er 2026-11-21-7947-effort-executed-level.sql (= prod,
--    md5 af kroppen uden mellemrum 4ee66d9b..., læst 8/12) med KUN én tilføjelse: når en dato
--    afregner en rytter, får en SENERE dato, der blev frosset før denne afregning, rytterens nye
--    tilstand som udgangspunkt i samme transaktion (regel 1). Strengt: den senere dato skal have
--    præcis denne datos frosne udgangstilstand for rytteren, og rytteren må ingen kvittering eller
--    afregning have dér.
--    Desuden afviser commit en kvittering, der er regnet fra et udgangspunkt, som er flyttet
--    siden motoren læste det (samme regel 1): gen-forsøg med det nye.
-- 2) heal_explained_training_quarantine: genprøver en karantæne (unsafe_current_state), når den
--    ENESTE forskel mellem frosset og nu er en kvittering fra rytterens seneste tidligere dato
--    (regel 2). Rytteren får nu-tilstanden som udgangspunkt, karantænen ophæves, og datoen står
--    som 'partial', så den almindelige afregning træner ham. Én gang pr. rytter og dato; hver
--    ophævelse gemmes i training_quarantine_heals (arkiv, intet slettes).
--
-- Additiv og idempotent (CREATE TABLE IF NOT EXISTS, CREATE OR REPLACE med samme signatur og
-- rettigheder). Køres post-merge af auto-migrate (#2642); kan køres igen. Ingen kontakt: regel 1
-- og 2 virker kun, hvor prod i dag kaster en karantæne, der beviseligt er falsk.
-- data-api-access: {"table":"public.training_quarantine_heals","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT"]},"reason":"Training settlement archives each quarantine it lifts; server-side only"}

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

BEGIN;
CREATE TABLE IF NOT EXISTS public.training_quarantine_heals (
  rider_id uuid NOT NULL,
  season_id uuid NOT NULL,
  tick_date date NOT NULL,
  team_id uuid NOT NULL,
  evidence jsonb NOT NULL,
  prior_tick_date date NOT NULL,
  healed_at timestamptz NOT NULL,
  PRIMARY KEY (rider_id, season_id, tick_date)
);
ALTER TABLE public.training_quarantine_heals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.training_quarantine_heals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.training_quarantine_heals TO service_role;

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

-- #6470 regel 2. Hvem kan heles på én dato: en rytter i karantæne, hvis frosne tilstand kun
-- er forældet af én grund, nemlig at hans seneste tidligere dato blev afregnet bagefter.
-- Læser kun; heal_explained_training_quarantine kalder den før og efter låsene.
CREATE OR REPLACE FUNCTION public.training_quarantine_heal_candidates(p_team_id uuid,p_season_id uuid,p_tick_date date)
RETURNS TABLE(rider_id uuid,prior_tick_date date) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
  SELECT q.rider_id,prior.tick_date
  FROM public.training_date_work w
  CROSS JOIN LATERAL unnest(w.quarantined_rider_ids) q(rider_id)
  JOIN public.riders r ON r.id=q.rider_id AND r.team_id IS NOT NULL AND r.is_retired IS NOT TRUE
  JOIN public.rider_condition c ON c.rider_id=q.rider_id
  CROSS JOIN LATERAL(
    SELECT s.tick_date,s.status,s.opening_condition,s.applied_condition FROM public.training_condition_settlements s
    WHERE s.rider_id=q.rider_id AND s.season_id=w.season_id AND s.tick_date<w.tick_date ORDER BY s.tick_date DESC LIMIT 1
  ) prior
  WHERE w.team_id=p_team_id AND w.season_id=p_season_id AND w.tick_date=p_tick_date
    AND w.status IN('needs_reconciliation','partial')
    -- quarantined only for the state check, before any receipt on the date
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(w.quarantine_evidence) e WHERE e->>'rider_id'=q.rider_id::text)
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(w.quarantine_evidence) e WHERE e->>'rider_id'=q.rider_id::text
      AND (e->>'reason' IS DISTINCT FROM 'unsafe_current_state' OR jsonb_array_length(COALESCE(e->'applied_receipt_days','[]'::jsonb))>0))
    -- once per rider and date
    AND NOT EXISTS(SELECT 1 FROM public.training_quarantine_heals h WHERE h.rider_id=q.rider_id AND h.season_id=w.season_id AND h.tick_date=w.tick_date)
    -- the frozen state is exactly the opening of his latest earlier date, which settled cleanly
    AND prior.status='complete'
    AND prior.opening_condition=w.opening_conditions->(q.rider_id::text)
    -- and his state now is exactly what that settlement wrote
    AND c.form IS NOT DISTINCT FROM (prior.applied_condition->>'form')::integer
    AND c.fatigue IS NOT DISTINCT FROM (prior.applied_condition->>'fatigue')::integer
    AND public.training_condition_injury_state(to_jsonb(c)) IS NOT DISTINCT FROM public.training_condition_injury_state(prior.applied_condition)
    -- nothing on this date or later has used or hurt him since (same crash rule as the commit)
    AND NOT EXISTS(SELECT 1 FROM public.training_rider_ticks t WHERE t.rider_id=q.rider_id AND t.tick_date>=w.tick_date)
    AND NOT EXISTS(SELECT 1 FROM public.training_condition_settlements s WHERE s.rider_id=q.rider_id AND s.tick_date>=w.tick_date)
    AND NOT EXISTS(SELECT 1 FROM public.race_incidents i JOIN public.race_stage_schedule s ON s.race_id=i.race_id AND s.stage_number=i.stage_number
      WHERE i.rider_id=q.rider_id AND i.kind='crash' AND (i.outcome='abandon' OR i.injury_days>0)
        AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date>=w.tick_date)
    -- #6439: no other team holds him on the date
    AND NOT EXISTS(SELECT 1 FROM public.training_date_work o WHERE o.season_id=w.season_id AND o.tick_date=w.tick_date
      AND o.team_id<>w.team_id AND q.rider_id=ANY(o.expected_rider_ids) AND NOT q.rider_id=ANY(o.quarantined_rider_ids))
  ORDER BY q.rider_id;
$$;
REVOKE ALL ON FUNCTION public.training_quarantine_heal_candidates(uuid,uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.training_quarantine_heal_candidates(uuid,uuid,date) TO service_role;

-- #6470 regel 2. Kaldes af træningsafregningen før hver runde med et vindue (p_since). Hvert kald
-- heler HØJST ÉN dato (ét hold), så kun det holds lås holdes, og kun kandidaternes rækker låses;
-- 'more' siger, om afregningen skal kalde igen. Samme låse-rækkefølge som commit/quarantine:
-- cutover (delt), holdet, datoens række, rytterne, deres tilstand. Kandidaterne findes først uden
-- låse og genberegnes under låsene.
CREATE OR REPLACE FUNCTION public.heal_explained_training_quarantine(p_since date, p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  v_key record;w public.training_date_work%ROWTYPE;v_candidates uuid[];v_heal uuid[];v_prior jsonb;v_missing jsonb;
  v_active integer;v_receipts integer;v_status text;
BEGIN
  IF p_since IS NULL THEN RAISE EXCEPTION 'Heal window required'; END IF;
  FOR v_key IN SELECT team_id,season_id,tick_date FROM public.training_date_work
    WHERE tick_date>=p_since AND status IN('needs_reconciliation','partial')
      AND quarantine_evidence @> '[{"reason":"unsafe_current_state"}]'::jsonb
    ORDER BY tick_date,team_id LOOP
    SELECT COALESCE(array_agg(c.rider_id ORDER BY c.rider_id),'{}'::uuid[]) INTO v_candidates
      FROM public.training_quarantine_heal_candidates(v_key.team_id,v_key.season_id,v_key.tick_date) c;
    IF cardinality(v_candidates)=0 THEN CONTINUE; END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('training-date-cutover:'||v_key.tick_date::text,0));
    PERFORM pg_advisory_xact_lock(hashtextextended('training-date:'||v_key.team_id::text,0));
    SELECT * INTO w FROM public.training_date_work
      WHERE team_id=v_key.team_id AND season_id=v_key.season_id AND tick_date=v_key.tick_date FOR UPDATE;
    PERFORM id FROM public.riders WHERE id=ANY(v_candidates) ORDER BY id FOR UPDATE;
    PERFORM rider_id FROM public.rider_condition WHERE rider_id=ANY(v_candidates) ORDER BY rider_id FOR UPDATE;
    SELECT COALESCE(array_agg(c.rider_id ORDER BY c.rider_id),'{}'::uuid[]),COALESCE(jsonb_object_agg(c.rider_id::text,c.prior_tick_date),'{}'::jsonb)
      INTO v_heal,v_prior
      FROM public.training_quarantine_heal_candidates(v_key.team_id,v_key.season_id,v_key.tick_date) c WHERE c.rider_id=ANY(v_candidates);
    -- Something settled or moved them while this call waited: nothing to heal on this date now,
    -- and the rest waits for the next sweep (no repeat calls over the same candidates).
    IF cardinality(v_heal)=0 THEN RETURN jsonb_build_object('healed','[]'::jsonb,'more',false); END IF;
    INSERT INTO public.training_quarantine_heals(rider_id,season_id,tick_date,team_id,evidence,prior_tick_date,healed_at)
      SELECT id,w.season_id,w.tick_date,w.team_id,
        (SELECT jsonb_agg(e) FROM jsonb_array_elements(w.quarantine_evidence) e WHERE e->>'rider_id'=id::text),
        (v_prior->>id::text)::date,p_now
      FROM unnest(v_heal) id;
    w.opening_conditions:=w.opening_conditions||(SELECT jsonb_object_agg(c.rider_id::text,to_jsonb(c)) FROM public.rider_condition c WHERE c.rider_id=ANY(v_heal));
    w.quarantine_evidence:=COALESCE((SELECT jsonb_agg(e) FROM jsonb_array_elements(w.quarantine_evidence) e WHERE NOT (e->>'rider_id')::uuid=ANY(v_heal)),'[]'::jsonb);
    w.quarantined_rider_ids:=ARRAY(SELECT id FROM unnest(w.quarantined_rider_ids) id WHERE NOT id=ANY(v_heal) ORDER BY id);
    -- Missing evidence as quarantine_training_date_riders builds it; status as commit_training_date_tick.
    SELECT COALESCE(jsonb_agg(e-'opening_condition'-'current_condition'),'[]') INTO v_missing FROM jsonb_array_elements(w.quarantine_evidence) e;
    SELECT v_missing||COALESCE(jsonb_agg(e||jsonb_build_object('rider_id',s.rider_id)),'[]') INTO v_missing
      FROM public.training_condition_settlements s CROSS JOIN LATERAL jsonb_array_elements(s.missing_evidence) e
      WHERE s.season_id=w.season_id AND s.tick_date=w.tick_date AND s.rider_id=ANY(w.expected_rider_ids);
    v_active:=cardinality(w.expected_rider_ids)-cardinality(w.quarantined_rider_ids);
    SELECT count(*) INTO v_receipts FROM public.training_rider_ticks
      WHERE season_id=w.season_id AND tick_date=w.tick_date AND rider_id=ANY(w.expected_rider_ids) AND NOT rider_id=ANY(w.quarantined_rider_ids);
    v_status:=CASE WHEN v_receipts=v_active*5 THEN CASE WHEN jsonb_array_length(v_missing)>0 THEN 'needs_reconciliation' ELSE 'complete' END ELSE 'partial' END;
    UPDATE public.training_date_work SET opening_conditions=w.opening_conditions,quarantine_evidence=w.quarantine_evidence,
      quarantined_rider_ids=w.quarantined_rider_ids,missing_evidence=v_missing,status=v_status,updated_at=p_now
      WHERE team_id=w.team_id AND season_id=w.season_id AND tick_date=w.tick_date;
    -- The alarm queue follows: nothing left to report closes the date's undelivered alarm (the
    -- sweep logs every heal, and training_quarantine_heals keeps the evidence).
    UPDATE public.training_condition_timeout_outbox SET
      payload=jsonb_build_object('team_id',w.team_id,'season_id',w.season_id,'tick_date',w.tick_date,'missing_evidence',v_missing,
        'rider_ids',(SELECT jsonb_agg(DISTINCT e->>'rider_id') FROM jsonb_array_elements(v_missing) e)),
      updated_at=p_now,
      delivered_at=CASE WHEN jsonb_array_length(v_missing)=0 THEN COALESCE(delivered_at,p_now) ELSE delivered_at END
      WHERE team_id=w.team_id AND season_id=w.season_id AND tick_date=w.tick_date;
    RETURN jsonb_build_object('more',true,'healed',jsonb_build_array(jsonb_build_object('team_id',w.team_id,'season_id',w.season_id,
      'tick_date',w.tick_date,'rider_ids',to_jsonb(v_heal),'work_status',v_status)));
  END LOOP;
  RETURN jsonb_build_object('healed','[]'::jsonb,'more',false);
END;
$$;
REVOKE ALL ON FUNCTION public.heal_explained_training_quarantine(date,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.heal_explained_training_quarantine(date,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
