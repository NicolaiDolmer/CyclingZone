-- #9248: training and race admission exclude each other on a single game day.
-- Keep the separate condition-ledger protection for closed dates (#9231).
SET lock_timeout = '3s';

BEGIN;

-- Only newly registered dates adopt ordered slot writes. In-flight dates may
-- already contain provisional receipts after an open race and must finish as begun.
ALTER TABLE public.training_date_work ADD COLUMN IF NOT EXISTS chronological_slots_9248 boolean;
ALTER TABLE public.training_date_work ALTER COLUMN chronological_slots_9248 SET DEFAULT true;

CREATE OR REPLACE FUNCTION public.is_training_slot_receipt(p_report jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT COALESCE(p_report->>'intensity','') NOT IN ('race','unknown_pending')
    AND NOT (COALESCE(p_report->>'intensity','')='rest' AND COALESCE(p_report->>'injured','')='true');
$$;
REVOKE ALL ON FUNCTION public.is_training_slot_receipt(jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.lock_training_race_slot(p_rider uuid, p_season uuid, p_day integer)
RETURNS void
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  -- Separate from the race-to-race guard, which locks the entire binding span.
  -- Training and admission acquire only the slot that can contain both activities.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('race-training-slot:'||p_rider::text||':'||p_season::text||':'||p_day::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race day % is settling', p_day USING ERRCODE='55P03';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.lock_training_race_slot(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.assert_untrained_race_slot(p_rider uuid, p_season uuid, p_day integer)
RETURNS void
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  PERFORM public.lock_training_race_slot(p_rider,p_season,p_day);
  IF EXISTS (
    SELECT 1 FROM public.training_rider_ticks t
    WHERE (t.rider_id,t.season_id,t.game_day)=(p_rider,p_season,p_day)
      AND public.is_training_slot_receipt(t.report)
  ) THEN
    RAISE EXCEPTION 'selection_rider_date_settled: rider % already trained on race day %', p_rider, p_day USING ERRCODE='23514';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.assert_untrained_race_slot(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.stage_snapshot_includes_rider(p_snapshot jsonb,p_rider uuid)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT p_snapshot @> jsonb_build_array(p_rider::text)
    OR p_snapshot @> jsonb_build_array(jsonb_build_object('rider_id',p_rider::text));
$$;
REVOKE ALL ON FUNCTION public.stage_snapshot_includes_rider(jsonb,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.race_entries_start_list_owns_date()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_stage record;
  v_race public.races%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.race_id,NEW.rider_id,NEW.team_id) IS NOT DISTINCT FROM
    (OLD.race_id,OLD.rider_id,OLD.team_id) THEN RETURN NEW; END IF;
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('training-race-schedule:'||NEW.race_id::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race schedule is changing' USING ERRCODE='55P03';
  END IF;
  SELECT * INTO v_race FROM public.races WHERE id=NEW.race_id AND cancelled_at IS NULL;
  IF NOT FOUND THEN RETURN NEW; END IF;
  FOR v_stage IN
    SELECT s.game_day, s.stage_number, (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date AS tick_date
    FROM public.race_stage_schedule s
    WHERE s.race_id=NEW.race_id AND s.game_day IS NOT NULL
      -- On a completed stage with a recorded start field, changing the entry
      -- cannot change who started or turn a recorded DNS into a reservation.
      AND (s.stage_number>COALESCE(v_race.stages_completed,0) OR NOT EXISTS (
        SELECT 1 FROM public.race_simulation_runs run
        WHERE (run.race_id,run.stage_number)=(s.race_id,s.stage_number)
          AND jsonb_typeof(run.entrant_snapshot)='array'
      ))
    ORDER BY s.game_day,s.stage_number
  LOOP
    PERFORM public.assert_untrained_race_slot(NEW.rider_id,v_race.season_id,v_stage.game_day);
    -- The condition commit can finalize the date while writing a different slot.
    -- Reuse its date lock, without waiting while holding the race-slot lock.
    IF v_stage.stage_number<=COALESCE(v_race.stages_completed,0) OR v_stage.tick_date IS NULL THEN CONTINUE; END IF;
    IF v_stage.tick_date<=(clock_timestamp() AT TIME ZONE 'Europe/Copenhagen')::date AND NOT pg_try_advisory_xact_lock(
      hashtextextended('training-condition:'||NEW.rider_id::text||':'||v_stage.tick_date::text,0)
    ) THEN
      RAISE EXCEPTION 'selection_save_busy: training date % is settling', v_stage.tick_date USING ERRCODE='55P03';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.training_condition_settlements c
      WHERE (c.rider_id,c.season_id,c.tick_date)=(NEW.rider_id,v_race.season_id,v_stage.tick_date)
        AND c.status IS DISTINCT FROM 'needs_reconciliation'
    ) THEN
      RAISE EXCEPTION 'selection_rider_date_settled: rider % has finalized condition on %', NEW.rider_id, v_stage.tick_date USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS race_entries_z_start_list_owns_date ON public.race_entries;
CREATE TRIGGER race_entries_z_start_list_owns_date BEFORE INSERT OR UPDATE OF race_id,rider_id,team_id ON public.race_entries
  FOR EACH ROW EXECUTE FUNCTION public.race_entries_start_list_owns_date();
REVOKE ALL ON FUNCTION public.race_entries_start_list_owns_date() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.training_rider_ticks_start_list_owns_date()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT public.is_training_slot_receipt(NEW.report) THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.report IS NOT DISTINCT FROM OLD.report AND
    (NEW.rider_id,NEW.season_id,NEW.game_day) IS NOT DISTINCT FROM (OLD.rider_id,OLD.season_id,OLD.game_day) THEN RETURN NEW; END IF;
  PERFORM public.lock_training_race_slot(NEW.rider_id,NEW.season_id,NEW.game_day);
  IF EXISTS (
    SELECT 1 FROM public.race_day_participation p
    WHERE (p.rider_id,p.season_id,p.game_day)=(NEW.rider_id,NEW.season_id,NEW.game_day)
  ) OR EXISTS (
    SELECT 1 FROM public.training_race_loads l
    WHERE (l.rider_id,l.season_id,l.game_day)=(NEW.rider_id,NEW.season_id,NEW.game_day)
  ) OR EXISTS (
    SELECT 1 FROM public.races r
    JOIN public.race_stage_schedule s ON s.race_id=r.id AND s.game_day=NEW.game_day
    LEFT JOIN public.race_simulation_runs run USING (race_id,stage_number)
    WHERE r.season_id=NEW.season_id
      AND (
        public.stage_snapshot_includes_rider(run.entrant_snapshot,NEW.rider_id)
        OR (
          r.cancelled_at IS NULL AND jsonb_typeof(run.entrant_snapshot) IS DISTINCT FROM 'array'
          AND EXISTS (
            SELECT 1 FROM public.race_entries e JOIN public.riders rd ON rd.id=e.rider_id AND rd.team_id=e.team_id
            WHERE e.race_id=r.id AND e.rider_id=NEW.rider_id AND rd.is_retired IS FALSE
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.race_incidents i
            WHERE i.race_id=r.id AND i.stage_number<s.stage_number AND i.rider_id=NEW.rider_id AND i.outcome='abandon'
          )
          AND COALESCE((
            SELECT public.stage_snapshot_includes_rider(previous.entrant_snapshot,NEW.rider_id)
            FROM public.race_simulation_runs previous
            WHERE previous.race_id=r.id AND previous.stage_number<s.stage_number
              AND jsonb_typeof(previous.entrant_snapshot)='array'
            ORDER BY previous.stage_number DESC LIMIT 1
          ),true)
        )
      )
  ) THEN
    RAISE EXCEPTION 'training_race_slot_reserved: rider %, season %, race day %', NEW.rider_id, NEW.season_id, NEW.game_day USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS training_rider_ticks_start_list_owns_date ON public.training_rider_ticks;
CREATE TRIGGER training_rider_ticks_start_list_owns_date
  BEFORE INSERT OR UPDATE OF rider_id,season_id,game_day,report ON public.training_rider_ticks
  FOR EACH ROW EXECUTE FUNCTION public.training_rider_ticks_start_list_owns_date();
REVOKE ALL ON FUNCTION public.training_rider_ticks_start_list_owns_date() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.race_stage_schedule_owns_training_slot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_rider uuid;
  v_season uuid;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.race_id,NEW.stage_number,NEW.game_day) IS NOT DISTINCT FROM
    (OLD.race_id,OLD.stage_number,OLD.game_day) THEN RETURN NEW; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('training-race-schedule:'||NEW.race_id::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race selection or schedule is changing' USING ERRCODE='55P03';
  END IF;
  IF TG_OP='UPDATE' AND EXISTS (
    SELECT 1 FROM public.race_day_participation p WHERE (p.race_id,p.stage_number)=(OLD.race_id,OLD.stage_number)
  ) THEN
    RAISE EXCEPTION 'cannot_move_recorded_stage_slot' USING ERRCODE='23514';
  END IF;
  IF NEW.game_day IS NULL THEN RETURN NEW; END IF;
  SELECT r.season_id INTO v_season FROM public.races r WHERE r.id=NEW.race_id AND r.cancelled_at IS NULL;
  IF NOT FOUND THEN RETURN NEW; END IF;
  FOR v_rider IN
    SELECT e.rider_id FROM public.race_entries e WHERE e.race_id=NEW.race_id ORDER BY e.rider_id
  LOOP
    PERFORM public.assert_untrained_race_slot(v_rider,v_season,NEW.game_day);
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.race_stage_schedule_owns_training_slot() FROM PUBLIC,anon,authenticated;

DROP TRIGGER IF EXISTS race_stage_schedule_owns_training_slot ON public.race_stage_schedule;
CREATE TRIGGER race_stage_schedule_owns_training_slot BEFORE INSERT OR UPDATE OF race_id,stage_number,game_day ON public.race_stage_schedule
  FOR EACH ROW EXECUTE FUNCTION public.race_stage_schedule_owns_training_slot();

CREATE OR REPLACE FUNCTION public.race_evidence_owns_training_slot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  -- Existing evidence is replayable even if a legacy training receipt conflicts.
  IF TG_OP='UPDATE' AND (NEW.race_id,NEW.stage_number,NEW.rider_id,NEW.season_id,NEW.game_day) IS NOT DISTINCT FROM
    (OLD.race_id,OLD.stage_number,OLD.rider_id,OLD.season_id,OLD.game_day) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' AND EXISTS (
    SELECT 1 FROM public.race_day_participation p
    WHERE (p.rider_id,p.season_id,p.game_day,p.race_id,p.stage_number)=
      (NEW.rider_id,NEW.season_id,NEW.game_day,NEW.race_id,NEW.stage_number)
  ) AND TG_TABLE_NAME='race_day_participation' THEN RETURN NEW; END IF;
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('training-race-schedule:'||NEW.race_id::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race schedule is changing' USING ERRCODE='55P03';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
    WHERE (s.race_id,s.stage_number,r.season_id,s.game_day)=(NEW.race_id,NEW.stage_number,NEW.season_id,NEW.game_day)
  ) THEN
    RAISE EXCEPTION 'selection_save_busy: canonical race slot changed' USING ERRCODE='55P03';
  END IF;
  PERFORM public.assert_untrained_race_slot(NEW.rider_id,NEW.season_id,NEW.game_day);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.race_evidence_owns_training_slot() FROM PUBLIC,anon,authenticated;

DROP TRIGGER IF EXISTS race_participation_owns_training_slot ON public.race_day_participation;
CREATE TRIGGER race_participation_owns_training_slot
  BEFORE INSERT OR UPDATE OF race_id,stage_number,rider_id,season_id,game_day ON public.race_day_participation
  FOR EACH ROW EXECUTE FUNCTION public.race_evidence_owns_training_slot();

DROP TRIGGER IF EXISTS training_race_loads_owns_training_slot ON public.training_race_loads;
CREATE TRIGGER training_race_loads_owns_training_slot
  BEFORE INSERT OR UPDATE OF race_id,stage_number,rider_id,season_id,game_day ON public.training_race_loads
  FOR EACH ROW EXECUTE FUNCTION public.race_evidence_owns_training_slot();

NOTIFY pgrst,'reload schema';
COMMIT;
