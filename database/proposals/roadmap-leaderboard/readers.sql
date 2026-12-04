-- #9108 · FORSLAG (ikke en migration): ranglistens laesere oven paa
-- database/2026-12-04-9108-roadmap-contribution-log.sql. Koeres kun i det isolerede testmiljoe
-- (scripts/roadmap-leaderboard/contribution-log.pg.test.mjs), indtil ranglisten selv faar go.
-- Ejer 4/12: ophav og stemmeniveau maa godt kunne udledes af aendrede totaler (ingen afboedning).
BEGIN;
-- 5. Offentlig laeser: kun navn + fire tal. Ingen enkeltstemmer, tidspunkter eller ophav.
-- p_period: 'season' (aktiv saeson) eller 'all'.
CREATE OR REPLACE FUNCTION public.roadmap_contributions(p_period text DEFAULT 'season')
RETURNS TABLE(handle text, rated integer, shipped integer, strong integer, authored integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE chosen integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_period NOT IN ('season','all') THEN RAISE EXCEPTION 'Invalid period' USING ERRCODE = '22023'; END IF;
  chosen := CASE WHEN p_period = 'season' THEN roadmap_contrib.current_season() END;
  RETURN QUERY
  WITH dated AS (
    SELECT h.user_id, h.item_id, '-infinity'::timestamptz AS at, NULL::integer AS season FROM roadmap_contrib.history_rating h
    UNION ALL
    SELECT o.user_id, o.item_id, o.observed_at, o.season FROM roadmap_contrib.vote_observation o WHERE o.idea_score IS NOT NULL
    UNION ALL
    SELECT lv.user_id, lv.item_id, l.live_at, l.season FROM roadmap_contrib.launch_vote lv
      JOIN roadmap_contrib.launch l USING (item_id) WHERE lv.idea_score IS NOT NULL
  ), first_rating AS (
    SELECT DISTINCT ON (user_id, item_id) user_id, season FROM dated ORDER BY user_id, item_id, at, season
  ), credits(user_id, season, has_season, rated, shipped, strong, authored) AS (
    SELECT f.user_id, f.season, f.season IS NOT NULL, 1, 0, 0, 0 FROM first_rating f
    UNION ALL
    SELECT lv.user_id, l.season, true, 0, lv.rated_before_live::int, lv.supported_before_live::int, 0
      FROM roadmap_contrib.launch_vote lv JOIN roadmap_contrib.launch l USING (item_id)
      WHERE lv.rated_before_live
    UNION ALL
    SELECT a.author, l.season, true, 0, 0, 0, 1
      FROM roadmap_contrib.launch_author a JOIN roadmap_contrib.launch l USING (item_id)
  ), names AS (
    SELECT DISTINCT ON (t.user_id) t.user_id, trim(t.manager_name) AS name FROM public.teams t
    WHERE t.is_ai = false AND t.is_bank IS NOT TRUE AND t.retired_at IS NULL
    ORDER BY t.user_id, t.id
  )
  SELECT n.name, sum(c.rated)::integer, sum(c.shipped)::integer, sum(c.strong)::integer, sum(c.authored)::integer
  FROM credits c JOIN names n ON n.user_id = c.user_id
  WHERE (chosen IS NULL OR (c.has_season AND c.season = chosen))
    AND n.name IS NOT NULL AND length(n.name) BETWEEN 1 AND 60 AND n.name !~ '[@<>[:cntrl:]]'
  -- Pr. manager (user_id), ikke pr. navn: managernavne er ikke unikke.
  GROUP BY n.user_id, n.name
  HAVING sum(c.rated) + sum(c.shipped) + sum(c.strong) + sum(c.authored) > 0
  ORDER BY n.name COLLATE "C", n.user_id;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA roadmap_contrib FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.roadmap_contributions(text) FROM PUBLIC, anon, authenticated;
-- secdef-lint: allow roadmap_contributions (kun navn + fire summer; ingen private kolonner; kraever login)
GRANT EXECUTE ON FUNCTION public.roadmap_contributions(text) TO authenticated;

-- 6. Spillerens egne tal (privat): samme summer for den indloggede manager alene,
-- inkl. anonyme egne idéer. Viser aldrig hvilke idéer.
CREATE OR REPLACE FUNCTION public.roadmap_my_contributions(p_period text DEFAULT 'season')
RETURNS TABLE(rated integer, shipped integer, strong integer, authored integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE me uuid := auth.uid(); chosen integer;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_period NOT IN ('season','all') THEN RAISE EXCEPTION 'Invalid period' USING ERRCODE = '22023'; END IF;
  chosen := CASE WHEN p_period = 'season' THEN roadmap_contrib.current_season() END;
  RETURN QUERY
  WITH dated AS (
    SELECT h.item_id, '-infinity'::timestamptz AS at, NULL::integer AS season FROM roadmap_contrib.history_rating h WHERE h.user_id = me
    UNION ALL SELECT o.item_id, o.observed_at, o.season FROM roadmap_contrib.vote_observation o WHERE o.user_id = me AND o.idea_score IS NOT NULL
    UNION ALL SELECT lv.item_id, l.live_at, l.season FROM roadmap_contrib.launch_vote lv JOIN roadmap_contrib.launch l USING (item_id)
      WHERE lv.user_id = me AND lv.idea_score IS NOT NULL
  ), first_rating AS (SELECT DISTINCT ON (item_id) season FROM dated ORDER BY item_id, at, season)
  SELECT
    (SELECT count(*)::integer FROM first_rating f WHERE chosen IS NULL OR f.season = chosen),
    (SELECT count(*)::integer FROM roadmap_contrib.launch_vote lv JOIN roadmap_contrib.launch l USING (item_id)
       WHERE lv.user_id = me AND lv.rated_before_live AND (chosen IS NULL OR l.season = chosen)),
    (SELECT count(*)::integer FROM roadmap_contrib.launch_vote lv JOIN roadmap_contrib.launch l USING (item_id)
       WHERE lv.user_id = me AND lv.supported_before_live AND (chosen IS NULL OR l.season = chosen)),
    (SELECT count(*)::integer FROM roadmap_contrib.launch_author a JOIN roadmap_contrib.launch l USING (item_id)
       WHERE a.author = me AND (chosen IS NULL OR l.season = chosen));
END $$;
REVOKE ALL ON FUNCTION public.roadmap_my_contributions(text) FROM PUBLIC, anon, authenticated;
-- secdef-lint: allow roadmap_my_contributions (kun egne summer via auth.uid(); kraever login)
GRANT EXECUTE ON FUNCTION public.roadmap_my_contributions(text) TO authenticated;
COMMIT;
