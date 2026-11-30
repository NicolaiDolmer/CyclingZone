-- =============================================================================
-- 2026-11-30 · #8719 · roadmap: leverede punkter markeres (ejer-go 30/11)
-- =============================================================================
-- Ejer 30/11 (AskUserQuestion): #8604 prognose-trend (tændt 29/11, kører dagligt),
-- #8386 taktik på telefonen (alle dele set virke i prod 30/11, issue lukket),
-- #8343 mellemtider i referatet (live 29/11, rettet #8913), #8419 planlægningssiden.
-- Kun roadmap_items; bundet til id OG issue_ref; idempotent; stemmer røres ikke.
-- Apply post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r30b$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  UPDATE public.roadmap_items AS r
  SET status = 'shipped', shipped_at = coalesce(r.shipped_at, now()), beta_soon = false, live_soon = false, updated_at = now()
  FROM (VALUES
    ('a85f958a-c5a9-4fe3-98ed-ab7d1ab09e3c'::uuid, 8604),
    ('727a6196-77bf-4554-957a-f67af973a295'::uuid, 8386),
    ('09bc633a-3835-45f9-a083-b3df758a1294'::uuid, 8343),
    ('a84c7b6b-25b7-4905-a598-6ffc601f1db7'::uuid, 8419)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status IS DISTINCT FROM 'shipped';

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r30b$;

COMMIT;
