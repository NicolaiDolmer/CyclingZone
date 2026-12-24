# TASTE.md: hvad verdensklasse er for Cycling Zone

> **Status: BINDENDE. Ejer-godkendt 2/9 2026** efter visuel dialog om otte forks (§6). Slice 1 af [#4622](https://github.com/NicolaiDolmer/CyclingZone/issues/4622) ([#4623](https://github.com/NicolaiDolmer/CyclingZone/issues/4623), lukket). Slice 2 (audit af alle 63 sider, #4624) måler mod dette dokument. Ejeren kan ændre alt her med ét ord; ændringer noteres i §6 med dato.
>
> **Forhold til de andre regler:** [`PAGE_TEMPLATES.md`](PAGE_TEMPLATES.md) siger HVAD en side består af (skabelon, sidehoved, kort, tabel, tilstande, fold-disciplin). Dette dokument siger HVORFOR og HVOR GODT: hvad der adskiller en side der blot følger skabelonen fra en side der er i verdensklasse. Skabelonen er gulvet, smagen er målet. Brand-DNA'et står i [`../brand/BRAND_BRIEF.md`](../brand/BRAND_BRIEF.md), copy-reglerne i [`../TONE_OF_VOICE.md`](../TONE_OF_VOICE.md). Ingen af dem gentages her, kun peges på.
>
> **Screenshots:** eksemplerne peger på spillets egne skærmbilleder i `docs/screenshots/wave6-elevation/` (taget 25/7 2026, lys, mørk og mobil) og `design_handoff_rider_profile/screenshots/`. Slice 2 tager friske billeder af alle 63 sider; dette dokument holder til fingrene på det vi allerede har set.

---

Se [mobilstandarden](MOBILE_TASTE.md) for tabeller, filtre og rækkehandlinger på telefon.

## 0. Én sætning

**Cycling Zone skal se ud som om det er lavet af folk der elsker cykelsport og data, ikke af en skabelon.**

Genrens bedste (Football Manager, Hattrick, OOTP) vinder ikke på pynt. De vinder på at spilleren ser sine tal først, forstår dem uden forklaring, og føler at verdenen er dyb fordi hver flade viser noget ægte. Det er vores standard. Alt der ligner "en app lavet med en AI og et komponentbibliotek" er et fund, også når det følger skabelonen.

---

## 1. Hvad vi går efter: ti principper med eksempler fra spillet

Hvert princip har: hvad det betyder, ét eksempel fra spillet selv (rigtigt eller forkert), og spørgsmålet man stiller sig når man dømmer. Spørgsmålene samles i tjeklisten i §4.

### P1 · Data først, forklaring bagefter

Spilleren kom for at se sine ryttere, sin stilling, sit løb. Det han kom for at se skal stå over folden på første skærm. Filtre, forklaringer, saldo-kort og introtekst er chrome, og chrome står under eller bag noget.

- **Forkert i dag:** `wave6-elevation/riders-desktop-light.png`. Rytterdatabasen viser 463 px chrome før første rytter (sidehoved, løsrevet knaprække "Vis stats / Min ønskeliste", filterpanel med 8 felter og 4 chips, kode-forklaring). På 1280×900 ser spilleren to ryttere. Football Manager viser tyve.
- **Forkert i dag:** `wave6-elevation/transfers-desktop-light.png`. 603 px chrome: saldo-kort, faner, introtekst, filterpanel, OG 8 sorteringsknapper som chips selvom kolonneoverskrifterne allerede sorterer. To sorterings-mekanismer på én side.
- **Rigtigt i dag:** `wave6-elevation/standings-desktop-light.png`. 188 px chrome, så tabellen. Filterbar på én linje, zone-forklaringen under tabellen hvor den hører til.
- **Ejer-retning 2/9 (fork 1, valg B "FM-tæt"):** filterbar på én linje (søg + 3 selects + "Flere filtre" lukket som default), `DataTable dense` (7 px lodret padding) som standard på rostere og databaser, 11 px meta-subline. Mål: 8-10 rækker over folden. **Gate:** ejeren godkender visuelt på den ÆGTE side (ikke mockup) før det indføres på hver T2-side; auditten må flagge afvigelsen som fund, men ingen side ændres uden det go.
- **Spørgsmål:** Ser spilleren mindst 8 datarækker (eller sidens primære indhold) uden at scrolle på 1280×900?

### P2 · Ægte cykel-data som billedsprog

Vores billeder er etapeprofiler, tidsgab, trøjefarver, resultatlister, stigningsprocenter, nationsflag. Aldrig stock-fotos, aldrig gradient-blobs, aldrig dekoration. Når en flade mangler liv, er svaret mere ægte data (en sparkline, en profil, et tidsgab), ikke pynt.

- **Rigtigt i dag:** `wave6-elevation/race-detail-desktop-dark.png`. Etapeprofilen som inline-SVG med stigninger markeret i rødt, målflag, km-akse, "18 KM NEDKØRSEL TIL MÅL" som terræn-signal. Det ER cykelsport. Ingen anden managergenre kan vise det.
- **Forkert på samme side:** profilen tegnes tre gange (thumbnail-række, stor profil, igen i etape-kortet under). Gentagelse er ikke dybde. Én stor profil + thumbnails er nok.
- **Mangler i dag:** formkurve pr. rytter (vi viser ét tal), point pr. løbsdag i stillingen (vi viser en slutsum), markedsværdi over tid (vi viser en pil). Data findes i alle tre tilfælde. `Sparkline`-primitiven mangler (ELEVATION #5).
- **Ejer-retning 2/9 (fork 5, valg A "monokrom streg"):** én `Sparkline`-opskrift til alle tre steder: 2 px streg i `--text-1`, flad `--bg-subtle`-fyld under kurven, slutpunktet markeret, akse-labels `text-3xs`. Kurven selv skifter ALDRIG farve efter retning; deltaet ved siden af tallet bærer grøn/rød. Søjler (variant C) kun som supplement til diskrete værdier (point pr. løbsdag), aldrig til form eller værdi.
- **Spørgsmål:** Bruger siden mindst ét ægte cykel-data-element som billede, og er der ingen dekorative elementer der ikke viser data?

### P3 · Redaktionel ro: hairlines, ét guld, luft

Aviser og L'Équipe-resultatsider deler flader med tynde streger og luft, ikke med kasser i kasser, skygger og farvede bjælker. Vores kort er hairline + 5 px radius + luft. Guld er rationeret: ét primært kald pr. view plus ledermarkører, og det er alt. Når alt råber, hører spilleren ingenting.

- **Rigtigt i dag:** `design_handoff_rider_profile/screenshots/01-own-light.png` og `wave6-elevation/rider-profile-desktop-light.png`. Hero-kortet med 2 px guld-keyline øverst, Bebas-navn, stat-række med hairline over. Én guld-knap ("Forlæng kontrakt"). Referencen for alle T3-sider.
- **Forkert i dag:** `wave6-elevation/dashboard-desktop-light.png`. Fire kort-idiomer på én side: kanonisk `Section`, kort med 3 px venstre-accent-bjælke ("Du er klar", "Bestyrelse", "Hjælp & regler"), kort med guld-knap indeni, tomme kort med centreret tekst. Venstre-bjælken findes ikke i spec'en; den er et femte "vigtigt"-signal oven i de fire vi har.
- **Ejer-retning 2/9 (fork 3, valg B "som i dag"):** guld må stå præcis fire steder: (1) én primær knap pr. view, (2) leder-markører (FØRER-pille, trøje), (3) guld-TEKST `--accent-t` på quiet actions og aktiv fane, (4) 2 px keyline kun på T3-heroen. Aldrig guld-tal, aldrig guld-tint på egen række, aldrig keyline på almindelige kort. Det er PAGE_TEMPLATES' regel; TASTE gør den til et fund når den brydes.
- **Spørgsmål:** Er der præcis ét guld-primært element, ingen skygger, ingen bjælker og ingen kasser inde i kasser ud over skabelonens kort-i-side?

### P4 · Bebas kun hvor det bærer

Bebas Neue er vores stemme når noget er STORT: rytternavnet i heroen, løbstitlen, en sejrsoverskrift. Den er ikke en label-font, ikke en knap-font, ikke en kort-titel-font. Bruges den overalt, mister den kraften det ene sted den skal have den.

- **Rigtigt i dag:** "ADA PEDERSEN" og "TOUR DE PREVIEW" i heroerne. Ét ord pr. side i display-størrelse, resten Inter Tight og DM Sans.
- **Forkert historisk:** KitchenSinks "kanoniske" eyebrow + `text-5xl`-titel som ingen sider fulgte, og de fem "editorial Gen 2"-sider med tre forskellige Bebas-størrelser (audit 23/7, F2). Nu konvergeret til ét sidehoved (Inter Tight 20/700), og Bebas kun i T3-heroer.
- **Ejer-retning 2/9 (fork 2, valg A "kun hero-navnet"):** Bebas Neue står kun på det ene STORE ord pr. side: rytternavn, løbstitel, holdnavn i T3-heroen (og landing/brand-flader uden for app-skabelonerne). Aldrig på kort-titler, aldrig på tal (Bebas har ikke tabulære cifre). Kort-titler forbliver 15/600 sentence case.
- **Spørgsmål:** Optræder Bebas kun i hero-navnet/-titlen, og er der højst ét display-element pr. skærm?

### P5 · Tæthed med hierarki

Tæt er ikke det samme som rodet. Football Manager er tæt fordi alt sidder i et gitter med tabulære tal, ens rækkehøjde og tydelig sortering. Vi går efter det samme: 13 px rækker (dense 7 px pad for rosters), tal højrestillet og tabulære, én radius, én mikro-typeskala (11 og 10 px, intet under).

- **Rigtigt i dag:** `standings-desktop-light.png`: kolonner højrestillet, tabulære tal, "FØRER"-pille i guld, DIG-markør, zone-forklaring under.
- **Forkert i dag:** `riders-desktop-light.png`: rytterens hold ("E2E Racing") ombrydes over to linjer i en smal kolonne, status-badge og type-badge har forskellig højde og farvelogik, og CLM-kolonnens 52/86 vises som farvede firkanter uden forklaring på fladen.
- **Forkert på mobil:** `riders-mobile-light.png`. Tabellen dropper al numerik og viser kun navn + én meta-linje i ~19 px og ~15 px uppercase. Genren kører 14 px navn og 11 px meta. Mobil skal være tæt, ikke stor (P10).
- **Regel A: overskrifter i menuer (ejer 26/11, #8816, fast for alle sektionsoverskrifter i menuer):** når versalerne er væk, bærer størrelse, tyngde og luft hierarkiet. Gruppenavnet har samme størrelse som punkterne under det (13 px, ejer + beta 4/12, #9153: 15 px var for stort), står i halvfed, i en dæmpet farve med mindst 4,5:1 kontrast (på den navy menu: `--text-sidebar-2`, ca. 5,8:1, i både lys og mørk), og har lidt luft ovenover (12 px; 24 px var for meget). På touch er punkter og overskrifter mindst 44 px høje (P16). Et gruppenavn mindre end punkterne vender hierarkiet om (før: 13 px gruppe over 16 px punkter). Hvert punkt har ét stroke-ikon fra spillets eget sæt (P7) i tekstens farve; ingen prikker. **Ejer 4/12 (#9153, afløser 26/11):** alle grupper starter lukket ved hver indlæsning, også Klubhus og Konto og hjælp; gruppen med siden foldes ud, når man kommer ind i den, og enhver gruppe kan lukkes, også den man står i. Intet huskes på enheden. En lukket gruppe viser samlet tal eller prik for det nye inde i den. Søgefeltet står bag en lup og åbnes ved klik. På telefonen gentager skuffen ikke bundbjælkens punkter; det er ophævet af ejeren 17/12 (#9465) bag `phone_nav_9465`: menuen rummer dér alle punkter fra computeren, i to spalter. Hver gang den åbnes, er Klubhus og Marked foldet ud, plus den gruppe man er i, og Menu-knappen har en lille guldprik, når der er noget nyt i menuen, som de andre knapper i bunden ikke viser (ejer 22/12). Stat-labels i sentence case står i 12 px `--text-2`, så de ikke står svagere end de gamle versaler. Bag kontakten `sentence_case_8725`, indtil den er tændt for alle.
- **Evne-skalaen (ejer 7/11):** evner vises altid som `statColor`-firkanter med tallet indeni, i profilens rækkefølge. Skalaen bruges aldrig til penge, form eller andet. Én forklaring bor i Hjælp og i hover-kortet. Gælder, indtil vi har en bedre løsning for farveblinde (tallet står der altid).
- **Spørgsmål:** Er tal tabulære og højrestillede, står ens ting ens (samme badge-højde, samme radius, samme rækkehøjde), og er der intet under 10 px?

### P6 · Tomme flader siger hvad man gør, ikke hvad der mangler

En tom flade er første indtryk for 73 % af nye spillere der aldrig kommer igen. "Ingen aktive auktioner" er en beskrivelse. "Byd på din første rytter i auktionen" er en handling. Skabelonen kræver én sætning + én knap; sætningen skal være en instruktion.

- **Forkert i dag:** `transfers-desktop-light.png`: "Ingen ryttere til salg" med et ikon og uden handling. `dashboard-desktop-light.png`: "Resultater vises her efter de første løb" (passiv), "Ingen aktive auktioner" (beskrivende). Fire af otte dashboard-kort er tomme på en frisk konto.
- **Rigtigt (skabelonens eget eksempel):** "Draft your first rider in the live auction." + sm-knap.
- **Ejer-retning 2/9 (fork 4, valg A "handling + én knap"):** anatomi = stroke-ikon 22-26 px `--text-3` · titel er en HANDLING i bydeform ("Byd på din første rytter") · én sætning med et konkret faktum ("Auktionerne lukker hver aften kl. 20.") · én sekundær sm-knap der fører derhen. Aldrig beskrivende titel ("Ingen aktive auktioner"), aldrig kun et link. De ~15 tomme tilstande skrives om i én tone-runde med ejeren (EN først, DA under).
- **Spørgsmål:** Er hver tom tilstand en handlings-sætning med én knap der fører derhen?

### P7 · Ikoner er streger, aldrig tegn

Vi har ét stroke-ikonsæt (16/20/24 px). Emoji, unicode-pile (→ ← ↔ ↑ ↓), tekst-glyffer (✓ ✕ ✦ ▲ ▼) og "ⓘ" er ikke ikoner. De arver linjehøjde, rammer ikke baseline, kan ikke farves konsistent og ser forskellige ud på hver platform. Det er detaljen der adskiller "pænt" fra "professionelt".

- Luk/fjern og flere handlinger bruger stroke-ikoner fra kittet med tilgængelige navne.
- **Forkert i dag:** `dashboard-desktop-light.png`: "Fuld rangliste → ›" har både en tekst-pil OG et rigtigt chevron-ikon. "← Forrige / Næste →" i pagination. "↔ Sæt til salg" i rytterprofilens knap. 559 forekomster i 153 filer (25/7).
- **Rigtigt i dag:** `SectionAction`-primitiven med `chevron-right 13px`. Findes, bruges bare ikke overalt.
- **Undtagelse (ejer 6/11, #7824/#7879):** talentmærkerne (slebet guldstjerne, slebet diamant) og mestertrøjerne er fyldte, flerfarvede symboler og bruger guld uden for rationeringen. Kun disse mærker, 16 px i tabeller og 24 px på profilen.
- **Spørgsmål:** Er der nul emoji, nul unicode-pile og nul tekst-glyffer brugt som UI-chrome?

### P8 · Ét sprog for status og prioritet

Vi har fire måder at sige "vigtigt": guld-knap, `StatusBadge`, tælle-pille, guld-keyline. Fire er nok. Hver ny måde (farvet bjælke, fed baggrund, udråbstegn, blinkende prik) udvander de fire. Status-flader har ÉN opskrift (`bg-cz-{status}-bg`, 8 % alpha), og succes/fare/advarsel bruges kun når noget faktisk er godt/farligt/kræver handling.

- Filterchips og "Compare (N)" / "Sammenlign (N)" er neutrale kontroller. Genbrug `Chip.jsx` og `MobileTableChips.jsx` fra `components/ui` (P20). Hold kontrollerne adskilt fra status-badges.
- **Forkert i dag:** `riders-desktop-light.png` viser "U25" i blå pille og "AUK" i en anden blå pille med anden form; type-badges ("Sprinter", "Bjergrytter / Etapeløbsrytter") i en tredje stil. Tre pille-sprog i én række.
- **Rigtigt i dag:** `standings-desktop-light.png`: zone-forklaringen bruger tre små farvede kvadrater (guld/grøn/rød) og den samme farve i rækkerne. Ét sprog.
- **Spørgsmål:** Bruger siden kun de fire prioritetssignaler, og har alle piller/badges på siden samme anatomi?

### P9 · Kort på fladen, manualer i Hjælp

En sætning på fladen, resten bag et Hjælp-link (ejer 20/8, #4025). Introtekster over tabeller, tre forklarings-kort over træningen, "Sådan virker udbrudsjægeren"-afsnit under holdudtagelsen: alt det er manual, og manualen bor i `help.json`. Det spilleren skal vide for at handle står som ét ord i en label eller en tooltip.

- **Forkert i dag:** `transfers-desktop-light.png`: to linjer introtekst mellem faner og filter. `race-detail-desktop-dark.png`: fire linjer prosa under holdudtagelsen ("Sådan virker udbrudsjægeren…"). `training-desktop-light.png`: tre forklarings-kort før første rytter (410 px).
- **Spørgsmål:** Er al tekst på fladen enten en label, en værdi, en handlings-sætning eller én linje kontekst, og bor alt længere i Hjælp?

### P10 · Mobil er det samme spil, ikke et resumé

Mobil viser de samme data og funktioner som computeren. Under 640 px samles aktive og hyppige filtre i chips på én vandret række med et scroll-hint. Søgning åbnes med et forstørrelsesglas. Geometrien følger P21 og [mobilstandarden](MOBILE_TASTE.md).

- **Forkert i dag:** `riders-mobile-light.png`: værdi, løn, alder, evner er væk. Ingen vandret scroll. Spilleren kan ikke gøre det siden er til.
- **Rigtigt i dag:** `standings-mobile-light.png` og `rider-profile-mobile-light.png`: samme data, stablet.
- **Ejer-retning 10/9 (fork 6, D-047 · afløser 2/9's "pinned navn + vandret scroll"):** mobil viser navnekolonnen + **præcis tre datakolonner uden vandret scroll**. Ejerens svar ordret: *"1 - Jeg vil gerne følge din anbefaling. Husk at tjekke for ai slop."* De tre er tal som udgangspunkt, men en side må bruge den ene plads på rækkens handlingskolonne (Akademiet, Stab og Ønskelisten gør · sidens primære handling må ikke ligge bag "Fuld tabel" på en telefon), og spilleren må bytte en ind. **Mit hold → Trup → Overblik viser rating, værdi og Status som standard** (ejer 24/11, #7233). Løn kan fortsat vælges i kolonnevælgeren. Handlingen ("Sælg / Auktion") er dér ét chip-tryk væk og findes desuden på rytterprofilen, som rækken selv linker til. **Ingen vandret scroll er håndhævet:** standardtilstanden ligger i en `overflow-x: hidden`-beholder, og navnecellen wrapper i stedet for at stå på én nowrap-linje. Kolonneknappen og kolonneoverskrifterne giver adgang til valg og sortering (P21). Valget huskes pr. **kolonnesæt**. **"Fuld tabel"** er **neutral `--text-1`, aldrig gold** · sidens ene gold primary er allerede brugt, og en kolonne-kontrol er ikke sidens primære handling · og åbner alle kolonner som **to-lags**: navneblokken er sin egen kolonne ved siden af en scrollbar datablok, *ikke* CSS sticky, så #5060's fejlklasse ikke kan opstå igen. "Mere til højre"-mærket er opak kort-baggrund + hairline: ingen gradient, ingen skygge, ingen rå hex (§3). Sortering og kolonneorden = desktop; **ingen zoom-knap** (telefonens knib-zoom virker som altid). Nation/alder folder stadig ind i navnecellens underlinje. Bygges én gang i `DataTable`; hver side angiver kun sine tre standardkolonner (`mobileDefaults`) og markerer sin entity-kolonne `sticky: true`. Kort-pr.-rytter (variant A) og to-lags alene (variant C) afvist som standard; en til/fra-knap for navnekolonnen afvist (den ville styre noget der aldrig kan slås fra). Kilde: ejerens beslutning i #5102 (D-047) · GDD'ens `DECISIONS.md` ligger uden for dette repo, så ordlyden står her og i `PAGE_TEMPLATES.md`. **Den gamle regel (2/9, valg A) er trukket tilbage** · pinned kolonne + vandret scroll som DEFAULT-tilstand findes ikke længere.
- **Undtagelsen (ejer 18/9, #3643 — træningssiden):** D-047 er standarden for en tabel hvor rækkens kolonner er rytterens EGENSKABER. Træningssiden er ikke det: dér er kolonnerne **dagens løbsdage**, og rækken svarer på ét spørgsmål — kører han løb eller træner han, og hvad. Ejeren valgte 18/9 mockup 2 (`docs/design/mockups-training-mobile-2026-09-18/m2-table.html`) og svarede samtidig **ja** til at mobil må vise sit eget UDVALG af tal. Formen er derfor: navnekolonne (forkortet fornavn + én dæmpet linje med type, form, træthed) + **én kolonne pr. løbsdag**, ca. 9 ryttere pr. skærm, ingen chip-bytter og ingen "Fuld tabel" — der er ikke fem kolonner at vælge imellem. Den rytter man trykker på får sit **fulde kort ÉN gang, foldet ud lige under sin egen række** (ejer-beslutning 21/9, variant A, efter beta-feedback 19/9: "Der bliver meget scrolleri når rytteren folder sig ud under tabellen"; målt 201 px fra række til kort ved rytter nr. 6 af 10 — placeringen under hele tabellen er dermed trukket tilbage, alt andet i mockup 2 står fast). Ingen rytter er foldet ud ved indlæsning, og tryk på den samme rytter igen lukker kortet. Kortet bærer: form, træthed, alder, fremgang pr. evne, rollens opskrift som chips (loftet altid med, også uden for top-4), tempo som hastighed, og "Skift" der åbner det samme dagspanel som desktop. **Intet tal forsvinder helt** — det flytter ét tryk. Antallet af kolonner er divisionsafhængigt (kalendertætheden er låst pr. division, 5/4/3/3), og træningens tick pr. løbsdag er OFF i prod, så modellen bærer 1-5 kolonner og viser aldrig et hårdkodet sæson-tal; med `training_tick_per_race_day` OFF er der præcis én kolonne, "I dag". "Gruppér efter type" er væk på mobil og bliver stående på desktop. Bygget som egne `.tsx` i `components/training/mobile/`. **Udrulning (ejer 19/9, ordret):** *"Jeg vil have det kun live for beta testere i starten, sådan at vi kan snakke om det og tilpasse, hvor vi derefter gør den bedre og bedre løbende"* — fladen ligger derfor bag stadie-flaget `training_mobile_table` i stadie **beta**; alle andre ser D-047-grenen uændret, og den gamle gren i `TrainingPage.jsx` slettes først når flaget går til `on`.
- **Spørgsmål:** Kan spilleren udføre sidens primære handling på 375 px UDEN først at åbne "Fuld tabel", og står sidens tre vigtigste kolonner i standardtilstanden uden vandret scroll, med resten et tryk væk? (Er kolonnerne ikke rytter-egenskaber men en tidsakse, gælder træningssidens undtagelse ovenfor.)

### P11 · Ingenting opdigtet

Ingen falske tal, ingen mock-ryttere, ingen "Coming soon" som fejl-fallback, ingen tomme tabeller med kolonner der venter på data der ikke findes, ingen løfter i help-tekster om features der ikke er bygget. En flade der ikke har data siger det ærligt med en tom tilstand (P6). Ægte cykel-fluency med konkrete tal er den troværdighed AI-slop ikke kan efterligne (TONE_OF_VOICE, Voice DNA).

- **Forkert i dag:** `help.json` lover "your club's Senior/U23/Junior squad structure" før den findes (rettes i #4618). `rider-profile-desktop-light.png` viser en tankestreg for rating og "Evner endnu ikke beregnet" uden at sige hvorfor eller hvornår.
- **Spørgsmål:** Er hvert tal, hver liste og hver løfte på siden bakket af noget der findes i databasen nu?

### P12 · Navne og tabeller er ens overalt (ejer 7/11)

Et rytternavn og et holdnavn er altid et link til profilen, på samme måde på hver side, medmindre der er en relevant undtagelse (fx navnet i profilens egen hero). Tabeller med samme slags indhold ser ens ud i hele spillet: samme kolonnerækkefølge for de samme ting, samme rækkehøjde, samme sortering (§4 spørgsmål 7a).

- **Navnecellens rækkefølge (ejer 7/11):** nation · hover-ikon · navn · mærker (ejer 9/11, #7879: ikonet til venstre, mærkerne lige til højre for navnet på samme linje) (mestertrøje eller talentmærke, højst ét af hver) · status-mærker (U25, AI, LIST, INJ…) · evt. ryttertype, placeret som de typisk står i dag. På telefon ligger opslaget i bundarket (P16 og P18). Mærkerne bruger spillets egne komponenter (`RiderBadges`, `RiderTypeBadge`), aldrig nye pille-stile (P8).
- **Mestertrøjerne er en undtagelse fra P7 og guld-rationeringen (ejer 6/11, #7824):** de små trøjer ved navnet (verdensmester, U23-verdensmester, kontinentmester, national mester) er fyldte, flerfarvede tegninger med faste farver, og verdensmestertrøjens guldbånd tæller ikke som guld-signal. Undtagelsen gælder kun disse trøjer (`ChampionJersey.tsx`), 16 px i tabeller og 24 px på profilen, aldrig andre ikoner. Ingen regnbuebånd (UCI-varemærke); den nationale trøje er rytterens flag i trøjens form.
- **Spørgsmål:** Er hvert rytter- og holdnavn et link til profilen med samme udseende som resten af spillet, og følger navnecellen den faste rækkefølge?

### P13 · Én skrivemåde pr. slags tal (ejer 7/11)

| Slags | Rigtigt | Forkert |
|---|---|---|
| Tidsgab | `+1:29` · `+10:31` · `+1:02:05` | `1m29s` · `01:29` · `+89 s` |
| Vinderens tid | vinderens egen tid `h:mm:ss` | `+0:00` |
| Penge | `1.432.766 CZ$` (DA) · `1,432,766 CZ$` (EN) | `1.4M` · `$1432766` |
| Placering | tal i tabeller (`3`), ord i tekst (`3rd`/`nr. 3`) | `#3` |
| Point og bonus | `20 pts` · `3 s bonus` | `20p` · `3"` |
| Stigning, distance, højde | `8.3 %` · `11.8 km` · `2.740 m` | `8,30%` · `11.80km` |
| Manglende værdi | en kort grund ("Ikke kørt endnu") | `—` · `0` · `N/A` |

Hver række får én formatter i koden, så ingen formaterer i hånden.

**Undtagelse i tabeller (ejer 17/12, #9447):** beløb i tabellens rækker er rene tal (`573.334`), og `CZ$` står kun ved summen i sumlinjen. Besluttet for Værdi og Løn på Mit hold og Løn på Klub. Beløb uden for tabeller har altid `CZ$`.

**Spørgsmål:** Er hvert tal skrevet på sin ene rigtige måde?

### P14 · Bevægelse forklarer, den pynter ikke (ejer 7/11)

Overlays åbner og lukker med en kort fade (ca. 150 ms). **Ejer 25/11 (lånt fra Googles gemini-frontend-design, Apache-2.0):** alle overgange tager 140-240 ms med ease-out; kun `transform`, `opacity` og `clip-path` animeres, aldrig `transition: all` eller layout-egenskaber. Tal der ændrer sig må tælle op, aldrig hoppe. Løbsfilmen har sit eget tempo og kan sættes på pause. Står enheden på "reducer bevægelse", animeres intet. **Ejer 7/11: flere animationer må gerne komme ind, hvor de hjælper spilleren med at forstå, hvad der skete** (fx at et tal ændrede sig, at en rytter rykkede op). Fjedre, glidende kort og forskudte lister uden mening er stadig forbudt (§3, AI-tell).

### P15 · Hjælp man kan klikke på (ejer 7/11)

Et fagord på fladen kan være prikket understreget: tryk eller hover viser én sætning og "Læs mere i Hjælp". Hver sektion må have højst ét "Hjælp: …"-link i guld-tekst (P3 quiet action). Ingen "?"- eller "i"-ikoner ved hver label (P7).

### P16 · Fingre på mobil (ejer 7/11)

Trykflader er mindst 44 × 44 CSS-px på touch og overlapper aldrig. På telefon har rytterrækken tre trykmål: navn til profilen, stjerne til ønskelisten og en synlig knap til flere handlinger. Knappen og langt tryk åbner samme bundark (P18). Arket samler det separate opslagsikon og rækkemenuen for at give navnet plads. Alle handlinger kan nås uden langt tryk.

### P17 · Designbilleder fortæller sandheden (ejer 7/11)

Billeder, vi beslutter ud fra, følger samme krav som spillet: ægte data fra spillet (private tal vises som "eksempel"), før og efter side om side, nummererede noter der peger på billedet, muligheder med fordele og ulemper og én anbefaling. Engelsk i Discord, dansk med ejeren. **Kun ejeren godkender ændringer til dette dokument**; andre må gerne sige deres mening.

### P18 · Overlays: hover-kort, højreklik-menu, tooltip (ejer 7/11, valg A)

På computeren ligger hover-kortet ved udløseren (384 px, §5a), og højreklik åbner rækkemenuen. På telefon samles opslag og menu i ét bundark fra den synlige knap til flere handlinger eller langt tryk. Opslagskortet står øverst, derefter "Compare" / "Sammenlign" og "Wishlist" / "Ønskeliste". Arkets ene guld-knap er "Open profile" / "Åbn profil". Brug spillets fonte, mærker, hairline og 5 px radius. Escape lukker, og fokus vender tilbage til udløseren. [Mobilstandarden](MOBILE_TASTE.md) beskriver arkets adfærd og test.

Nyt bygges på best practice. Gammelt flyttes, når det nye er målt og godt. Brug Modern Web Guidance og ét fælles ark i `components/ui`: `Sheet` i `components/ui/overlay/`, bygget på React Aria `Modal` og `Dialog` som Menu, Popover, Dialog og Tooltip (ejer 17/12, #9073: React Aria er ét fundament og erstatter det tidligere krav om native `<dialog>`). Skygge (`shadow-overlay`) kun på svævende flader: hover-kort/popover, menu og tooltip. Dialog- og arkpanelet har ingen skygge; det mørke lag bagved bærer dybden.

### P19 · Ruteprofilen: én tegning, to størrelser (ejer 7/11, valg A)

Hver etape har én profil. Stor (løbssiden): farvet efter stigningsprocent (under 3 / 3-6 / 6-8 / 8-10 / over 10 %), stigningens navn, kategori og den rigtige højde på toppen fra højdedata. Lille (etapebjælken, lister): samme form i én rolig tone med en rød prik ved hver kategoriseret stigning, plus spillets terræn-ikon i farve. Én komponent tegner begge.

### P20 · Ét spil på web, mobil og app (ejer 12/11, #8076)

Ejerens ord 12/11: *"Jeg vil have, at hele hjemmesiden, mobilsiden og senere en app, får et samlet lækkert visuelt look, som man kan genkende overalt."* Appen er mobilsiden: samme komponenter fra `components/ui`, samme tokens, samme fonte, samme ikoner og samme regler i dette dokument. Forskellen mellem skærmene er kun geometri (P10, P16), aldrig et andet udseende. Intet platform-eget look (ingen iOS- eller Android-standardkontroller, hvor spillet har sin egen), og ingen komponent, der kun findes i appen.

- **Spørgsmål:** Ville en spiller genkende siden som Cycling Zone, hvis spilleren kun så den på den anden skærm, og bruger den kun kittets komponenter?

### P21 · Kontrollerne bor i tabellen (ejer 19/11, #8280, valg C + kolonne-knappen fra B)

Tabellens egne kontroller står i rammen. Computeren bruger én titellinje uden chips, med ord og pil til de synlige valg, filterikon til resten, søgefelt og kolonneknap. Ved 1440 px er målet højst én linje (ca. 44 px) fra faner til tabeloverskrifter. Sæson, regler og zoner står i tællelinjen under tabellen (P9). Under 640 px får aktive og hyppige filtre en vandret chip-række i samme ramme (P10 og P20). Brug kittets kontroller og tokens på begge skærme. Kolonneknappen åbner kolonnearket, og sorterbare overskrifter sorterer. Sidens egne handlinger bliver i sidehovedet. Computeren tages som en særskilt beslutning efter mobilmålingen, med før/efter-billeder pr. side.

- **Standardvalgene er de mest brugte:** de filtre og kolonner, der står fremme fra start, vælges ud fra spillernes faktiske brug (målt, ikke gættet); resten ligger bag filter-ikonet og kolonne-knappen.
- **Navnet står altid pænt:** navnecellen viser kun navnet, brydes aldrig midt i et ord og får plads før andre kolonner; typen står i sin egen kolonne (ejer 17/11).
- **Spørgsmål:** Står tabellens kontroller i rammen med kolonneknappen, titellinje uden chips på computer og filterchips på telefon under 640 px? Brydes rytternavne kun ved ordgrænser?

---

### P22 · Ét tabelsystem, bedre end det bedste derude (ejer 3/12, #9065)

Alle nye tabeller bygges efter moderne best practice og skal være bedre end de bedste tabeller i genren. Teknisk valg (dirigent 3/12): TASTE-tabellen bygges på `@tanstack/react-table` (headless; vores egen styling med `Badge` og `RiderNameCell`) og `@tanstack/react-virtual`, hvor lister kan blive lange (rytterdatabasen, auktioner). Der er én genbrugelig `DataTable`, og den skal kunne:

- **Sortering:** knap i `<th>`, `aria-sort` kun på den aktive kolonne, og kun den aktive viser en pil; svag pil ved hover og fokus (01c, modern-web-guidance `sortable-table`).
- **Kolonnevalg:** kolonnevælger med valget gemt pr. bruger.
- **Fastlåsning:** sticky overskrift og sticky navnekolonne.
- **Betjening:** tastaturnavigation og synlige fokusringe.
- **Tal og tilstande:** tabulære tal; samme loading, tom og fejl som skabelonen (PAGE_TEMPLATES).
- **Mobil:** efter [mobilstandarden](MOBILE_TASTE.md), og aldrig klemt. Navnet må ikke klippes, fordi der er for mange kolonner.
- **Måling:** målingen af kolonnebrug og sortering bor i samme komponent; kun kolonnenøgler, aldrig spillerdata.
- **Evnekolonnerne står tæt (ejer 4/12, Discord):** de 15 evner er én matrix, ikke 15 løse kolonner. Hver værdi vises med den fælles brik `AbilityValue` (24 px bred, 5 px radius, tabulære tal, farve fra `statStyle`), og kolonnerne bruger matrix-afstanden `tight: "matrix"`: 4 px mellem to brikker og 8 px mod tabellens kant. Overskriften er evnens forkortelse på tre bogstaver (`ABILITY_SHORT`), og det fulde navn står i tooltip'en. Overskrift og brik er centreret i kolonnen, så overskriftens midte står over brikkens midte (højst 1 px forskel). Overskriften har samme 4 px afstand som brikkerne, og sorteringspilen står under overskriften, så den ikke skubber teksten til siden. Brikkens farve adskiller værdierne, så luften ikke skal gøre det. En side må ikke lave sin egen evnebrik eller give evnerne `compact`-afstand (16 px). Gæld 4/12 (#9065): Auktioner og Transfers (PR #9147), Ønskeliste, holdprofil, managerprofil, løbsudtagelse og rytter-sammenligning har stadig egne brikker og flyttes over én ad gangen.

**Ingen tabel må blive dårligere end i dag:** hver migreret tabel får et før/efter-billede. Rytterdatabasen er første forbruger.

**Åbent ejervalg:** dirigentens formulering 3/12 siger "kort eller vandret rul" på mobil, men D-047 (P10) forbyder vandret scroll i standardtilstanden. D-047 gælder, til ejeren har valgt.

- **Spørgsmål:** Er tabellen bygget på den fælles TanStack-`DataTable`? Opfylder den alle punkter ovenfor? Findes der et før/efter-billede, der viser, at intet er blevet dårligere?

### P23 · Indholdet bestemmer bredden, rammen bestemmer formen (ejer 8/12, #9065)

En tabel er så bred, som dens kolonner har brug for, og den strækkes aldrig ud for at fylde skærmen. Skabelonens bredde (T1 896 px, T2 1600 px) er et loft, ikke et mål. Tabellen tilpasser sig sin egen ramme med container queries (modern-web-guidance `responsive-table` og `size-aware-styling`), så den ser rigtig ud i en fuld side, et kort, en dialog og på en telefon. Den tilpasser sig ikke kun skærmens bredde. Telefonreglen D-047 (navn og tre tal, ingen vandret scroll, navnet må gå på to linjer) gælder uændret inde i rammen. Det bygges én gang i den fælles `DataTable` (P22). Hver side flyttes over med et før/efter-billede, som ejeren godkender. Roadmappets rangliste (#9305) flyttes først.

- **Spørgsmål:** Står tabellen i sin naturlige bredde uden at være strakt? Skifter den form efter sin ramme (container query) og ikke kun efter skærmen?

### P24 · Sådan ændres TASTE (ejer 8/12, #9065)

1. **Ejeren vælger, visuelt.** En ny eller ændret TASTE-regel kommer altid som visuelle muligheder side om side. Mindst én mulighed skal skubbe til status quo og grænserne for, hvad der er muligt i genren. Dirigenten anbefaler, og ejeren træffer den endelige beslutning.
2. **Aldrig dårligere.** Ingen funktion, side eller tabel må blive dårligere, når TASTE opdateres. Den skal være den samme eller bedre, og det vises med før/efter-billeder. Billeder er ikke nok: ved hver ændring af UI eller UX, og når noget nyt bygges, køres [sammenligningen med i dag](UI_SAMMENLIGNING.md), før ejeren ser det (ejer 23/12).
3. **UI og UX hører sammen.** En TASTE-ændring beskriver både udseendet (UI) og brugen (UX): hvad spilleren skal gøre, hvor mange tryk, tastatur, skærmlæser, telefon.
4. **Låst er låst.** En valgt standard for computer og telefon står fast. Den åbnes kun igen, hvis ejeren selv beder om det, eller hvis en måling viser et konkret problem. Så slipper vi for frem og tilbage.

### P25 · Tabelstandarden: alle tabeller ens (LÅST 9/12, ejer valgte B, #9329)

> **Status: låst 9/12 (ejer-beslutning på #9329).** Specifikationen er det levende wireframe; detaljer, inventering og udrulning står i [`TABLE_STANDARD.md`](TABLE_STANDARD.md). Den fælles komponent bygges først bag `tanstack_table_9074`, derefter én tabel pr. PR med før/efter og ejerens «merge», Auktioner først.

Alle datatabeller i manager-appen (ca. 150, se inventeringen) bygges på den fælles TanStack-`DataTable` (P22) og opfører sig ens:

1. **Overskriften bliver stående**, når spilleren ruller ned.
2. **Nation og navn bliver stående**, når spilleren ruller til siden. Tabellens rækkehandling (fx «Byd») står fast i højre kant.
3. **Scrollbaren er altid synlig.** Er tabellen bredere end rammen, står den vandrette scrollbar nederst på skærmen, også før spilleren har rullet. Siden ruller som én flade, overskriften står øverst på skærmen, og scrollbaren står fast nederst, så længe tabellen er i billedet (single-axis scroll container, Chrome/Edge 156+, også Android).
   - **Automatisk fallback (Safari, iPhone, Firefox):** tabellens rulleboks måles fra sin egen top, så bunden altid står på skærmen. Spilleren har så to rulleflader (siden og boksen), men scrollbaren er stadig synlig.
4. **Rækkerne er 33 px** på computeren (`dense` er standard på alle datatabeller). Kontroller i rækker er 26 px høje. Én værdi pr. celle: bud og sluttid står i hver sin kolonne. Trykflader på touch er stadig 44 px (P16).
5. **Én kolonneknap pr. tabel**, «Kolonner N/M» i titellinjen (P21). Den åbner kolonnearket med **alle** tabellens kolonner i grupper, med «Vis alle» / «Skjul alle» pr. gruppe. Navnet er altid synligt. Valget gemmes på kontoen. Evne-knapperne over tabellen og sidernes egne kolonnevælgere udgår.
6. **Telefon:** D-047 er uændret (navn og tre tal uden vandret rul). Formen vælges af rammens bredde med container queries, ikke af skærmen. «Fuld tabel» får også sticky overskrift og scrollbaren fast over bundmenuen.
7. **Sortering, tilstande og tastatur** som P22 og skabelonen. Rulleområdet er en navngiven region med `tabindex="0"`, så det kan rulles med tastaturet.

- **Spørgsmål:** Bliver overskrift og navn stående, er scrollbaren synlig uden at rulle, er rækkerne 33 px, og viser kolonnearket alle kolonner?

### P26 · Moderne CSS som tilføjelse, aldrig som krav (BESLUTTET 17/12: ja, som ekstra lag, #9327)
> **Status: besluttet af ejeren 17/12** (designvalg 4 af 20: ja, som ekstra lag). Ny browserteknik må bruges, når siden virker fuldt uden; prøves i Safari på iPhone og i Firefox. Punkt 4 (tekststørrelse) er stadig slået fra. Alt herunder er progressive enhancement: Safari, iPhone og Firefox skal se rigtige og pæne ud uden det, og ingen funktion må kræve det.

1. **Hairlines i gitre med gap decorations.** Gitre med felter side om side (nøgletal-strimler, kortgitre, palmarès-matricen i #6514) får skillelinjer med `column-rule`/`row-rule` på selve gitteret. I dag står `divide-x`/`divide-y` 58 steder i koden, og de tegner forkert, når rækken brydes (linjen havner i venstre kant af den nye række). Gap decorations følger brydningen. Fallback: browsere uden understøttelse (`@supports not (row-rule: 1px solid)`) ser det samme som i dag. **Bygget først (#9327):** nøgletalsrækken (`HeroStats`) på telefon, under `sm`. Den har ingen kantlinjer i dag, så stregerne er et ekstra i Chrome på Android; iPhone og Firefox er uændrede, og computeren beholder sine kantlinjer i alle browsere. Linjen er 1 px `--border`, uden skygge. **Ikke** i `<table>`, hvor P25's cellekanter gælder; gap decorations virker kun på grid, flex og multicol.
2. **Læsbar tekst på farvede flader med `contrast-color()`.** Tekst og ikoner på en farve, vi ikke kender på forhånd (holdfarver, trøjer, brugervalgte farver), får `color: contrast-color(var(--fill))`. Fallback: vores egen beregnede sort/hvid-farve (samme regel i JS), så Safari før understøttelsen aldrig får ulæselig tekst. **Fund 8/12:** spillets data har endnu ingen holdfarver (ingen farvekolonner i `schema-snapshot.json`), og ratingfarverne (`statColor`) farver teksten, ikke fladen. Reglen gælder derfor fra den dag, holdfarver eller trøjer kommer, og for nye farvede mærker. Eksisterende guld- og statusmærker har faste, kontrastmålte farver og ændres ikke.
3. **Siden bag en dialog ruller ikke med.** Den fælles `Modal` (en `div` med `role="dialog"`, ikke `<dialog>`) får `overscroll-behavior: contain` både på panelet og på laget bagved. Rul i dialogen eller på det mørke lag bevæger ikke siden bagved. Det samme gælder `PhoneSheet`, `RaceSheet` og hover-kortet, som allerede har det på panelet. Fallback: i browsere, hvor laget bagved ikke kan holde rullet, opfører siden sig som i dag. Undtaget er små opslag, der skal lukke, når siden ruller (`data-closes-on-scroll`, fx omdømme på rytterprofilen). Hvis vi senere flytter til `<dialog>`, gælder reglen for `dialog` og `::backdrop`.
4. **Tekststørrelse fra systemet** (`<meta name="text-scale" content="scale">`) slås **ikke** til i dette forslag. Det er målt for sig (#9327, punkt «Mål først»), og ejeren beslutter ud fra målingen.
5. **Gulvet er Baseline Widely available (besluttet 3/12, #9073; CI siden #9093).** Alt uden for gulvet står i `@supports` (CSS) eller bag en feature-test i samme fil (JS); ren pynt, som en browser bare springer over (markør, rullebjælker, `backdrop-filter` m.fl.), og kald, der virker overalt (`window.open`), er kun en advarsel og står med grund i scriptet. `scripts/check-browser-baseline.mjs` fejler på nye brud uden fallback, og dagens brud må kun falde.

- **Spørgsmål:** Ser gitrene rigtige og pæne ud også uden gap decorations, er teksten læsbar på alle farvede flader, og står siden stille, når der rulles i en dialog?

## 2. Genre-referencer: hvad de gør bedre, hvad vi ikke vil

| Reference | Det de gør bedre end os (lær) | Det vi IKKE vil have (undgå) |
|---|---|---|
| **Football Manager** (SI Games) | Data over folden: 20 spillere pr. skærm. Attribut-farveskala som ét sprog. Form som 10-kamps-kurve, ikke ét tal. Kolonnesortering er den eneste sortering. Skærmen er et gitter, ikke en stak af kort | Mørk "skin"-æstetik med gradient-flader. Informations-overload uden hierarki (alt er lige vigtigt). Faner i faner i faner. Ikon-overflod |
| **Hattrick** | Alt på én skærm uden scroll. Langvarig verden (20 år) hvor historik er indhold. Tabeller der er tætte fordi rækkerne er små og ens. Ærlig "webside"-følelse: hurtig, ingen animationer | 2005-æstetik: tekstvægge, ikon-sprites, GIF-flag, tre farver pr. tabel. Forumtonen inde i produktet |
| **OOTP Baseball** | Rapportering som spil: almanak, karrierestatistik, "hvad skete der i år 7". Tal som fortælling. Tabeller der kan alt | Windows-95-dialogbokse. Gråt på gråt. Ingen redaktionel prioritet, alt er en tabel |
| **Pro Cycling Manager** (Cyanide) | Cykel-korrekthed: etapeprofiler, klassementer, trøjer, tidsgab som førsteklasses data. Genren ved hvad en køreplan er | Gaming-glow, 3D-render i UI-krom (ikke portrætter og løbsfilm, se CYCLINGZONE_VISUALS.md, 20/12), esports-udtryk, italic-som-stil (BRAND_BRIEF anti-reference). "Spil-UI" i stedet for "manager-UI" |
| **procyclingstats.com** | Tidsgab, stigningsprocenter og resultater i kompromisløs tæthed. En resultatliste er en resultatliste | Ingen typografisk omsorg, ingen tomme tilstande, ingen mobil |
| **L'Équipe / avis-sportssider** | Hairlines, luft, ét stort ord, resten tæt. Resultatlisten som redaktionel form | Reklamer, billeder som fyld |
| **Whoop / Linear** (uden for genren, BRAND_BRIEF §9) | Restraint. Én accentfarve. Typografi der gør arbejdet. Ingen effekter der dater | Tomme "premium"-flader uden data. SaaS-generik |

Kort: **vi vil have FM's tæthed og datadisciplin, Hattricks alt-på-én-skærm, OOTP's historik, PCM's cykel-korrekthed, og L'Équipes redaktionelle ro.** Vi vil ikke have nogen af deres æstetiske arv.

**Ankeret når to principper trækker hver sin vej (ejer 2/9): Football Manager.** Trækker tæthed og ro i hver sin retning, vinder tætheden; roen skal komme fra typografi, hairlines og guld-rationering, ikke fra færre rækker. Auditten dømmer efter det.

---

## 3. Forbudslisten

Alt her er et fund uden diskussion. Kolonnen "sådan opdages det" er input til CI-vagterne i slice 4 (#4626); det der kan greppes SKAL greppes.

| Forbudt | Hvorfor | Sådan opdages det |
|---|---|---|
| Gradienter (baggrund, tekst, knapper) | Dater, skjuler data, BRAND_BRIEF §7.5 | grep `gradient` i JSX/CSS uden for `index.css`-tokens |
| Skygger (undtagen modal/popover-overlay) | Kort er hairlines, ikke svævende plader | grep `shadow-` og `box-shadow` uden for `Modal`/`Popover`/`Toast` |
| `rounded-2xl`, `rounded-xl`, `rounded-lg`, `rounded-md`, `rounded-[Npx]` | ÉN radius (5 px `rounded-cz`) + pill. Radius-drift var audit 23/7's største synder | grep `rounded-(2xl|xl|lg|md|\[)` |
| Emoji som UI | Stroke-ikoner kun | regex på emoji-ranges i JSX og locale-nøgler der er UI-chrome |
| Unicode-pile som ikoner (→ ← ↔ ↑ ↓ › «) | P7 | grep i JSX-tekst og locale-værdier; indholds-pile ("A → B" i en forklaring) whitelistes eksplicit |
| Tekst-glyffer som ikoner (✓ ✕ ✦ ▲ ▼ ○ ⓘ) | P7 | grep |
| Glow (`shadow-[0_0_...]`, `drop-shadow`, `blur`) og `backdrop-blur` | AI-Tailwind-tell nr. 1 | grep |
| Rå hex-farver i JSX | Alt går gennem tokens (vi er på 0 i sider, hold det) | grep `#[0-9a-fA-F]{3,8}` i `src/pages` og `src/components` uden for `index.css`, brand-SVG og chart-paletter |
| `text-[Npx]` under 12 px | Kun `text-2xs` (11) og `text-3xs` (10) | grep `text-\[(0?[0-9]|1[01])(\.\d+)?px\]` |
| To guld-primære pr. view | Guld er rationeret | visuel dom + `Button variant="primary"`-tælling pr. side i audit |
| Håndrullet guld-knap (`bg-cz-accent text-cz-on-accent` på en `<button>` eller et link) | Guld-knappen findes kun som `Button`/`buttonClass({ variant: "primary" })`; ellers kan hverken tællingen eller række-vagten (#4625) se den | grep `bg-cz-accent text-cz-on-accent` uden for `components/ui` |
| Venstre-accent-bjælker, farvede top-bjælker ud over T3-keylinen | Femte prioritetssignal | grep `border-l-[234]`/`border-l-cz-accent` |
| Title Case i dansk og engelsk UI | Sentence case altid | tone-script over locale-nøgler for overskrifter |
| Em-dash i spillervendt tekst | TONE_OF_VOICE §Punktuation; `tone-check-em-dash.mjs` fejler allerede build | eksisterende vagt |
| Opdigtet indhold: falske tal, mock-navne i prod-UI, "Coming soon" som fejl-fallback, help-tekst om ubyggede features | P11 | audit + `[PLACEHOLDER]`-regel i design-briefs |
| "Free forever" | Misvisende; Pro findes | grep locale |
| Spinner inde i kort | Skeleton-linjer kun | grep `Spinner` uden for `PageLoader` |
| Centreret-alt hero, ens-kort-grids, "feature-tiles" med ikon + overskrift + sætning | AI-landing-tells | visuel dom |
| Data-slop: samme tal tre steder, tal uden enhed, procent uden nævner, tankestreg som værdi uden forklaring, tre decimaler hvor én rækker | P2/P11 | visuel dom i audit |
| Introtekst mellem sidehoved og indhold, forklarings-kort før data | P1/P9 | visuel dom; "chrome før data"-måling i px |
| Mere end 130 CSS-px fra sidehovedets underkant til første række eller færre end seks hele rækker uden rul på 375 × 667 | Data skal frem på telefon | Mål begge dele i hver UI-PR med en mobilliste |
| Løsrevne knaprækker under sidehovedet | PAGE_TEMPLATES "no orphan action rows" | visuel dom |
| Nummererede overskrifter ("01 / 02 / 03"), en række store nøgletal lige under en hero ("stat strip"), kort inde i kort, knapvægge med mange ligeværdige knapper | AI-tells (ejer 25/11, efter Googles gemini-frontend-design). Rytterprofilens stat-række vises før/efter, næste gang profilen ændres | visuel dom |
| Fyldord: "seamless", "elevate", "unlock", "sømløs", "løft" | AI-tells i copy (ejer 25/11) | tone-review |
| Små labels i VERSALER med spærring (status, kolonneoverskrifter, "ETAPE 3 AF 5") | Ejer 25/11: sentence case overalt (Googles anbefaling). Ejer 26/11 (#8725): også tabellernes kolonneoverskrifter og menuens grupper. Kittet skifter bag beta-kontakten `sentence_case_8725`; display-fonten er ikke omfattet. Heroens skrift afgøres på billederne i #8698. Ændres område for område med før/efter-billeder | visuel dom |

---

## 4. Dommer-tjeklisten: ja/nej pr. side

Bruges i slice 2 på hver af de 63 sider, i lys, mørk og mobil. **Hvert "nej" er ét fund.** Auditten noterer det værste fund pr. side og sorterer siderne efter spillertrafik. Svar kun ja hvis du kan pege på det på skærmbilledet.

**Struktur**
1. Følger siden én af T1/T2/T3 uden egne opfindelser (sidehoved, bredde, padding, radius)? (PAGE_TEMPLATES)
2. Står sidens primære data over folden på 1280×900, med under 250 px chrome før første datarække? (P1) Etapestriben på løbs- og planlægningssider er data (P2), ikke chrome, og tælles ikke med; hovedet over den skal stadig holde sig under 250 px.
2a. Starter første række højst 130 px under sidehovedet på 375 × 667, og er mindst 6 hele rækker synlige uden rul? (§3)
3. Overholder siden fold-disciplinen: sidehoved + faner + højst 2 kort før 1000 px? (PAGE_TEMPLATES)
4. Er der ingen løsrevne knaprækker og ingen introtekst mellem sidehoved og indhold? (P1, P9)

**Data**
5. Bruger siden mindst ét ægte cykel-data-element som billede, hvor det giver mening (profil, tidsgab, trøje, kurve)? (P2)
6. Er alle tal tabulære, højrestillede i tabeller, med enhed, og vises intet tal to gange? (P5, P11)
7. Er alt indhold bakket af data der findes nu (ingen mock, ingen løfter, ingen "Coming soon" som fallback)? (P11)
7a. Kan hver datatabel sorteres på alle kolonner fra første dag, med navnet som link i stedet for en "Åbn"-knap? Undtaget er kun tabeller hvor rækkefølgen er selve indholdet (rangliste, stilling, rute), og de bærer `data-sort-exempt="<grund>"`. Håndhævet af `frontend/src/tableSortIntent.test.js`. (P5; ejer 2/11, #7533)

**Chrome**
8. Er der præcis ét guld-primært element pr. visning (plus ledermarkører), med "Open profile" / "Åbn profil" som mobilarkets ene guld-knap og "Compare (N)" / "Sammenlign (N)" som neutral kontrol? (P3, P18)
9. Er der nul skygger, gradienter, glow, bjælker og off-token radier? (P3, §3)
10. Er alle ikoner stroke-ikoner, uden emoji, unicode-pile eller tekst-glyffer? (P7)
11. Bruger status-badges den fælles anatomi og kun de fire prioritetssignaler, og bruger filterchips og sammenligningskontrollen de eksisterende neutrale chipkomponenter? (P8, P20)
12. Optræder Bebas kun i hero-navnet/-titlen? (P4)

**Copy**
13. Er hver tom tilstand en handlings-sætning med én knap? (P6)
14. Er al tekst label, værdi, handling eller én linje kontekst, i sentence case, EN først og uden em-dash? Er antallet tabulært med korrekt ental og flertal i "Show 1 rider" / "Vis 1 rytter" og "Show N riders" / "Vis N ryttere"? (P9, P13, TONE)

**Mobil og mørk**
15. Viser 375 px-udgaven navn og tre kolonner uden vandret rul i standardvisningen, inkl. sidens primære rækkehandling hvor relevant, med neutral "Full table" / "Fuld tabel" til resten og 16 px sidepadding? (P10 / D-047)
16a. Er der skærmbilleder på 1440 og 390×844 i både lys og mørk, er alle fund rettet i én omgang, og ligger før/efter-billedet på PR'en til ejerens godkendelse? (ejer 25/11)
16b. Har dæmpet tekst og aktiv chiptekst mindst 4,5:1 kontrast, og har inaktive chipkanter, store tal og store overskrifter mindst 3:1 i lys og mørk? (P8, WCAG AA)
16. Holder mørk tilstand samme hierarki (ingen flader der forsvinder, ingen guld-tekst der ikke er `--accent-t`-ækvivalent)? (GUIDELINES §2)

**Tilføjet 7/11 (ejer)**
18. Er hvert rytter- og holdnavn et ensartet link, og følger navnecellen den faste rækkefølge? (P12)
19. Er hvert tal skrevet på sin ene rigtige måde? (P13)
20. Har hver trykflade på mobil mindst 44 × 44 px, og gør den synlige knap til flere handlinger alle rækkehandlinger tilgængelige uden langt tryk? (P16)
21. Følger overlays P18 med hover-kort og rækkemenu på computeren, ét fælles ark på telefonen og korrekt lukning og fokusretur?

**Tilføjet 16/11 (#8076)**
22. Ville siden kunne genkendes som Cycling Zone på den anden skærm (web, mobil, app), og bruger den kun kittets komponenter? (P20)
23. Står tabellens kontroller i rammen med kolonneknappen, uden chip-række på computer og med chips på telefon under 640 px, og brydes hvert rytternavn kun ved ordgrænser? (P21)
23a. Har Rytterdatabasen under 640 px én titellinje med valg, søgning og kolonneknap, med Fuld tabel og Overblik i kolonnearket, samt én vandret række med «Filtre N», fjernbare aktive filtre og derefter gemte filtre? Vises et scroll-hint ved overløb, egne bogmærke-chips for Pro og en trykbar «Gemte filtre»-chip med stroke-lås for gratis? Åbner låsen et lille ark med «Se Pro» som eneste guld-primærknap og «Ikke nu» som neutral lukning? (P7, P8, P21)
23b. Er tabellen bygget på den fælles TanStack-`DataTable` med aktiv-pil-sortering, gemt kolonnevalg, sticky overskrift og navn, tastatur og fokus, tabulære tal, skabelonens tilstande og målingen indbygget? Findes der et før/efter-billede, der viser, at intet er blevet dårligere? (P22)

**Bonus-spørgsmålet der afgør verdensklasse**
17. Ville en Football Manager-spiller der ser siden i 5 sekunder tro at den var lavet af nogen der elsker cykelsport? Hvis nej: hvad mangler? Skriv det som fundet.

**Score (ejer-bekræftet 2/9, omregnet til procent 16/11 fordi tjeklisten nu har 22 spørgsmål):** scoren er andelen af "ja" blandt de relevante spørgsmål. Mindst 95 % = verdensklasse-kandidat. 80-94 % = på system, mangler smag. Under 80 % = skal have en runde (svarer til de gamle grænser 17/17, 14-16 og under 14). Spørgsmål 2, 7, 8 og 13 vejer dobbelt, fordi de rammer det spillerne mærker først. Auditten rangerer sider efter (manglende point × spillertrafik), så den mest sete side med det største hul står øverst.

---

## 5. Sådan bruges dokumentet

- **Slice 2 (audit #4624):** screenshot af hver side i lys/mørk/mobil, tjeklisten besvares, ét fund pr. side, sorteret efter spillertrafik. Fund der gentager sig på 3+ sider er kit-fund (slice 3), ikke side-fund.
- **Slice 3 (kit #4625):** tilbagevendende fund løses i `components/ui`, så de ikke kan opstå igen. Eksempel: `DataTable`s mobil-standard (D-047: navn + tre kolonner + "Fuld tabel") løser P10 for alle T2-sider på én gang.
- **Slice 4 (CI #4626):** kolonnen "sådan opdages det" i §3 er specifikationen. Det der kan greppes skal fejle et build. `scripts/check-anti-slop.mjs` håndhæver nu pile-som-ikon/arbitrær `text-[Npx]`/skygge-uden-for-overlay/gradient herfra (ratchet-baseline pr. fil); rounded-xl/2xl, emoji og rå hex dækkes allerede af `scripts/lint-ui-slop.mjs`.
- **Slice 5 (spejl #4627):** §0-§3 kopieres som readme-afsnit i Claude Design-projektet `a332ec00`, så design-agenten tegner mod samme smag.
- **Nye sider og design-briefs:** briefen citerer P1-P11 og tjeklisten. Et design-go skal kunne svare ja på spørgsmål 1-4 før der tegnes videre.
- **Ejeren har sidste ord.** Dette dokument gør smag til en gate. Det erstatter ikke ejerens blik; det gør at vi fanger 90 % før han skal bruge det.

---

## 5a. Opskriften for overlays (P18): hover-kort, højreklik-menu, tooltip

> **Status:** P18 er ejer-godkendt 7/11 (valg A). Afsnittet her er dens opskrift, som den er bygget bag beta-kontakten `rider_hover_card` (#2009/#7858). Bredden er 384 px; P18's "ca. 360 px" er den samme regel i runde tal.

- **Hvornår hvad:** tooltip = ét ord eller én sætning til et ikon/tal (`title`/`aria-label`, ingen egen flade). Hover-kort = et opslag på en ting (rytter) uden at forlade listen. Højreklik-menu = handlinger på en ting. Aldrig handlinger i et tooltip, aldrig en hel profil i en menu.
- **Bredde:** hover-kort 24rem (384 px), menu 16rem (256 px), begge `max-w-[calc(100vw-1rem)]`. Ét kort ad gangen.
- **Luft:** kort `p-4`, sektioner adskilt af hairline + `pt-2.5`; menu `py-1`, rækker `px-3 py-1.5` (min. 36 px, 44 px på touch), grupper adskilt af én hairline.
- **Typografi:** navn i Inter Tight 16/700 (aldrig Bebas, P4), labels 10 px i sentence case `--text-3` (#8725, bag `sentence_case_8725` indtil den er tændt for alle), værdier tabulære. Ingen nye pille-stile: kun spillets egne mærker (`RiderBadges`, `RiderTypeBadge`).
- **Kant og skygge:** hairline + 5 px radius som alle kort. `shadow-overlay` er tilladt HER (§3: popover/modal) og ingen andre steder; ingen guld-keyline (den er T3-heroens).
- **Guld:** et overlay ligger oven på en side, der allerede har sin ene guld-knap, så overlayets knapper er sekundære. Undtagelse: mobilens bundark er en selvstændig flade og må have én guld-knap ("Åbn profil").
- **Åbning:** desktop: hover på en lille stroke-ikon-trigger (forsinkelse ca. 250 ms), klik fastlåser; højreklik åbner menuen. Tastatur: fokus/Shift+F10/kontekst-tast, Esc lukker, fokus-fælde i menuen, fokus tilbage til navnet.
- **Mobil:** den synlige knap til flere handlinger og langt tryk åbner samme ark i fuld bredde (højst 85 % højde). Lukkeknappen har mindst 44 × 44 px trykflade. Navnet åbner stadig profilen direkte.

---

## 6. Ejer-beslutninger 2/9 (visuel dialog, genåbn dem ikke)

Otte forks blev vist som mockup-varianter (A/B/C) og afgjort af ejeren 2/9 2026. De står her som SSOT; principperne ovenfor citerer dem.

| # | Fork | Valg | Konsekvens |
|---|---|---|---|
| 1 | Tæthed på T2-datasider | **B · FM-tæt** (filterlinje + "Flere filtre" lukket, `dense`-rækker, 8-10 rækker over folden) | **Indføres først når ejeren har godkendt det visuelt på den ægte side**, side for side. Auditten flagger, ejeren giver go |
| 2 | Bebas Neue | **A · kun hero-navnet** | Kort-titler forbliver 15/600; ingen Bebas på tal |
| 3 | Guld | **B · som i dag** (én knap, leder-markører, guld-tekst på quiet actions og aktiv fane, keyline kun T3) | Guld-tal, guld-tints og keyline på almindelige kort er fund |
| 4 | Tomme flader | **A · handling + én knap** | ~15 tomme tilstande skrives om i én tone-runde (EN først) |
| 5 | Dataviz | **A · monokrom streg + slutpunkt** | Én `Sparkline`-primitiv; farve kun i deltaet; søjler kun som supplement til diskrete værdier |
| 6 | Mobil-tabel | ~~A · pinned navn + vandret scroll~~ **Afløst 10/9 af D-047:** navn + tre kolonner uden vandret scroll og med "Fuld tabel" (P10) | Bygget én gang i `DataTable`; gælder alle T2-sider. Tabeller med tidsakse er undtaget (12/11, regel 4) |
| 7 | Genre-anker ved konflikt | **Football Manager** | Tæthed vinder over ro; roen kommer fra typografi |
| 8 | Tjeklistens strenghed | **Som skrevet** (17 spørgsmål, tre bånd, fire vejer dobbelt) | Fund = hvert nej; rangering = manglende point × trafik |

### Ejer-beslutninger 7/11 (Discord #build-a-feature, visuelle forslag 1-10)

| # | Forslag | Valg |
|---|---|---|
| 1 | Overlays | A · svævende kort på computeren, ark fra bunden på telefonen (P18) |
| 4 | Ruteprofil | A · stor farvet efter stigning, lille i én tone med røde prikker + terræn-ikon (P19) |
| 2 | Navnecellen | Nation · ikon · navn · mærker · status · evt. ryttertype (P12) |
| 3 | Evne-farver | A · behold firkanterne, forklaring i Hjælp og kortet, indtil bedre løsning for farveblinde (P5) |
| 5 | Talformater | Ja (P13) |
| 6 | Bevægelse | A · kun når den forklarer; flere animationer må gerne komme ind, hvor de passer (P14) |
| 7 | Klikbar hjælp | A · prikket ord + ét Hjælp-link pr. sektion (P15) |
| 8 | Fingre på mobil | A · 44 px, langt tryk = menu, hvis det følger moderne web-praksis (P16) |
| 9 | Designbilleder | A · standard for billeder (P17) |
| 10 | Tjeklisten | Ja, spørgsmål 18-20 i §4 |
| ny | Tabeller og navne | Tabeller ens overalt, rytter- og holdnavne altid klikbare (P12) |

Række 6 ovenfor er rettet til D-047 (ordlyd godkendt ved merge af #8070-forslaget). Hele spillet gennemgås side for side mod TASTE (eget issue), og rettes løbende, når vi kommer forbi siderne.

### Ejer-beslutninger 12/11 (løbssiden, gælder hele spillet; ordlyd godkendt 12/11, #8070)

| # | Regel | Ordlyd |
|---|---|---|
| 1 | Bred detaljeside | En detaljeside, hvis faner har tabeller, bruger bredden op til 1600 px. Uden tabeller bliver den på 1024 px |
| 2 | Ét breddesystem | Bredden vælges efter indholdet på alle sider: læsetekst 896 px, profil uden tabeller 1024 px, alt med tabeller op til 1600 px. Siderne gennemgås én ad gangen |
| 3 | Frist og guld-knap | Frist og sidens ene guld-knap står i hovedets handlingsrække. Ingen bannere øverst på nogen side. En frist er én linje i hovedet ("Frist om 12 t"), aldrig en boks mellem hovedet og indholdet. Førstegangs-tip tæller også som banner; de bor i rundvisningen eller i Hjælp |
| 4 | Tidsakse på mobil | Tabeller, hvis kolonner er dage eller etaper, er undtaget fra "navn + tre tal" på mobil og viser én kolonne pr. dag eller etape |
| 5 | "Gemt" | Når noget er gemt, hedder det "Gemt" overalt, aldrig "bekræftet" |
| 6 | Huskede valg | Et visningsvalg som "Skjul rute" huskes på brugeren, på tværs af sider og enheder |
| 7 | Løbshovedet | Et kort med guld-streg øverst, ikke en mørk blok |

### Samtykkebanneret (#9824)

- "Kun nødvendige" og "Accepter alle" er to ens knapper ved siden af hinanden: samme farve, størrelse og lag. Ingen guld, heller ikke på "Gem mine valg".
- "Tilpas" og privatlivspolitikken er links på linjen under.
- Banneret fylder højst cirka en fjerdedel af en telefonskærm (390 x 844), og det er væk, mens telefonens menu er åben.
- Introteksten og de to links er mindst 14 px, også på telefon. Banneret gøres aldrig lavere med mindre skrift.
- Et felt med tastaturfokus må aldrig være helt skjult bag banneret.

### Ejer-beslutninger 26/11 (navigationsmenuen, efter billeder, #8816)

Variant A for gruppenavne (regel A under P5), stroke-ikoner i stedet for prikker, "Konto og hjælp" i stedet for "&", aktiv gruppe altid åben (afløst 4/12, se regel A), og Spejder flyttet fra Klubhus til Marked (ruten er den samme). Markedet som ét punkt med faner kommer med #8440.

De tekniske opskrifter står i `PAGE_TEMPLATES.md` (Shared rules, T2-undtagelsen og T3). Hoved plus etapestribe (ca. 310 px) er afgjort i spørgsmål 2: etapestriben tæller som data, hovedet alene skal under 250 px (#8070).

## 7. Kilder

`ELEVATION_2849.md` (25/7, de syv løft) · `PAGE_TEMPLATES.md` (23/7, bindende) · `../audits/design-composition-audit-2026-07-23.md` (52 sider, F1-F10) · `../brand/BRAND_BRIEF.md` (§3 personlighed, §4 anti-patterns, §9 inspiration) · `../brand/GUIDELINES.md` (marks, kontrast) · `../TONE_OF_VOICE.md` · `README.md` (Claude Design-spejlet, drift-punkter) · memory `feedback_anti_ai_slop_design_taste` (#672, 14/6) · #481 (brand) · #2849 (lukket, bølge 0-6) · #4622 (epic) · #8069/#8070/#8076 (designløftet 12/11) · `../audits/2026-11-16-designsystem-taste.md` (gennemgang 16/11).
