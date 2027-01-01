-- #5115 / #3984 del 1: holdets udseende og land.
--
-- livery                         spillerens eget valg af farver, ordmaerke, bogstavmaerke, troeje og briller
--                                (backend/lib/teamIdentity.ts). NULL = intet valg: udseendet udledes af
--                                holdets id, saa AI-hold og nye hold ogsaa ser faerdige ud.
-- livery_version                 stiger ved hvert gem af udseende eller land. 0 = holdet har aldrig valgt.
--                                Bruges som laas mod to samtidige gem.
-- team_nationality_code          holdets land. Foerste valg gaelder straks.
-- team_nationality_pending_*     et senere skift og nummeret paa den saeson, det gaelder fra.
-- manager_nationality_code       managerens eget land. Kan altid aendres.
--
-- Laesning: teams har SELECT paa tabellen og RLS-reglen "Public read teams"; GRANT nedenfor goer det
-- eksplicit pr. kolonne. Skrivning: teams har ingen regel for INSERT/UPDATE, saa kun serveren
-- (service_role) kan skrive. Intet her paavirker sport, oekonomi eller akademiets geografi.
--
-- Kontakten team_identity_5115 oprettes 'off'. ON CONFLICT DO NOTHING overskriver aldrig ejerens valg.
-- Additiv og idempotent. Alle kolonner er NULL eller har en konstant standard, saa ingen raekker skrives om.
--
-- Verificering:
--   SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'teams' AND (column_name LIKE 'livery%' OR column_name LIKE '%nationality%');
--   SELECT key, value FROM public.app_config WHERE key = 'team_identity_5115';

SET lock_timeout = '3s';

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS livery jsonb,
  ADD COLUMN IF NOT EXISTS livery_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS team_nationality_code text REFERENCES public.countries(iso2),
  ADD COLUMN IF NOT EXISTS team_nationality_pending_code text REFERENCES public.countries(iso2),
  ADD COLUMN IF NOT EXISTS team_nationality_pending_from_season integer,
  ADD COLUMN IF NOT EXISTS manager_nationality_code text REFERENCES public.countries(iso2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teams_livery_is_object_5115' AND conrelid = 'public.teams'::regclass) THEN
    ALTER TABLE public.teams ADD CONSTRAINT teams_livery_is_object_5115
      CHECK (livery IS NULL OR jsonb_typeof(livery) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teams_pending_country_5115' AND conrelid = 'public.teams'::regclass) THEN
    ALTER TABLE public.teams ADD CONSTRAINT teams_pending_country_5115
      CHECK ((team_nationality_pending_code IS NULL) = (team_nationality_pending_from_season IS NULL)
        AND (team_nationality_pending_code IS NULL OR team_nationality_code IS NOT NULL));
  END IF;
END $$;

-- Indeks paa de tre fremmednoegler (Supabase-advisorens unindexed_foreign_keys, som i #5517).
-- Bygges med CONCURRENTLY uden for en transaktion, saa ingen skrivning til teams venter (#6342).
-- Et afbrudt byg efterlader et ugyldigt indeks med samme navn. Kun det fjernes foerst.
DO $$
DECLARE
  invalid_name text;
BEGIN
  FOR invalid_name IN
    SELECT index_class.relname
    FROM pg_catalog.pg_index AS idx
    JOIN pg_catalog.pg_class AS index_class ON index_class.oid = idx.indexrelid
    WHERE index_class.relnamespace = 'public'::regnamespace
      AND index_class.relname IN ('idx_teams_team_nationality_code', 'idx_teams_team_nationality_pending_code',
        'idx_teams_manager_nationality_code')
      AND NOT idx.indisvalid
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', invalid_name);
  END LOOP;
END $$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_teams_team_nationality_code ON public.teams (team_nationality_code);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_teams_team_nationality_pending_code ON public.teams (team_nationality_pending_code);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_teams_manager_nationality_code ON public.teams (manager_nationality_code);

GRANT SELECT (livery, livery_version, team_nationality_code, team_nationality_pending_code,
  team_nationality_pending_from_season, manager_nationality_code) ON public.teams TO anon, authenticated;

COMMENT ON COLUMN public.teams.livery IS
  '#5115: the team''s own look (colours, wordmark, letter mark, jersey, glasses), validated by backend/lib/teamIdentity.ts. NULL = never chosen, the look is derived from the team id.';
COMMENT ON COLUMN public.teams.livery_version IS
  '#5115: goes up on every save of look or country; 0 = the team never chose. Guards against two saves at once.';
COMMENT ON COLUMN public.teams.team_nationality_code IS
  '#3984: the team''s country. The first choice applies at once. Display only.';
COMMENT ON COLUMN public.teams.team_nationality_pending_code IS
  '#3984: a later change of country, waiting for team_nationality_pending_from_season.';
COMMENT ON COLUMN public.teams.manager_nationality_code IS
  '#3984: the manager''s own country. Can always be changed. Display only.';

INSERT INTO public.app_config (key, value, description)
VALUES
  (
    'team_identity_5115',
    '"off"'::jsonb,
    'Stage flag (off|beta|on) for #5115: the team look page (colours, wordmark, letter mark, jersey, glasses, country) and team marks in lists. Display only. Owner-only flip.'
  )
ON CONFLICT (key) DO NOTHING;
