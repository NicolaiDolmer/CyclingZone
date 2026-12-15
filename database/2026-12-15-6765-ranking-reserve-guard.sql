-- #6765 PR 1: ranglistens reserve (de gamle matviews) bag en ny, SLUKKET
-- kontakt ranking_reserve_guard_6765. Fable-dom og design: issue #6765
-- (kommentarerne 15/12). Kadencen er uaendret; denne fil goer kun to ting:
--
-- 1) KONTAKTEN. app_config-raekken oprettes slukket ("off"). Kun ejeren taender.
--
-- 2) VARIGT LAESEFEJL-SIGNAL. I dag ligger noedvejens hold efter en fejlet
--    laesning i skyggetabellerne kun i hukommelsen pr. backend-klient
--    (backend/lib/rankingRead7664.js), saa cron og andre processer ser det
--    ikke. ranking_shadow_read_failures_6765 er een raekke (id = 1), som
--    note_ranking_shadow_read_failure_6765 opdaterer ved en fejlet laesning.
--    get_ranking_reserve_state_6765 giver kildevalget i et kald:
--      - om reserven er kvitteret ren (ingen ventende aendringer siden sidste
--        fuldfoerte refresh, samme definition som get_ranking_refresh_work_state),
--      - hvor gammel den aeldste ventende aendring er (reservens tidsstempel),
--      - om et laesefejl-hold er aktivt lige nu.
--    Kontakten slukket: backenden kalder ingen af funktionerne.
--
-- ADDITIV OG IDEMPOTENT. Ingen eksisterende data aendres eller slettes.
-- Applies post-merge af auto-migrate.yml (#2642); aldrig foer merge.
-- DEPLOY-RAEKKEFOELGE: backenden kan naa prod foer migrationen. Kontakt-raekken
-- findes da ikke (= slukket), saa intet nyt kaldes.
--
-- POST-VERIFY (read-only, efter apply):
--   SELECT value FROM public.app_config WHERE key='ranking_reserve_guard_6765'; -- "off"
--   SELECT to_regprocedure('public.get_ranking_reserve_state_6765(timestamptz)') IS NOT NULL; -- true
--   SELECT to_regprocedure('public.note_ranking_shadow_read_failure_6765(text,integer,timestamptz)') IS NOT NULL; -- true
--   BEGIN READ ONLY; SET LOCAL ROLE service_role; SELECT public.get_ranking_reserve_state_6765(); COMMIT;
--     -- et objekt med legacy_pending (boolean) og read_failure_hold=false
--
-- Rollback (i een godkendt migration):
--   DROP FUNCTION IF EXISTS public.get_ranking_reserve_state_6765(timestamptz);
--   DROP FUNCTION IF EXISTS public.note_ranking_shadow_read_failure_6765(text,integer,timestamptz);
--   DROP TABLE IF EXISTS public.ranking_shadow_read_failures_6765;
--   DELETE FROM public.app_config WHERE key='ranking_reserve_guard_6765';
--   Slukkes kontakten foerst, kalder backenden ikke funktionerne, saa
--   raekkefoelgen backend/DB er ligegyldig.
--
-- Refs #6765 #7664
-- data-api-access: {"table":"public.ranking_shadow_read_failures_6765","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Internal ranking source selection: durable shadow read-failure signal shared by API and cron processes"}
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

INSERT INTO public.app_config (key, value)
VALUES ('ranking_reserve_guard_6765', '"off"'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.ranking_shadow_read_failures_6765 (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  failure_count bigint NOT NULL DEFAULT 0,
  first_failed_at timestamptz,
  last_failed_at timestamptz,
  hold_until timestamptz,
  last_path text
);
ALTER TABLE public.ranking_shadow_read_failures_6765 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ranking_shadow_read_failures_6765 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.ranking_shadow_read_failures_6765 TO service_role;

-- Een fejlet laesning: taeller op og forlaenger holdet (aldrig kortere end et
-- allerede aktivt hold). p_now injiceres af backenden (AGENTS regel 16), saa
-- holdet maales paa samme ur som kildevalget; NULL = databasens ur.
-- Holdet slutter dog aldrig senere end en time efter databasens eget ur: et
-- klient-ur, der gaar forkert (eller er langt i fremtiden), kan ikke laase
-- reserven fast i laengere tid. Loftet maales derfor aldrig paa p_now.
-- Databasens ur er clock_timestamp(). Kun tests styrer det (AGENTS regel 16)
-- med sessionsindstillingen cz.ranking_reserve_db_clock_6765; prod saetter den
-- aldrig, og PostgREST kan ikke saette den. Den flytter kun loftet, og en
-- forbindelse med raa SQL kan allerede skrive tabellen direkte.
CREATE OR REPLACE FUNCTION public.note_ranking_shadow_read_failure_6765(
  p_path text DEFAULT NULL, p_hold_seconds integer DEFAULT 300, p_now timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE
  v_db_now timestamptz := coalesce(
    nullif(current_setting('cz.ranking_reserve_db_clock_6765', true), '')::timestamptz, clock_timestamp());
  v_now timestamptz := coalesce(p_now, v_db_now);
  v_hold interval := make_interval(secs => least(greatest(coalesce(p_hold_seconds, 300), 0), 3600));
  v_hold_cap timestamptz := v_db_now + interval '1 hour';
  r public.ranking_shadow_read_failures_6765%ROWTYPE;
BEGIN
  INSERT INTO public.ranking_shadow_read_failures_6765 AS f
    (id, failure_count, first_failed_at, last_failed_at, hold_until, last_path)
  VALUES (1, 1, v_now, v_now, least(v_now + v_hold, v_hold_cap), left(p_path, 64))
  ON CONFLICT (id) DO UPDATE SET
    failure_count = f.failure_count + 1,
    first_failed_at = coalesce(f.first_failed_at, v_now),
    last_failed_at = v_now,
    hold_until = least(greatest(coalesce(f.hold_until, v_now + v_hold), v_now + v_hold), v_hold_cap),
    last_path = left(p_path, 64)
  RETURNING * INTO r;
  RETURN jsonb_build_object('failure_count', r.failure_count, 'hold_until', r.hold_until);
END;
$$;
REVOKE ALL ON FUNCTION public.note_ranking_shadow_read_failure_6765(text,integer,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.note_ranking_shadow_read_failure_6765(text,integer,timestamptz) TO service_role;

-- Reservens tilstand + laesefejl-holdet i et laesekald (ingen laase).
-- legacy_pending bruger samme definition som get_ranking_refresh_work_state.
-- Mangler dirty_since ved ventende arbejde, regnes alderen fra sidste
-- fuldfoerte refresh (lover aldrig mere, end reserven indeholder).
CREATE OR REPLACE FUNCTION public.get_ranking_reserve_state_6765(p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public,pg_temp AS $$
  SELECT jsonb_build_object(
    'legacy_pending', w.requested_version > w.completed_version,
    'legacy_pending_age_ms', CASE WHEN w.requested_version > w.completed_version
      THEN greatest(0, extract(epoch FROM (p_now - coalesce(w.dirty_since, w.last_completed_at, p_now))) * 1000) ELSE 0 END,
    'legacy_last_completed_at', w.last_completed_at,
    'read_failure_hold', coalesce(f.hold_until > p_now, false),
    'read_failure_count', coalesce(f.failure_count, 0),
    'read_failure_last_at', f.last_failed_at)
  FROM public.ranking_refresh_work_state w
  LEFT JOIN public.ranking_shadow_read_failures_6765 f ON f.id = 1
  WHERE w.matview_group = 'ranking';
$$;
REVOKE ALL ON FUNCTION public.get_ranking_reserve_state_6765(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranking_reserve_state_6765(timestamptz) TO service_role;

COMMIT;
