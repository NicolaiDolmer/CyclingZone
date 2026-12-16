-- Refs #9407. Lader beta-nulstillingen slette saesonerne sammen med saesonskiftets
-- kvitteringer.
--
-- De tre tabeller fra #9302 har NOT NULL-noegler til seasons uden ON DELETE, saa
-- deres raekker skal vaere vaek, foer seasons kan slettes. De er med vilje lukket
-- for service_role, saa backenden kan ikke slette direkte.
--
-- Kvitteringerne og saesonerne slettes i SAMME transaktion. readiness.opened_at
-- holder traeningen aaben for en udgivet saeson; slettes kvitteringen, mens
-- saesonen bliver staaende, lukker traeningen. Fejler sletningen af seasons, rulles
-- alt tilbage, og kvitteringerne staar uroert.
--
-- p_check_only = true laeser kun (antal saesoner) og bruges af backenden til at
-- stoppe en nulstilling, foer den roerer noget, hvis funktionen mangler.
--
-- service_role kan i forvejen slette seasons; funktionen giver kun adgang til de
-- tre lukkede tabeller i netop denne ene handling. Tabellernes egne rettigheder er
-- uaendrede.
--
-- Migrationen sletter intet. Kun et kald til funktionen goer, og det eneste kald
-- er resetBetaSeasons i backend/lib/betaResetService.js.
-- Idempotent: CREATE OR REPLACE og gentagne grants.
-- Rollback: DROP FUNCTION public.delete_seasons_for_beta_reset(boolean);
BEGIN;
SET LOCAL lock_timeout = '3s';

-- WHERE er altid sand (noeglerne er NOT NULL), men kraeves: API-sessioner kan
-- afvise DELETE uden WHERE, ogsaa inde i en funktion.
CREATE OR REPLACE FUNCTION public.delete_seasons_for_beta_reset(p_check_only boolean DEFAULT false)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  deleted integer;
BEGIN
  IF p_check_only THEN
    RETURN (SELECT count(*)::integer FROM public.seasons);
  END IF;
  DELETE FROM public.season_cutover_board_replay WHERE season_id IS NOT NULL;
  DELETE FROM public.global_rank_rollover_claims WHERE completed_season_id IS NOT NULL;
  DELETE FROM public.season_cutover_readiness WHERE from_season_id IS NOT NULL;
  DELETE FROM public.seasons WHERE id IS NOT NULL;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_seasons_for_beta_reset(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_seasons_for_beta_reset(boolean) TO service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;

-- POST-VERIFY (kun laesning, efter apply):
--   SELECT prosecdef, proacl::text FROM pg_proc
--    WHERE oid = 'public.delete_seasons_for_beta_reset(boolean)'::regprocedure;
--   -- forventet: t, og EXECUTE kun til ejeren og service_role
