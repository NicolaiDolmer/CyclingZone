-- =============================================================================
-- 2026-12-07 · #9231 (Sentry CYCLINGZONE-A8) · Et aflyst løb er aldrig træningsbevis
-- =============================================================================
-- Låst regel fra #9215: et aflyst løb (races.cancelled_at IS NOT NULL) er aldrig
-- træningsbevis, og datoen venter ikke på det. JS-sweepen (trainingDateReadiness.js)
-- springer allerede aflyste løb over. Det gjorde training_frozen_slot_state ikke:
-- havde en rytter et "Træn nu"-frosset slot på et løb, der bagefter blev aflyst
-- ('no_field' eller 'missed_date'), svarede funktionen 'pending'. commit_training_date_tick
-- kastede så "Frozen training slot requires current race evidence", og datoen kunne
-- aldrig afregnes for rytteren.
--
-- Rettelse (vej A, dirigent 7/12): funktionen springer slots over på løb med
-- cancelled_at. Intet andet ændres: samme signatur, samme SECURITY INVOKER, samme
-- grants, samme svar for alle ikke-aflyste slots. Ingen data røres; sweepen tager de
-- berørte datoer af sig selv på næste kørsel.
--
-- Afhænger af 2026-12-05-9205-race-cancelled-no-field.sql (races.cancelled_at).
-- Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- =============================================================================

SET lock_timeout = '3s';
BEGIN;

CREATE OR REPLACE FUNCTION public.training_frozen_slot_state(p_rider_id uuid,p_season_id uuid,p_tick_date date,p_game_day integer)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE v_slot record; v_run jsonb; v_ids jsonb; v_state text:='free'; v_has_load boolean;
BEGIN
  FOR v_slot IN SELECT s.race_id,s.stage_number,r.stages_completed,r.finalize_state,r.race_type
    FROM public.training_train_now_locks l CROSS JOIN LATERAL jsonb_array_elements(l.instant_entry_snapshot->'slots') slot
    JOIN public.race_stage_schedule s ON s.race_id=(slot->>'raceId')::uuid AND s.stage_number=(slot->>'stageNumber')::integer
      AND s.game_day=p_game_day AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date=p_tick_date
    -- #9231/A8: et aflyst løb er aldrig træningsbevis (#9215), så dets slot venter ikke.
    JOIN public.races r ON r.id=s.race_id AND r.season_id=p_season_id AND r.cancelled_at IS NULL
    WHERE l.rider_id=p_rider_id AND l.tick_date=p_tick_date AND l.season_id=p_season_id
  LOOP
    SELECT entrant_snapshot INTO v_run FROM public.race_simulation_runs WHERE race_id=v_slot.race_id AND stage_number=v_slot.stage_number;
    IF jsonb_typeof(v_run)='array' THEN
      SELECT CASE WHEN count(*) FILTER(WHERE id IS NULL OR id='')=0 THEN COALESCE(jsonb_agg(id),'[]'::jsonb) END INTO v_ids
        FROM (SELECT CASE jsonb_typeof(x) WHEN 'string' THEN x#>>'{}' WHEN 'object' THEN CASE WHEN jsonb_typeof(x->'rider_id')='string' THEN x->>'rider_id' END END id
          FROM jsonb_array_elements(v_run) x) ids;
      IF v_ids IS NOT NULL AND NOT(v_ids @> jsonb_build_array(p_rider_id)) THEN CONTINUE; END IF;
    END IF;
    v_has_load:=EXISTS(SELECT 1 FROM public.training_race_loads l WHERE l.race_id=v_slot.race_id AND l.stage_number=v_slot.stage_number AND l.rider_id=p_rider_id);
    IF v_has_load AND ((v_slot.stages_completed>=v_slot.stage_number AND v_slot.finalize_state IS NULL)
        OR EXISTS(SELECT 1 FROM public.race_results z WHERE z.race_id=v_slot.race_id AND z.stage_number=v_slot.stage_number AND z.rider_id=p_rider_id AND(z.result_type='stage' OR(v_slot.race_type='single' AND z.result_type='gc')))
        OR EXISTS(SELECT 1 FROM public.race_incidents i WHERE i.race_id=v_slot.race_id AND i.stage_number=v_slot.stage_number AND i.rider_id=p_rider_id AND i.outcome='abandon')) THEN
      v_state:='race';
    ELSE RETURN CASE WHEN v_has_load THEN 'pending_race' ELSE 'pending' END; END IF;
  END LOOP;
  RETURN v_state;
END;
$$;
REVOKE ALL ON FUNCTION public.training_frozen_slot_state(uuid,uuid,date,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.training_frozen_slot_state(uuid,uuid,date,integer) TO service_role;

COMMIT;
