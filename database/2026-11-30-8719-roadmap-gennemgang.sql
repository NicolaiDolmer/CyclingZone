-- =============================================================================
-- 2026-11-30 · #8719 · roadmap-gennemgang med ejeren, område for område
-- =============================================================================
-- Ejer 30/11 (AskUserQuestion, ét spørgsmål ad gangen): leverede punkter, punkter
-- tilbage til idé, nye datoer, ny titel på #7715, ordre-punkter flyttet fra Løb
-- til Taktik, ungdomsfelterne (#8931) som nyt punkt i uge 49 og nye spilleridéer
-- (eksistens tjekket i koden først; kun det, der mangler, er med).
-- Den nye kategori-model (flere kategorier pr. punkt, Økonomi/Sponsorer/Bestyrelse/
-- Klubben/Navigation/Hjælp, App udgår) kommer i et separat roadmap-løft.
--
-- Kun roadmap_items; bundet til id OG issue_ref; idempotent; stemmer røres ikke.
-- APPLY IKKE her: auto-migrate.yml applier post-merge (#2642); Claude post-verificerer.
-- =============================================================================

SET lock_timeout = '3s';
BEGIN ISOLATION LEVEL REPEATABLE READ;

DO $r30c$
DECLARE
  v_votes_before bigint;
  v_votes_after bigint;
BEGIN
  SELECT count(*) INTO v_votes_before FROM public.roadmap_votes;

  -- 1. Leveret: tændt 29/11 eller live med planlægningssiden/U23-junior-mærket.
  UPDATE public.roadmap_items AS r
  SET status = 'shipped', shipped_at = coalesce(r.shipped_at, now()), beta_soon = false, live_soon = false, updated_at = now()
  FROM (VALUES
    ('48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 7645),
    ('e1a5014f-155f-4ea9-adf8-08c45d5108f5'::uuid, 8189),
    ('5fe64ae8-8ea1-4b54-9ed0-22f279896d06'::uuid, 8609),
    ('570270a7-a52a-45bb-9bcf-a67457b8a784'::uuid, 8857),
    ('516cb5f8-5687-4620-8e1e-7de12503050a'::uuid, 8853)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status IS DISTINCT FROM 'shipped';

  -- 2. Tilbage til "i gang" i uge 49: den nye planlægningsside er ikke standard endnu,
  --    og intet fra den gamle side må mangle (paritetstjek). Leveres derefter.
  UPDATE public.roadmap_items AS r
  SET status = 'in_progress', shipped_at = NULL, horizon = '2026-W49', updated_at = now()
  FROM (VALUES
    ('a84c7b6b-25b7-4905-a598-6ffc601f1db7'::uuid, 8419),
    ('93ee9da6-f31b-49aa-8ca2-7634a150bfb1'::uuid, 8781)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue
    AND (r.status IS DISTINCT FROM 'in_progress' OR r.horizon IS DISTINCT FROM '2026-W49');

  -- 3. Tilbage til idé (ikke startet; spillerne kan stemme).
  UPDATE public.roadmap_items AS r
  SET status = 'active', horizon = 'unscheduled', updated_at = now()
  FROM (VALUES
    ('d9680bb1-3b33-44f7-811e-9c126aeace51'::uuid, 7565),
    ('5e162a4d-ecd5-4c25-9415-c7d20b9bd7d3'::uuid, 8824),
    ('21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 7417),
    ('0de61df2-0f74-4f8f-932e-b07d4d6690ae'::uuid, 7096),
    ('00005387-0000-4000-8000-000000000222'::uuid, 5113),
    ('3c94ff23-15a4-47c0-9387-21f3e12beb8d'::uuid, 5113),
    ('00006149-0000-4000-8000-000000000043'::uuid, 2798),
    ('f8aa4a4c-ae9d-49d3-9fe2-d995dae92ba5'::uuid, 5950)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped'
    AND (r.status IS DISTINCT FROM 'active' OR r.horizon IS DISTINCT FROM 'unscheduled');

  -- 4. Nye horisonter.
  UPDATE public.roadmap_items AS r
  SET horizon = v.horizon, updated_at = now()
  FROM (VALUES
    ('41f63d6f-48d8-4162-9b44-f924f09638b0'::uuid, 8084, '2026-W50'),
    ('00006149-0000-4000-8000-000000000036'::uuid, 1833, 'season_6'),
    ('5ac54f2e-3e98-4428-a0c3-0ca4b390dd66'::uuid, 7708, 'season_6'),
    ('7bc4bac9-b963-4397-b613-096961ec073c'::uuid,  961, 'season_6'),
    ('82633b11-42ed-4f5c-998e-e9452b68b564'::uuid, 3984, 'season_6')
  ) AS v(id, issue, horizon)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.status <> 'shipped' AND r.horizon IS DISTINCT FROM v.horizon;

  -- 5. "Ryttere ældes lidt hver dag" planlægges i sæson 6 (løfte i patch note 7.537; #8531).
  UPDATE public.roadmap_items AS r
  SET status = 'planned', horizon = 'season_6', issue_ref = 8531, updated_at = now()
  WHERE r.id = 'c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid AND r.issue_ref IS NULL
    AND r.title_da LIKE 'Ryttere ældes lidt hver dag%';

  -- 6. #7715 får titlen på det, der faktisk skal bygges; forbliver idé.
  UPDATE public.roadmap_items AS r
  SET title_en = 'Fatigue costs time: a very tired rider loses time on hard terrain and may lose the grupetto.',
      title_da = 'Træthed koster tid: en meget træt rytter mister tid på hårdt terræn og kan miste grupettoen.',
      updated_at = now()
  WHERE r.id = '32c69b8f-71a9-4a0c-844f-31fb92e60cba'::uuid AND r.issue_ref = 7715
    AND r.title_da IS DISTINCT FROM 'Træthed koster tid: en meget træt rytter mister tid på hårdt terræn og kan miste grupettoen.';

  -- 7. Ordrer og advarsler flyttes fra Løb til Taktik.
  UPDATE public.roadmap_items AS r
  SET category = 'tactics', updated_at = now()
  FROM (VALUES
    ('47ddbb1b-cdb3-4833-b6c9-93ef6ae5e127'::uuid, 7866),
    ('8d78f78d-8b56-4ed8-92f3-401e8e28d2e1'::uuid, 8458),
    ('2fca43cb-5b98-4e53-9af9-363872a27520'::uuid, 8610),
    ('fba601fa-8726-4451-b79b-d152f23afd54'::uuid, 8610),
    ('74aaf4ba-9107-4db5-891d-787e06fde335'::uuid, 8610)
  ) AS v(id, issue)
  WHERE r.id = v.id AND r.issue_ref = v.issue AND r.category IS DISTINCT FROM 'tactics';

  SELECT count(*) INTO v_votes_after FROM public.roadmap_votes;
  IF v_votes_after <> v_votes_before THEN
    RAISE EXCEPTION 'roadmap_votes ændret (% -> %)', v_votes_before, v_votes_after;
  END IF;
END
$r30c$;

-- 8. Nye punkter. engine og sort_order kopieres fra en eksisterende række i samme
--    kategori. Idempotent på DA-titlen. #8931 er planlagt i uge 49; resten er idéer.
INSERT INTO public.roadmap_items (engine, category, sort_order, title_en, title_da, approved, status, horizon, issue_ref)
SELECT src.engine, v.category, src.sort_order, v.title_en, v.title_da, true, v.status, v.horizon, v.issue
FROM (VALUES
  (8931, 'academy', '516cb5f8-5687-4620-8e1e-7de12503050a'::uuid, 'planned', '2026-W49',
   'Full U23 and junior fields: players first, AI fills up to 24.',
   'Fulde U23- og juniorfelter: spillere først, AI fylder op til 24.'),
  (8030, 'races', '48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 'active', 'unscheduled',
   'More riders abandon in Grand Tours and on cobbles, always for a real reason.',
   'Flere udgåede i Grand Tours og på brosten, altid med en ægte årsag.'),
  (3010, 'races', '48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 'active', 'unscheduled',
   'The prologue as its own short time trial.',
   'Prologen som sin egen korte enkeltstart.'),
  (NULL, 'races', '48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 'active', 'unscheduled',
   'See every team''s jersey holders right on the team page.',
   'Se alle holds trøjeførere direkte på holdsiden.'),
  (3050, 'races', '48fe0b96-a83b-4f89-b312-8d07a7e6b705'::uuid, 'active', 'unscheduled',
   'Friendly races: challenge other managers to a race outside the season.',
   'Venskabsløb: udfordr andre managers til et løb uden for sæsonen.'),
  (NULL, 'selection', '93ee9da6-f31b-49aa-8ca2-7634a150bfb1'::uuid, 'active', 'unscheduled',
   'See every stage''s route match in one table, so you can pick riders for each day.',
   'Se alle etapers rutematch i én tabel, så du kan udtage til hver dag.'),
  (4341, 'selection', '93ee9da6-f31b-49aa-8ca2-7634a150bfb1'::uuid, 'active', 'unscheduled',
   'See in selection which riders peak in this exact race.',
   'Se i udtagelsen, hvilke ryttere topper formen netop i dette løb.'),
  (8898, 'tactics', '21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 'active', 'unscheduled',
   'Set your luxury helper straight from the tactics overview.',
   'Sæt luksushjælperen direkte fra taktikoversigten.'),
  (7331, 'tactics', '21ebc737-901a-4aa4-afd4-a36cd3de6309'::uuid, 'active', 'unscheduled',
   'Help explains what happens when two orders on your team clash.',
   'Hjælpen forklarer, hvad der sker, når to ordrer på samme hold støder sammen.'),
  (8922, 'training', 'c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid, 'active', 'unscheduled',
   'Choose when automatic training runs, or let it run at midnight.',
   'Vælg selv, hvornår den automatiske træning kører, eller lad den køre ved midnat.'),
  (8662, 'training', 'c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid, 'active', 'unscheduled',
   'Train descending in more session types, not only on the skills day with cobbles.',
   'Træn nedkørsel i flere træningstyper, ikke kun på teknikdagen med brosten.'),
  (8690, 'training', 'c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid, 'active', 'unscheduled',
   'Sort the training report by any column.',
   'Sortér træningsrapporten efter den kolonne, du vil.'),
  (6242, 'training', 'c0237e8d-9efe-4d8a-9738-0b46fa6243c9'::uuid, 'active', 'unscheduled',
   'A Help guide: which sessions suit which rider types.',
   'En guide i Hjælp: hvilke træninger passer til hvilke ryttertyper.'),
  (4032, 'form', '32c69b8f-71a9-4a0c-844f-31fb92e60cba'::uuid, 'active', 'unscheduled',
   'Riders with strong results stay in the sport longer.',
   'Ryttere med gode resultater bliver længere i sporten.'),
  (1379, 'development', 'f8aa4a4c-ae9d-49d3-9fe2-d995dae92ba5'::uuid, 'active', 'unscheduled',
   'See a rider''s power curve: watts over 5, 10 and 15 minutes.',
   'Se rytterens power-kurve: watt over 5, 10 og 15 minutter.'),
  (8900, 'development', 'f8aa4a4c-ae9d-49d3-9fe2-d995dae92ba5'::uuid, 'active', 'unscheduled',
   'A fair forecast for free riders coming from inactive teams.',
   'En fair prognose for frie ryttere, der kommer fra inaktive hold.'),
  (8035, 'academy', '516cb5f8-5687-4620-8e1e-7de12503050a'::uuid, 'active', 'unscheduled',
   'Select several riders and move them between senior, U23 and junior in one go.',
   'Markér flere ryttere og flyt dem mellem senior, U23 og junior på én gang.'),
  (450, 'market', '00006149-0000-4000-8000-000000000043'::uuid, 'active', 'unscheduled',
   'Set a minimum price on your riders so lowball bids never reach you.',
   'Sæt en minimumspris på dine ryttere, så lavbud aldrig når frem.'),
  (NULL, 'market', '00006149-0000-4000-8000-000000000043'::uuid, 'active', 'unscheduled',
   'See on another team''s page which riders are for sale and which you have scouted.',
   'Se på et andet holds side, hvilke ryttere der er til salg, og hvem du har spejdet.'),
  (957, 'market', '00006149-0000-4000-8000-000000000043'::uuid, 'active', 'unscheduled',
   'Trending riders: who everyone is looking at right now, and who is rising.',
   'Mest sete ryttere: hvem alle kigger på lige nu, og hvem der stiger.'),
  (6525, 'rider_profile', '3c94ff23-15a4-47c0-9387-21f3e12beb8d'::uuid, 'active', 'unscheduled',
   'Flip to the previous or next rider right on the profile when you came from a list.',
   'Bladr til forrige eller næste rytter direkte på profilen, når du kommer fra en liste.'),
  (5062, 'club', '0de61df2-0f74-4f8f-932e-b07d4d6690ae'::uuid, 'active', 'unscheduled',
   'Switch division in the off-season by taking over a vacant team.',
   'Skift division i sæsonpausen ved at overtage et ledigt hold.'),
  (1113, 'club', '0de61df2-0f74-4f8f-932e-b07d4d6690ae'::uuid, 'active', 'unscheduled',
   'Fans who follow your results, buy merchandise and bring in more money.',
   'Fans der følger dine resultater, køber merchandise og giver mere i kassen.'),
  (3987, 'club', '0de61df2-0f74-4f8f-932e-b07d4d6690ae'::uuid, 'active', 'unscheduled',
   'Sponsor money grows with your division and race days.',
   'Sponsorpengene vokser med din division og dine løbsdage.'),
  (1110, 'club', '0de61df2-0f74-4f8f-932e-b07d4d6690ae'::uuid, 'active', 'unscheduled',
   'The board asks for rider types, such as a sprinter or a leader.',
   'Bestyrelsen beder om ryttertyper, for eksempel en sprinter eller en kaptajn.'),
  (6520, 'app', '7bc4bac9-b963-4397-b613-096961ec073c'::uuid, 'active', 'unscheduled',
   'The inbox opens as a side panel so you keep your place.',
   'Indbakken åbner som et sidepanel, så du ikke mister din plads.'),
  (8325, 'app', '7bc4bac9-b963-4397-b613-096961ec073c'::uuid, 'active', 'unscheduled',
   'Fatigue shown as a ring going from green to red, everywhere in the game.',
   'Træthed vist som en ring, der går fra grøn til rød, overalt i spillet.')
) AS v(issue, category, src_id, status, horizon, title_en, title_da)
JOIN public.roadmap_items AS src ON src.id = v.src_id
WHERE NOT EXISTS (
  SELECT 1 FROM public.roadmap_items r WHERE r.title_da = v.title_da AND r.status <> 'archived'
);

COMMIT;
