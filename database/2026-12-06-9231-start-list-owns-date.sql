-- #9231 fund 3 (A+, dirigent 6/12): startlisten ejer datoen atomisk.
--
-- Problemet: autofyld (sweep, Race Hub, løbsstart) og datoens træningsafregning læser hinandens
-- tilstand uden fælles lås. Indsætter autofyldet en rytter på et løb, lige efter tick'et har læst
-- datoens klarhed, skriver tick'et en træningskvittering på løbets slot. Etapens belastning kommer
-- så efter afregningen, og ledgeren afviser den (prod 5/12).
--
-- To triggere, der begge holder samme lås som tick'et ('training-condition:<rytter>:<dato>'):
--
-- 1) race_entries (BEFORE INSERT OR UPDATE OF race_id, rider_id):
--    - Hurtig sti: løbet er ikke 'scheduled', er startet (stages_completed > 0) eller aflyst, eller
--      ingen etape ligger på en dato <= i dag (København). Så er der intet at låse. Næsten al
--      autofyld er til fremtidige datoer og tager denne sti.
--    - Ellers: try-lås pr. etapedato i datoorden. Rækkerne skrives i rytterorden (JS sorterer), så
--      låsene tages i fast rækkefølge (rytter, dato). Låsen ventes der aldrig på: er den optaget,
--      afregner tick'et netop nu, og gemningen svarer 'selection_save_busy' (prøv igen). Derfor kan
--      indsætningen aldrig indgå i en deadlock med tick'et (heller ikke via FK-låsen på riders).
--    - Under låsen afvises rytteren med 'selection_rider_date_settled' (samme kode og tekst som
--      manuel udtagelse, #9244), hvis han har en færdig afregning på en etapedato, eller hvis
--      løbets slot (dato + løbsdag) allerede har en kvittering, der ikke er løb eller ukendt.
--
-- 2) training_rider_ticks (BEFORE INSERT): tick'et skriver kun kvitteringer under rytterens lås
--    (commit_training_date_tick tager den før indsættelsen). Har rytteren en gyldig startliste-række
--    på slottets løb, og har etapen ingen simulering endnu, skal slottet være 'race' eller
--    'unknown_pending'. Ellers fejler tick'et, og næste forsøg læser startlisten igen: før fristen
--    venter rytteren, ved fristen står slottet som ukendt (needs_reconciliation).
--    Reglen er en streng delmængde af resolveTrainingDateReadiness (JS): kun en startliste-række
--    med en rytter, der findes, ikke er pensioneret og tilhører rækkens hold, på et ikke-aflyst løb
--    i samme sæson, hvis etape (samme dato og løbsdag) ikke er simuleret. Alt, JS lader træne, lader
--    triggeren også træne, så den kan aldrig stoppe et holds afregning ved en fejl.
--
-- Additiv og idempotent (CREATE OR REPLACE, DROP TRIGGER IF EXISTS). Køres post-merge af
-- auto-migrate (#2642). Ingen data ændres.

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

BEGIN;

CREATE OR REPLACE FUNCTION public.race_entries_start_list_owns_date()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  v_race record;
  v_today date;
  v_date date;
BEGIN
  IF TG_OP='UPDATE' AND NEW.race_id IS NOT DISTINCT FROM OLD.race_id AND NEW.rider_id IS NOT DISTINCT FROM OLD.rider_id THEN
    RETURN NEW;
  END IF;
  SELECT r.status,r.stages_completed,r.cancelled_at,r.season_id INTO v_race FROM public.races r WHERE r.id=NEW.race_id;
  -- Hurtig sti 1: et startet, afsluttet eller aflyst løb (det ukendte løb afvises af FK'en).
  IF NOT FOUND OR v_race.status IS DISTINCT FROM 'scheduled' OR COALESCE(v_race.stages_completed,0)>0 OR v_race.cancelled_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  v_today:=(clock_timestamp() AT TIME ZONE 'Europe/Copenhagen')::date;
  -- Hurtig sti 2: kun etapedatoer til og med i dag kan være afregnet eller under afregning.
  FOR v_date IN SELECT DISTINCT (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date d
    FROM public.race_stage_schedule s
    WHERE s.race_id=NEW.race_id AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date<=v_today
    ORDER BY 1
  LOOP
    IF NOT pg_try_advisory_xact_lock(hashtextextended('training-condition:'||NEW.rider_id::text||':'||v_date::text,0)) THEN
      RAISE EXCEPTION 'selection_save_busy: training date % is settling' , v_date USING ERRCODE='55P03';
    END IF;
  END LOOP;
  IF v_date IS NULL THEN RETURN NEW; END IF;
  IF EXISTS(
    SELECT 1 FROM public.race_stage_schedule s
    WHERE s.race_id=NEW.race_id AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date<=v_today
      AND (EXISTS(SELECT 1 FROM public.training_condition_settlements c
            WHERE c.rider_id=NEW.rider_id AND c.season_id=v_race.season_id
              AND c.tick_date=(s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date
              AND c.status IS DISTINCT FROM 'needs_reconciliation')
        OR EXISTS(SELECT 1 FROM public.training_rider_ticks t
            WHERE t.rider_id=NEW.rider_id AND t.season_id=v_race.season_id AND t.game_day=s.game_day
              AND t.tick_date=(s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date
              AND COALESCE(t.report->>'intensity','') NOT IN ('race','unknown_pending')))
  ) THEN
    RAISE EXCEPTION 'selection_rider_date_settled: rider % already trained on a stage date of race %', NEW.rider_id, NEW.race_id
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Navnet sorterer efter train-now-vagterne: en række, de stille dropper, når aldrig hertil.
DROP TRIGGER IF EXISTS race_entries_z_start_list_owns_date ON public.race_entries;
CREATE TRIGGER race_entries_z_start_list_owns_date BEFORE INSERT OR UPDATE OF race_id,rider_id ON public.race_entries
  FOR EACH ROW EXECUTE FUNCTION public.race_entries_start_list_owns_date();
REVOKE ALL ON FUNCTION public.race_entries_start_list_owns_date() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.training_rider_ticks_start_list_owns_date()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  -- Hurtig sti: et løbs- eller ukendt slot er altid i orden.
  IF NEW.report->>'intensity' IN ('race','unknown_pending') THEN RETURN NEW; END IF;
  IF EXISTS(
    SELECT 1 FROM public.race_entries e
    JOIN public.riders rd ON rd.id=e.rider_id AND rd.team_id=e.team_id AND rd.is_retired IS FALSE
    JOIN public.races r ON r.id=e.race_id AND r.season_id=NEW.season_id AND r.cancelled_at IS NULL
    JOIN public.race_stage_schedule s ON s.race_id=e.race_id AND s.game_day=NEW.game_day
      AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date=NEW.tick_date
    WHERE e.rider_id=NEW.rider_id
      AND NOT EXISTS(SELECT 1 FROM public.race_simulation_runs x WHERE x.race_id=s.race_id AND x.stage_number=s.stage_number)
  ) THEN
    RAISE EXCEPTION 'Race entry holds this training slot; retry with current start list (rider %, date %, race day %)',
      NEW.rider_id, NEW.tick_date, NEW.game_day;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS training_rider_ticks_start_list_owns_date ON public.training_rider_ticks;
CREATE TRIGGER training_rider_ticks_start_list_owns_date BEFORE INSERT ON public.training_rider_ticks
  FOR EACH ROW EXECUTE FUNCTION public.training_rider_ticks_start_list_owns_date();
REVOKE ALL ON FUNCTION public.training_rider_ticks_start_list_owns_date() FROM PUBLIC,anon,authenticated;

COMMIT;
