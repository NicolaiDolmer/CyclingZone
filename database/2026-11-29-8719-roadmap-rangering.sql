-- =============================================================================
-- 2026-11-29 · #8719 · roadmap-rangering søndag efter skiftet (ejer, ét punkt ad gangen)
-- =============================================================================
-- Ejer 29/11 (AskUserQuestion, ét punkt ad gangen; FØR/EFTER-billede godkendt "Ja, sådan").
-- Kun roadmap_items: 9 nye datoer + rækkefølge (sort_order) for de 31 rangerede punkter.
-- Bundet til id OG issue_ref; idempotent; stemmer røres ikke (vagt nederst).
-- U23/junior-mærket (#8853) og daglig aldring bliver idéer uden dato (røres ikke).
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r29$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  -- 1. Nye datoer (ejer 29/11).
  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('570270a7-a52a-45bb-9bcf-a67457b8a784'::uuid, 8857, '2026-11-29'),  -- stigningsdetaljer med i planlægnings-sporet i dag
    ('32c69b8f-71a9-4a0c-844f-31fb92e60cba'::uuid, 7715, '2026-11-29'),  -- tidsgrænse tændes med motoren i dag
    ('5cd73cc7-0ec5-466d-8e45-200331487027'::uuid, 8045, '2026-11-29'),  -- angrebsfilmen tændes med motoren i dag
    ('f0427fcb-97ec-49f9-b8bd-7f13d29aa956'::uuid, 7884, '2026-11-30'),  -- Angrib på: taktik før første S6-løb
    ('09bc633a-3835-45f9-a083-b3df758a1294'::uuid, 8343, '2026-11-30'),  -- mellemtider i dagens bølge
    ('00006149-0000-4000-8000-000000000011'::uuid, 5574, '2026-W49'),    -- hvis-så når ikke mandag
    ('21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 7417, '2026-W49'),    -- opgaveskift når ikke mandag
    ('41f63d6f-48d8-4162-9b44-f924f09638b0'::uuid, 8084, '2026-W49'),    -- første dage før annoncen skaleres
    ('be209aca-1d49-4a42-be8d-92d30d28c48d'::uuid, 8282, '2026-W49')     -- velkommen tilbage med første dage
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.horizon IS DISTINCT FROM v.horizon;

  -- 2. Rækkefølge efter ejerens rangering (10, 20, ...; inden for hver dato vises de i denne orden).
  UPDATE public.roadmap_items AS r
  SET sort_order = v.sort_order, updated_at = now()
  FROM (VALUES
    ('a85f958a-c5a9-4fe3-98ed-ab7d1ab09e3c'::uuid, 8604, 10),
    ('a84c7b6b-25b7-4905-a598-6ffc601f1db7'::uuid, 8419, 20),
    ('93ee9da6-f31b-49aa-8ca2-7634a150bfb1'::uuid, 8781, 30),
    ('5fe64ae8-8ea1-4b54-9ed0-22f279896d06'::uuid, 8609, 40),
    ('570270a7-a52a-45bb-9bcf-a67457b8a784'::uuid, 8857, 50),
    ('48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 7645, 60),
    ('e1a5014f-155f-4ea9-adf8-08c45d5108f5'::uuid, 8189, 70),
    ('b2df9553-d363-4355-abb3-eef468de04a0'::uuid, 7644, 80),
    ('32c69b8f-71a9-4a0c-844f-31fb92e60cba'::uuid, 7715, 90),
    ('5cd73cc7-0ec5-466d-8e45-200331487027'::uuid, 8045, 100),
    ('f0427fcb-97ec-49f9-b8bd-7f13d29aa956'::uuid, 7884, 110),
    ('47ddbb1b-cdb3-4833-b6c9-93ef6ae5e127'::uuid, 7866, 120),
    ('8d78f78d-8b56-4ed8-92f3-401e8e28d2e1'::uuid, 8458, 130),
    ('727a6196-77bf-4554-957a-f67af973a295'::uuid, 8386, 140),
    ('09bc633a-3835-45f9-a083-b3df758a1294'::uuid, 8343, 150),
    ('00006149-0000-4000-8000-000000000011'::uuid, 5574, 160),
    ('21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 7417, 170),
    ('5e162a4d-ecd5-4c25-9415-c7d20b9bd7d3'::uuid, 8824, 180),
    ('00006149-0000-4000-8000-000000000010'::uuid, 5101, 190),
    ('f2a8f9e0-a08e-4bce-9c25-5164d74d5b0d'::uuid, 8449, 200),
    ('41f63d6f-48d8-4162-9b44-f924f09638b0'::uuid, 8084, 210),
    ('be209aca-1d49-4a42-be8d-92d30d28c48d'::uuid, 8282, 220),
    ('00006149-0000-4000-8000-000000000016'::uuid, 6917, 230),
    ('925aa478-2038-4ef8-8063-e03024501911'::uuid, 6912, 240),
    ('8db9e66b-4bfa-4a50-9996-82e59629c6b9'::uuid, 6584, 250),
    ('00005387-0000-4000-8000-000000000201'::uuid, 3813, 260),
    ('00006149-0000-4000-8000-000000000036'::uuid, 1833, 270),
    ('94280d92-136e-4e38-af69-fed4ae83efb2'::uuid, 7988, 280),
    ('04462274-c569-409b-90ca-4ae1948b2073'::uuid, 8737, 290),
    ('7dae2f21-d19c-4a8e-9568-2bb2cc9bc818'::uuid, 6490, 300),
    ('745898ee-60fb-43f4-9850-ddcf9d5587b7'::uuid, 8024, 310)
  ) AS v(id, issue, sort_order)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.sort_order IS DISTINCT FROM v.sort_order;

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r29$;

COMMIT;
