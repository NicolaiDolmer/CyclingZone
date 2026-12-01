-- =============================================================================
-- 2026-12-01 · #8719 · 39 nye afstemninger på roadmappet
-- =============================================================================
-- Ejer 1/12 (valg i dirigent-sessionen efter at have åbnet arket): "A, B og C".
-- Ordlyden EN/DA er præcis den, arket viste. De otte udtagne publiceres ikke.
-- Nr. 12 (#6513, arkiveret) og nr. 25 (#1147, skjult) genåbnes med ny tekst, så
-- deres stemmer følger med. Resten er nye rækker med faste id'er.
--
-- Ejer 1/12 (senere): byttehandels-afstemningen, ordlyd godkendt ("Ja").
--
-- Idéer = status 'active', approved = true, horizon 'unscheduled'. Stemmer røres
-- ikke. Idempotent. APPLY IKKE her: auto-migrate.yml applier post-merge (#2642).
-- =============================================================================

SET lock_timeout = '3s';
BEGIN;

INSERT INTO public.roadmap_items (id, engine, category, sort_order, title_en, title_da, approved, status, horizon, issue_ref)
SELECT v.id, v.engine, v.category, v.sort_order, v.title_en, v.title_da, true, 'active', 'unscheduled', v.issue
FROM (VALUES
  ('00008719-0000-4000-8000-000000000001'::uuid, 'club', 'club', 1590, 'Wages and fixed sponsor income are paid every week, not only at the season change.',
   'Løn og fast sponsorindtægt afregnes hver uge, ikke kun ved sæsonskiftet.', 2840::integer),
  ('00008719-0000-4000-8000-000000000002'::uuid, 'club', 'club', 1600, 'The middle of a division earns clearly more than the bottom, in both points and money.',
   'Midten af en division tjener tydeligt mere end bunden, både i point og penge.', NULL::integer),
  ('00008719-0000-4000-8000-000000000003'::uuid, 'club', 'club', 1610, 'Winning is expensive: the biggest stars come with big wages.',
   'Det er dyrt at vinde: de største stjerner koster meget i løn.', NULL::integer),
  ('00008719-0000-4000-8000-000000000005'::uuid, 'club', 'club', 1620, 'You choose the contract length in weeks, so contracts do not all expire at once.',
   'Du vælger selv kontraktlængden i uger, så kontrakter ikke udløber samtidig.', NULL::integer),
  ('00008719-0000-4000-8000-000000000006'::uuid, 'club', 'club', 1630, 'A contract talk where the rider has wishes for length and wages.',
   'En kontraktforhandling hvor rytteren har ønsker til længde og løn.', 1154::integer),
  ('00008719-0000-4000-8000-000000000007'::uuid, 'club', 'club', 1640, 'Longer contracts cost more in wages.',
   'Længere kontrakter koster mere i løn.', NULL::integer),
  ('00008719-0000-4000-8000-000000000008'::uuid, 'market', 'market', 1650, 'Riders whose contract runs out go to auction, and you get the money.',
   'Udløbne ryttere sendes på auktion, og du får pengene.', NULL::integer),
  ('00008719-0000-4000-8000-000000000010'::uuid, 'market', 'market', 1660, 'Scout your way to more training results for other managers'' riders.',
   'Spejd dig til flere træningsresultater på andre manageres ryttere.', NULL::integer),
  ('00008719-0000-4000-8000-000000000016'::uuid, 'races', 'races', 1670, 'See how likely the result was if the stage had been raced 100 times.',
   'Se hvor sandsynligt resultatet var, hvis etapen blev kørt 100 gange.', NULL::integer),
  ('00008719-0000-4000-8000-000000000017'::uuid, 'training', 'training', 1680, 'Choose light training instead of rest when a rider passes your fatigue limit.',
   'Vælg let træning i stedet for hvile, når en rytter går over din træthedsgrænse.', NULL::integer),
  ('00008719-0000-4000-8000-000000000021'::uuid, 'club', 'app', 1690, 'All your team''s latest results across races in one list.',
   'Alle dit holds seneste resultater på tværs af løb samlet i én liste.', NULL::integer),
  ('00008719-0000-4000-8000-000000000022'::uuid, 'club', 'social', 1700, 'Invite a friend: you both get a reward when your friend gets going.',
   'Inviter en ven: I får begge en belønning, når vennen kommer i gang.', 1173::integer),
  ('00008719-0000-4000-8000-000000000024'::uuid, 'club', 'club', 1710, 'More staff: physios and chefs, staff contracts, and retired riders who become coaches and scouts.',
   'Mere stab: fysioterapeuter og kokke, kontrakter til staben, og tidligere ryttere der bliver trænere og spejdere.', 930::integer),
  ('00008719-0000-4000-8000-000000000026'::uuid, 'training', 'training', 1720, 'See the last 7 days of XP per day on the rider''s training tab.',
   'Se de sidste 7 dages XP pr. dag på rytterens træningsfane.', NULL::integer),
  ('00008719-0000-4000-8000-000000000027'::uuid, 'races', 'selection', 1730, 'Turn the assistant''s team selection off completely.',
   'Slå assistentens udtagelse helt fra.', 5225::integer),
  ('00008719-0000-4000-8000-000000000028'::uuid, 'club', 'app', 1740, 'Team names in the game take you straight to the team page.',
   'Holdnavne i spillet fører direkte til holdsiden.', NULL::integer),
  ('00008719-0000-4000-8000-000000000029'::uuid, 'youth', 'academy', 1750, 'A junior and U23 badge on My team.',
   'Junior- og U23-mærke på Mit hold.', NULL::integer),
  ('00008719-0000-4000-8000-000000000030'::uuid, 'club', 'club', 1760, 'Unfold a prize payment and see it per rider and result.',
   'Fold en præmieudbetaling ud og se den pr. rytter og resultat.', NULL::integer),
  ('00008719-0000-4000-8000-000000000031'::uuid, 'club', 'club', 1770, 'See a coach''s skills before you hire them.',
   'Se trænerens evner, før du ansætter ham.', NULL::integer),
  ('00008719-0000-4000-8000-000000000032'::uuid, 'races', 'tactics', 1780, 'Tactic templates per race type, so you only change the exceptions.',
   'Taktikskabeloner pr. løbstype, så kun undtagelserne skal rettes.', NULL::integer),
  ('00008719-0000-4000-8000-000000000033'::uuid, 'races', 'tactics', 1790, 'Set roles, and the game suggests the job on every stage.',
   'Sæt roller, og spillet foreslår opgaven på hver etape.', NULL::integer),
  ('00008719-0000-4000-8000-000000000034'::uuid, 'training', 'training', 1800, 'The rider''s training tab shows whether a programme, a group or your own plan is in charge.',
   'Rytterens træningsfane viser, om et program, en gruppe eller din egen plan styrer ham.', NULL::integer),
  ('00008719-0000-4000-8000-000000000035'::uuid, 'training', 'training', 1810, 'Filter the training report by age, group and rider type.',
   'Filtrér træningsrapporten på alder, gruppe og ryttertype.', NULL::integer),
  ('00008719-0000-4000-8000-000000000036'::uuid, 'training', 'training', 1820, 'Choose how fast Train now shows the result.',
   'Vælg hvor hurtigt Træn nu viser resultatet.', NULL::integer),
  ('00008719-0000-4000-8000-000000000037'::uuid, 'races', 'selection', 1830, 'Keyboard shortcuts in planning.',
   'Tastaturgenveje i planlægningen.', NULL::integer),
  ('00008719-0000-4000-8000-000000000038'::uuid, 'races', 'selection', 1840, 'Squad planning: transfers, expiring contracts and wishlist in one picture of next season''s team.',
   'Trupplanlægning: transfers, kontraktudløb og ønskeliste på ét billede af næste sæsons hold.', NULL::integer),
  ('00008719-0000-4000-8000-000000000039'::uuid, 'club', 'club', 1850, 'Facility levels above 5.',
   'Faciliteter over trin 5.', NULL::integer),
  ('00008719-0000-4000-8000-000000000040'::uuid, 'training', 'development', 1860, 'Riders who race together a lot get better at helping each other.',
   'Ryttere der kører meget sammen, bliver bedre til at hjælpe hinanden.', 5348::integer),
  ('00008719-0000-4000-8000-000000000041'::uuid, 'races', 'races', 1870, 'Weather that can change during a stage, and riders with favourite weather.',
   'Vejr der kan skifte midt på etapen, og ryttere med yndlingsvejr.', 939::integer),
  ('00008719-0000-4000-8000-000000000042'::uuid, 'races', 'tactics', 1880, 'Small teams and stage hunters get into the break more easily than the stars.',
   'Små hold og etapejægere får lettere lov at gå i udbrud end stjernerne.', NULL::integer),
  ('00008719-0000-4000-8000-000000000043'::uuid, 'club', 'social', 1890, 'A profile picture for your manager.',
   'Et profilbillede til din manager.', NULL::integer),
  ('00008719-0000-4000-8000-000000000044'::uuid, 'races', 'selection', 1900, 'The planner shows what an extra Grand Tour costs in form later in the season.',
   'Planlæggeren viser, hvad en ekstra Grand Tour koster i form senere på sæsonen.', NULL::integer),
  ('00008719-0000-4000-8000-000000000045'::uuid, 'club', 'social', 1910, 'A weekly paper: biggest deals, surprises and talents, only from what really happened.',
   'Ugens avis: største handler, overraskelser og talenter, kun ud fra det der faktisk skete.', NULL::integer),
  ('00008719-0000-4000-8000-000000000046'::uuid, 'races', 'tactics', 1920, 'The race film tells which teams let the break go, and why.',
   'Løbsfilmen fortæller, hvilke hold der lod udbruddet gå, og hvorfor.', NULL::integer),
  ('00008719-0000-4000-8000-000000000047'::uuid, 'market', 'market', 1930, 'Before a sale you see which races the rider is picked for and can choose a replacement.',
   'Før et salg ser du, hvilke løb rytteren er udtaget til, og kan vælge en afløser.', NULL::integer),
  ('00008719-0000-4000-8000-000000000048'::uuid, 'training', 'training', 1940, 'See your team''s training return per programme and per race type.',
   'Se dit holds træningsudbytte pr. program og pr. løbstype.', NULL::integer),
  ('00008719-0000-4000-8000-000000000049'::uuid, 'market', 'market', 1960, 'Remove swap deals, so riders only change teams through buying, selling and auctions.',
   'Fjern byttehandler, så ryttere kun skifter hold gennem køb, salg og auktioner.', NULL::integer)
) AS v(id, engine, category, sort_order, title_en, title_da, issue)
ON CONFLICT (id) DO NOTHING;

-- nr. 12: genåbnet med den godkendte tekst.
UPDATE public.roadmap_items
SET title_en = 'Favourite stars before every stage, with their own favourites for the overall and each jersey.',
    title_da = 'Favoritstjerner før hver etape, med egne favoritter til klassementet og hver trøje.',
    status = 'active', approved = true, horizon = 'unscheduled', updated_at = now()
WHERE id = 'cbddbad4-661a-4891-a783-1b4f8217b301'::uuid AND issue_ref = 6513
  AND (title_da IS DISTINCT FROM 'Favoritstjerner før hver etape, med egne favoritter til klassementet og hver trøje.' OR status <> 'active' OR NOT approved);

-- nr. 25: genåbnet med den godkendte tekst.
UPDATE public.roadmap_items
SET title_en = 'A living transfer market: rumours about who wants a rider, and AI teams that keep the market moving.',
    title_da = 'Et levende transfermarked: rygter om, hvem der er interesseret i en rytter, og AI-hold der holder markedet i gang.',
    status = 'active', approved = true, horizon = 'unscheduled', updated_at = now()
WHERE id = '00000954-0000-4000-8000-000000000012'::uuid AND issue_ref = 1147
  AND (title_da IS DISTINCT FROM 'Et levende transfermarked: rygter om, hvem der er interesseret i en rytter, og AI-hold der holder markedet i gang.' OR status <> 'active' OR NOT approved);

DO $chk$
DECLARE
  v_present integer;
BEGIN
  -- Tomme testdatabaser har ikke de to gamle rækker; så tælles kun de nye.
  SELECT count(*) INTO v_present FROM public.roadmap_items
  WHERE id IN ('00008719-0000-4000-8000-000000000001'::uuid, '00008719-0000-4000-8000-000000000002'::uuid, '00008719-0000-4000-8000-000000000003'::uuid, '00008719-0000-4000-8000-000000000005'::uuid, '00008719-0000-4000-8000-000000000006'::uuid, '00008719-0000-4000-8000-000000000007'::uuid, '00008719-0000-4000-8000-000000000008'::uuid, '00008719-0000-4000-8000-000000000010'::uuid, 'cbddbad4-661a-4891-a783-1b4f8217b301'::uuid, '00008719-0000-4000-8000-000000000016'::uuid, '00008719-0000-4000-8000-000000000017'::uuid, '00008719-0000-4000-8000-000000000021'::uuid, '00008719-0000-4000-8000-000000000022'::uuid, '00008719-0000-4000-8000-000000000024'::uuid, '00000954-0000-4000-8000-000000000012'::uuid, '00008719-0000-4000-8000-000000000026'::uuid, '00008719-0000-4000-8000-000000000027'::uuid, '00008719-0000-4000-8000-000000000028'::uuid, '00008719-0000-4000-8000-000000000029'::uuid, '00008719-0000-4000-8000-000000000030'::uuid, '00008719-0000-4000-8000-000000000031'::uuid, '00008719-0000-4000-8000-000000000032'::uuid, '00008719-0000-4000-8000-000000000033'::uuid, '00008719-0000-4000-8000-000000000034'::uuid, '00008719-0000-4000-8000-000000000035'::uuid, '00008719-0000-4000-8000-000000000036'::uuid, '00008719-0000-4000-8000-000000000037'::uuid, '00008719-0000-4000-8000-000000000038'::uuid, '00008719-0000-4000-8000-000000000039'::uuid, '00008719-0000-4000-8000-000000000040'::uuid, '00008719-0000-4000-8000-000000000041'::uuid, '00008719-0000-4000-8000-000000000042'::uuid, '00008719-0000-4000-8000-000000000043'::uuid, '00008719-0000-4000-8000-000000000044'::uuid, '00008719-0000-4000-8000-000000000045'::uuid, '00008719-0000-4000-8000-000000000046'::uuid, '00008719-0000-4000-8000-000000000047'::uuid, '00008719-0000-4000-8000-000000000048'::uuid, '00008719-0000-4000-8000-000000000049'::uuid)
    AND status = 'active' AND approved;
  IF v_present < 37 THEN
    RAISE EXCEPTION '#8719 roadmap-afstemninger: kun % af 39 er synlige', v_present;
  END IF;
END
$chk$;

COMMIT;
