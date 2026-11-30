-- =============================================================================
-- 2026-11-30 · #8719 · roadmap: luft til uforudsete ting (ejer, ét punkt ad gangen)
-- =============================================================================
-- Ejer 30/11 nat (AskUserQuestion + FØR/EFTER "Ja, sådan"): 14 punkter får ny horisont,
-- #7715 tilbage til idé. Leverede punkter markeres separat efter prod-bevis.
-- Kun roadmap_items; bundet til id OG issue_ref; idempotent; stemmer røres ikke.
-- Apply post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r30$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('5cd73cc7-0ec5-466d-8e45-200331487027'::uuid, 8045, '2026-W49'),
    ('47ddbb1b-cdb3-4833-b6c9-93ef6ae5e127'::uuid, 7866, '2026-W49'),
    ('8d78f78d-8b56-4ed8-92f3-401e8e28d2e1'::uuid, 8458, '2026-W49'),
    ('00006149-0000-4000-8000-000000000010'::uuid, 5101, '2026-W50'),
    ('f2a8f9e0-a08e-4bce-9c25-5164d74d5b0d'::uuid, 8449, '2026-W50'),
    ('be209aca-1d49-4a42-be8d-92d30d28c48d'::uuid, 8282, '2026-W50'),
    ('00006149-0000-4000-8000-000000000011'::uuid, 5574, '2026-W51'),
    ('21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 7417, '2026-W51'),
    ('00005387-0000-4000-8000-000000000201'::uuid, 3813, '2026-W51'),
    ('00006149-0000-4000-8000-000000000036'::uuid, 1833, '2026-W51'),
    ('8db9e66b-4bfa-4a50-9996-82e59629c6b9'::uuid, 6584, 'season_6'),
    ('00005387-0000-4000-8000-000000000222'::uuid, 5113, 'q1_2027'),
    ('3c94ff23-15a4-47c0-9387-21f3e12beb8d'::uuid, 5113, 'q1_2027'),
    ('f8aa4a4c-ae9d-49d3-9fe2-d995dae92ba5'::uuid, 5950, 'season_7')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.horizon IS DISTINCT FROM v.horizon;

  -- #7715 tilbage til idé: gammel regel fravalgt (ejer 12/11 + 16/11), erstatning ikke designet.
  UPDATE public.roadmap_items AS r
  SET status = 'active', horizon = 'unscheduled', updated_at = now()
  WHERE r.id = '32c69b8f-71a9-4a0c-844f-31fb92e60cba'::uuid AND r.issue_ref = 7715
    AND r.status <> 'shipped' AND (r.status IS DISTINCT FROM 'active' OR r.horizon IS DISTINCT FROM 'unscheduled');

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r30$;

COMMIT;
