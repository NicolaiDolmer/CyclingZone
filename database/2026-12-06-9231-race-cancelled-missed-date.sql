-- =============================================================================
-- 2026-12-06 · #9231 · En etape køres aldrig, efter at dens træningsdato er afregnet
-- =============================================================================
-- Ejer 6/12: "Disse fejl accepteres aldrig fremadrettet". Et junior-etapeløb fik sit
-- felt for sent og blev kørt dagen efter sin dato. Én startende havde allerede en færdig
-- træningsafregning for datoen, så etapens belastning kunne ikke bogføres, og
-- træthedstrinnet fejlede hvert femte minut.
--
-- Motoren tjekker nu FØR første skrivning af en etape, om en startende har en færdig
-- afregning på etapens dato (backend/lib/raceSettledDate9231.js). Er det etape 1, og er
-- intet kørt, aflyses løbet varigt med grunden 'missed_date', samme model som #9205
-- ('no_field'): status 'completed' + cancelled_at + cancel_reason. Ellers holdes løbet
-- til ejer-gennemgang (finalize_state.condition_recovery_hold).
--
-- RPC'en er atomisk og fail-closed med præcis de samme betingelser som
-- cancel_race_without_field (ingen kørt etape, ingen sim-runs, ingen resultater, ingen
-- halv afslutning, første etape forfalden). Idempotent.
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642), efter 2026-12-05-9205.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN;

ALTER TABLE public.races ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE public.races ADD COLUMN IF NOT EXISTS cancel_reason text;

ALTER TABLE public.races DROP CONSTRAINT IF EXISTS races_cancel_reason_check;
ALTER TABLE public.races ADD CONSTRAINT races_cancel_reason_check CHECK (
  (cancelled_at IS NULL AND cancel_reason IS NULL)
  OR (cancelled_at IS NOT NULL AND cancel_reason IN ('no_field', 'missed_date') AND status = 'completed')
);

-- Udfald som #9205: 'cancelled' / 'already_cancelled' / 'refused', så beskeden kun
-- sendes ved en ny aflysning.
DROP FUNCTION IF EXISTS public.cancel_race_missed_date(uuid, timestamptz);
CREATE FUNCTION public.cancel_race_missed_date(p_race_id uuid, p_now timestamptz DEFAULT now())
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
  -- Allerede aflyst (af en hvilken som helst grund): idempotent, grunden bevares, ingen ny besked.
  IF v_race.cancelled_at IS NOT NULL THEN RETURN 'already_cancelled'; END IF;
  IF v_race.status = 'completed' OR COALESCE(v_race.stages_completed, 0) > 0
     OR v_race.finalize_state IS NOT NULL THEN
    RETURN 'refused';
  END IF;
  IF EXISTS (SELECT 1 FROM public.race_simulation_runs WHERE race_id = p_race_id)
     OR EXISTS (SELECT 1 FROM public.race_results WHERE race_id = p_race_id) THEN
    RETURN 'refused';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.race_stage_schedule
                 WHERE race_id = p_race_id AND stage_number = 1 AND scheduled_at <= p_now) THEN
    RETURN 'refused';
  END IF;
  UPDATE public.races
     SET status = 'completed', cancelled_at = p_now, cancel_reason = 'missed_date',
         prize_paid_at = COALESCE(prize_paid_at, p_now)
   WHERE id = p_race_id;
  RETURN 'cancelled';
END $$;

REVOKE ALL ON FUNCTION public.cancel_race_missed_date(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_race_missed_date(uuid, timestamptz) TO service_role;

COMMIT;
