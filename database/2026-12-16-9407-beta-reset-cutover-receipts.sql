-- Refs #9407. Lader beta-nulstillingen rydde saesonskiftets kvitteringer.
--
-- De tre tabeller fra #9302 har NOT NULL-noegler til seasons uden ON DELETE, saa
-- deres raekker skal vaere vaek, foer seasons kan slettes. De er med vilje lukket
-- for service_role, saa backenden kan ikke slette direkte. Funktionen giver kun
-- netop den ene handling; tabellernes egne rettigheder er uaendrede.
--
-- Migrationen sletter intet. Kun et kald til funktionen goer, og det eneste kald
-- er resetBetaSeasons i backend/lib/betaResetService.js.
-- Idempotent: CREATE OR REPLACE og gentagne grants.
-- Rollback: DROP FUNCTION public.clear_season_cutover_receipts_for_beta_reset();
BEGIN;
SET LOCAL lock_timeout = '3s';

-- WHERE er altid sand (noeglerne er NOT NULL), men kraeves: API-sessioner kan
-- afvise DELETE uden WHERE, ogsaa inde i en funktion.
CREATE OR REPLACE FUNCTION public.clear_season_cutover_receipts_for_beta_reset()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.season_cutover_board_replay WHERE season_id IS NOT NULL;
  DELETE FROM public.global_rank_rollover_claims WHERE completed_season_id IS NOT NULL;
  DELETE FROM public.season_cutover_readiness WHERE from_season_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_season_cutover_receipts_for_beta_reset() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_season_cutover_receipts_for_beta_reset() TO service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;

-- POST-VERIFY (kun laesning, efter apply):
--   SELECT prosecdef, proacl::text FROM pg_proc
--    WHERE oid = 'public.clear_season_cutover_receipts_for_beta_reset()'::regprocedure;
--   -- forventet: t, og EXECUTE kun til ejeren og service_role
