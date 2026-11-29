-- =============================================================================
-- 2026-11-28 · #8719 · roadmap efter skiftet: leveret, udskudt, idéer (ejer, kategori for kategori)
-- =============================================================================
-- Ejer 28/11 aften (AskUserQuestion, én kategori ad gangen med billede; svarene står på #8719).
-- Kun roadmap_items. Bundet til id OG issue_ref; idempotent; stemmer røres ikke.
-- Taktik (#5574, #7417, #7866, #8386, #8458) besluttes søndag og røres ikke her.
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r6$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  -- 1. Leveret 28/11: skiftet, aldringen ved skiftet, formtop-optakten, AI-hold fryses,
  --    viden om solgte ryttere (merget + backfill).
  UPDATE public.roadmap_items AS r
  SET status = 'shipped', shipped_at = coalesce(r.shipped_at, now()), beta_soon = false, live_soon = false, updated_at = now()
  FROM (VALUES
    ('ad93f4cd-5750-4196-8a1e-7dabb4beac1d'::uuid, 7323),
    ('29e4ee31-0d4c-4060-a524-81a270899d7e'::uuid, 7325),
    ('9099ebce-5236-4a5a-a4da-9473b786bf4a'::uuid, 8522),
    ('e28860df-7fda-47ae-bced-c193b41638cd'::uuid, 8180),
    ('fda1fcca-8af7-4734-98b7-30f803b0d63f'::uuid, 8614),
    ('68c03c33-70b3-4cc9-aac8-a36062b32dd6'::uuid, 7455)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status IS DISTINCT FROM 'shipped';

  -- 2. Nye datoer.
  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('a85f958a-c5a9-4fe3-98ed-ab7d1ab09e3c'::uuid, 8604, '2026-11-29'),  -- prognosen ordnes søndag
    ('b2df9553-d363-4355-abb3-eef468de04a0'::uuid, 7644, '2026-11-29'),  -- tændes søndag (Fable + go)
    ('48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 7645, '2026-11-29'),
    ('e1a5014f-155f-4ea9-adf8-08c45d5108f5'::uuid, 8189, '2026-11-29'),
    ('f0427fcb-97ec-49f9-b8bd-7f13d29aa956'::uuid, 7884, '2026-W49'),
    ('925aa478-2038-4ef8-8063-e03024501911'::uuid, 6912, '2026-W50'),
    ('5cd73cc7-0ec5-466d-8e45-200331487027'::uuid, 8045, '2026-W49'),  -- løbsfilm/referat: ny uge
    ('09bc633a-3835-45f9-a083-b3df758a1294'::uuid, 8343, '2026-W49'),
    ('5e162a4d-ecd5-4c25-9415-c7d20b9bd7d3'::uuid, 8824, '2026-W49'),
    ('00006149-0000-4000-8000-000000000010'::uuid, 5101, '2026-W49'),
    ('f2a8f9e0-a08e-4bce-9c25-5164d74d5b0d'::uuid, 8449, '2026-W49'),  -- patch notes næste uge
    ('00006149-0000-4000-8000-000000000016'::uuid, 6917, '2026-W50'),  -- database 7/12-13/12
    ('7dae2f21-d19c-4a8e-9568-2bb2cc9bc818'::uuid, 6490, '2026-W50'),
    ('745898ee-60fb-43f4-9850-ddcf9d5587b7'::uuid, 8024, '2026-W50')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.horizon IS DISTINCT FROM v.horizon;

  -- 3. Til idé (ejer): U23/junior-mærker, ny menu, spejderens bud i hoverkortet, markedet samlet, Pro 2.0.
  UPDATE public.roadmap_items AS r
  SET status = 'active', horizon = 'unscheduled', updated_at = now()
  FROM (VALUES
    ('516cb5f8-5687-4620-8e1e-7de12503050a'::uuid, 8853),
    ('7686441f-a024-4310-9ed6-7dfc5af1c266'::uuid, 8816),
    ('26b68d89-40c5-4dfd-a425-597c63535ceb'::uuid, 7986),
    ('5d6189d1-99c7-4e2f-9870-e1374edeeeef'::uuid, 8440),
    ('f1ec6081-0f40-4af3-87bb-6022c11a8fcc'::uuid, 8085)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status IN ('planned', 'in_progress');

  -- 4. Skjult for spillerne (ejer: "bare skjul det punkt, så laver vi det selv"): #8545.
  UPDATE public.roadmap_items AS r
  SET approved = false, updated_at = now()
  WHERE r.id = '30ce0463-9ead-4b81-8a06-fd1cd9306137' AND r.issue_ref = 8545 AND r.approved IS DISTINCT FROM false;

  -- 5. Ny idé (ejer 28/11): daglig aldring. engine + sort_order fra et eksisterende træningspunkt.
  INSERT INTO public.roadmap_items (engine, category, sort_order, title_en, title_da, approved, status, horizon, issue_ref)
  SELECT src.engine, 'training', src.sort_order, 'Riders age a little every day through the season, not all at once.',
         'Ryttere ældes lidt hver dag gennem sæsonen, ikke på én gang.', true, 'active', 'unscheduled', NULL
  FROM public.roadmap_items AS src
  WHERE src.id = 'c460f604-5748-4d91-888c-e406e7ddcf29'
    AND NOT EXISTS (SELECT 1 FROM public.roadmap_items WHERE title_en = 'Riders age a little every day through the season, not all at once.');

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r6$;

COMMIT;
