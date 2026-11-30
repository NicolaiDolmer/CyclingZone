-- Known issues-opdatering 30/11 (Refs #8925, ejer-direktiv 30/11).
-- Status verificeret mod merget PR / live-flag / prod-tjek 30/11; tekster efter docs/TONE_OF_VOICE.md.
-- Guard: eksisterende raekker skal staa paa forventet status (eller allerede ny status).
-- Nye raekker indsaettes kun hvis issue_ref ikke findes. Idempotent. Tom database: ingen rettelser.
BEGIN;
DO $ki$
DECLARE found text; ki uuid;
BEGIN
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7963 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$checking$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7963$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The board's finance goal showed one percentage on the dashboard and another in the boardroom.$t$, title_da=$t$Bestyrelsens økonomimål viste én procent på forsiden og en anden i bestyrelseslokalet.$t$, closed_at=$t$2026-11-17 12:00:00+00$t$::timestamptz WHERE id=ki;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$Fixed. Both pages now calculate the goal the same way.$t$, $t$Rettet. Begge sider regner nu målet ud på samme måde.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$Fixed. Both pages now calculate the goal the same way.$t$);
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7962 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$checking$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7962$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The transfer list showed Teamwork and Leadership as '-'.$t$, title_da=$t$Transferlisten viste Holdarbejde og Lederskab som '-'.$t$, closed_at=$t$2026-11-12 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7965 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$checking$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7965$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$An attack set on the last climb could show up on the finish line.$t$, title_da=$t$Et angreb på sidste stigning kunne blive vist på målstregen.$t$, closed_at=$t$2026-11-12 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7977 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$confirmed$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7977$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The Tactics tab could not set shared captain or luxury helper.$t$, title_da=$t$Taktik-fanen kunne ikke vælge delt kaptajn eller luksushjælper.$t$, closed_at=$t$2026-11-11 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7964 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$checking$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7964$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The board's +20% sponsor milestone could not be reached, because the plan's first season had no sponsor income to measure from.$t$, title_da=$t$Bestyrelsens +20 %-sponsormål kunne ikke nås, fordi planens første sæson ikke havde nogen sponsorindtægt at måle fra.$t$, closed_at=$t$2026-11-12 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=6181 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$confirmed$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 6181$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The seller got the transfer money before the rider had left the team.$t$, title_da=$t$Sælgeren fik transfersummen, før rytteren havde forladt holdet.$t$, closed_at=$t$2026-11-15 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7692 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$fixing$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7692$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$A sold U23 rider dropped out of a stage race instead of finishing it for the old team.$t$, title_da=$t$En solgt U23-rytter faldt ud af et etapeløb i stedet for at køre det færdigt for det gamle hold.$t$, closed_at=$t$2026-11-07 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7635 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$fixing$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7635$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The stage plan could say your rider was dropped although the rider was at the front.$t$, title_da=$t$Etapeplanen kunne skrive, at din rytter blev sat, selvom rytteren sad forrest.$t$, closed_at=$t$2026-11-08 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7801 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$confirmed$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7801$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$The fatigue you saw did not count today's stages.$t$, title_da=$t$Den træthed, du så, talte ikke dagens etaper med.$t$, closed_at=$t$2026-11-20 12:00:00+00$t$::timestamptz WHERE id=ki;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$Fixed. Fatigue now includes the stages your rider has ridden today.$t$, $t$Rettet. Trætheden tæller nu de etaper med, din rytter har kørt i dag.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$Fixed. Fatigue now includes the stages your rider has ridden today.$t$);
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7925 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$checking$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7925$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$Rider comparison could not be used in portrait on a phone.$t$, title_da=$t$Rytter-sammenligningen kunne ikke bruges på en telefon i portræt.$t$, closed_at=$t$2026-11-26 12:00:00+00$t$::timestamptz WHERE id=ki;
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=6110 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$confirmed$t$, $t$fixed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 6110$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixed$t$, updated_at=now(), title_en=$t$Scouted projection was too low for the biggest young talents.$t$, title_da=$t$Scoutet prognose var for lav for de største unge talenter.$t$, closed_at=$t$2026-11-29 12:00:00+00$t$::timestamptz WHERE id=ki;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$The projection is no longer stuck too low. For some riders it now goes too high, which I've listed as its own issue.$t$, $t$Prognosen sidder ikke længere for lavt. For nogle ryttere går den nu for højt, og det står som sin egen fejl på listen.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$The projection is no longer stuck too low. For some riders it now goes too high, which I've listed as its own issue.$t$);
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=7139 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$checking$t$, $t$confirmed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 7139$t$; END IF;
  UPDATE public.known_issues SET status=$t$confirmed$t$, updated_at=now(), title_en=$t$Global Rank and honorary titles can lag behind the results.$t$, title_da=$t$Global Rank og hæderstitler kan halte efter resultaterne.$t$ WHERE id=ki;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$The ranking lists now update much faster. Global Rank and titles still follow later.$t$, $t$Ranglisterne opdaterer nu langt hurtigere. Global Rank og titler følger stadig senere.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$The ranking lists now update much faster. Global Rank and titles still follow later.$t$);
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=6882 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$confirmed$t$, $t$confirmed$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 6882$t$; END IF;
  UPDATE public.known_issues SET status=$t$confirmed$t$, updated_at=now() WHERE id=ki;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$I can't find any riders in this state right now, but I haven't found the cause yet.$t$, $t$Jeg kan ikke finde nogen ryttere, der står sådan lige nu, men jeg har ikke fundet årsagen endnu.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$I can't find any riders in this state right now, but I haven't found the cause yet.$t$);
  ki := NULL; found := NULL;
  SELECT id, status INTO ki, found FROM public.known_issues WHERE issue_ref=5911 AND published FOR UPDATE;
  IF found IS NOT NULL AND found NOT IN ($t$fixing$t$, $t$fixing$t$) THEN RAISE EXCEPTION $t$known issue baseline changed: 5911$t$; END IF;
  UPDATE public.known_issues SET status=$t$fixing$t$, updated_at=now() WHERE id=ki;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$I've switched on several speed improvements. I still need to measure how much they help.$t$, $t$Jeg har tændt flere forbedringer af hastigheden. Jeg mangler at måle, hvor meget de hjælper.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$I've switched on several speed improvements. I still need to measure how much they help.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8604) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, fixing_at) VALUES ($t$training$t$, $t$fixing$t$, $t$Some riders' projections have jumped far too high, up to 99 after only a few training sessions.$t$, $t$Nogle rytteres prognoser er sprunget alt for højt op, helt til 99 efter få træninger.$t$, TRUE, -100, 8604, $t$2026-11-29 12:00:00+00$t$::timestamptz, $t$2026-11-29 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$I'm designing a way to keep the top of the projection realistic. Until then, read very high projections with caution.$t$, $t$Jeg er ved at designe, hvordan toppen af prognosen holdes realistisk. Indtil da skal du tage meget høje prognoser med forbehold.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$I'm designing a way to keep the top of the projection realistic. Until then, read very high projections with caution.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8926) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, confirmed_at) VALUES ($t$races$t$, $t$confirmed$t$, $t$The race archive on the Results page is missing many races, from every season.$t$, $t$Løbsarkivet på Resultater-siden mangler mange løb, fra alle sæsoner.$t$, TRUE, -90, 8926, $t$2026-11-30 12:00:00+00$t$::timestamptz, $t$2026-11-30 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$The archive only loads part of the race list. I still need to make it load all of them.$t$, $t$Arkivet henter kun en del af løbslisten. Jeg mangler at få det til at hente dem alle.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$The archive only loads part of the race list. I still need to make it load all of them.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8945) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, confirmed_at) VALUES ($t$club$t$, $t$confirmed$t$, $t$Setting up a new team takes a while after you sign up.$t$, $t$Det tager et stykke tid at få oprettet et nyt hold, når du har tilmeldt dig.$t$, TRUE, -80, 8945, $t$2026-11-30 12:00:00+00$t$::timestamptz, $t$2026-11-30 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$You now see a calm screen while your team is set up. Making it faster is still on my list.$t$, $t$Du ser nu en rolig skærm, mens dit hold bliver gjort klar. Jeg mangler stadig at gøre det hurtigere.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$You now see a calm screen while your team is set up. Making it faster is still on my list.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8026) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, confirmed_at) VALUES ($t$training$t$, $t$confirmed$t$, $t$A training program can override the training you picked for today without telling you.$t$, $t$Et træningsprogram kan overstyre den træning, du har valgt for i dag, uden at du får besked.$t$, TRUE, -70, 8026, $t$2026-11-11 12:00:00+00$t$::timestamptz, $t$2026-11-11 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8688) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, confirmed_at) VALUES ($t$training$t$, $t$confirmed$t$, $t$In Programs you can only pick normal intensity, and active recovery is missing from the picker.$t$, $t$I Programmer kan du kun vælge normal intensitet, og aktiv restitution mangler i vælgeren.$t$, TRUE, -60, 8688, $t$2026-11-25 12:00:00+00$t$::timestamptz, $t$2026-11-25 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8689) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, confirmed_at) VALUES ($t$training$t$, $t$confirmed$t$, $t$The load column can show the race instead of the load, and 'Very hard day' may not match the fatigue forecast.$t$, $t$Belastningskolonnen kan vise løbet i stedet for belastningen, og 'Meget hård dag' passer ikke altid med træthedsprognosen.$t$, TRUE, -50, 8689, $t$2026-11-24 12:00:00+00$t$::timestamptz, $t$2026-11-24 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8060) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$youth$t$, $t$fixed$t$, $t$The Academy accounts showed wrong totals: youth auction purchases counted as costs, but sales didn't count.$t$, $t$Akademiregnskabet viste forkerte totaler: køb på ungdomsauktioner talte som udgift, men salg talte ikke med.$t$, TRUE, 0, 8060, $t$2026-11-12 12:00:00+00$t$::timestamptz, $t$2026-11-26 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=7990) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, confirmed_at) VALUES ($t$other$t$, $t$confirmed$t$, $t$On phones, rider names in the rider database can break into one letter per line.$t$, $t$På telefoner kan rytternavne i rytterdatabasen brække over med ét bogstav pr. linje.$t$, TRUE, -30, 7990, $t$2026-11-11 12:00:00+00$t$::timestamptz, $t$2026-11-11 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8933) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, fixing_at) VALUES ($t$training$t$, $t$fixing$t$, $t$Train now can warn that your team won't start a race it could never have entered.$t$, $t$Træn nu kan advare om, at dit hold ikke stiller op i et løb, holdet aldrig kunne have kørt.$t$, TRUE, -20, 8933, $t$2026-11-30 12:00:00+00$t$::timestamptz, $t$2026-11-30 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=5683) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at) VALUES ($t$training$t$, $t$checking$t$, $t$Some riders' potential moved by a point or two after the season change.$t$, $t$Nogle rytteres potentiale har flyttet sig et point eller to efter sæsonskiftet.$t$, TRUE, -100, 5683, $t$2026-11-29 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$Potential is meant to stay fixed. I'm checking why the number you see has moved.$t$, $t$Potentialet skal ligge fast. Jeg undersøger, hvorfor det tal, du ser, har flyttet sig.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$Potential is meant to stay fixed. I'm checking why the number you see has moved.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8855) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at) VALUES ($t$youth$t$, $t$checking$t$, $t$Some of your own riders show no potential, or a very low one, once the learning period ends.$t$, $t$Nogle af dine egne ryttere viser intet potentiale, eller et meget lavt, når læringsperioden er slut.$t$, TRUE, -90, 8855, $t$2026-11-26 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8924) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at) VALUES ($t$training$t$, $t$checking$t$, $t$Ability gains from training seem smaller since training moved to XP.$t$, $t$Evnerne ser ud til at stige mindre, efter at træningen er gået over til XP.$t$, TRUE, -80, 8924, $t$2026-11-29 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8663) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at) VALUES ($t$races$t$, $t$checking$t$, $t$A shared captain can't be told to ride for the stage win.$t$, $t$En delt kaptajn kan ikke få ordren om at køre efter etapesejren.$t$, TRUE, -70, 8663, $t$2026-11-23 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8500) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at) VALUES ($t$races$t$, $t$checking$t$, $t$The team classification in a stage race can show every team on 0:00 in an odd order.$t$, $t$Holdklassementet i et etapeløb kan vise alle hold på 0:00 i en mærkelig rækkefølge.$t$, TRUE, -60, 8500, $t$2026-11-19 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8914) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$training$t$, $t$fixed$t$, $t$Train now and the automatic training failed early on 30 November.$t$, $t$Træn nu og den automatiske træning fejlede tidligt den 30. november.$t$, TRUE, 0, 8914, $t$2026-11-30 12:00:00+00$t$::timestamptz, $t$2026-11-30 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$Fixed the same morning.$t$, $t$Rettet samme morgen.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$Fixed the same morning.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8940) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$club$t$, $t$fixed$t$, $t$The page jumped around and reloaded while a new team was being created.$t$, $t$Siden hoppede rundt og genindlæste, mens et nyt hold blev oprettet.$t$, TRUE, 0, 8940, $t$2026-11-30 12:00:00+00$t$::timestamptz, $t$2026-11-30 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8931) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$youth$t$, $t$fixed$t$, $t$Many U23 and junior races were heading for very small fields.$t$, $t$Mange U23- og juniorløb stod til at få meget små felter.$t$, TRUE, 0, 8931, $t$2026-11-30 12:00:00+00$t$::timestamptz, $t$2026-11-30 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  INSERT INTO public.known_issue_updates (issue_id, body_en, body_da) SELECT ki, $t$Fixed. Teams that have stopped playing no longer hold a place, and I've filled the youth groups up again.$t$, $t$Rettet. Hold, der er holdt op med at spille, optager ikke længere en plads, og jeg har fyldt ungdomsgrupperne op igen.$t$ WHERE ki IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.known_issue_updates WHERE issue_id=ki AND body_en=$t$Fixed. Teams that have stopped playing no longer hold a place, and I've filled the youth groups up again.$t$);
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8800) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$races$t$, $t$fixed$t$, $t$The Tactics tab could jump back to another stage.$t$, $t$Taktik-fanen kunne springe tilbage til en anden etape.$t$, TRUE, 0, 8800, $t$2026-11-26 12:00:00+00$t$::timestamptz, $t$2026-11-27 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8605) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$youth$t$, $t$fixed$t$, $t$Academy intake riders could not be signed to the senior squad when the youth squads were full.$t$, $t$Akademiryttere kunne ikke skrives til seniortruppen, når ungdomstrupperne var fulde.$t$, TRUE, 0, 8605, $t$2026-11-23 12:00:00+00$t$::timestamptz, $t$2026-11-26 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8608) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$training$t$, $t$fixed$t$, $t$Training groups could not be changed.$t$, $t$Træningsgrupper kunne ikke ændres.$t$, TRUE, 0, 8608, $t$2026-11-22 12:00:00+00$t$::timestamptz, $t$2026-11-23 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
  ki := NULL;
  IF NOT EXISTS (SELECT 1 FROM public.known_issues WHERE issue_ref=8381) THEN
    INSERT INTO public.known_issues (area, status, title_en, title_da, published, sort_order, issue_ref, created_at, closed_at) VALUES ($t$races$t$, $t$fixed$t$, $t$Saving tactics could lose your changes on other stages.$t$, $t$Når du gemte taktik, kunne ændringer på andre etaper gå tabt.$t$, TRUE, 0, 8381, $t$2026-11-17 12:00:00+00$t$::timestamptz, $t$2026-11-18 12:00:00+00$t$::timestamptz) RETURNING id INTO ki;
  END IF;
END
$ki$;
COMMIT;
