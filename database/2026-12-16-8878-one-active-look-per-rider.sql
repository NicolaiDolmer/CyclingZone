-- #8878 · Højst én aktiv undersøgelse pr. hold og rytter.
--
-- To samtidige kald (dobbelttryk, to faner, kø + klik) kunne begge passere kontrollen i
-- Node og indsætte hver sin opgave med hver sin betaling. Indekset afgør det i databasen
-- på alle tre indsættelsesveje (den låste guard fra #3854, beta-betalingsstien fra #2176
-- og den almindelige INSERT). Det tabende kald fejler, FØR noget er trukket, og
-- scoutAssignmentService svarer med den opgave, der allerede er i gang.
--
-- Afsluttede og annullerede opgaver er ikke med, så et senere kig er frit.
-- Idempotent. Intet slettes eller omskrives; findes der allerede dubletter, stopper
-- migrationen med en tydelig fejl (en undersøgelse varer kort, så genkør den blot).
SET lock_timeout = '3s';

-- Et afbrudt CONCURRENTLY-byg efterlader et ugyldigt indeks med samme navn. Kun det fjernes.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (
      SELECT team_id, rider_id FROM public.scout_assignments
      WHERE kind = 'target' AND status = 'active'
      GROUP BY team_id, rider_id HAVING count(*) > 1
    ) duplicates
  ) THEN
    RAISE EXCEPTION 'scout_assignments har to aktive undersoegelser af samme rytter. Vent til de er faerdige, og genkoer migrationen.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS idx
    JOIN pg_catalog.pg_class AS index_class ON index_class.oid = idx.indexrelid
    WHERE index_class.relnamespace = 'public'::regnamespace
      AND index_class.relname = 'scout_assignments_one_active_look_uq'
      AND NOT idx.indisvalid
  ) THEN
    DROP INDEX IF EXISTS public.scout_assignments_one_active_look_uq;
  END IF;
END $$;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS scout_assignments_one_active_look_uq
  ON public.scout_assignments (team_id, rider_id) WHERE kind = 'target' AND status = 'active';

-- Post-verify (read-only):
--   SELECT i.indisvalid, i.indisunique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
--     WHERE c.relname = 'scout_assignments_one_active_look_uq';  -- true, true
