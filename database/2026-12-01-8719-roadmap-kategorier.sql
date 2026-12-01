-- =============================================================================
-- 2026-12-01 · #8719 · nye roadmap-kategorier og op til to ekstra pr. punkt
-- =============================================================================
-- Ejer 30/11: Økonomi, Sponsorer, Bestyrelse, Klubben, Navigation og Hjælp &
-- nye spillere. App udgår. Én hovedkategori og op til to ekstra.
-- Ejer 1/12: notifikationer, push, Android-app, farveblind, hastighed og tema i
-- en ny kategori "Teknik og udseende".
--
-- Stab & assistent og Bestyrelse & sponsorer udgår som nøgler. Den gamle nøgle
-- gemmes i legacy_category,
-- medmindre rækken allerede har en ældre nøgle dér. Stemmer røres ikke. Idempotent.
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.roadmap_items ADD COLUMN IF NOT EXISTS secondary_categories text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.roadmap_items DROP CONSTRAINT IF EXISTS roadmap_items_category_check;

WITH mapping (id, category, secondary_categories) AS (VALUES
  ('a1e24d97-f591-4eb3-a290-0d558183e9b4'::uuid, 'tech', '{}'::text[]),
  ('342bdb93-ecc4-4c5b-9403-eb9f791ec6ca'::uuid, 'navigation', '{}'::text[]),
  ('82633b11-42ed-4f5c-998e-e9452b68b564'::uuid, 'navigation', '{}'::text[]),
  ('5ac54f2e-3e98-4428-a0c3-0ca4b390dd66'::uuid, 'help', ARRAY['races']::text[]),
  ('7686441f-a024-4310-9ed6-7dfc5af1c266'::uuid, 'navigation', '{}'::text[]),
  ('3916e08e-675a-47d8-86bf-d0d3c2d92f61'::uuid, 'navigation', '{}'::text[]),
  ('12e3470e-c46a-4cce-a103-c4448d3680c4'::uuid, 'tech', '{}'::text[]),
  ('322a5ebb-0923-4dab-921c-8070e76039d5'::uuid, 'navigation', '{}'::text[]),
  ('07f5d261-5fc9-4c1c-8aec-2236054f9dbf'::uuid, 'navigation', '{}'::text[]),
  ('65ffecdc-1324-4abb-8b22-771750278d27'::uuid, 'navigation', '{}'::text[]),
  ('503e6bdd-2c9a-47a5-80b7-fb767fbb8e49'::uuid, 'navigation', ARRAY['market']::text[]),
  ('f90868e7-2dec-4379-80d7-ef04b8f6804f'::uuid, 'navigation', '{}'::text[]),
  ('7bc4bac9-b963-4397-b613-096961ec073c'::uuid, 'help', '{}'::text[]),
  ('1c2cb862-2c5a-4ac3-acaa-2278af10e758'::uuid, 'help', ARRAY['races']::text[]),
  ('3db5ff41-1a07-4e92-925f-b4d960408cc1'::uuid, 'navigation', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000036'::uuid, 'help', '{}'::text[]),
  ('d2b5f297-49fa-44b1-b4cd-c91c77c4a362'::uuid, 'navigation', '{}'::text[]),
  ('965241a7-c924-457b-938f-f47b45d8723e'::uuid, 'navigation', '{}'::text[]),
  ('6f527e6b-f906-4838-bf29-ba11f803cd4d'::uuid, 'help', '{}'::text[]),
  ('7a2cce38-53bd-4f81-8ebd-bfb38d6f4214'::uuid, 'navigation', '{}'::text[]),
  ('bee1ef30-4296-4dfc-83e2-f39669ce3110'::uuid, 'form', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000226'::uuid, 'navigation', '{}'::text[]),
  ('7fe90ddf-7838-4df4-a460-607589b5214d'::uuid, 'help', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000026'::uuid, 'tech', '{}'::text[]),
  ('c81c7d4d-4aab-427e-88f0-7ffeb0eb8678'::uuid, 'tech', '{}'::text[]),
  ('41f63d6f-48d8-4162-9b44-f924f09638b0'::uuid, 'help', '{}'::text[]),
  ('8db9e66b-4bfa-4a50-9996-82e59629c6b9'::uuid, 'tech', '{}'::text[]),
  ('1dd1f0cb-a36d-4a1c-8c44-d9d5a77b56f3'::uuid, 'navigation', '{}'::text[]),
  ('94280d92-136e-4e38-af69-fed4ae83efb2'::uuid, 'tech', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000016'::uuid, 'tech', '{}'::text[]),
  ('04462274-c569-409b-90ca-4ae1948b2073'::uuid, 'tech', '{}'::text[]),
  ('be209aca-1d49-4a42-be8d-92d30d28c48d'::uuid, 'help', '{}'::text[]),
  ('82cfc283-9d4b-480f-ad2f-390717d42494'::uuid, 'help', '{}'::text[]),
  ('9fae81e5-0e42-4c1b-b091-ad32e9a675b1'::uuid, 'club', ARRAY['training','academy']::text[]),
  ('955850fd-0522-43af-aa1b-a8cc5e5ef098'::uuid, 'board', '{}'::text[]),
  ('0de61df2-0f74-4f8f-932e-b07d4d6690ae'::uuid, 'board', ARRAY['academy']::text[]),
  ('71b3f801-0abb-4722-8fe1-04cacdcfefab'::uuid, 'sponsors', ARRAY['club']::text[]),
  ('466dfd2a-b288-4cf6-87dd-6aae9e4fa0de'::uuid, 'board', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000222'::uuid, 'club', '{}'::text[]),
  ('836c6cfa-fcc6-46b1-9cab-ea66fce8bb44'::uuid, 'help', ARRAY['calendar']::text[]),
  ('c8bd5d05-c7ac-4b94-b975-2f4da46ae805'::uuid, 'navigation', ARRAY['board','economy']::text[]),
  ('0825e68b-770a-4019-b5e1-60abaf5b77f0'::uuid, 'sponsors', '{}'::text[]),
  ('bd945957-a414-498e-bee1-90b90bbdd3e9'::uuid, 'economy', ARRAY['club']::text[]),
  ('c4507a01-540b-476b-8c62-05069675ec7a'::uuid, 'club', '{}'::text[]),
  ('f164bae4-956c-42c9-8515-d7d618a87429'::uuid, 'club', '{}'::text[]),
  ('e82a2600-e7e5-446e-96f1-155c7e65c966'::uuid, 'club', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000013'::uuid, 'club', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000014'::uuid, 'club', ARRAY['races']::text[]),
  ('1a8f42eb-2801-4cb0-b392-3cbf55055d76'::uuid, 'calendar', '{}'::text[]),
  ('ed25e61d-408d-4735-a4fb-7a4882fa943a'::uuid, 'sponsors', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000223'::uuid, 'sponsors', ARRAY['economy']::text[]),
  ('6c79ce21-fde3-4bf4-8a1d-3b1934249b88'::uuid, 'sponsors', ARRAY['economy']::text[]),
  ('94cc5c90-74d6-490c-9a75-9b1559509416'::uuid, 'board', '{}'::text[]),
  ('f2a8f9e0-a08e-4bce-9c25-5164d74d5b0d'::uuid, 'help', '{}'::text[]),
  ('f1ec6081-0f40-4af3-87bb-6022c11a8fcc'::uuid, 'club', '{}'::text[]),
  ('f0f9cfd9-bc40-4608-9c15-903288a33827'::uuid, 'club', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000225'::uuid, 'economy', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000227'::uuid, 'club', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000044'::uuid, 'calendar', '{}'::text[]),
  ('634b31ca-2277-4f78-baf1-fac79935f70f'::uuid, 'calendar', '{}'::text[]),
  ('2f84b3a4-51ad-4b6d-b056-12008f52bf54'::uuid, 'social', '{}'::text[]),
  ('aa3283fe-59c4-4774-a34b-ee9560efa858'::uuid, 'social', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000048'::uuid, 'economy', '{}'::text[]),
  ('b244657d-b364-477f-b7a8-6cf3cbc88f6f'::uuid, 'economy', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000228'::uuid, 'rider_profile', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000046'::uuid, 'sponsors', ARRAY['economy']::text[]),
  ('00000954-0000-4000-8000-000000000018'::uuid, 'calendar', '{}'::text[]),
  ('0be1f524-ca4b-401f-83b8-48614cfb427a'::uuid, 'navigation', '{}'::text[]),
  ('c225994c-9f84-4780-8308-46544cd9e1a4'::uuid, 'club', '{}'::text[]),
  ('43a79345-39e6-45b0-bd53-61702a91de26'::uuid, 'help', '{}'::text[]),
  ('eaed7467-f36b-4d2e-aa88-57b720bb1ac9'::uuid, 'board', '{}'::text[]),
  ('00005387-0000-4000-8000-000000000302'::uuid, 'social', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000054'::uuid, 'board', '{}'::text[]),
  ('96553692-9138-42b1-ba16-8bd7b8247cad'::uuid, 'social', '{}'::text[]),
  ('65452f42-d234-4107-a268-7058e9e3facc'::uuid, 'calendar', '{}'::text[]),
  ('a6300169-cf60-4861-b590-c7bc8695076e'::uuid, 'rider_profile', '{}'::text[]),
  ('b631f997-2b99-4e92-a2c7-b762fedb4181'::uuid, 'calendar', '{}'::text[]),
  ('dd7199d6-9759-45cb-bc8d-d812ee61e38f'::uuid, 'tech', '{}'::text[]),
  ('775f39a8-4d6e-4709-abca-475af3a153f5'::uuid, 'social', '{}'::text[]),
  ('78868329-540b-43d5-ba0b-068c65f8c5e0'::uuid, 'economy', '{}'::text[]),
  ('cae1e719-1277-4547-b09e-7be6cf4ee514'::uuid, 'board', '{}'::text[]),
  ('01431b39-cccb-4e92-b0f9-bab8fb2708b6'::uuid, 'tech', '{}'::text[]),
  ('f79233f8-fac5-44c9-b791-d44b01843f55'::uuid, 'board', '{}'::text[]),
  ('1ba44729-5be6-49cb-94b2-1706e831eb0d'::uuid, 'rider_profile', '{}'::text[]),
  ('166d1554-8e68-4196-803c-6daffaa14a54'::uuid, 'tech', '{}'::text[]),
  ('8e98aa00-3a59-463b-9d6e-2c15881a4866'::uuid, 'social', '{}'::text[]),
  ('36aa1eec-552a-4d37-8ca2-83349fb9ec5a'::uuid, 'rider_profile', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000055'::uuid, 'rider_profile', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000045'::uuid, 'board', '{}'::text[]),
  ('00006149-0000-4000-8000-000000000001'::uuid, 'social', '{}'::text[]),
  ('c3273c5d-a0c3-4e31-a067-fc6f6468a4a4'::uuid, 'social', '{}'::text[]),
  ('ccbcd844-f250-4a81-b913-7f5db3a2b50b'::uuid, 'rider_profile', '{}'::text[]),
  ('c861b75c-c687-4838-ad7b-cbd5a12bc3b5'::uuid, 'board', ARRAY['academy']::text[]),
  -- Afstemningerne fra 1/12 (2026-12-01-8719-roadmap-afstemninger.sql)
  ('00008719-0000-4000-8000-000000000001'::uuid, 'economy', '{}'::text[]),
  ('00008719-0000-4000-8000-000000000002'::uuid, 'economy', '{}'::text[]),
  ('00008719-0000-4000-8000-000000000003'::uuid, 'economy', '{}'::text[]),
  ('00008719-0000-4000-8000-000000000005'::uuid, 'economy', ARRAY['market']::text[]),
  ('00008719-0000-4000-8000-000000000006'::uuid, 'economy', '{}'::text[]),
  ('00008719-0000-4000-8000-000000000007'::uuid, 'economy', '{}'::text[]),
  ('00008719-0000-4000-8000-000000000021'::uuid, 'navigation', ARRAY['races']::text[]),
  ('00008719-0000-4000-8000-000000000024'::uuid, 'club', ARRAY['training']::text[]),
  ('00008719-0000-4000-8000-000000000028'::uuid, 'navigation', '{}'::text[]),
  ('00008719-0000-4000-8000-000000000030'::uuid, 'economy', ARRAY['races']::text[]),
  ('00008719-0000-4000-8000-000000000031'::uuid, 'club', ARRAY['training']::text[]),
  ('00008719-0000-4000-8000-000000000039'::uuid, 'club', '{}'::text[])
)
UPDATE public.roadmap_items AS item
SET category = mapping.category,
    secondary_categories = mapping.secondary_categories,
    legacy_category = coalesce(item.legacy_category, item.category),
    updated_at = now()
FROM mapping
WHERE item.id = mapping.id
  AND item.category IN ('app', 'club', 'board_sponsors', 'staff')
  AND (item.category, item.secondary_categories) IS DISTINCT FROM (mapping.category, mapping.secondary_categories);

-- Ekstra kategorier til de nye afstemninger, hvis hovedkategori ikke skifter.
UPDATE public.roadmap_items AS item
SET secondary_categories = extra.secondary_categories, updated_at = now()
FROM (VALUES
  ('00008719-0000-4000-8000-000000000008'::uuid, ARRAY['economy']::text[]),
  ('00008719-0000-4000-8000-000000000017'::uuid, ARRAY['form']::text[]),
  ('00008719-0000-4000-8000-000000000026'::uuid, ARRAY['development']::text[]),
  ('00008719-0000-4000-8000-000000000029'::uuid, ARRAY['navigation']::text[]),
  ('00008719-0000-4000-8000-000000000033'::uuid, ARRAY['selection']::text[]),
  ('00008719-0000-4000-8000-000000000037'::uuid, ARRAY['navigation']::text[]),
  ('00008719-0000-4000-8000-000000000038'::uuid, ARRAY['market']::text[]),
  ('00008719-0000-4000-8000-000000000040'::uuid, ARRAY['tactics']::text[]),
  ('00008719-0000-4000-8000-000000000042'::uuid, ARRAY['races']::text[]),
  ('00008719-0000-4000-8000-000000000044'::uuid, ARRAY['form']::text[]),
  ('00008719-0000-4000-8000-000000000045'::uuid, ARRAY['market']::text[]),
  ('00008719-0000-4000-8000-000000000046'::uuid, ARRAY['races']::text[]),
  ('00008719-0000-4000-8000-000000000047'::uuid, ARRAY['selection']::text[]),
  ('00008719-0000-4000-8000-000000000048'::uuid, ARRAY['development']::text[])
) AS extra (id, secondary_categories)
WHERE item.id = extra.id AND item.secondary_categories = '{}'::text[]
  AND NOT (item.category = ANY (extra.secondary_categories));

-- Rækker, der er kommet til siden opgørelsen, får den nærmeste nye nøgle.
UPDATE public.roadmap_items
SET legacy_category = coalesce(legacy_category, category),
    category = CASE category WHEN 'app' THEN 'navigation' WHEN 'board_sponsors' THEN 'board' ELSE 'club' END
WHERE category IN ('app', 'board_sponsors', 'staff');

ALTER TABLE public.roadmap_items ADD CONSTRAINT roadmap_items_category_check CHECK (
  category IS NULL OR category IN ('races','tactics','selection','training','development','form','academy','market','economy','sponsors','board','club','rider_profile','calendar','social','navigation','help','tech','growth')
);

ALTER TABLE public.roadmap_items DROP CONSTRAINT IF EXISTS roadmap_items_secondary_categories_check;
ALTER TABLE public.roadmap_items ADD CONSTRAINT roadmap_items_secondary_categories_check CHECK (
  cardinality(secondary_categories) <= 2
  AND secondary_categories <@ ARRAY['races','tactics','selection','training','development','form','academy','market','economy','sponsors','board','club','rider_profile','calendar','social','navigation','help','tech']::text[]
  AND (category IS NULL OR NOT (category = ANY (secondary_categories)))
  AND (cardinality(secondary_categories) < 2 OR secondary_categories[1] <> secondary_categories[2])
);
COMMENT ON COLUMN public.roadmap_items.secondary_categories IS 'Up to two extra category keys. The main key stays in category.';

-- secdef-lint: allow roadmap_split_item (service_role only, checked inside too)
CREATE OR REPLACE FUNCTION public.roadmap_split_item(
  p_source uuid, p_title_en text, p_title_da text,
  p_status text DEFAULT 'active', p_horizon text DEFAULT 'unscheduled', p_issue_ref integer DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_src public.roadmap_items%ROWTYPE;
  v_new uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF btrim(coalesce(p_title_en, '')) = '' OR btrim(coalesce(p_title_da, '')) = '' THEN
    RAISE EXCEPTION 'both titles are required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_src FROM public.roadmap_items WHERE id = p_source;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source item not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.roadmap_items (engine, category, secondary_categories, sort_order, title_en, title_da, approved, status, horizon, issue_ref)
  VALUES (v_src.engine, v_src.category, v_src.secondary_categories, v_src.sort_order, btrim(p_title_en), btrim(p_title_da), false,
          coalesce(p_status, 'active'), coalesce(p_horizon, 'unscheduled'), p_issue_ref)
  RETURNING id INTO v_new;
  INSERT INTO public.roadmap_votes (item_id, user_id, idea_score, importance_score, created_at, updated_at)
  SELECT v_new, user_id, idea_score, importance_score, created_at, updated_at
  FROM public.roadmap_votes WHERE item_id = p_source;
  RETURN v_new;
END
$fn$;
REVOKE ALL ON FUNCTION public.roadmap_split_item(uuid,text,text,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.roadmap_split_item(uuid,text,text,text,text,integer) TO service_role;

-- Ejer 1/12: én afstemning mere om automatisk forlængelse (DA ordret godkendt).
INSERT INTO public.roadmap_items (id, engine, category, secondary_categories, sort_order, title_en, title_da, approved, status, horizon)
VALUES ('00008719-0000-4000-8000-000000000050'::uuid, 'club', 'economy', ARRAY['club']::text[], 1970,
  'I can ask my assistant to extend chosen riders, so I never lose one because I forgot.',
  'Jeg kan bede min assistent forlænge udvalgte ryttere, så jeg aldrig mister en rytter, fordi jeg glemte det.',
  true, 'active', 'unscheduled')
ON CONFLICT (id) DO NOTHING;

-- Stemmeflow (ejer 30/11): spillersiden skal kende antallet af stemmer pr. idé.
-- Kun antal for synlige punkter; ingen brugere og ingen karakterer. Et "Ved ikke"
-- tæller ikke som stemme, samme optælling som viewet roadmap_item_scores.
-- secdef-lint: allow roadmap_vote_counts (aggregate counts of approved public items only)
CREATE OR REPLACE FUNCTION public.roadmap_vote_counts()
RETURNS TABLE (item_id uuid, votes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT v.item_id, count(v.importance_score)
  FROM public.roadmap_votes v
  JOIN public.roadmap_items i ON i.id = v.item_id
  WHERE i.approved AND i.category IS DISTINCT FROM 'growth' AND i.status <> 'archived'
  GROUP BY v.item_id
$fn$;
REVOKE ALL ON FUNCTION public.roadmap_vote_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.roadmap_vote_counts() TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
