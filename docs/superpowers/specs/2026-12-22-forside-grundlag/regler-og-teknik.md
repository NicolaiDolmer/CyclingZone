> Grundlag for [den tilpasselige forside](../2026-12-22-tilpasselig-forside-design.md) (#3513), samlet 22/12-2026. Et øjebliksbillede: tjek koden og issuet, før du bygger på en linje. Strider noget her mod specen, gælder specen.

# Ny forside (`/dashboard`): regler og teknik

Samlet 22/12-2026 fra `main` (ae024a6f8). Kun læst: intet er kørt, bygget eller målt på ny.
"Forsiden" er `/dashboard`, ikke den offentlige side `/`.

Mærker: **[Låst]** = ejeren har besluttet det. **[Regel]** = står i et bindende dokument. **[Forslag]** = ikke besluttet.

---

## 0. Modstridende regler (læs først)

Nyeste står først. "Brug" er min anbefaling, ikke en ejerbeslutning, medmindre der står andet.

| # | Den ene regel | Den anden regel | Brug |
|---|---|---|---|
| M1 | Ejeren nu: må ikke blive dårligere "på et eneste område". Samme i TASTE P24 (8/12) | Forslaget om at fjerne syv kort. Spurgt to gange, **ikke besvaret med ja** | Intet kort forsvinder uden ejerens ja. Hvert bud viser, hvor hvert af dagens kort er blevet af |
| M2 | Dashboard, Mit Hold, U23 og Junior beholder holdnavnet som titel (ejer 25/12, #9447). Det afløser "Dashboard" som titel fra 22/12. De øvrige sider får menuens ord bag `titles_tabcounts_9447` | Som koden og TASTE P4 | 25/12 |
| M3 | Tom side viser rigtigt indhold, ellers én rolig linje med grå knap, uden stiplet kasse og ikon (22/12, Fælles 5) | TASTE P6 og PAGE_TEMPLATES: ikon, handling, faktum, knap | 22/12. Kravet om, at teksten er en handling, består |
| M4 | Luft: 14 px inde i kort, 10 px mellem kort, lidt ekstra over nye grupper (17/12, #9061). Ikke bygget | PAGE_TEMPLATES: 20 px (16 på telefon) og 14 px | 17/12 |
| M5 | Skrift: IBM Plex Sans til tekst og tal, Bebas kun til det store navn (17/12). "Ja, byg den" 22/12 (#8698), nyt ja kræves før den går live | TASTE og PAGE_TEMPLATES: Inter Tight | Vis bud i IBM Plex Sans, og skriv det på billedet |
| M6 | Dagens etaper og "Sådan gik det for dit hold" bliver **ét kort** (17/12, valg 16 D, #9447). Koden har stadig to kort | DASHBOARD_RULES §2 og §4: to adskilte pladser | 17/12 |
| M7 | Saldoen står kun i menuen (17/12, Fælles 1). #9475 beholdt en linje på telefon | Telefonens nye menu får saldoen øverst (#9465, slukket kontakt `phone_nav_9465`) | Behold linjen på telefon, til den nye menu er tændt, ellers mister spilleren noget |
| M8 | Alle advarsler ligger i "Næste træk" (17/12). Ingen bannere øverst på nogen side (12/11, #8070) | DASHBOARD_RULES tillader `RacePausedBanner`, spørgeskema, comeback- og tilmeldingskort øverst | Ingen bokse over indholdet. Undtagelser: M9 |
| M9 | Tilmeldingskortet skal ses hurtigst muligt og må ikke foldes væk (16/11, #8282, #8300). Øverst med guld (19/11, #8427) | Ingen bannere (12/11) | Åbent valg. Skitse #8305 løste det som fristlinje + guldknap i sidehovedet. Spørg ejeren med billede |
| M10 | Bredde: **ikke** tilbage til smal 896 px (16/11, #8300) | PAGE_TEMPLATES T1 = 896. Koden = 1024. Skitse #8305 = op til 1600 | Bredde er et åbent valg (#9447: "Dashboards bredde" venter). Vis mindst ét bud over 1024 |
| M11 | Aldrig en stak af kort, højst 2 kort før 1000 px (20/8, 6/9) | #3513 (7/8): spillerens eget bræt med mange kort | Få flader som standard. Resten er tilvalg |
| M12 | Alt skal kunne tilpasses (18/8, #3513) | Den faste top kan ikke skjules (7/8, #3513) | 18/8. Skjuler man "Næste træk", vises advarslerne stadig (17/12) |
| M13 | Visningsvalg huskes på brugeren på tværs af enheder (12/11) | Koden gemmer i `localStorage` (`cz-dashboard-layout`) | 12/11. Fundamentet findes: `userUiPrefs`. Nøglen skal tilføjes i både frontend og backend |
| M14 | Karriereøjeblikke og Hero & Agony kun ved noget stort og nyt (3/11, #7626) | Koden har dem som faste kort | 3/11 |
| M15 | Årsmøde og sæsonbjælke længere op (3/11, #7626) | DASHBOARD_RULES §4: årsmøde sidst. §2: intet flyttes uden nyt ja | Vis placeringen som et spørgsmål |
| M16 | Følg modern web guidance, medmindre andet er aftalt (17/12) | Guiden anbefaler shimmer på skeletter og 24 px trykflader | Andet **er** aftalt: ingen shimmer (11/11, #2230) og 44 px |
| M17 | Layoutskift under 0,05 (#8019) | Under 0,1 (#8709, `perf-budget.json`) | 0,05 som mål, 0,1 som hård grænse |
| M18 | Ny browserteknik: "Ja, som ekstra lag" (17/12, valg 4) | TASTE P26 siger stadig "forslag" | 17/12. Fallback er et krav (#9073) |

**Dokumenterne er bagud.** TASTE, PAGE_TEMPLATES og DASHBOARD_RULES mangler M2-M6. #9447 er nyeste kilde: "Spørg ikke om dem igen."

---

## 1. Bindende regler for forsiden

### Indhold og rækkefølge
1. **[Låst]** Forsiden skal være spillets bedste side. (#8300, 16/11)
2. **[Låst]** Først wireframes, ingen produktkode. Foren #3513, skitserne A/B/C og "Mit fund, min plan". (#8300, 16/12)
3. **[Låst]** #8448-målingen pr. kort læses, før designet låses. Kortenes `data-dashboard-card`-id bevares, så før og efter kan sammenlignes. (#8300, #8448)
4. **[Låst]** Alle advarsler ligger i "Næste træk": røde rækker øverst, kontraktfrist som neutral række nederst. (#9447, 17/12)
5. **[Låst]** På telefon står "Næste træk" over resultatet **kun** ved en rød række, og kortet flytter sig aldrig bagefter. (DASHBOARD_RULES §2, 17/12)
6. **[Låst]** Første løb ejer toppen alene for en ny spiller. Onboarding står over "Næste træk". (#3310, #2288; #8427: "Get started" først for nye)
7. **[Låst]** Comeback-kortet har fast plads sammen med tilmeldingen. (#8970, 1/12)
8. **[Låst]** Beslægtet indhold ved siden af hinanden, langt mere kompakt, standardrækkefølge efter faktisk brug. (#3513, 18/8)
9. **[Regel]** Ét tal, én ejer: samme kilde som siden, kortet fører til. Linket lander på selve handlingen. (#3513, #8447)
10. **[Regel]** Siden skal virke til både 90 sekunder og 15 minutter. Ingen streaks eller dagligt pres. (#3513)
11. **[Regel]** Tomme moduler forsvinder uden at efterlade et hul. Et modul må aldrig vælte siden. (DASHBOARD_RULES §3)
12. **[Regel]** Skjulte tal må ikke afsløres. Dom over plan og rytter kun i ord. (#1791, D-036, CYCLINGZONE_VISUALS)
13. **[Låst]** Spoilerskjold: ingen vinder på forsiden, når skjoldet er slået til. Forsidens del er **ikke bygget**. (#7859, #8338)
14. **[Regel]** Intet opdigtet: hvert tal og hver sætning kan spores til data. (TASTE P11, #3397)

### Udseende
15. **[Regel]** Under 250 px sidehoved før første data ved 1280×900. (TASTE P1)
16. **[Regel]** Ægte cykeldata er billedet: etapeprofil, tidsgab, flag, trøjer. Samme profil tegnes ikke to gange på siden. (TASTE P2, P19)
17. **[Regel]** Én guldknap pr. view, styret af `computeDashboardGoldCta`. Aldrig guldtal. (TASTE P3)
18. **[Låst]** Ingen række med store nøgletal øverst. I stedet én linje med det, spilleren kan gøre noget ved. Besluttet for Mit hold først; TASTE §3 forbyder også nøgletalsstribe under toppen. (#9447 Fælles 3, 17/12)
19. **[Regel]** Bebas kun til ét stort navn. Aldrig på korttitler eller tal. (TASTE P4)
20. **[Regel]** Hårstreger, 5 px radius, ingen skygger, gradienter, glød, venstrebjælker eller kort i kort. Kun stregikoner, ingen emoji eller pile. (TASTE §3, P7)
21. **[Låst]** Ingen runde pilleformer og cirkler: "det ligner sådan noget AI-slop". (#9447, 17/12)
22. **[Låst]** Fanerne beholder deres antal som i dag. (ejer 25/12, #9447; afløser Fælles 6 fra 22/12)
23. **[Låst]** Gruppeoverskrift er én linje, der bliver stående og kan foldes. Spillet husker valget. (#9447 Fælles 7, 22/12)
24. **[Regel]** Rytter- og holdnavne er altid links. Navnecellen har kun navn; type står for sig. (TASTE P12)
25. **[Regel]** Talformat: `+1:29`, `20 pts`, `11.8 km`. CZ$ uden for tabeller; i tabelrækker rene tal. Manglende værdi får en kort grund. (TASTE P13, 17/12)
26. **[Regel]** Kun kittets komponenter og farver fra `tokens.json`. Rå hex afvises i CI. Lyst og mørkt tema. (P20, DESIGN_TOKENS)
27. **[Regel]** Indholdet bestemmer bredden; container queries frem for skærmbredde. (TASTE P23, 8/12)

### Tekst
28. **[Regel]** Engelsk først, dansk under. Almindelige bogstaver overalt, ingen lange tankestreger, ingen fyldord, ingen forkortelser. "Jeg", aldrig "vi". Én sætning på fladen, resten i Hjælp. (TONE_OF_VOICE, P9, #8725)

### Bevægelse og indlæsning
29. **[Regel]** 140-240 ms, kun `transform`, `opacity`, `clip-path`. Tal, der ændrer sig, tæller op. Intet ved reduceret bevægelse. (TASTE P14)
30. **[Låst]** Skeletter er stille grå linjer. Kendt indhold bliver stående under genhentning. (#2230 11/11, DASHBOARD_RULES §3)
31. **[Låst]** Siden må ikke stå og genindlæse synligt, når fanen bare er åben. (ejer 16/11, gengivet på #8005)
32. **[Regel]** Ingen 3D eller WebGL på forsiden. (CYCLINGZONE_VISUALS, 20/12)

### Proces
33. **[Regel]** Valg vises side om side med ægte data, før/efter, fordele og ulemper, én anbefaling og mindst ét bud, der skubber til status quo. (TASTE P17, P24)
34. **[Regel]** Ejeren ser billeder ved 390 og 1440, før noget merges. (AGENTS 37, #3513)

---

## 2. Færdige byggesten

Stier er under `frontend/src/`.

| Byggesten | Fil | Hvad den kan |
|---|---|---|
| Ramme | `components/ui/PageHeader`, `Card`, `Section*`, `CollapsibleSection.jsx` | Sidehoved, kort, sektion, fold. Fold husker **ikke** valget i dag |
| Tilstande | `components/ui/ReservedBody.tsx`, `QueryState.tsx`, `EmptyState`, `ErrorState`, `Skeleton` | Reserveret højde uden hop; fejl med "Prøv igen"; stille skelet |
| Valg og mærker | `components/ui/Segmented`, `Tabs`, `Badge`, `StatusBadge`, `ProgressMeter.jsx` | `Badge` neutral med kant er ejerens valg til tællere |
| Overlays | `components/ui/overlay/` (Dialog, Menu, Popover, Tooltip) | React Aria. **Intet fælles bundark endnu**; `tactics/mobile/PhoneSheet.tsx` og `planning/RaceSheet.tsx` er lokale |
| Tabel | `components/ui/DataTable`, `dataTable/` | Tæt fælles tabel til stillingen |
| Etapeprofil, stor | `components/race/v6/V6RouteProfile.tsx` | Spillets fælles rute med stigninger, spurter og mål, i kolonnens egen bredde |
| Etapeprofil med valg af etape | `components/planning/RouteProfile.tsx` | Etapelinje, profil og stigninger. Kan foldes |
| Etapestribe, små profiler | `components/race/v6/V6StageStrip.tsx`, `race/stagePageV2/StageStripV2.tsx` | Små profiler side om side |
| Løbshoved som ét kort | `components/race/v6/V6RaceHeroCard.tsx` | Navn, tal, frist, guldknap, spoilerplads. Bygget til løbssiden (T3); på forsiden kræver den ejerens valg |
| Dine ryttere på etapen | `components/race/v6/V6YourDay.tsx` | Plads, flag, navn og tidsgab for egne ryttere |
| Løbsfortælling | `lib/raceRecap.js` (`buildRaceRecap`), `race/stagePageV2/RaceStoryCard.tsx` | Sætninger bygget af data |
| Lille kurve | `components/training/TrainingScoreSparkline.tsx` | Den låste opskrift. **Ikke en fælles komponent endnu** |
| Rytter, løb, flag | `RiderLink`, `RiderNameCell`, `RiderTypeBadge`, `RiderHoverCard`, `RaceLink`, `Flag`, `rider/ChampionJersey.tsx` | Ens navne, links, flag og hover-kort |
| Forsidens kort | `components/TodayStagesStrip.jsx`, `MyLatestResultCard.jsx`, `NextActionsCard.jsx`, `TeamSelectionCtaCard`, `GlobalRankWidget`, `ForumHighlightsCard`, `DashboardCustomizeMenu` | Dagens indhold, klar til at blive samlet om |
| Forsidens data | `data/dashboardData.ts`, `lib/dashboardDivStandings.js`, `lib/dashboardGoldCta.js`, `lib/dashboardReserveHints.ts` | Data, stilling, guldregel, huskede højder |
| Live | `hooks/useRealtimeRefetch`, `lib/realtimeChannel*.js` | Lytter på databasen med 400 ms samling. Stopper ikke, når fanen er skjult |
| Husk på kontoen | `lib/userUiPrefs.ts` + `backend/lib/userUiPrefs.js` | Gemmer på tværs af enheder, med lokal kopi til første billede |
| Måling | `lib/dashboardCardEvents.ts` | Visning og klik pr. kort |
| Spoiler | `components/spoiler/useSpoilerShield.ts` | Skjoldets tilstand |

**Skal rettes, når forsiden bygges om (set i koden):** auktions- og transferrækker er `<div onClick>` og kan ikke nås med tastatur; rytternavne dér er ikke links; hastende tid pulserer (`animate-pulse`); sæsonens statusmærke er en rund pille; sæsontal bruger `font-mono`; `max-w-5xl` passer til ingen aftalt bredde.

---

## 3. Moderne webteknik

Gulvet er Baseline Widely available (#9073). Alt nyere skal have fallback; `scripts/check-browser-baseline.mjs` fejler ellers.

### Bruger spillet allerede
React 19.3 med React Compiler, TanStack Query 5, Supabase Realtime, Tailwind 4, container queries (14 filer, ikke på forsiden), service worker med push og app-mærke, `prefers-reduced-motion`, forudhentning af startfiler (`modulepreload`).

### Nyt for forsiden, i anbefalet rækkefølge

| Teknik | Det mærker spilleren | Støtte (ifølge guiden) | Fallback | Pris |
|---|---|---|---|---|
| **A. Ét samlet forside-kald** (#8008) plus tidlig hentning af `Layout` og side | Siden er klar flere sekunder før. #8008 anslår 1,5-2,0 s for kaldet og 1,0-1,5 s for filerne på langsom telefon | Alle | Dagens enkeltkald | Middel: backend, adgangsregler, prøver |
| **B. Siden opdaterer sig selv** (#6522): Realtime + Query, pause når fanen er skjult | Nyt resultat kommer uden genindlæsning, med rolig markering og tal, der tæller op | Alle | Hent igen, når fanen vises | Middel. Må ikke belaste databasen i baggrunden |
| **C. Hent næste side ved hover, fokus eller tryk** (`prefetchQuery` + import af sidefilen) | Løb og rytter åbner hurtigere. Målt 25/11: løbsside 1,9 s og rytter 1,4 s i median | Alle | Almindeligt klik | Lav. Kun links, spilleren peger på |
| **D. Kort, der former sig efter egen plads** (container queries) | Samme kort er rigtigt i smal, bred og telefon, også når spilleren flytter rundt | Widely available, Baseline siden 14/2-2023 | Ikke nødvendig | Lav |
| **E. Glidende overgang fra kort til side** (View Transitions) | Etapeprofilen på forsiden vokser til løbssidens profil. Man ser, hvor man kom fra | Newly available siden 14/10-2025: Chrome 111, Safari 18, Firefox 144 | Siden skifter straks som i dag | Middel. Se note |
| **F. Sidste kendte svar vises straks** og opdateres bagefter | Tilbagevendende spiller ser indhold med det samme | Alle | Skelet | Middel. Skal høre til én konto og aldrig vise en udløbet frist som gyldig |
| **G. `content-visibility: auto`** på det, der ligger under første skærm | Roligere rul på svage telefoner | Newly available siden 15/9-2025: Chrome 108, Firefox 130, Safari 26 | Ignoreres uden skade | Lav, men **lille gevinst**, hvis siden bliver kort |

**Noter**
- **E:** React 19.3.1 eksporterer `ViewTransition`, set i den installerede pakke. Spillet bruger `BrowserRouter`; om overgangen virker sammen med lazy-hentede sider, er **ikke prøvet**. Guiden kræver unikt navn pr. element, få elementer, ingen animation ved reduceret bevægelse, og at fokus flyttes til den nye overskrift.
- **Etapeprofilen som SVG i siden** er spillets eget cykelbillede: ingen billedfil, skarp i alle størrelser, begge temaer. Den er dog stadig afhængig af, at data er hentet.
- **Kort som links:** guiden siger ét link om hele kortet, hvis der ikke er andre knapper i det; ellers link i overskriften og separate knapper.

### Fravalg
- **Speculation Rules:** guiden siger udtrykkeligt nej til enkeltside-apps som vores. Findes heller ikke i Safari og Firefox. Brug C.
- **Overgange inde i ét kort** (element-scoped): begrænset støtte. Vent.
- **Shimmer på skeletter:** ejeren har fravalgt det.
- **3D, video og rullebundne effekter:** strider mod reglerne eller giver spilleren intet.

---

## 4. Målbare krav

| Krav | Mål | I dag | Kilde |
|---|---|---|---|
| Største indhold synligt (LCP), telefon | < 2,5 s | **9,5 s** i CI 17/12 · 11,5 s i drift 25/11 | `scripts/perf-budget.json`, #8709 |
| Samme, computer | < 2,5 s | 2,8 s i drift 25/11 | #8709 |
| Alle kort klar, telefon | Ejerens valg. #8008 venter 5-6 s efter planen | ca. 10 s i lab 13/11 | #8008 |
| Svar på tryk (INP) | < 200 ms | 48 ms i CI 17/12 | `perf-budget.json` |
| Layoutskift (CLS), telefon | < 0,05, aldrig over 0,1 | **0,223** i CI 17/12 · 0,001 i drift 25/11 | `perf-budget.json`, #8019, #8709 |
| Datakald ved første visning | Mål ikke aftalt. Forslag: højst 2 runder | **76 kald i 7 runder** i lab 13/11, ikke genmålt | #8008 |
| Hentet data | ≤ 821 KB, må kun falde | 821 KB i CI 17/12 | `perf-budget.json` |
| Første JavaScript | ≤ 417 KB gzip | Aktuel værdi ikke målt | `frontend/bundle-budget.json` |
| Sidens egen JavaScript | ≤ 50 KB gzip pr. del | ca. 30 KB 13/11 | samme, #8008 |
| Højde på telefon | Mål ikke aftalt | 5.915 px 7/8 · ca. 5.300 px ifølge dirigenten | #3513 |
| Sidehoved før data | < 250 px | Ikke målt nu. Skitse #8305: 137 px | TASTE P1 |
| Trykflader på telefon | ≥ 44×44 px | Ikke målt på forsiden | TASTE P16, MOBILE_TASTE |
| Kontrast | 4,5:1 tekst, 3:1 kanter | Ikke målt på forsiden alene | WCAG 2.2 AA, #8737 |
| Stor systemtekst (200 %) | Ingen vandret rul | 98 px for bred på telefon 8/12, målt med forsøgsmærke, som ikke er slået til | #9327 |
| Rulledybde | < 70 % | 94 % 12/10 | #3513 |
| Hurtige tilbagespring | Halveret | 52 % af visninger 25/11 | #8448 |
| Rigtige spilleres fart | 75 % af besøg inden for målene | Ikke fundet offentligt; anonym måling merget 19/12 | #9020 |

**Læs tallene rigtigt:** CI og lab bruger testdata på en simuleret langsom telefon, og drift er målt på ejerens konto. De kan ikke sammenlignes direkte. Layoutskift er det tydeligste eksempel (0,223 mod 0,001). #8008 advarer også om, at LCP kan falde, uden at indholdet kommer hurtigere. Mål derfor også "alle kort klar".

---

## 5. Tjekliste til at dømme hvert bud

Ét nej i 1-6 = buddet er ikke klar.

**Aldrig dårligere**
1. Er hvert af dagens moduler stadig synligt, ét tryk væk eller tilvalg, og står det på en liste?
2. Er alt, der flyttes eller fjernes, stillet som et spørgsmål til ejeren?
3. Ses røde advarsler, tilmelding og frister uden at rulle, på telefon og computer?
4. Virker buddet for ny spiller, tilbagevendende spiller, stille dag, løbsdag og løbspause?
5. Holder spoilerskjoldet, og afsløres ingen skjulte tal?
6. Er alle tal ægte og de samme som på siden, kortet fører til?

**Det spilleren får**
7. Kan man på 5 sekunder se, hvad der er sket, og hvad man skal gøre?
8. Er dagens løb og eget resultat samlet i ét kort?
9. Er etapens rigtige profil sidens billede, tegnet én gang?
10. Lander hvert link på selve handlingen?
11. Kan spilleren selv vælge til og fra, og huskes det på kontoen?
12. Ville en Football Manager-spiller tro, det er lavet af nogen, der elsker cykelsport?

**Udseende**
13. Er titlen "Dashboard" med holdnavnet under, og kommer data inden 250 px?
14. Er der præcis én guldknap og ingen guldtal?
15. Er der ingen bannere, ingen nøgletalsstribe, ingen stak af ens kort og ingen runde piller?
16. Er luften 14 px i kort og 10 px mellem kort, og bruges pladsen på computer?
17. Er det kun kittets komponenter, hårstreger og 5 px hjørner, i lyst og mørkt?
18. Er teksten kort, engelsk og dansk, uden tankestreger og forkortelser?

**Teknik**
19. Er LCP-målet 2,5 s på telefon, og er vejen dertil beskrevet?
20. Er pladsen reserveret, så intet hopper (under 0,05)?
21. Kan alt til første skærm hentes i højst 2 runder?
22. Opdaterer siden sig selv uden blink og uden arbejde i en skjult fane?
23. Er trykflader 44 px, rækker rigtige links, og virker tastatur og skærmlæser?
24. Virker siden fuldt uden ny browserteknik og med reduceret bevægelse?
25. Er buddet vist før/efter ved 390 og 1440 med ægte data, fordele, ulemper og én anbefaling?

---

## 6. Ikke læst eller ikke bekræftet

- `DashboardPage.jsx`: ikke alle linjer læst (bl.a. ca. 1560-1669).
- #6917, #8682, #9021-#9024 og #9074 er ikke læst i deres helhed.
- Rigtige spilleres fart på forsiden er ikke hentet.
- 12 guider fra modern-web-guidance er hentet; de lange er læst i uddrag. Guiden om farver og kontrast er ikke hentet. Værktøjet melder, at den aftalte version (2026_10_12) er forældet; nyeste er 2026_12_03.
