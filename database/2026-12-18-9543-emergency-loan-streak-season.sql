-- #9543 · Nødlånstælleren skrives én gang pr. sæson.
--
-- Fund (Codex-kontrol af #9551): processTeamSeasonPayroll beregnede
-- teams.emergency_loan_streak ud fra holdets snapshot og skrev den uden at vide,
-- om den allerede var skrevet for sæsonen. En genkørsel af sæsonstarten
-- nulstillede derfor tælleren (saldoen dækkede nu lønnen) eller talte den op en
-- gang til (der var stadig underskud), og frysningen ved to sæsoner i træk blev
-- forkert.
--
-- Rettelsen: en markør for den sæson, tælleren sidst blev skrevet for. Koden
-- skriver tæller og markør i én betinget UPDATE
--   ... WHERE id = $team AND emergency_loan_streak_season_id IS DISTINCT FROM $season
-- så kun den første kørsel i en sæson afgør tælleren. Mangler kolonnen (før
-- migrationen er applied), falder koden tilbage til den gamle skrivning.
--
-- ADDITIV OG IDEMPOTENT: ny NULL-kolonne uden standardværdi; eksisterende rækker
-- får NULL og opfører sig som "ikke skrevet for nogen sæson". Ingen backfill.
--
-- Verificering:
--   SELECT column_name, data_type, is_nullable FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'teams'
--      AND column_name = 'emergency_loan_streak_season_id';
--   -> én række: uuid, YES
--
-- Tilbagerulning:
--   ALTER TABLE public.teams DROP COLUMN IF EXISTS emergency_loan_streak_season_id;

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS emergency_loan_streak_season_id uuid NULL;

COMMENT ON COLUMN public.teams.emergency_loan_streak_season_id IS
  '#9543: the season emergency_loan_streak was last written for. One conditional update per season keeps reruns of the season start from changing the streak.';
