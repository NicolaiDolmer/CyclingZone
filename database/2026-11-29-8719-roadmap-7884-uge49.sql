-- =============================================================================
-- 2026-11-29 · #8719 · roadmap: "Angrib på" (#7884) til uge 49
-- =============================================================================
-- Ejer 29/11 aften (AskUserQuestion + FØR/EFTER "Ja, sådan"): #8835 merges slukket i aften,
-- men holdenes jagt, træthed og kalibrering (trin 5/6/8) er ikke bygget, så tænding mandag
-- 30/11 er ikke mulig. Kun roadmap_items; bundet til id OG issue_ref; idempotent; stemmer
-- røres ikke. Apply post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r29c$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('f0427fcb-97ec-49f9-b8bd-7f13d29aa956'::uuid, 7884, '2026-W49')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.horizon IS DISTINCT FROM v.horizon;

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r29c$;

COMMIT;
