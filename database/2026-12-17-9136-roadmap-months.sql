-- =============================================================================
-- 2026-12-17 · #9136 #8719 · roadmappet lover en måned i stedet for en uge
-- =============================================================================
-- Ejer 17/12 (chat, ét punkt ad gangen): de udløbne løfter fra uge 50 flyttes, og
-- nye løfter gælder en måned.
--
-- 1. roadmap_has_fixed_horizon() kender månedsformatet YYYY-MM. Uger, datoer, sæsoner
--    og kvartaler virker som før. CHECK'en roadmap_items_horizon_check og triggeren
--    roadmap_items_check_plan bruger begge funktionen og ændres derfor ikke.
-- 2. 18 punkter får en måned, #8282 går tilbage til idé, og #6917 deles i to.
-- 3. Fem idéer planlægges i december: #5574, #7417, #8024, #6242 og #7331.
-- 4. Fem idéer, der allerede er live, krydses af (kode og kontakter efterprøvet 17/12).
--    Backendens sweep sender derefter den normale leveret-besked til dem, der stemte 5 eller 6.
--
-- #6917: det oprindelige punkt beholder id og stemmer og bliver det levende løfte med ny
-- titel (januar). Det leverede får sin egen række uden stemmer. roadmap_split_item()
-- bruges ikke, fordi den kopierer stemmerne.
-- #8419/#8781 og #8939/#8084: ejeren vil have ét punkt pr. par. Der findes ingen
-- sammenlægning, som bevarer stemmer, så alle fire rækker står i december indtil videre.
--
-- Punkterne er bundet til id OG issue_ref (uden issue: titlen); idempotent; stemmer røres ikke.
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642); Claude post-verificerer.
--
-- Rollback af funktionen kræver, at ingen række bruger YYYY-MM. Derefter: funktionen fra
-- 2026-11-23-8584-roadmap-model.sql uden månedslinjen.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

