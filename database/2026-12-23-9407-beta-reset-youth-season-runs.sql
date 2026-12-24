-- Refs #9407, #8931. Beta-nulstillingen sletter ogsaa ungdomsgruppernes koersler
-- (youth_season_runs) sammen med saesonerne.
--
-- Tabellen fra #8931 har en NOT NULL-noegle til seasons uden ON DELETE, saa dens raekker
-- skal vaere vaek, foer seasons kan slettes. service_role maa med vilje ikke slette i den,
-- saa det sker her, i samme transaktion som saesonerne. En koersel (planen og det, der kan
-- fortrydes) giver ingen mening uden sin saeson. Fejler sletningen af seasons, rulles alt
-- tilbage, og koerslen staar uroert.
--
-- Funktionen er den fra 2026-12-16-9407-beta-reset-cutover-receipts.sql med een linje mere.
-- Migrationen sletter intet. Kun et kald til funktionen goer, og det eneste kald er
-- resetBetaSeasons i backend/lib/betaResetService.js. Tabellens rettigheder er uaendrede.
-- Idempotent: CREATE OR REPLACE og gentagne grants. Laaser ingen tabel.
-- Rollback: koer 2026-12-16-9407-beta-reset-cutover-receipts.sql igen.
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
  DELETE FROM public.youth_season_runs WHERE season_id IS NOT NULL;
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
--   SELECT prosecdef, proacl::text, prosrc LIKE '%youth_season_runs%' AS sletter_koersler FROM pg_proc
--    WHERE oid = 'public.delete_seasons_for_beta_reset(boolean)'::regprocedure;
--   -- forventet: t, EXECUTE kun til ejeren og service_role, og t
