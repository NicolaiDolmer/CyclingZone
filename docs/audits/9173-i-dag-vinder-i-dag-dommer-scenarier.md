# #9173 og #8026 · Et tryk på I dag vinder i dag: dommer-scenarier (skrevet FØR koden, AGENTS 40)

Skrevet 22/12 af en uafhængig dommer, som kun fik ejerens ord og de gældende regler, ikke byggerens konklusioner. Samme dommer bedømmer rettelsen før merge.

**Grundlag:** ejerens ord på #9173, #8026, #8592, #8819, #9131, #7456, #7947, #9435, #9680, DO-1 til DO-13 (`docs/audits/8592-kun-denne-dag-dommer-scenarier.md`) og `docs/TRAINING_RULES.md`.

Ejerens afgørelse 16/12 på #9173 om en ændring på I dag for en rytter med ugeprogram: **"A: gælder kun i dag"**. Den nye række fra #9173, valg pr. pas og telefonudgaven er IKKE med her (udskudt 17/12). Kun de knapper, der findes i dag, rettes.

## Fælles regler

Står der ikke andet i tabellen, gælder disse. De gælder også U23 og junior.

- **Med program:** eget ugeprogram, gruppe, ugeblokke, rotation eller gammel ugerytme (kun indsats pr. ugedag).
- **Frit pas:** intet løb (heller ikke et, der venter på afgørelse), ikke skadet, ikke kørt.
- **F1, med program:** et tryk på I dag gælder alle frie pas på dagens danske dato og kun den (16/12). Ugeprogram, gruppe, rotationens rækkefølge, fast valg og valg for andre datoer er ens før og efter. I morgen, og samme ugedag i næste uge, kører programmet (26/11).
- **F2, uden program:** trykket er hans faste valg. Det gælder i dag og hver dag, til det ændres (23/11 på #7456, 26/11).
- **F3, visning:** I dag viser i rækken og i alle fem pas det, han faktisk træner, straks efter trykket og efter genindlæsning. Dagens belastning, skaderisiko og prognosen for i morgen regnes af det samme.
- **F4, "Gemt":** vises kun, når valget gælder efter F1 eller F2. Tager løb, skade eller grænse noget af det, siger I dag det med det samme.
- **Forrang:** løb og skade > træthedsgrænsen (undtagen når valget er nyere end grænsens markering) > dagens valg > rotation > ugeblok > ugedag > fast valg. Af to valg for samme dag vinder det nyeste.

## 1. Scenarier

| Nr. | Scenarie | Forventet |
|---|---|---|
| | **Med program** | |
| ID-1 | Eget ugeprogram siger Sprint i alle pas. Kl. 10 vælges Udholdenhed | Gemt for i dag: Udholdenhed. Pas 1-5: Udholdenhed. I morgen: programmet. I dag viser Udholdenhed, "Kun i dag" og "Tilbage til programmet" |
| ID-2 | Programmet har fem forskellige pas (A-E). X vælges | Pas 1-5: X. Samme ugedag i næste uge: A, B, C, D, E |
| ID-3 | Kun indsats: programmet siger Sprint på Hård, der trykkes Let | Pas 1-5: Sprint på Let. Træningen skifter ikke, heller ikke til et gammelt fast valg eller assistentens forslag. I morgen: Sprint på Hård |
| ID-4 | Først Sprint, så Let. Og omvendt | Begge veje: pas 1-5 Sprint på Let |
| ID-5 | Hvile (programmet siger VO2max) | Alle frie pas: hvile, ingen udvikling. I dag viser Hvile, og uden løb er Dagens belastning "Hviledag". I morgen: programmet. Aktiv restitution følger samme regel |
| ID-6 | Sprint, så Hvile, så Hård samme dag | Pas 1-5: Sprint på Hård. Træningen huskes hen over Hvile, som for faste valg nu |
| ID-7 | Programmet siger Hvile i dag. Udholdenhed vælges | Pas 1-5: Udholdenhed. I morgen: programmet |
| ID-8 | "Tilbage til programmet", eller "Program" i træningslisten | Valget for i dag er væk, også hvis det blev gemt i går. Pas 1-5: programmets pas og indsats. Ugeprogram, fast valg og andre datoers valg er urørt. Vises kun, når der er et valg for i dag, og dagen ikke er trænet |
| ID-9 | Program (Sprint) og et gammelt fast valg (Tempo), intet tryk | Pas 1-5: Sprint. I dag viser Sprint, ikke Tempo. Efter X og "Tilbage til programmet" er det faste valg stadig Tempo |
| ID-10 | Gruppe: tryk på én rytter | Kun han får valget i dag. De andre kører gruppens program, som er uændret. Han er stadig i gruppen og følger den i morgen |
| ID-11 | Rotation A, B, C med B næst: (a) X, (b) Hvile, (c) kun Let, (d) X og så "Tilbage til programmet" | (a) Pas 1-5: X; i morgen er pas 1 B. (b) Hvile; i morgen er pas 1 B. (c) B, C, A, B, C på Let; i morgen er pas 1 A (U-2). (d) B, C, A, B, C i dag |
| ID-12 | Ugeblokke med lås på E i pas 5: (a) X, (b) kun Let | (a) Pas 1-5: X, ingen lås, intet flyttes eller indhentes; i morgen gælder ugeblokke og lås igen. (b) Ugeblokkens egne pas på Let, låsen står |
| ID-13 | Gammel ugerytme | Træning og indsats vinder begge i dag (som ID-1 og ID-3). I morgen: rytmen og det faste valg som før |
| ID-14 | Programmet rettes, eller han får et nyt, efter dagens valg | Dagens valg står i dag, og rettelsen gælder fra i morgen. "Tilbage til programmet" giver det nye program (U-3) |
| | **Uden program** | |
| ID-15 | Fast valg A, B vælges (også på et hold med gammel holdrytme) | Fast valg = B. Pas 1-5: B i dag, i morgen og frem. I dag viser hverken "Kun i dag" eller "Tilbage til programmet" |
| ID-16 | Kun indsats, eller Hvile og senere Hård | Gælder i dag og frem, til det ændres. Træningen er den samme, også efter Hvile. Har han aldrig valgt, er det assistentens træning, og rækken viser den |
| | **Flere valg og flere ryttere** | |
| ID-17 | I går blev C gemt for i dag ("Kun denne dag"). I dag trykkes B | Pas 1-5: B. I morgen: programmet; uden program B |
| ID-18 | Valg for i dag (X) og gemt valg for i morgen (Hvile) | I dag X, i morgen Hvile, derefter programmet (uden program: X). Fortrydes det ene, står det andet |
| ID-19 | To hurtige tryk (Hård, så Let) med svar i omvendt rækkefølge, eller fra to enheder | Det sidste tryk er gemt, vist og trænet |
| ID-20 | Holdlinjen, Hvile til alle: (1) ugeprogram, (2) gruppe, (3) rotation, (4) uden program, (5) løb i pas 3, (6) løb i alle fem pas, (7) skadet hele dagen | 1-3: hvile i dag, programmet i morgen. 4: hvile i dag og frem. 5: hvile i pas 1, 2, 4, 5, løbet i pas 3. 6: ikke med. 7: med program ikke med; uden program gemmes det faste valg og gælder, når han er rask (som nu). Hver række viser sit eget resultat |
| ID-21 | Holdlinjen, Let uden valgt træning | Hver rytter beholder den træning, han har i dag (programmets, den faste eller assistentens), på Let. Kendes ingen, gættes der ikke: linjen beder om en træning |
| ID-22 | Holdlinjen, gemning fejler for nogle | Kun ryttere, hvor valget gælder, viser "Gemt". De andre viser det, der stadig gælder, og en fejl. Rytter fra et andet hold: alt afvises, intet gemmes (DO-5b) |
| | **Løb, skade og træthedsgrænse** | |
| ID-23 | Løb i pas 3, ikke kørt. X vælges | Pas 1, 2, 4, 5: X. Pas 3: løbet, låst med navn. Ét løb låser ikke rækken |
| ID-24 | Etapen i pas 3 er kørt og afregnet kl. 13. X vælges kl. 14 | Pas 3 står, som det blev kørt. Pas 1, 2, 4, 5: X, også 1 og 2, for de er ikke kørt endnu. Et kørt pas ændres aldrig |
| ID-25 | Løb i alle fem pas | Intet kan vælges, intet gemmes |
| ID-26 | Efter valget: (a) han udtages til løb i pas 4, (b) løbet aflyses, eller han starter ikke | (a) Pas 4 er løb, resten X, og I dag siger, at løbet tog passet. (b) Passet er frit og træner X, ikke programmet |
| ID-27 | Hviledag i et etapeløb, ingen etape i dag | Alle fem pas er frie: X (ejeren 5/12, #9204) |
| ID-28 | Skade: (a) hele dagen, (b) kun pas 1-2, (c) styrt efter valget | (a) Intet at vælge i rækken, intet "Gemt". (b) Pas 1-2 skadet, pas 3-5 X. (c) De skadede pas er hvile, og I dag siger, at skaden tog valget |
| ID-29 | Grænsen er ikke overskredet, da Hård vælges kl. 10. En etape i pas 3 løfter ham over | Pas 1-2: Hård. Pas 3: løbet. Pas 4-5: grænsens pas. I dag siger, at grænsen tog valget i nogle pas |
| ID-30 | I dag viser på rytteren, at grænsen har ændret dagen. Derefter vælges Hård | Alle frie pas: Hård. I dag siger, at valget går forud for grænsen. I morgen gælder grænsen igen |
| ID-31 | Grænsen er overskredet, men I dag viser det ikke, da han trykker | Grænsen bestemmer, og I dag siger det med det samme, aldrig kun "Gemt". Trykker han igen, når linjen er vist, vinder valget. Samme for reglen om dagen efter en etape (pas 1) |
| ID-32 | Efter ID-30: (a) nyt valg, (b) "Tilbage til programmet" | (a) Det nyeste valg går stadig forud (U-4). (b) Programmet, og grænsen bestemmer igen |
| | **Træn nu, midnat og sæsonskifte** | |
| ID-33 | X vælges, Træn nu kl. 11 | Alle frie pas køres straks som X (grænsen som ID-29). Han trænes ikke igen automatisk. I dag viser dagen som trænet med X |
| ID-34 | Tryk efter Træn nu, også fra en gammel side, en anden enhed, eller mens et løb venter | Afvist for alle: intet gemt, intet "Gemt", det trænede står. Valg for i morgen kan stadig gemmes |
| ID-35 | Tryk efter den automatiske træning samme dag (så længe den kører kl. 20) | Med program: afvist. Uden program som nu: kan det gemmes, gælder det tidligst fra i morgen og vises sådan. Dagens pas ændres ikke |
| ID-36 | Kl. 24 tændt: tryk kl. 23.59, holdet er ikke trænet | Gælder den dato, der slutter. Den automatiske træning efter midnat bruger valget i alle frie pas. Det ryddes først, når datoen er gjort op (DO-9). Den nye dag: programmet |
| ID-37 | Tryk kl. 00.01, gårsdagen er ikke talt op | Afvist med den ene besked øverst ("Gårsdagens træning tælles op. Du kan gemme igen, når den er færdig."). Intet gemt, gårsdagen uændret. Gælder alle knapper, også "Tilbage til programmet" |
| ID-38 | Tryk kl. 00.10, gårsdagen er talt op | Gælder den nye dag; gårsdagen er uændret. Viser siden stadig gårsdagen, gemmes intet på en anden dag end den viste: siden skifter dag, eller trykket afvises |
| ID-39 | Trykket rammer, mens træningen kører | Enten gælder det alle pas, der ikke er kørt, og vises sådan, eller også afvises det. Aldrig "Gemt" med programmet trænet |
| ID-40 | Sæson 7 åbner lørdag 26/12 (planlagt kl. 17). Valg kl. 14, træning efter åbningen | Lørdagens frie pas: valget. Søndag: programmet; uden program det faste valg, også Hvile (ejeren 8/12, #9302) |
| ID-41 | Samme lørdag, valg efter åbningen, lørdagen er ikke trænet | Gælder lørdagens træning, ikke først søndag. Søndag som ID-40 |
| ID-42 | Tryk i de minutter, sæsonen skifter | Kan det ikke gemmes, afvises det med en besked. Aldrig "Gemt" |
| | **Kontakt, fejl og resten** | |
| ID-43 | Kontakten for "Kun denne dag" slukket, eller beta og holdet er ikke med | Med program: intet "Gemt", og intet gemmes, heller ikke i det faste valg. Uden program: som ID-15 og ID-16. Motoren er som før (DO-8) |
| ID-44 | Gemning fejler (net, server, for mange tryk, ugyldigt pas) | Intet "Gemt". Rækken viser igen det valg, der gælder, med en fejl. Intet er halvt gemt |
| ID-45 | De andre knapper: valgpanelet, de fem pas under "Alle pas", assistentens forslag, Dagens beslutning, "Sæt for gruppe" | Samme regler som rækken (F1-F4). Valget gælder hele dagen; ét pas for sig er ikke med |
| ID-46 | (a) Han skifter hold efter valget. (b) Han kommer til efter holdets Træn nu | (a) Det gamle holds valg følger ikke med. Han trænes af det hold, han er på, når der trænes, højst én gang pr. dato (ejeren 21/12, #9680). (b) Kan valget ikke nå dagens træning, afvises det (U-8) |
| ID-47 | Slutprøve på computer og telefon for ugeprogram, gruppe, ugeblokke, rotation, ugerytme og uden program | Tryk, "Gemt", genindlæs, træn (Træn nu og automatisk): de fem kvitteringer er det, I dag viste. Næste dag er som uden trykket (uden program: valget) |

## 2. Ændringer i DO-1 til DO-13

- **DO-1 og "Ikke i scope: indsats":** på I dag er indsatsen nu en del af valget (alle træninger på alle indsatser, 20/11 og 4/12). Dagsvælgeren er uændret.
- **DO-2:** reglen står. Tilføj, at pas, der allerede er kørt, ligger fast.
- **DO-2b: skal vendes.** Ejeren 5/12 (#9204): kun et pas, hvor rytteren faktisk kører, er løb. På en hviledag i et etapeløb træner valget, og "binding" udgår af forrangen.
- **DO-3 og DO-4:** står, når der vælges et andet pas. Vælges kun indsats, kører programmets egne pas, så rotationen rykker, og låsen står.
- **DO-6:** fortrydelsen skal også virke for i dag.
- **DO-7:** i dag må ikke afvises, så længe dagen ikke er trænet (12/11, 4/12, 16/12). Fortid og mere end 7 dage frem afvises stadig.
- **DO-8:** tilføj, at I dag ikke må sige "Gemt" til en rytter med program, når kontakten er slukket.
- **DO-9:** står. Med kl. 24 bliver det hverdagen, for hvert valg for i dag gøres op efter midnat.
- **DO-10b og DO-10c:** grænsens markering kan nu også stå for i dag. Serveren afgør den stadig selv, og datoer efter i morgen får den aldrig.
- **DO-11:** står for dagsvælgeren. Tilføj, at et tryk på I dag uden program er det faste valg og slår et ældre dagsvalg for i dag.
- **DO-12:** linjerne gælder også valg truffet i dag.
- **"Ikke i scope: valg for i dag"** udgår. "Et pas pr. felt" står (17/12).
- **Uændret:** DO-2c, DO-5, DO-5b, DO-10a, DO-13.
- **Uden for DO:** noten 12/11 i #8026 og FT-6 i designet fra 23/11 ("dagens felt i programmet rettes") er afløst af "Ugeplanen ændres aldrig" (26/11) og "gælder kun i dag" (16/12).

## 3. Uafklaret, og hvad byggeren gør

- **U-1 Kun indsats, når programmet har forskellige pas:** hvert pas beholder sin træning, og et hvilepas forbliver hvile. Teknisk, men vis det på ejerens billede. Skal alle fem have samme træning, skal ejeren spørges først.
- **U-2 Kun indsats i en rotation:** rotationen rykker, for dens pas blev kørt (ejerens svar 21/11 om "samme pas på let"). Teknisk.
- **U-3 Programmet rettes efter dagens valg:** dagens valg står. "Dagsvalg vinder over programmet for den dag" (4/12) er nyere og klarere end "nyeste ændring vinder. Ish." (25/11). Teknisk, men skriv det på ejerens kort, så ejeren kan sige fra.
- **U-4 Nyt valg, efter han samme dag har valgt imod grænsen:** går stadig forud, for han har set markeringen. Teknisk.
- **U-5 Er grænsen synlig i dag?** I dag viser nu et antal ryttere over grænsen, men kun på rytteren selv, hvis han har et dagsvalg. Efter ejerens ord 26/11 ("dagen er markeret") tæller kun markeringen på rytteren. Teknisk, byg som ID-31.
- **U-6 Træning valgt uden at røre indsatsen:** passets eget niveau. Har han selv valgt indsats, beholdes den. Sådan gør siden nu. Teknisk.
- **U-7 Let, Mellem eller Hård alene, når programmet kun har Hvile i dag:** hans seneste træning eller assistentens må bruges, hvis rækken viser den med det samme. Ellers skal han vælge. Teknisk.
- **U-8 Ny rytter efter holdets Træn nu:** låsen gælder nu hele holdet, så valget afvises tydeligt. At han skal kunne trænes senere samme dag (21/12), hører til #9680. Teknisk nu.
- **U-9 Kontakten slukket:** vis ikke et valg, der ikke kan virke. Teknisk.
- **U-10 Ordene:** "Kun i dag" (19/11) og "Tilbage til programmet" (16/12) findes allerede. Ejeren ser billeder før merge.
- **U-11 "Jeg bruger ikke program længere på ham her" (25/11):** ikke med. Et tryk på I dag må aldrig fjerne programmet. Hører til det udskudte design.
- **U-12 Kl. 20 eller 24:** TRAINING_RULES siger stadig kl. 20. Kl. 24 ventes tændt 23/12 og kan blive rullet tilbage, så rettelsen skal virke med begge. Teknisk. Det kendte hul på op til et minut ved midnat følges på #9588 og tæller ikke imod rettelsen.

## 4. Det ser dommeren efter i den færdige rettelse

1. ID-47 for alle seks slags: både træning og indsats på kvitteringen er det, I dag viste.
2. Før og efter: ugeprogram, gruppe, rotation, fast valg (med program) og andre datoer er uændrede.
3. Alle gemmeveje fra I dag følger samme regel, også en side, der var åben før udgivelsen.
4. Låsen efter Træn nu gælder også valg for i dag. Vejen for "Kun denne dag" har nu kun midnatsvagten.
5. Midnat med kl. 24 både tændt og slukket. Valget ryddes ikke, før datoen er gjort op.
6. ID-41 for ryttere uden program: det faste valg gemmes i den aktive sæson, men motoren læser det for datoens sæson.
7. Grænsen alle tre veje (ID-29 til ID-31), afgjort af serveren.
8. Holdlinjen med blandede ryttere og delvis fejl.
9. Boksen "Kun i dag" over tabellen viser nu én linje pr. rytter med et valg. Ét tryk på holdlinjen må ikke fylde den med hele holdet.
10. Slukket kontakt og hold uden dagsvalg: motoren er præcis som før.
11. Kun de eksisterende knapper, intet fra det udskudte design. Scenarier, TRAINING_RULES, Hjælp og patch note følger med.
