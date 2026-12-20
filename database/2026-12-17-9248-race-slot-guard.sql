-- #9248 (ejer 8/12, M1): en loebsdag (game_day) bruges hoejst én gang pr. rytter, til loeb ELLER til
-- traening, og felterne tages i raekkefoelge. Begge dele ligger bag kontakten
-- training_race_slot_guard_9248, som oprettes 'off'. Slukket = dagens adfaerd, uaendret.
--
-- Forholdet til #9231 (2026-12-06-9231-start-list-owns-date.sql): de to triggere dér roeres ikke og
-- vaerner stadig datoen. Triggerne her er nye og laegger sig ved siden af. Tages de vaek igen, staar
-- databasen praecis som foer (se database/rollback/9248-race-slot-guard.down.sql).
--
-- 1) training_race_slot_guard_enabled(): kun den eksakte vaerdi "on" taender. Mangler raekken, er det
--    slukket. Triggerne spoerger ved hver skrivning, saa et skift virker straks, uden udgivelse.
-- 2) race_slot_open_for_rider(loeb, etape, rytter): venter etapen stadig paa rytteren? Nej, hvis
--    loebet er aflyst, etapen er koert, rytteren er udgaaet, eller han ikke var i det seneste gemte
--    startfelt. Samme svar til begge retninger. Reglen er aldrig strengere end
--    resolveTrainingDateReadiness (JS), saa et felt, JS lader traene, afvises kun, hvis startlisten
--    har aendret sig siden laesningen.
-- 3) Laasen 'race-training-slot:<rytter>:<saeson>:<loebsdag>' tages i begge retninger. Den er altid et
--    forsoeg (try): ingen venter paa den, saa den kan ikke give deadlock. Optaget svarer
--    'selection_save_busy' (55P03), som begge sider allerede proever igen paa. Startlisten tager den
--    kun for etaper til og med i dag; et senere felt kan ikke have en kvittering. Det holder
--    antallet af laase nede, naar mange loeb udfyldes.
-- 4) Afvist startliste svarer i samme form som #9231 ('selection_rider_date_settled: rider <id>
--    already trained ...'), saa autofyldet udelader netop den rytter og skriver resten.
-- 5) race_day_participation er etapens indrullering. En rytter, der har traenet paa feltet, kan ikke
--    starte paa det. Samme svar som dobbeltbooking i dag: etapen stopper, til konflikten er loest.
-- 6) training_date_work.chronological_slots_9248 stemples, naar datoen aabnes. En dato i gang
--    slutter, som den begyndte, ogsaa hvis kontakten skifter. NULL og false = dagens raekkefoelge.
--
-- Additiv og idempotent. Ingen eksisterende raekke aendres, intet slettes. Koeres af auto-migrate
-- efter merge (#2642). Backend taaler, at kolonnen mangler (den laeser den som "ikke sat").
--
-- Verificering:
--   SELECT value FROM public.app_config WHERE key='training_race_slot_guard_9248';          -- "off"
--   SELECT public.training_race_slot_guard_enabled();                                        -- false
--   SELECT tgname FROM pg_trigger WHERE tgname LIKE '%slot_9248' ORDER BY 1;                 -- 4 raekker

SET lock_timeout = '3s';

BEGIN;

INSERT INTO public.app_config (key, value, description)
VALUES (
  'training_race_slot_guard_9248',
  '"off"'::jsonb,
  '#9248: "on" = a rider uses each race day once, for a stage OR for training, enforced by the database in both directions, and training slots settle in race-day order (Train now trains up to the next open stage; later slots wait). The order is stamped per date when the date opens, so a date in progress ends as it began. Off = the previous behaviour. Owner-only flip.'
)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.training_race_slot_guard_enabled()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT COALESCE((SELECT value='"on"'::jsonb FROM public.app_config WHERE key='training_race_slot_guard_9248'),false);
$$;
REVOKE ALL ON FUNCTION public.training_race_slot_guard_enabled() FROM PUBLIC,anon,authenticated;
-- Kolonnens default koerer som den, der aabner datoen (service_role).
GRANT EXECUTE ON FUNCTION public.training_race_slot_guard_enabled() TO service_role;

ALTER TABLE public.training_date_work ADD COLUMN IF NOT EXISTS chronological_slots_9248 boolean;
ALTER TABLE public.training_date_work ALTER COLUMN chronological_slots_9248 SET DEFAULT public.training_race_slot_guard_enabled();
COMMENT ON COLUMN public.training_date_work.chronological_slots_9248 IS
  '#9248: stamped when the date opens. true = training slots settle in race-day order (slots after an open stage wait). NULL/false = the previous order.';

-- Et rigtigt traeningspas. Loeb, ukendt og en skadet rytters hvile er ikke traening.
CREATE OR REPLACE FUNCTION public.is_training_slot_receipt_9248(p_report jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT COALESCE(p_report->>'intensity','') NOT IN ('race','unknown_pending')
    AND NOT (COALESCE(p_report->>'intensity','')='rest' AND COALESCE(p_report->>'injured','')='true');
$$;
REVOKE ALL ON FUNCTION public.is_training_slot_receipt_9248(jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.lock_race_training_slot_9248(p_rider uuid,p_season uuid,p_day integer)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('race-training-slot:'||p_rider::text||':'||p_season::text||':'||p_day::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race day % is settling',p_day USING ERRCODE='55P03';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.lock_race_training_slot_9248(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;

-- Laaser feltet og afviser, hvis rytteren allerede har traenet paa det.
CREATE OR REPLACE FUNCTION public.assert_untrained_race_slot_9248(p_rider uuid,p_season uuid,p_day integer)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  PERFORM public.lock_race_training_slot_9248(p_rider,p_season,p_day);
  IF EXISTS(SELECT 1 FROM public.training_rider_ticks t
    WHERE t.rider_id=p_rider AND t.season_id=p_season AND t.game_day=p_day
      AND public.is_training_slot_receipt_9248(t.report)) THEN
    RAISE EXCEPTION 'selection_rider_date_settled: rider % already trained on race day %',p_rider,p_day USING ERRCODE='23514';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.assert_untrained_race_slot_9248(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.start_field_includes_rider_9248(p_snapshot jsonb,p_rider uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT p_snapshot @> jsonb_build_array(p_rider::text)
    OR p_snapshot @> jsonb_build_array(jsonb_build_object('rider_id',p_rider::text));
$$;
REVOKE ALL ON FUNCTION public.start_field_includes_rider_9248(jsonb,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.race_slot_open_for_rider_9248(p_race uuid,p_stage integer,p_rider uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM public.races r WHERE r.id=p_race AND r.cancelled_at IS NULL AND COALESCE(r.stages_completed,0)<p_stage)
    AND NOT EXISTS(SELECT 1 FROM public.race_simulation_runs run
      WHERE run.race_id=p_race AND run.stage_number=p_stage AND jsonb_typeof(run.entrant_snapshot)='array')
    AND NOT EXISTS(SELECT 1 FROM public.race_incidents i
      WHERE i.race_id=p_race AND i.stage_number<p_stage AND i.rider_id=p_rider AND i.outcome='abandon')
    AND COALESCE((SELECT public.start_field_includes_rider_9248(previous.entrant_snapshot,p_rider)
      FROM public.race_simulation_runs previous
      WHERE previous.race_id=p_race AND previous.stage_number<p_stage AND jsonb_typeof(previous.entrant_snapshot)='array'
      ORDER BY previous.stage_number DESC LIMIT 1),true);
$$;
REVOKE ALL ON FUNCTION public.race_slot_open_for_rider_9248(uuid,integer,uuid) FROM PUBLIC,anon,authenticated;

-- Retning 1: startlisten.
CREATE OR REPLACE FUNCTION public.race_entries_own_slot_9248()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_season uuid; v_day integer;
BEGIN
  IF NOT public.training_race_slot_guard_enabled() THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.race_id,NEW.rider_id,NEW.team_id) IS NOT DISTINCT FROM (OLD.race_id,OLD.rider_id,OLD.team_id) THEN RETURN NEW; END IF;
  -- Etapeplanen maa ikke flytte under udtagelsen; mange udtagelser kan ske paa én gang.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('training-race-schedule:'||NEW.race_id::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race schedule is changing' USING ERRCODE='55P03';
  END IF;
  SELECT r.season_id INTO v_season FROM public.races r WHERE r.id=NEW.race_id;
  FOR v_day IN SELECT DISTINCT s.game_day FROM public.race_stage_schedule s
    WHERE s.race_id=NEW.race_id AND s.game_day IS NOT NULL
      AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date<=(clock_timestamp() AT TIME ZONE 'Europe/Copenhagen')::date
      AND public.race_slot_open_for_rider_9248(s.race_id,s.stage_number,NEW.rider_id)
    ORDER BY 1
  LOOP
    PERFORM public.assert_untrained_race_slot_9248(NEW.rider_id,v_season,v_day);
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.race_entries_own_slot_9248() FROM PUBLIC,anon,authenticated;
-- Navnet sorterer efter race_entries_z_start_list_owns_date: datovaernet svarer foerst, som i dag.
DROP TRIGGER IF EXISTS race_entries_zz_own_slot_9248 ON public.race_entries;
CREATE TRIGGER race_entries_zz_own_slot_9248 BEFORE INSERT OR UPDATE OF race_id,rider_id,team_id ON public.race_entries
  FOR EACH ROW EXECUTE FUNCTION public.race_entries_own_slot_9248();

-- Retning 2: traeningskvitteringen.
CREATE OR REPLACE FUNCTION public.training_rider_ticks_respect_race_slot_9248()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT public.is_training_slot_receipt_9248(NEW.report) THEN RETURN NEW; END IF;
  IF NOT public.training_race_slot_guard_enabled() THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.rider_id,NEW.season_id,NEW.game_day) IS NOT DISTINCT FROM (OLD.rider_id,OLD.season_id,OLD.game_day)
    AND public.is_training_slot_receipt_9248(OLD.report) THEN RETURN NEW; END IF;
  PERFORM public.lock_race_training_slot_9248(NEW.rider_id,NEW.season_id,NEW.game_day);
  IF EXISTS(SELECT 1 FROM public.race_day_participation p
      WHERE p.rider_id=NEW.rider_id AND p.season_id=NEW.season_id AND p.game_day=NEW.game_day)
    OR EXISTS(SELECT 1 FROM public.training_race_loads l
      WHERE l.rider_id=NEW.rider_id AND l.season_id=NEW.season_id AND l.game_day=NEW.game_day)
    OR EXISTS(SELECT 1 FROM public.race_entries e
      JOIN public.riders rd ON rd.id=e.rider_id AND rd.team_id=e.team_id AND rd.is_retired IS FALSE
      JOIN public.races r ON r.id=e.race_id AND r.season_id=NEW.season_id
      JOIN public.race_stage_schedule s ON s.race_id=e.race_id AND s.game_day=NEW.game_day
      WHERE e.rider_id=NEW.rider_id AND public.race_slot_open_for_rider_9248(s.race_id,s.stage_number,NEW.rider_id))
  THEN
    RAISE EXCEPTION 'training_race_slot_reserved: rider %, season %, race day %',NEW.rider_id,NEW.season_id,NEW.game_day USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.training_rider_ticks_respect_race_slot_9248() FROM PUBLIC,anon,authenticated;
-- Navnet sorterer foer training_rider_ticks_start_list_owns_date, saa JS faar den strukturerede kode.
DROP TRIGGER IF EXISTS training_rider_ticks_race_slot_9248 ON public.training_rider_ticks;
CREATE TRIGGER training_rider_ticks_race_slot_9248 BEFORE INSERT OR UPDATE OF rider_id,season_id,game_day,report ON public.training_rider_ticks
  FOR EACH ROW EXECUTE FUNCTION public.training_rider_ticks_respect_race_slot_9248();

-- En etape, der flyttes til en anden loebsdag.
CREATE OR REPLACE FUNCTION public.race_stage_schedule_own_slot_9248()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_rider uuid; v_season uuid;
BEGIN
  IF NOT public.training_race_slot_guard_enabled() THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    IF (NEW.race_id,NEW.stage_number,NEW.game_day) IS NOT DISTINCT FROM (OLD.race_id,OLD.stage_number,OLD.game_day) THEN RETURN NEW; END IF;
    IF EXISTS(SELECT 1 FROM public.race_day_participation p WHERE p.race_id=OLD.race_id AND p.stage_number=OLD.stage_number) THEN
      RAISE EXCEPTION 'cannot_move_recorded_stage_slot: race %, stage %',OLD.race_id,OLD.stage_number USING ERRCODE='23514';
    END IF;
  END IF;
  -- Et felt paa en senere dato kan ikke have en kvittering. Saesonens kalender oprettes derfor uden laase.
  IF NEW.game_day IS NULL OR (NEW.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date>(clock_timestamp() AT TIME ZONE 'Europe/Copenhagen')::date THEN RETURN NEW; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('training-race-schedule:'||NEW.race_id::text,0)) THEN
    RAISE EXCEPTION 'selection_save_busy: race selection or schedule is changing' USING ERRCODE='55P03';
  END IF;
  SELECT r.season_id INTO v_season FROM public.races r WHERE r.id=NEW.race_id;
  FOR v_rider IN SELECT e.rider_id FROM public.race_entries e
    JOIN public.riders rd ON rd.id=e.rider_id AND rd.team_id=e.team_id AND rd.is_retired IS FALSE
    WHERE e.race_id=NEW.race_id AND public.race_slot_open_for_rider_9248(NEW.race_id,NEW.stage_number,e.rider_id)
    ORDER BY e.rider_id
  LOOP
    PERFORM public.assert_untrained_race_slot_9248(v_rider,v_season,NEW.game_day);
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.race_stage_schedule_own_slot_9248() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS race_stage_schedule_own_slot_9248 ON public.race_stage_schedule;
CREATE TRIGGER race_stage_schedule_own_slot_9248 BEFORE INSERT OR UPDATE OF race_id,stage_number,game_day ON public.race_stage_schedule
  FOR EACH ROW EXECUTE FUNCTION public.race_stage_schedule_own_slot_9248();

-- Etapens indrullering. Triggeren paa race_simulation_runs skriver én raekke pr. starter, foer
-- belastningen skrives, saa denne ene kontrol daekker ogsaa training_race_loads.
CREATE OR REPLACE FUNCTION public.race_day_participation_own_slot_9248()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT public.training_race_slot_guard_enabled() THEN RETURN NEW; END IF;
  -- En allerede gemt indrullering skrives igen ved genkoersel (ON CONFLICT DO NOTHING).
  IF TG_OP='INSERT' AND EXISTS(SELECT 1 FROM public.race_day_participation p
    WHERE p.rider_id=NEW.rider_id AND p.season_id=NEW.season_id AND p.game_day=NEW.game_day) THEN RETURN NEW; END IF;
  PERFORM public.assert_untrained_race_slot_9248(NEW.rider_id,NEW.season_id,NEW.game_day);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.race_day_participation_own_slot_9248() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS race_day_participation_own_slot_9248 ON public.race_day_participation;
CREATE TRIGGER race_day_participation_own_slot_9248 BEFORE INSERT OR UPDATE OF rider_id,season_id,game_day ON public.race_day_participation
  FOR EACH ROW EXECUTE FUNCTION public.race_day_participation_own_slot_9248();

NOTIFY pgrst,'reload schema';
COMMIT;