CREATE OR REPLACE FUNCTION public.roadmap_has_fixed_horizon(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
    WHEN value ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' THEN pg_input_is_valid(value, 'date')
    WHEN value ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' THEN true
    WHEN value ~ '^20[0-9]{2}-W(0[1-9]|[1-4][0-9]|5[0-3])$' THEN
      right(value, 2)::integer <= extract(week FROM make_date(left(value, 4)::integer, 12, 28))
    ELSE coalesce(value ~ '^(season_[1-9][0-9]?(_start)?|q[1-4]_20[0-9]{2})$', false)
  END
$fn$;

COMMENT ON COLUMN public.roadmap_items.horizon IS
  'Fixed month (YYYY-MM, default for new promises since #9136), ISO week (YYYY-Www), date (YYYY-MM-DD), season start/season/quarter, or unscheduled. Legacy data is retained pending owner review.';

DO $r9136$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
  v_6917_before bigint;
  v_6917_after bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE item_id = '00006149-0000-4000-8000-000000000016')
    INTO v_votes_before, v_6917_before FROM public.roadmap_votes;

  -- 1. Nye måneder. Status røres ikke.
  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid, 8531, '2026-12'),
    ('b2161f31-1acc-4b99-8816-9435194f3b76'::uuid, 8931, '2026-12'),
    ('185d0434-cb03-448b-b43f-6a64fca3e838'::uuid, 6350, '2026-12'),
    ('5cd73cc7-0ec5-466d-8e45-200331487027'::uuid, 8045, '2026-12'),
    ('f0427fcb-97ec-49f9-b8bd-7f13d29aa956'::uuid, 7884, '2026-12'),
    ('925aa478-2038-4ef8-8063-e03024501911'::uuid, 6912, '2026-12'),
    ('a84c7b6b-25b7-4905-a598-6ffc601f1db7'::uuid, 8419, '2026-12'),
    ('93ee9da6-f31b-49aa-8ca2-7634a150bfb1'::uuid, 8781, '2026-12'),
    ('d88bc78b-aa11-4d0c-8c20-14dbee1483c0'::uuid, 8939, '2026-12'),
    ('41f63d6f-48d8-4162-9b44-f924f09638b0'::uuid, 8084, '2026-12'),
    -- #8449: den nye side er tændt, men ingen levering refererer issuet, og
    -- roadmap-flip.mjs afviser at markere det leveret. Derfor december.
    ('f2a8f9e0-a08e-4bce-9c25-5164d74d5b0d'::uuid, 8449, '2026-12'),
    ('00006149-0000-4000-8000-000000000010'::uuid, 5101, '2027-01'),
    ('94280d92-136e-4e38-af69-fed4ae83efb2'::uuid, 7988, '2027-01'),
    ('04462274-c569-409b-90ca-4ae1948b2073'::uuid, 8737, '2027-01'),
    ('47ddbb1b-cdb3-4833-b6c9-93ef6ae5e127'::uuid, 7866, '2027-01'),
    ('1dd1f0cb-a36d-4a1c-8c44-d9d5a77b56f3'::uuid, 6522, '2027-01'),
    ('8db9e66b-4bfa-4a50-9996-82e59629c6b9'::uuid, 6584, '2027-01'),
    ('00005387-0000-4000-8000-000000000216'::uuid, 8829, '2027-02')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue
    AND r.status NOT IN ('shipped', 'archived') AND r.horizon IS DISTINCT FROM v.horizon;

  -- 1b. Fra idé til planlagt i december.
  UPDATE public.roadmap_items AS r
  SET status = 'planned', horizon = '2026-12', updated_at = now()
  FROM (VALUES
    ('00006149-0000-4000-8000-000000000011'::uuid, 5574),
    ('21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 7417),
    ('745898ee-60fb-43f4-9850-ddcf9d5587b7'::uuid, 8024),
    ('0e42a15a-2ff5-4ebf-b479-bf9d6350b584'::uuid, 6242),
    ('6c7d8059-a569-47d5-911e-440ea18151e8'::uuid, 7331)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status IN ('active', 'planned')
    AND (r.status IS DISTINCT FROM 'planned' OR r.horizon IS DISTINCT FROM '2026-12');

  -- 1c. Live i dag: krydses af. Tre af punkterne har intet issue og bindes derfor til titlen.
  UPDATE public.roadmap_items AS r
  SET status = 'shipped', shipped_at = coalesce(r.shipped_at, now()), beta_soon = false, live_soon = false, updated_at = now()
  FROM (VALUES
    -- rider_hover_card er on; patch note 7.618.
    ('26b68d89-40c5-4dfd-a425-597c63535ceb'::uuid, 7986, 'Hoverkortet på andres ryttere viser din spejders bud på potentialet, og hvor mange gange du har spejdet ham.'),
    -- SavedFilters på auktioner og transfermarked, leveret med #9116.
    ('2beb03d0-b4e3-481c-9a10-705cf0ebeab7'::uuid, 6992, 'Gemte filtre på auktionssiden, ligesom på rytterlisten.'),
    -- 30 pr. trup og 60 i klubben (#8034); patch note 7.516.
    ('00005387-0000-4000-8000-000000000224'::uuid, NULL, 'Akademiet giver flere pladser.'),
    -- Trupmærket i Status på Mit hold (#7233).
    ('00008719-0000-4000-8000-000000000029'::uuid, NULL, 'Junior- og U23-mærke på Mit hold.'),
    -- training_fatigue_rules er on; "light" er et af de tre valg.
    ('00008719-0000-4000-8000-000000000017'::uuid, NULL, 'Vælg let træning i stedet for hvile, når en rytter går over din træthedsgrænse.')
  ) AS v(id, issue, title_da)
  WHERE r.id = v.id AND r.issue_ref IS NOT DISTINCT FROM v.issue AND r.title_da = v.title_da AND r.status = 'active';

  -- 2. #8282 velkommen tilbage: tilbage til idé.
  UPDATE public.roadmap_items AS r
  SET status = 'active', horizon = 'unscheduled', updated_at = now()
  WHERE r.id = 'be209aca-1d49-4a42-be8d-92d30d28c48d'::uuid AND r.issue_ref = 8282
    AND r.status NOT IN ('shipped', 'archived')
    AND (r.status IS DISTINCT FROM 'active' OR r.horizon IS DISTINCT FROM 'unscheduled');

  -- 3. #6917 deles i to. Først det levende løfte (samme id, samme stemmer).
  UPDATE public.roadmap_items AS r
  SET horizon = '2027-01', updated_at = now(),
      title_en = 'I make the slowest pages faster, with measured times before and after.',
      title_da = 'Jeg gør de langsomste sider hurtigere, med målte tider før og efter.'
  WHERE r.id = '00006149-0000-4000-8000-000000000016'::uuid AND r.issue_ref = 6917
    AND r.status NOT IN ('shipped', 'archived')
    AND (r.horizon IS DISTINCT FROM '2027-01'
      OR r.title_en IS DISTINCT FROM 'I make the slowest pages faster, with measured times before and after.'
      OR r.title_da IS DISTINCT FROM 'Jeg gør de langsomste sider hurtigere, med målte tider før og efter.');

  -- Derefter det leverede, som sin egen række uden stemmer (patch notes 7.481, 7.552 og 7.629).
  INSERT INTO public.roadmap_items
    (id, engine, category, secondary_categories, sort_order, title_en, title_da, approved, status, horizon, issue_ref, shipped_at)
  SELECT '00009136-0000-4000-8000-000000000001'::uuid, src.engine, src.category, src.secondary_categories, src.sort_order,
         'The dashboard, race pages and finished races load faster.',
         'Dashboardet, løbssiderne og de afsluttede løb indlæses hurtigere.',
         true, 'shipped', 'unscheduled', 6917, '2026-12-16 12:00:00+00'::timestamptz
  FROM public.roadmap_items AS src
  WHERE src.id = '00006149-0000-4000-8000-000000000016'::uuid AND src.issue_ref = 6917
  ON CONFLICT (id) DO NOTHING;

  -- Kontrol: ingen stemmer oprettet, slettet eller flyttet.
  SELECT count(*), count(*) FILTER (WHERE item_id = '00006149-0000-4000-8000-000000000016')
    INTO v_votes_after, v_6917_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before OR v_6917_after <> v_6917_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r9136$;

COMMIT;

-- Verifikation (read-only, efter apply):
--   SELECT horizon, status, count(*), array_agg(issue_ref ORDER BY issue_ref) FROM public.roadmap_items
--   WHERE horizon IN ('2026-12', '2027-01', '2027-02') GROUP BY 1, 2 ORDER BY 1, 2;
--     -- 2026-12: 16 rækker, 2027-01: 7 rækker (#6584 er en idé), 2027-02: 1 række
--   SELECT count(*) FROM public.roadmap_items WHERE status IN ('planned', 'in_progress') AND horizon ~ 'W|week';  -- 0
