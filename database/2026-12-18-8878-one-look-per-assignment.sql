-- #8878 (genkontrol 18/12) · Et betalt kig skrives højst én gang.
--
-- Modningen, genopretningen i startTargetAssignment og sweepen skriver alle kigget for en
-- opgave via insertTargetActions. Bliver en skrivning forsinket, kan en anden overtage, og
-- begge kan gennemføre. Hvert kig bærer derfor opgavens id og sit løbenummer, og det unikke
-- indeks lader kun den første skrivning lykkes. Den anden får 23505 og stopper stille.
--
-- Additivt og idempotent: to nye kolonner (null for alle eksisterende kig), et delvist
-- unikt indeks og en lille læsefunktion. Intet slettes eller omskrives.
--
-- Rækkefølgen er værnet (kontrol 4, 18/12): auto-migrate kører filen med `psql -f`
-- (autocommit, hver sætning for sig), og lint-migration-locks kræver CONCURRENTLY. Koden
-- skriver derfor kun nøglen, når scout_look_key_ready() siger, at det unikke indeks findes
-- og er gyldigt. Funktionen oprettes til sidst. Før det skrives kig uden nøgle, så der
-- ingen nøgler er at lave dubletter med, mens indekset bygges.
SET lock_timeout = '3s';

ALTER TABLE public.scout_actions
  ADD COLUMN IF NOT EXISTS assignment_id uuid,
  ADD COLUMN IF NOT EXISTS look_no smallint;

-- Et afbrudt CONCURRENTLY-byg efterlader et ugyldigt indeks med samme navn. Kun det fjernes,
-- så genkørslen bygger det igen.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS idx
    JOIN pg_catalog.pg_class AS index_class ON index_class.oid = idx.indexrelid
    WHERE index_class.relnamespace = 'public'::regnamespace
      AND index_class.relname = 'scout_actions_one_look_per_assignment_uq'
      AND NOT idx.indisvalid
  ) THEN
    DROP INDEX IF EXISTS public.scout_actions_one_look_per_assignment_uq;
  END IF;
END $$;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS scout_actions_one_look_per_assignment_uq
  ON public.scout_actions (assignment_id, look_no) WHERE assignment_id IS NOT NULL;

-- Sand kun, når det unikke indeks findes og er gyldigt. Backend spørger, før den skriver nøglen.
-- Funktion og rettigheder i én transaktion, så den aldrig står åben for alle.
BEGIN;
CREATE OR REPLACE FUNCTION public.scout_look_key_ready()
RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS idx
    JOIN pg_catalog.pg_class AS index_class ON index_class.oid = idx.indexrelid
    WHERE index_class.relnamespace = 'public'::regnamespace
      AND index_class.relname = 'scout_actions_one_look_per_assignment_uq'
      AND idx.indisvalid AND idx.indisready
  );
$$;
REVOKE ALL ON FUNCTION public.scout_look_key_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scout_look_key_ready() TO service_role;
COMMIT;

-- Post-verify (read-only):
--   SELECT column_name FROM information_schema.columns
--     WHERE table_name = 'scout_actions' AND column_name IN ('assignment_id', 'look_no');  -- 2 rækker
--   SELECT i.indisvalid, i.indisunique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--     WHERE c.relname = 'scout_actions_one_look_per_assignment_uq';  -- true, true
--   SELECT public.scout_look_key_ready();  -- true
