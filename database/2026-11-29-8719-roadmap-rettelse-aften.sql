-- =============================================================================
-- 2026-11-29 · #8719 · roadmap-rettelse aften: #7715 og #7644 tændes ikke i dag
-- =============================================================================
-- Ejer 29/11 aften (AskUserQuestion + FØR/EFTER-billede "Ja, sådan"): Fable-gentjek 29/11
-- fandt #7644 og #7715 IKKE KLAR, så datoen 29/11 (sat i #8903) var forkert.
-- #7715 -> uge 50, #7644 -> uge 49. Kun roadmap_items; bundet til id OG issue_ref;
-- idempotent; stemmer røres ikke. Apply post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r29b$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('32c69b8f-71a9-4a0c-844f-31fb92e60cba'::uuid, 7715, '2026-W50'),
    ('b2df9553-d363-4355-abb3-eef468de04a0'::uuid, 7644, '2026-W49')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.horizon IS DISTINCT FROM v.horizon;

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r29b$;

COMMIT;
