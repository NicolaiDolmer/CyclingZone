-- #9116 · Gemte filtre på kontoen (Pro), så de følger spilleren på alle enheder
-- og kan bruges på Rytterdatabasen, Auktioner og Transfermarkedet.
--
-- Ejer 3/12 (Discord) + 4/12 (billede-go): "fælles liste + stille flytning".
-- v1 (#4649) gemte kun i browserens localStorage. Klienten flytter de lokale
-- filtre hertil via POST /api/me/saved-filters/import (idempotent på client_id).
--
-- Kun backenden læser og skriver (GET/POST/DELETE /api/me/saved-filters), og
-- kun filternøgler på serverens allowlist (backend/lib/userSavedFilters.js)
-- gemmes. Pro håndhæves i backenden ved oprettelse.
--
-- Loftet (10 pr. bruger) håndhæves HER af en trigger under en advisory lock pr.
-- bruger, så to enheder der gemmer samtidig ikke kan komme over loftet.
--
-- ADDITIV OG IDEMPOTENT. Applies post-merge af auto-migrate.yml (#2642).
-- DEPLOY-RAEKKEFOELGE: backend kan naa prod foer migrationen; GET svarer da
-- { available: false } og klienten beholder sin lokale liste (42P01/PGRST205).
--
-- RLS: enabled, INGEN policy, kun service_role. Klienten laeser/skriver aldrig
-- tabellen direkte.
--
-- POST-VERIFY (read-only, efter apply):
--   1. SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_saved_filters'::regclass;  -- true
--   2. SELECT grantee, privilege_type FROM information_schema.role_table_grants
--       WHERE table_schema = 'public' AND table_name = 'user_saved_filters';  -- kun service_role (+ postgres)
--   3. SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.user_saved_filters'::regclass AND NOT tgisinternal;
--       -- user_saved_filters_limit
--
-- Rollback: DROP TABLE IF EXISTS public.user_saved_filters;
--           DROP FUNCTION IF EXISTS public.user_saved_filters_enforce_limit();
--
-- Refs #9116
-- data-api-access: {"table":"public.user_saved_filters","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE","DELETE"]},"reason":"Per-user saved rider filters (Pro); only the backend /api/me/saved-filters routes read and write them"}

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.user_saved_filters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Det lokale id ("f-...") fra v1's localStorage. Gør flytningen idempotent:
  -- samme filter sendt to gange giver én række.
  client_id text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_saved_filters_name_trimmed CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 50),
  CONSTRAINT user_saved_filters_filters_is_object CHECK (jsonb_typeof(filters) = 'object'),
  CONSTRAINT user_saved_filters_filters_size CHECK (octet_length(filters::text) <= 4096),
  CONSTRAINT user_saved_filters_client_id_len CHECK (client_id IS NULL OR char_length(client_id) BETWEEN 1 AND 64)
);

-- Samme navn to gange (uden hensyn til store/små bogstaver) afvises, som i v1.
CREATE UNIQUE INDEX IF NOT EXISTS user_saved_filters_name_uniq
  ON public.user_saved_filters (user_id, lower(name));

CREATE UNIQUE INDEX IF NOT EXISTS user_saved_filters_client_uniq
  ON public.user_saved_filters (user_id, client_id)
  WHERE client_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.user_saved_filters_enforce_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Én bruger ad gangen: en samtidig indsættelse venter her, til den første er
  -- committet, og tæller derefter med den nye række.
  PERFORM pg_advisory_xact_lock(hashtextextended('user_saved_filters:' || NEW.user_id::text, 0));
  IF (SELECT count(*) FROM public.user_saved_filters WHERE user_id = NEW.user_id) >= 10 THEN
    RAISE EXCEPTION 'saved filter limit reached'
      USING ERRCODE = 'P0001', HINT = 'saved_filters_limit';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.user_saved_filters_enforce_limit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS user_saved_filters_limit ON public.user_saved_filters;
CREATE TRIGGER user_saved_filters_limit
  BEFORE INSERT ON public.user_saved_filters
  FOR EACH ROW EXECUTE FUNCTION public.user_saved_filters_enforce_limit();

ALTER TABLE public.user_saved_filters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_saved_filters FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_saved_filters TO service_role;

COMMENT ON TABLE public.user_saved_filters IS
  '#9116: per-user saved rider filters (Pro), shared by riders, auctions and transfers. '
  'Allowlisted keys in backend/lib/userSavedFilters.js. Max 10 per user (trigger). service_role only.';

NOTIFY pgrst, 'reload schema';

COMMIT;
