-- #9262: vagt + selvhelbredelse for rangliste-skyggen (ejer-valg 7/12).
-- Design + maalt baseline: issue #9262 (kommentar 7/12). Postmortem:
-- .claude/learnings/2026-12-07-ranking-shadow-stale-after-manual-delete.md
--
-- Problemet (Sentry CYCLINGZONE-BW): et manuelt reparationsscript slettede
-- race_results (triggeren lagde et 'race'-delta i koe) og derefter
-- ranking_race_contrib direkte. Da deltaet blev behandlet, var bidragene vaek,
-- saa processoren havde intet at traekke fra. Skyggen kan kun traekke det fra,
-- den selv har bogfoert.
--
-- 1) VAGT. De fem afledte tabeller (ranking_race_contrib, ranking_rider_season,
--    ranking_youth_rider_season, ranking_team_season_ext,
--    ranking_team_race_points) faar en BEFORE ... FOR EACH STATEMENT-trigger.
--    Den tillader kun skrivninger, naar kaldstakken (PG_CONTEXT) gaar gennem
--    apply_ranking_deltas (uanset signatur, saa en fremtidig ekstra parameter
--    ikke fryser ranglisten; Opus-dom 7/12), som er den eneste
--    legitime skriver (ogsaa for 'rebuild' og p_maintenance). Alt andet faar
--    42501 med en vejledning.
--    Kaldstak frem for GUC: en GUC kan saettes af enhver med SET; en
--    ALTER FUNCTION ... SET forsvinder ved naeste CREATE OR REPLACE af
--    processoren (de aeldre 6765-filer goer netop det ved replay) og ville saa
--    blokere processoren; og en GUC i kroppen kraever en kopi af hele
--    processoren. Kaldstakken overlever genudrulning, og processorens krop
--    roeres ikke her. Statement-trigger: én kontrol pr. saetning, ikke pr. raekke.
--    Break-glass (ejer-gated, aldrig i normal drift): i én transaktion
--    ALTER TABLE <tabel> DISABLE TRIGGER ranking_shadow_write_guard ... ENABLE.
--
-- 2) SELVHELBREDELSE. request_ranking_shadow_self_heal(p_differences,p_now) laegger
--    en 'rebuild'-markoer, naar paritetstjekket har fundet 'different'
--    (kaldes af backend/lib/rankingShadowPass.ts, som stadig alarmerer i
--    Sentry). Loft: hoejst én markoer pr. rullende doegn, holdt i DB, saa
--    genstart eller flere backend-instanser ikke kan loebe i ring. Venter en
--    'rebuild' allerede, laegges ingen ny (og loftet bruges ikke). Markoeren
--    nulstiller read-ready (#7664), saa laeserne staar paa matviews (korrekte
--    tal), indtil skyggen er genopbygget (~10 min maalt 7/12).
--
-- ADDITIV OG IDEMPOTENT. Ingen data aendres eller slettes. Applies post-merge
-- af auto-migrate.yml (#2642).
-- DEPLOY-RAEKKEFOELGE: backend kan naa prod foer migrationen; RPC'en mangler
-- da (PGRST202/42883), og passet alarmerer som foer uden selvhelbredelse.
--
-- POST-VERIFY (read-only, efter apply):
--   SELECT tgrelid::regclass FROM pg_trigger WHERE tgname='ranking_shadow_write_guard'; -- 5 raekker
--   SELECT to_regprocedure('public.request_ranking_shadow_self_heal(jsonb,timestamptz)') IS NOT NULL; -- true
--   Koeen draenes stadig (get_ranking_shadow_metrics()->>'queue_length' falder til 0
--   efter naeste resultat) og Railway-loggen viser '[ranking-shadow] pass' uden 42501.
--
-- Rollback: DROP TRIGGER IF EXISTS ranking_shadow_write_guard ON <hver af de fem tabeller>;
--   DROP FUNCTION IF EXISTS public.request_ranking_shadow_self_heal(jsonb,timestamptz);
--   (ranking_shadow_self_heal_log kan blive staaende; den er kun et revisionsspor.)
--
-- Refs #9262 #9231 #6765 #7664
-- data-api-access: {"table":"public.ranking_shadow_self_heal_log","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"sequences":{"public.ranking_shadow_self_heal_log_id_seq":{"anon":[],"authenticated":[],"service_role":["USAGE"]}},"reason":"Internal ranking shadow processor: audit trail and daily cap for automatic rebuilds"}
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.ranking_shadow_write_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE v_stack text;
BEGIN
  GET DIAGNOSTICS v_stack = PG_CONTEXT;
  IF v_stack ~ '(^|\n)PL/pgSQL function (public\.)?apply_ranking_deltas\(' THEN
    RETURN NULL; -- statement-trigger: returvaerdien ignoreres
  END IF;
  RAISE EXCEPTION 'Direct % on %.% is not allowed: rankings are derived and only apply_ranking_deltas writes them (#9262)',
    TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE='42501',
      HINT='Delete or change the source rows (race_results, races, riders) and let the triggers queue the delta, or queue a full rebuild: INSERT INTO public.ranking_dirty_log(kind) VALUES (''rebuild''). See database/templates/manual-repair-script.md.';
END;
$$;
REVOKE ALL ON FUNCTION public.ranking_shadow_write_guard() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE TRIGGER ranking_shadow_write_guard
  BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.ranking_race_contrib
  FOR EACH STATEMENT EXECUTE FUNCTION public.ranking_shadow_write_guard();
CREATE OR REPLACE TRIGGER ranking_shadow_write_guard
  BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.ranking_rider_season
  FOR EACH STATEMENT EXECUTE FUNCTION public.ranking_shadow_write_guard();
CREATE OR REPLACE TRIGGER ranking_shadow_write_guard
  BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.ranking_youth_rider_season
  FOR EACH STATEMENT EXECUTE FUNCTION public.ranking_shadow_write_guard();
CREATE OR REPLACE TRIGGER ranking_shadow_write_guard
  BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.ranking_team_season_ext
  FOR EACH STATEMENT EXECUTE FUNCTION public.ranking_shadow_write_guard();
CREATE OR REPLACE TRIGGER ranking_shadow_write_guard
  BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.ranking_team_race_points
  FOR EACH STATEMENT EXECUTE FUNCTION public.ranking_shadow_write_guard();

CREATE TABLE IF NOT EXISTS public.ranking_shadow_self_heal_log (
  id bigserial PRIMARY KEY,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  dirty_log_id bigint,
  differences jsonb
);
CREATE INDEX IF NOT EXISTS ranking_shadow_self_heal_log_requested_at
  ON public.ranking_shadow_self_heal_log(requested_at);
ALTER TABLE public.ranking_shadow_self_heal_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ranking_shadow_self_heal_log FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.ranking_shadow_self_heal_log TO service_role;
REVOKE ALL ON SEQUENCE public.ranking_shadow_self_heal_log_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SEQUENCE public.ranking_shadow_self_heal_log_id_seq TO service_role;

-- Codex P1 (AGENTS rule 16): the pass injects its execution time (p_now) for the
-- cap and the audit row, as check_ranking_shadow_parity already does for the
-- peak window. NULL = database clock (manual calls).
DROP FUNCTION IF EXISTS public.request_ranking_shadow_self_heal(jsonb);
CREATE OR REPLACE FUNCTION public.request_ranking_shadow_self_heal(p_differences jsonb DEFAULT NULL,p_now timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE v_now timestamptz:=coalesce(p_now,clock_timestamp()); v_last timestamptz; v_marker bigint;
BEGIN
  -- Samme delte trin-laas som kildeskriverne: et samtidigt flagskift (der
  -- toemmer koeen under eksklusiv laas) kan ikke flette sig ind.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('cz-ranking-shadow-stage',0));
  -- Én heal ad gangen, saa loftet ikke kan omgaas af to samtidige kald.
  PERFORM pg_advisory_xact_lock(hashtextextended('cz-ranking-shadow-self-heal',0));
  IF NOT public.ranking_shadow_writes_enabled() THEN
    -- Slukket holder allerede én reparationsmarkoer (ranking_shadow_flag_changed).
    RETURN jsonb_build_object('status','disabled');
  END IF;
  IF EXISTS(SELECT 1 FROM public.ranking_dirty_log WHERE kind='rebuild') THEN
    RETURN jsonb_build_object('status','already-queued');
  END IF;
  SELECT max(requested_at) INTO v_last FROM public.ranking_shadow_self_heal_log;
  IF v_last IS NOT NULL AND v_last>v_now-interval '24 hours' THEN
    RETURN jsonb_build_object('status','capped','last_requested_at',v_last,
      'next_allowed_at',v_last+interval '24 hours');
  END IF;
  INSERT INTO public.ranking_dirty_log(kind) VALUES('rebuild') RETURNING id INTO v_marker;
  INSERT INTO public.ranking_shadow_self_heal_log(requested_at,dirty_log_id,differences)
    VALUES(v_now,v_marker,p_differences);
  RETURN jsonb_build_object('status','queued','marker_id',v_marker::text,'requested_at',v_now);
END;
$$;
REVOKE ALL ON FUNCTION public.request_ranking_shadow_self_heal(jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.request_ranking_shadow_self_heal(jsonb,timestamptz) TO service_role;

DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname='ranking_shadow_write_guard' AND NOT tgisinternal
      AND tgrelid IN ('public.ranking_race_contrib'::regclass,'public.ranking_rider_season'::regclass,
        'public.ranking_youth_rider_season'::regclass,'public.ranking_team_season_ext'::regclass,
        'public.ranking_team_race_points'::regclass))<>5 THEN
    RAISE EXCEPTION '9262 verify: write guard missing on a ranking shadow table';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='apply_ranking_deltas') THEN
    RAISE EXCEPTION '9262 verify: the guard allows public.apply_ranking_deltas, which is missing';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='request_ranking_shadow_self_heal')<>1 THEN
    RAISE EXCEPTION '9262 verify: ambiguous request_ranking_shadow_self_heal overloads';
  END IF;
END
$verify$;
COMMIT;
NOTIFY pgrst,'reload schema';
