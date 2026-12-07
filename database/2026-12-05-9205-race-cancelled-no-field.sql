-- =============================================================================
-- 2026-12-05 · #9205 / #6490 · Et løb uden felt ved første start aflyses varigt
-- =============================================================================
-- Ejer 5/12 (valg A via dirigenten): "Aflys nu". Et løb, der ved første start ikke
-- har et eneste hold over feltgulvet (filterTeamsBelowMinimumEntries), aflyses
-- varigt og markeres som ikke afholdt. Før denne ændring stod det i 'scheduled' og
-- fejlede "No start list" hvert minut (Sentry CYCLINGZONE-BT), og træningsafregningen
-- ventede for evigt på løbsbevis (#6490).
--
-- Model: status = 'completed' (løbet er slut, intet mere sker), plus cancelled_at og
-- cancel_reason. Dermed er scheduleren, sæsonafslutningen og transition-gatene
-- uændrede: de ser et afsluttet løb. prize_paid_at sættes, fordi der intet er at
-- udbetale (ellers ville stall-vagten melde "completed uden præmie").
--
-- RPC'en er atomisk og fail-closed: den aflyser kun et løb, der beviseligt aldrig
-- startede (ingen kørte etaper, ingen sim-runs, ingen resultater, ingen halv
-- afslutning, første etape forfalden). Motoren kalder den kun, når feltet efter
-- autofyld og feltgulv er tomt ved en rigtig start. Ellers returnerer den 'refused', og motoren kaster som før.
-- Ved en ny aflysning returnerer den 'cancelled', ved en allerede aflyst 'already_cancelled' (ingen ny besked).
-- Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- =============================================================================

SET lock_timeout = '3s';
BEGIN;

ALTER TABLE public.races ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE public.races ADD COLUMN IF NOT EXISTS cancel_reason text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'races_cancel_reason_check'
                 AND conrelid = 'public.races'::regclass) THEN
    ALTER TABLE public.races ADD CONSTRAINT races_cancel_reason_check CHECK (
      (cancelled_at IS NULL AND cancel_reason IS NULL)
      OR (cancelled_at IS NOT NULL AND cancel_reason IN ('no_field') AND status = 'completed')
    );
  END IF;
END $$;

-- Udfaldet er tekst, så motoren kan skelne en ny aflysning fra en gentagen og kun
-- sende indbakke-beskeden første gang: 'cancelled' (aflyst nu), 'already_cancelled'
-- (var aflyst i forvejen), 'refused' (ikke aflyst). DROP først, fordi returtypen ikke
-- kan ændres med CREATE OR REPLACE.
DROP FUNCTION IF EXISTS public.cancel_race_without_field(uuid, timestamptz);
CREATE FUNCTION public.cancel_race_without_field(p_race_id uuid, p_now timestamptz DEFAULT now())
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_race public.races%ROWTYPE;
BEGIN
  SELECT * INTO v_race FROM public.races WHERE id = p_race_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'refused'; END IF;
  -- Allerede aflyst: idempotent, men uden en ny besked.
  IF v_race.cancelled_at IS NOT NULL THEN RETURN 'already_cancelled'; END IF;
  IF v_race.status = 'completed' OR COALESCE(v_race.stages_completed, 0) > 0
     OR v_race.finalize_state IS NOT NULL THEN
    RETURN 'refused';
  END IF;
  -- race_entries kan findes (en udtagelse under gulvet); de bevares som spor af
  -- udtagelsen. Status-triggeren frigiver bindingerne. Kun kørte etaper blokerer.
  IF EXISTS (SELECT 1 FROM public.race_simulation_runs WHERE race_id = p_race_id)
     OR EXISTS (SELECT 1 FROM public.race_results WHERE race_id = p_race_id) THEN
    RETURN 'refused';
  END IF;
  -- Kun et løb, hvis første etape faktisk er forfalden.
  IF NOT EXISTS (SELECT 1 FROM public.race_stage_schedule
                 WHERE race_id = p_race_id AND stage_number = 1 AND scheduled_at <= p_now) THEN
    RETURN 'refused';
  END IF;
  UPDATE public.races
     SET status = 'completed', cancelled_at = p_now, cancel_reason = 'no_field',
         prize_paid_at = COALESCE(prize_paid_at, p_now)
   WHERE id = p_race_id;
  RETURN 'cancelled';
END $$;

REVOKE ALL ON FUNCTION public.cancel_race_without_field(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_race_without_field(uuid, timestamptz) TO service_role;

COMMIT;
