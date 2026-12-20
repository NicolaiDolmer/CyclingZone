-- #9516 · Visningsvalg flettes atomisk pr. nøgle.
--
-- Før: backenden læste hele rækken, flettede i JS og skrev hele rækken tilbage. To
-- samtidige skrivninger til forskellige nøgler (to enheder, to faner) kunne derfor
-- tabe den ene. Og en enhed med en forældet kopi af en kolonneliste kunne overskrive
-- et valg, en anden enhed lige havde gemt (Codex-kontrol af PR #9516).
--
-- Nu: én funktion låser brugerens række, tjekker eventuelt at de nøgler, der skrives,
-- stadig har den værdi, klienten byggede sin ændring på, og fletter kun de sendte
-- nøgler ind med jsonb `||`. Passer værdien ikke, skrives intet, og den aktuelle række
-- sendes tilbage, så klienten kan lægge sin ændring oven på den.
--
-- ADDITIV OG IDEMPOTENT. Applies post-merge af auto-migrate.yml (#2642).
-- DEPLOY-RAEKKEFOELGE: backend kan naa prod foer migrationen; den falder da tilbage til
-- den gamle læs-flet-skriv (PGRST202/42883 håndteres i backend/lib/userUiPrefs.js).
--
-- Kun service_role må kalde funktionen; den kører med kalderens rettigheder.
--
-- POST-VERIFY (read-only, efter apply):
--   1. SELECT proname, prosecdef FROM pg_proc WHERE proname = 'merge_user_ui_prefs';  -- 1 række, false
--   2. SELECT has_function_privilege('anon', 'public.merge_user_ui_prefs(uuid, jsonb, jsonb)', 'EXECUTE'),
--             has_function_privilege('authenticated', 'public.merge_user_ui_prefs(uuid, jsonb, jsonb)', 'EXECUTE'),
--             has_function_privilege('service_role', 'public.merge_user_ui_prefs(uuid, jsonb, jsonb)', 'EXECUTE');
--      -- false, false, true
--
-- Rollback: DROP FUNCTION IF EXISTS public.merge_user_ui_prefs(uuid, jsonb, jsonb);
--
-- Refs #9329 #9516

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.merge_user_ui_prefs(
  p_user_id uuid,
  p_patch jsonb,
  p_expected jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_prefs jsonb;
  v_key text;
  v_want jsonb;
BEGIN
  IF p_user_id IS NULL OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'merge_user_ui_prefs: user and an object patch are required' USING ERRCODE = '22023';
  END IF;
  IF p_expected IS NOT NULL AND jsonb_typeof(p_expected) <> 'object' THEN
    RAISE EXCEPTION 'merge_user_ui_prefs: expected must be an object' USING ERRCODE = '22023';
  END IF;

  -- Rækken findes efter denne linje. Et samtidigt kald venter her, til det første er færdigt.
  INSERT INTO public.user_ui_prefs (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  SELECT prefs INTO v_prefs FROM public.user_ui_prefs WHERE user_id = p_user_id FOR UPDATE;

  -- JSON null i p_expected = nøglen må ikke være gemt endnu.
  IF p_expected IS NOT NULL THEN
    FOR v_key, v_want IN SELECT key, value FROM jsonb_each(p_expected) LOOP
      IF (v_prefs -> v_key) IS DISTINCT FROM NULLIF(v_want, 'null'::jsonb) THEN
        RETURN jsonb_build_object('applied', false, 'prefs', v_prefs);
      END IF;
    END LOOP;
  END IF;

  UPDATE public.user_ui_prefs
     SET prefs = prefs || p_patch, updated_at = now()
   WHERE user_id = p_user_id
  RETURNING prefs INTO v_prefs;
  RETURN jsonb_build_object('applied', true, 'prefs', v_prefs);
END;
$$;

REVOKE ALL ON FUNCTION public.merge_user_ui_prefs(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_user_ui_prefs(uuid, jsonb, jsonb) TO service_role;

COMMENT ON FUNCTION public.merge_user_ui_prefs(uuid, jsonb, jsonb) IS
  '#9516: merges allowlisted display choices into user_ui_prefs per key in one locked step; '
  'with p_expected it writes only if those keys still hold the expected values. service_role only.';

NOTIFY pgrst, 'reload schema';

COMMIT;
