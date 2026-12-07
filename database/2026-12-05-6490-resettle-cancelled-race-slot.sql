-- #6490 / #9205 · Genafregning af et træningspas, der stod som "ukendt", fordi løbet aldrig startede.
--
-- Ejer-valg A (5/12): "Ja, giv det tilbage". Spildag 27 (4/12) stod som `unknown_pending` for
-- 100 juniorer: træningen ventede på bevis fra fem løb uden felt, og fristen lukkede datoen som
-- `needs_reconciliation` (terminal). Efter #9205 er løbene aflyst (`races.cancelled_at`), så
-- slottet beviseligt var et frit pas. Denne writer giver passet tilbage som almindelig træning.
--
-- Additiv og idempotent (CREATE OR REPLACE). Køres post-merge af auto-migrate; skriver intet selv.
-- Kaldes kun af backend/scripts/dev/applyResettlement6490.mjs efter ejerens produktions-go.
--
-- Samme vej som kompensationen (#6061/#8606), smallere:
--   * beregningen er motorens egen (calculate6061Compensation.mjs, nuværende planer + motor), og
--     planen er bundet af de samme kilde-hashes (training_compensation_6061_source_hashes);
--   * ét kvitterings-ledger: training_compensation_receipts (én kvittering pr. rytter/løbsdag);
--   * form, træthed og skader røres ALDRIG (som #5912/#6061): datoens tilstand er afregnet og har
--     siden båret senere datoer og løb.
-- Forskellen fra apply_training_compensation_6061: slottet HAR et tick (`unknown_pending`).
-- Writeren accepterer kun præcis det slot, og kun når hvert manglende bevis på rytterens
-- afregning peger på et aflyst løb, der aldrig startede. Så flippes afregningen til `complete`,
-- tick-rapporten får en sporbar markør, og holdets dato genberegnes som i commit-RPC'en.

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

BEGIN;
CREATE OR REPLACE FUNCTION public.apply_training_resettlement_6490(p_plan_text text, p_approved_hash text, p_now timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE plan jsonb;item jsonb;day jsonb;current_rider public.riders%ROWTYPE;
 actual jsonb;before_condition jsonb;assignments text;field text;expected integer;lock_table text;changed text;
 scope_riders uuid[];scope_teams uuid[];scope_seasons uuid[];
 required_tables text[]:=ARRAY['app_config','development_curve_b_transition_members','private_config','race_entry_days','race_results','race_simulation_runs','race_stage_profiles','race_stage_schedule','races','rider_ownership_events','riders','seasons','staff_derived_abilities','team_facilities','team_staff','team_training_rules','teams','training_condition_settlements','training_date_work','training_group_members','training_groups','training_plans','training_race_loads','training_rider_ticks','training_week_plans','users'];
 existing_count integer;affected integer;written integer:=0;settled integer:=0;
 v_settlement public.training_condition_settlements%ROWTYPE;v_tick public.training_rider_ticks%ROWTYPE;
 v_work record;v_missing jsonb;v_count integer;v_status text;works_completed integer:=0;
BEGIN
 SET LOCAL lock_timeout='5s';
 IF p_plan_text IS NULL OR octet_length(p_plan_text)>2097152 THEN RAISE EXCEPTION 'Slim resettlement payload required'; END IF;
 IF encode(sha256(convert_to(p_plan_text,'UTF8')),'hex') IS DISTINCT FROM p_approved_hash THEN
  RAISE EXCEPTION 'Approved file hash mismatch';
 END IF;
 plan:=p_plan_text::jsonb;
 IF plan->>'policy' IS DISTINCT FROM 'current_plans_current_engine' OR (plan->>'issue')::integer IS DISTINCT FROM 6490
   OR jsonb_typeof(plan->'plans') IS DISTINCT FROM 'array' OR p_now IS NULL THEN
  RAISE EXCEPTION 'Verified resettlement plan required';
 END IF;
 IF plan ? 'source_checks' THEN RAISE EXCEPTION 'Slim resettlement payload required'; END IF;
 IF (plan->>'through')::date IS NULL OR (plan->>'through')::date >= (p_now AT TIME ZONE 'Europe/Copenhagen')::date THEN RAISE EXCEPTION 'Closed resettlement cutoff required'; END IF;
 IF (SELECT count(DISTINCT p->>'rider_id') FROM jsonb_array_elements(plan->'plans')p)<>jsonb_array_length(plan->'plans') THEN RAISE EXCEPTION 'One resettlement plan per rider required'; END IF;
 IF extract(hour FROM (p_now AT TIME ZONE 'Europe/Copenhagen'))>=17 AND EXISTS(SELECT 1 FROM public.training_date_work WHERE tick_date=(p_now AT TIME ZONE 'Europe/Copenhagen')::date AND status IN('pending','partial')) THEN RAISE EXCEPTION 'Wait for current date close before resettlement'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.app_config WHERE key='training_condition_per_date' AND value IN('"on"'::jsonb,'"beta"'::jsonb,'true'::jsonb))
  OR NOT EXISTS(SELECT 1 FROM public.app_config WHERE key='training_tick_per_race_day' AND value IN('"on"'::jsonb,'"beta"'::jsonb,'true'::jsonb)) THEN
  RAISE EXCEPTION 'Normalized training ownership required';
 END IF;
 SELECT count(*) INTO expected FROM jsonb_array_elements(plan->'plans') p CROSS JOIN LATERAL jsonb_array_elements(p->'days') d;
 IF expected IS DISTINCT FROM (plan->'summary'->>'rider_days')::integer OR expected=0 THEN RAISE EXCEPTION 'Exact rider-day count required'; END IF;
 IF (SELECT count(DISTINCT (p->>'rider_id')||':'||(p->>'season_id')||':'||(d->>'gameDay')) FROM jsonb_array_elements(plan->'plans')p CROSS JOIN LATERAL jsonb_array_elements(p->'days')d)<>expected THEN RAISE EXCEPTION 'Duplicate resettlement slot'; END IF;
 -- The same serialization boundary as the compensation writer: never two writers on one ledger.
 PERFORM pg_advisory_xact_lock(hashtextextended('training-compensation:6061',0));
 SELECT count(*) INTO existing_count FROM public.training_compensation_receipts c
 JOIN jsonb_array_elements(plan->'plans')p ON c.rider_id=(p->>'rider_id')::uuid AND c.season_id=(p->>'season_id')::uuid
 JOIN LATERAL jsonb_array_elements(p->'days')d ON c.game_day=(d->>'gameDay')::integer;
 IF existing_count=expected AND NOT EXISTS(SELECT 1 FROM public.training_compensation_receipts c
  JOIN jsonb_array_elements(plan->'plans')p ON c.rider_id=(p->>'rider_id')::uuid AND c.season_id=(p->>'season_id')::uuid
  JOIN LATERAL jsonb_array_elements(p->'days')d ON c.game_day=(d->>'gameDay')::integer WHERE c.plan_hash<>p_approved_hash) THEN
  RETURN jsonb_build_object('already_applied',true,'rider_days',expected);
 END IF;
 IF existing_count>0 THEN RAISE EXCEPTION 'Partial or conflicting prior resettlement'; END IF;
 IF jsonb_typeof(plan->'source_hashes') IS DISTINCT FROM 'object'
   OR (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(plan->'source_hashes')k) IS DISTINCT FROM (SELECT array_agg(t ORDER BY t COLLATE "C") FROM unnest(required_tables)t) THEN
  RAISE EXCEPTION 'Complete source hashes required';
 END IF;
 IF jsonb_typeof(plan->'source_scope'->'rider_ids') IS DISTINCT FROM 'array' OR jsonb_typeof(plan->'source_scope'->'team_ids') IS DISTINCT FROM 'array'
   OR jsonb_typeof(plan->'source_scope'->'season_ids') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Complete source scope required';
 END IF;
 scope_riders:=ARRAY(SELECT jsonb_array_elements_text(plan->'source_scope'->'rider_ids')::uuid);
 scope_teams:=ARRAY(SELECT jsonb_array_elements_text(plan->'source_scope'->'team_ids')::uuid);
 scope_seasons:=ARRAY(SELECT jsonb_array_elements_text(plan->'source_scope'->'season_ids')::uuid);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(plan->'plans')p WHERE NOT((p->>'rider_id')::uuid=ANY(scope_riders)) OR NOT((p->>'team_id')::uuid=ANY(scope_teams)) OR NOT((p->>'season_id')::uuid=ANY(scope_seasons))) THEN
  RAISE EXCEPTION 'Resettlement plan outside source scope';
 END IF;
 FOREACH lock_table IN ARRAY required_tables LOOP
  EXECUTE format('LOCK TABLE public.%I IN SHARE MODE',lock_table);
 END LOOP;
 actual:=public.training_compensation_6061_source_hashes(scope_riders,scope_teams,scope_seasons,(plan->>'through')::date);
 IF actual IS DISTINCT FROM plan->'source_hashes' THEN
  SELECT string_agg(t,',' ORDER BY t) INTO changed FROM unnest(required_tables)t WHERE actual->>t IS DISTINCT FROM plan->'source_hashes'->>t;
  RAISE EXCEPTION 'Resettlement source changed (%); repeat dry-run',COALESCE(changed,'unknown');
 END IF;
 FOR item IN SELECT p FROM jsonb_array_elements(plan->'plans')p ORDER BY p->>'team_id',p->>'rider_id' LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('training-date:'||(item->>'team_id'),0));
 END LOOP;
 -- Same rider-date lock as commit_training_date_tick and the start-list trigger (#9231), in
 -- (rider, date) order: a late start-list row or a racing tick never crosses the flip from
 -- needs_reconciliation to complete. The trigger only try-locks, so this never deadlocks with it.
 FOR item IN SELECT jsonb_build_object('rider_id',x.r,'tick_date',x.t) FROM (SELECT DISTINCT p->>'rider_id' r,(d->>'tickDate')::date t
   FROM jsonb_array_elements(plan->'plans')p CROSS JOIN LATERAL jsonb_array_elements(p->'days')d) x
   ORDER BY x.r,x.t LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('training-condition:'||(item->>'rider_id')||':'||((item->>'tick_date')::date)::text,0));
 END LOOP;
 PERFORM id FROM public.riders WHERE id IN(SELECT (p->>'rider_id')::uuid FROM jsonb_array_elements(plan->'plans')p) ORDER BY id FOR UPDATE;
 PERFORM rider_id FROM public.rider_derived_abilities WHERE rider_id IN(SELECT (p->>'rider_id')::uuid FROM jsonb_array_elements(plan->'plans')p) ORDER BY rider_id FOR UPDATE;
 PERFORM rider_id FROM public.rider_condition WHERE rider_id IN(SELECT (p->>'rider_id')::uuid FROM jsonb_array_elements(plan->'plans')p) ORDER BY rider_id FOR UPDATE;
 -- Validate the entire batch before changing anything.
 FOR item IN SELECT p FROM jsonb_array_elements(plan->'plans')p LOOP
  SELECT * INTO STRICT current_rider FROM public.riders WHERE id=(item->>'rider_id')::uuid;
  IF current_rider.team_id IS DISTINCT FROM (item->>'team_id')::uuid OR current_rider.is_retired IS TRUE THEN RAISE EXCEPTION 'Rider ownership changed'; END IF;
  SELECT to_jsonb(a) INTO STRICT actual FROM public.rider_derived_abilities a WHERE rider_id=current_rider.id;
  IF actual IS DISTINCT FROM item->'expected_abilities' THEN RAISE EXCEPTION 'Current abilities changed; repeat dry-run'; END IF;
  SELECT to_jsonb(c) INTO before_condition FROM public.rider_condition c WHERE rider_id=current_rider.id;
  IF before_condition IS NULL OR before_condition IS DISTINCT FROM item->'current_condition' THEN RAISE EXCEPTION 'Current condition or injury changed'; END IF;
  FOR day IN SELECT d FROM jsonb_array_elements(item->'days')d LOOP
   IF day->>'kind' IS DISTINCT FROM 'free_slot' THEN RAISE EXCEPTION 'Only a free training slot can be resettled'; END IF;
   IF (day->>'tickDate')::date IS NULL OR (day->>'tickDate')::date>(plan->>'through')::date THEN RAISE EXCEPTION 'Slot outside approved cutoff'; END IF;
   -- The slot must be exactly the unknown tick the deadline wrote, on the team that owns it now.
   SELECT * INTO v_tick FROM public.training_rider_ticks t WHERE t.rider_id=current_rider.id AND t.season_id=(item->>'season_id')::uuid AND t.game_day=(day->>'gameDay')::integer;
   IF NOT FOUND OR v_tick.tick_date<>(day->>'tickDate')::date OR v_tick.team_id<>(item->>'team_id')::uuid
     OR v_tick.report->>'intensity' IS DISTINCT FROM 'unknown_pending' OR v_tick.report ? 'resettle_6490' THEN
    RAISE EXCEPTION 'Slot is not an unknown deadline tick';
   END IF;
   SELECT * INTO v_settlement FROM public.training_condition_settlements s WHERE s.rider_id=current_rider.id AND s.season_id=(item->>'season_id')::uuid AND s.tick_date=(day->>'tickDate')::date;
   IF NOT FOUND OR v_settlement.status IS DISTINCT FROM 'needs_reconciliation' OR v_settlement.team_id<>(item->>'team_id')::uuid THEN RAISE EXCEPTION 'Date settlement is not awaiting reconciliation'; END IF;
   -- The slot was unknown only because of a race that never started and is now cancelled.
   IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_settlement.missing_evidence)e WHERE (e->>'gameDay')::integer=(day->>'gameDay')::integer) THEN
    RAISE EXCEPTION 'No missing evidence on this slot';
   END IF;
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_settlement.missing_evidence)e LEFT JOIN public.races r ON r.id=(e->>'raceId')::uuid
     WHERE (e->>'gameDay')::integer=(day->>'gameDay')::integer
       AND (r.id IS NULL OR r.cancelled_at IS NULL OR COALESCE(r.stages_completed,0)<>0
         OR EXISTS(SELECT 1 FROM public.race_results rr WHERE rr.race_id=r.id))) THEN
    RAISE EXCEPTION 'Missing evidence is not a cancelled race that never started';
   END IF;
  END LOOP;
  IF jsonb_typeof(item->'patch') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Resettlement patch required'; END IF;
  FOR field IN SELECT jsonb_object_keys(item->'patch') LOOP
   IF field NOT IN('flat','climbing','punch','time_trial','aggression','cobblestone','sprint','acceleration','descending','endurance','durability','tempo','recovery','positioning','tactics','teamwork','leadership','ability_progress') THEN RAISE EXCEPTION 'Unsupported resettlement field'; END IF;
   IF field<>'ability_progress' AND (jsonb_typeof(item->'patch'->field) IS DISTINCT FROM 'number' OR (item->'patch'->>field)::numeric<>trunc((item->'patch'->>field)::numeric) OR (item->'patch'->>field)::numeric NOT BETWEEN 0 AND 99 OR (item->'patch'->>field)::numeric<COALESCE((actual->>field)::numeric,0)) THEN RAISE EXCEPTION 'Resettlement cannot reduce or corrupt visible ability'; END IF;
   IF field='ability_progress' AND jsonb_typeof(item->'patch'->field) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Progress object required'; END IF;
  END LOOP;
 END LOOP;
 FOR item IN SELECT p FROM jsonb_array_elements(plan->'plans')p LOOP
  SELECT string_agg(format('%I=v.%I',f,f),',') INTO assignments FROM jsonb_object_keys(item->'patch')f;
  IF assignments IS NOT NULL THEN
   EXECUTE format('UPDATE public.rider_derived_abilities a SET %s FROM jsonb_populate_record(NULL::public.rider_derived_abilities,$1)v WHERE a.rider_id=$2',assignments)
    USING item->'patch',(item->>'rider_id')::uuid;
   GET DIAGNOSTICS affected=ROW_COUNT;IF affected<>1 THEN RAISE EXCEPTION 'Ability write changed'; END IF;
  END IF;
  FOR day IN SELECT d FROM jsonb_array_elements(item->'days')d LOOP
   SELECT * INTO STRICT v_settlement FROM public.training_condition_settlements s WHERE s.rider_id=(item->>'rider_id')::uuid AND s.season_id=(item->>'season_id')::uuid AND s.tick_date=(day->>'tickDate')::date;
   -- The receipt keeps the original evidence: the trace of why the slot was unknown.
   INSERT INTO public.training_compensation_receipts(rider_id,season_id,game_day,tick_date,team_id,plan_hash,payload,applied_at)
    VALUES((item->>'rider_id')::uuid,(item->>'season_id')::uuid,(day->>'gameDay')::integer,(day->>'tickDate')::date,(item->>'team_id')::uuid,p_approved_hash,
      day||jsonb_build_object('issue',6490,'resolved_evidence',v_settlement.missing_evidence),p_now);
   UPDATE public.training_rider_ticks t SET report=t.report||jsonb_build_object('resettle_6490',jsonb_build_object(
      'status','applied','plan_hash',p_approved_hash,'applied_at',p_now,'kind',day->>'kind','gains',COALESCE(day->'gains','{}'::jsonb),'progress',day->'progress'))
    WHERE t.rider_id=(item->>'rider_id')::uuid AND t.season_id=(item->>'season_id')::uuid AND t.game_day=(day->>'gameDay')::integer;
   GET DIAGNOSTICS affected=ROW_COUNT;IF affected<>1 THEN RAISE EXCEPTION 'Tick write changed'; END IF;
   written:=written+1;
  END LOOP;
  -- Every slot of the date with evidence is now resolved; the date's other passes stay as they were.
  UPDATE public.training_condition_settlements s SET status='complete',missing_evidence='[]'::jsonb
   WHERE s.rider_id=(item->>'rider_id')::uuid AND s.season_id=(item->>'season_id')::uuid AND s.status='needs_reconciliation'
     AND s.tick_date IN(SELECT (d->>'tickDate')::date FROM jsonb_array_elements(item->'days')d)
     AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s.missing_evidence)e
       WHERE NOT (e->>'gameDay')::integer IN(SELECT (d->>'gameDay')::integer FROM jsonb_array_elements(item->'days')d WHERE (d->>'tickDate')::date=s.tick_date));
  GET DIAGNOSTICS affected=ROW_COUNT;
  -- Every credited date must be resolved here, or the plan held a slot the dry-run would have blocked.
  IF affected<>(SELECT count(DISTINCT d->>'tickDate') FROM jsonb_array_elements(item->'days')d) THEN
   RAISE EXCEPTION 'Settlement not fully resolved by the plan'; END IF;
  settled:=settled+affected;
 END LOOP;
 -- Recompute each touched team date exactly as commit_training_date_tick does.
 FOR v_work IN SELECT DISTINCT w.team_id,w.season_id,w.tick_date,w.expected_rider_ids,w.quarantined_rider_ids,w.quarantine_evidence
   FROM public.training_date_work w JOIN public.training_condition_settlements s
     ON s.team_id=w.team_id AND s.season_id=w.season_id AND s.tick_date=w.tick_date
   WHERE w.status='needs_reconciliation'
     AND s.rider_id IN(SELECT (p->>'rider_id')::uuid FROM jsonb_array_elements(plan->'plans')p)
     AND s.tick_date IN(SELECT (d->>'tickDate')::date FROM jsonb_array_elements(plan->'plans')p CROSS JOIN LATERAL jsonb_array_elements(p->'days')d) LOOP
  SELECT count(*) INTO v_count FROM public.training_rider_ticks WHERE season_id=v_work.season_id AND tick_date=v_work.tick_date
    AND rider_id=ANY(v_work.expected_rider_ids) AND NOT rider_id=ANY(v_work.quarantined_rider_ids);
  SELECT COALESCE(jsonb_agg(e||jsonb_build_object('rider_id',s.rider_id) ORDER BY s.rider_id),'[]') INTO v_missing
    FROM public.training_condition_settlements s CROSS JOIN LATERAL jsonb_array_elements(s.missing_evidence)e
    WHERE s.season_id=v_work.season_id AND s.tick_date=v_work.tick_date AND s.rider_id=ANY(v_work.expected_rider_ids);
  SELECT v_missing||COALESCE(jsonb_agg(e-'opening_condition'-'current_condition'),'[]') INTO v_missing FROM jsonb_array_elements(v_work.quarantine_evidence)e;
  v_status:=CASE WHEN v_count=(cardinality(v_work.expected_rider_ids)-cardinality(v_work.quarantined_rider_ids))*5
    THEN CASE WHEN jsonb_array_length(v_missing)>0 THEN 'needs_reconciliation' ELSE 'complete' END ELSE 'partial' END;
  -- A resettlement only ever resolves evidence; it never reopens a date.
  IF v_status='partial' THEN RAISE EXCEPTION 'Date receipts incomplete; administrative review required'; END IF;
  UPDATE public.training_date_work SET status=v_status,missing_evidence=v_missing,updated_at=p_now
   WHERE team_id=v_work.team_id AND season_id=v_work.season_id AND tick_date=v_work.tick_date;
  IF v_status='complete' THEN works_completed:=works_completed+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('already_applied',false,'rider_days',written,'settlements_completed',settled,'dates_completed',works_completed);
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_training_resettlement_6490(text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_training_resettlement_6490(text,text,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;

-- Post-verify (efter auto-migrate):
--   SELECT count(*) FROM pg_proc WHERE proname = 'apply_training_resettlement_6490';  -- forventet 1
--   SELECT has_function_privilege('authenticated','public.apply_training_resettlement_6490(text,text,timestamptz)','EXECUTE'); -- forventet false
