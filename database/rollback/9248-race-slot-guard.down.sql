-- #9248: vejen tilbage for database/2026-12-17-9248-race-slot-guard.sql.
--
-- Koeres KUN i haanden og kun, hvis selve triggerne skal vaek. Foerste skridt er altid kontakten:
--   UPDATE public.app_config SET value='"off"'::jsonb WHERE key='training_race_slot_guard_9248';
-- Saa springer alle fire triggere over, og nye datoer aabner med den gamle raekkefoelge. En dato, der
-- allerede er aaben, slutter i loebsdagsraekkefoelge. Skal ogsaa den skifte, koeres linjen nedenfor.
--
-- Filen ligger uden for auto-migrate (database/2026-*.sql) og er idempotent. #9231's vaern roeres
-- ikke, og ingen kvittering, startliste eller belastning aendres. Kolonnen bliver staaende, uden
-- default, saa historikken over hvilke datoer der koerte i raekkefoelge er bevaret. Skal migrationen
-- koeres igen bagefter, kan det ske uaendret.
SET lock_timeout = '3s';

BEGIN;
UPDATE public.app_config SET value='"off"'::jsonb WHERE key='training_race_slot_guard_9248';
UPDATE public.training_date_work SET chronological_slots_9248=false
  WHERE chronological_slots_9248 IS TRUE AND status IN ('pending','partial');
ALTER TABLE public.training_date_work ALTER COLUMN chronological_slots_9248 DROP DEFAULT;

DROP TRIGGER IF EXISTS race_entries_zz_own_slot_9248 ON public.race_entries;
DROP TRIGGER IF EXISTS training_rider_ticks_race_slot_9248 ON public.training_rider_ticks;
DROP TRIGGER IF EXISTS race_stage_schedule_own_slot_9248 ON public.race_stage_schedule;
DROP TRIGGER IF EXISTS race_day_participation_own_slot_9248 ON public.race_day_participation;

DROP FUNCTION IF EXISTS public.race_entries_own_slot_9248();
DROP FUNCTION IF EXISTS public.training_rider_ticks_respect_race_slot_9248();
DROP FUNCTION IF EXISTS public.race_stage_schedule_own_slot_9248();
DROP FUNCTION IF EXISTS public.race_day_participation_own_slot_9248();
DROP FUNCTION IF EXISTS public.assert_untrained_race_slot_9248(uuid,uuid,integer);
DROP FUNCTION IF EXISTS public.lock_race_training_slot_9248(uuid,uuid,integer);
DROP FUNCTION IF EXISTS public.race_slot_open_for_rider_9248(uuid,integer,uuid);
DROP FUNCTION IF EXISTS public.start_field_includes_rider_9248(jsonb,uuid);
DROP FUNCTION IF EXISTS public.is_training_slot_receipt_9248(jsonb);
DROP FUNCTION IF EXISTS public.training_race_slot_guard_enabled();
NOTIFY pgrst,'reload schema';
COMMIT;
