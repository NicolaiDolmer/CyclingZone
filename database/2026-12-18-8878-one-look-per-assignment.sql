-- #8878 (genkontrol 18/12) · Et betalt kig skrives højst én gang.
--
-- Modningen, genopretningen i startTargetAssignment og sweepen skriver alle kigget for en
-- opgave via insertTargetActions. Bliver en skrivning forsinket, kan en anden overtage, og
-- begge kan gennemføre. Hvert kig bærer derfor opgavens id og sit løbenummer, og det unikke
-- indeks lader kun den første skrivning lykkes. Den anden får 23505 og stopper stille.
--
-- Additivt og idempotent: to nye kolonner (null for alle eksisterende kig) og et delvist
-- indeks. Intet slettes. Koden tåler, at migrationen endnu ikke er kørt.
--
-- auto-migrate kører filen med `psql -f` (autocommit, hver sætning for sig), så
-- CONCURRENTLY virker, og lint-migration-locks kræver det for et indeks på en eksisterende
-- tabel. Mellem kolonnerne og indekset kan den nye kode nå at gemme samme nøgle to gange
-- (genkontrol 18/12). Så ville indekset og enhver genkørsel fejle. Derfor nulstilles
-- nøglen på dubletterne lige før indekset, så kun den ældste række bærer den. Kiggene
-- selv bliver stående; kun den netop tilføjede nøgle på dubletten ryddes.
SET lock_timeout = '3s';

ALTER TABLE public.scout_actions
  ADD COLUMN IF NOT EXISTS assignment_id uuid,
  ADD COLUMN IF NOT EXISTS look_no smallint;

UPDATE public.scout_actions AS sa
SET assignment_id = NULL, look_no = NULL
WHERE sa.assignment_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM public.scout_actions AS older
    WHERE older.assignment_id = sa.assignment_id
      AND older.look_no IS NOT DISTINCT FROM sa.look_no
      AND older.id < sa.id
  );

-- Et afbrudt CONCURRENTLY-byg efterlader et ugyldigt indeks med samme navn. Kun det fjernes.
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

-- Post-verify (read-only):
--   SELECT column_name FROM information_schema.columns
--     WHERE table_name = 'scout_actions' AND column_name IN ('assignment_id', 'look_no');  -- 2 rækker
--   SELECT i.indisvalid, i.indisunique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--     WHERE c.relname = 'scout_actions_one_look_per_assignment_uq';  -- true, true
