-- =============================================================================
-- 2026-12-01 · #8719 · roadmap efter ejerens prioritering 30/11 (pejlemærker)
-- =============================================================================
-- Ejer 30/11 (AskUserQuestion, ét punkt ad gangen; svarene står på hvert issue):
--  - #961 #1833 #3984 #7708: fra sæson 6 til idé uden dato.
--  - #6950 (catch-up for små hold): droppet og fjernes fra roadmappet.
--  - #8531 #8545 (daglig aldring, XP fra potentiale): uge 50, samlet måling og én dom.
--  - #6522 (dashboard markerer nye resultater): uge 51.
--  - #8085 (Pro 2.0): design uge 50, byg uge 51 + januar uge 1, live før udgivelsen.
--  - #8549 (ugeblokke): står som leveret, men ligger bag W1 v2, der kun er på beta.
--    Tilbage til "i gang" uge 49; tændes for alle 3/12, hvis beta er ren (forkert info fjernes).
--  - #8931 (fulde ungdomsfelter): reparationen er kørt 30/11, resten (PR3-6) uge 49-50.
--
-- Kun roadmap_items; bundet til id OG issue_ref; idempotent; stemmer røres ikke.
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r0112$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  -- 1. Fra sæson 6 til idé (spillerne kan stemme).
  UPDATE public.roadmap_items AS r
  SET status = 'active', horizon = 'unscheduled', updated_at = now()
  FROM (VALUES
    ('7bc4bac9-b963-4397-b613-096961ec073c'::uuid, 961),
    ('00006149-0000-4000-8000-000000000036'::uuid, 1833),
    ('82633b11-42ed-4f5c-998e-e9452b68b564'::uuid, 3984),
    ('5ac54f2e-3e98-4428-a0c3-0ca4b390dd66'::uuid, 7708)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue
    AND (r.status IS DISTINCT FROM 'active' OR r.horizon IS DISTINCT FROM 'unscheduled');

  -- 2. Droppet: fjernes fra roadmappet (arkiveres, stemmer bevares).
  UPDATE public.roadmap_items AS r
  SET status = 'archived', updated_at = now()
  WHERE r.id = '2cfd878d-9844-42e0-a74a-675fc8fdd3b3'::uuid AND r.issue_ref = 6950
    AND r.status IS DISTINCT FROM 'archived';

  -- 3. Nye datoer (planlagt).
  UPDATE public.roadmap_items AS r
  SET status = 'planned', horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid, 8531, '2026-W50'),
    ('30ce0463-9ead-4b81-8a06-fd1cd9306137'::uuid, 8545, '2026-W50'),
    ('1dd1f0cb-a36d-4a1c-8c44-d9d5a77b56f3'::uuid, 6522, '2026-W51'),
    ('f1ec6081-0f40-4af3-87bb-6022c11a8fcc'::uuid, 8085, '2027-W01')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue
    AND (r.status IS DISTINCT FROM 'planned' OR r.horizon IS DISTINCT FROM v.horizon);

  -- 4. I gang i uge 49.
  UPDATE public.roadmap_items AS r
  SET status = 'in_progress', shipped_at = NULL, horizon = '2026-W49', updated_at = now()
  FROM (VALUES
    ('c460f604-5748-4d91-888c-e406e7ddcf29'::uuid, 8549),
    ('b2161f31-1acc-4b99-8816-9435194f3b76'::uuid, 8931)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue
    AND (r.status IS DISTINCT FROM 'in_progress' OR r.horizon IS DISTINCT FROM '2026-W49');

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r0112$;

COMMIT;
