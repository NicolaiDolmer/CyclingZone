# Mobilvisning i Cycling Zone

Kladde til ejerens billedreview for mobilweb og Android-appen. Brug samme komponenter, tokens, fonte og ikoner på begge flader. Nye mobilfunktioner må kun være det samme eller bedre end dagens. Intet fjernes uden aftale. Aftal enhver yderligere afvigelse med ejeren først. [Ejerens beslutninger 2/12](https://github.com/NicolaiDolmer/CyclingZone/pull/9005#issuecomment-7341905884) · [TASTE](TASTE.md) · [PAGE_TEMPLATES](PAGE_TEMPLATES.md) · [D-047 / #5102](https://github.com/NicolaiDolmer/CyclingZone/issues/5102).

## Vælg visning efter opgaven

| Spillerens opgave | Visning | Eksempel |
|---|---|---|
| Sammenligne ryttere eller hold | T2 med navn og tre datakolonner efter D-047 | Rytterdatabasen viser rating, værdi og potentiale/scout. Løn kan vælges. |
| Sammenligne på bestemte dage eller etaper | Navn og én kolonne pr. dag eller etape i tidsaksens rækkefølge | Etapeoversigten og den godkendte træningsvisning. |
| Læse status for ét emne | Kompakt afsnit eller kort fra den eksisterende sideskabelon | Et statusafsnit på Dashboard med sin handling. |

## Mønstre

### Sammenligningstabellen · D-047 og P21

- **Regel.** Giv navnet plads først, og vis præcis tre datakolonner uden vandret rul ved 375 og 390 CSS-px. En af de tre må være sidens primære rækkehandling. Lad lange navne bryde ved ordgrænser, bevar P21’s typografi og typekolonne, og højrestil tabulære tal med samme formatter som desktop. Rating vises som tal uden pil. Potentiale vises som ét fast tal uden bjælke eller interval.
- **Hvorfor.** Spilleren skal kunne skanne flere ryttere og sammenligne de samme værdier på én skærm.
- **Bevares.** Trup → Overblik viser rating, værdi og status. Løn er fortsat valgfri. Akademiet, Stab og Ønskelisten kan bruge én plads til den primære rækkehandling. Kolonneknappen med antal, fx `3/5`, åbner kolonnearket. Standardvalget og rækkefølgen måles. Sorterbare overskrifter sorterer, og tabeller med fast faglig rækkefølge beholder den. Eksisterende Overblik/Evner-chips er fortsat tilgængelige. Bevar `cz:table-cols:v2:*`, `cz.riderRankings.columns`, `cz-planning-squadColumns`, `cz-training-development-xp-columns` og `cz-auctions-*`.
- **Afvigelse fra i dag.** D-047-layoutet står fast. Filterchips nedenfor er den besluttede mobilafvigelse fra P21’s enkeltlinje og erstatter ingen kolonnevælger. Frit rul (B) og kort (D) er afvist som tabelstandard. Visningsfaner Overblik/Kontrakt/Udvikling er parkeret, til mobil er målt separat.

### Fuld tabel og tidsakse · D-047

- **Regel.** Fuld tabel åbnes med en neutral kontrol. Hold navneblokken stationær, synkronisér dens rækker med datablokken, og begræns vandret rul til datablokken. Vis en diskret indikator for mere indhold til højre. For en tidsakse bevares den aftalte rækkefølge med én kolonne pr. dag eller etape.
- **Hvorfor.** Spilleren kan se ekstra egenskaber uden at miste rækkens navn, og en tidsakse beholder sin kronologi.
- **Bevares.** Fuld tabel er uændret, inkl. eksisterende Sammenlign og ønskeliste, desktoprækkefølge, aktuelt udsnit og sortering. De særlige træningsregler følger TASTE P10 og PAGE_TEMPLATES.
- **Afvigelse fra i dag.** Ingen.

### Filtre, søgning og sticky kolonneoverskrifter · P21 og beslutning 2/12

- **Regel.** Vis de mest brugte filtre som chips. Rækkefølgen lærer af spillerens egen brug. Filterkontrollen åbner et lavt bundark med live »Vis N ryttere«. Aktive filtre vises som chips, der kan fjernes med ✕. Et forstørrelsesglas folder søgefeltet ud øverst. Ved scroll ned skjules kun filterchips og søgning. De kommer tilbage ved scroll op. Kolonneoverskrifterne forbliver sticky, og den lodrette rulning tilhører siden. Kolonneknap og øvrige kontroller omfattes ikke af skjulningen.
- **Hvorfor.** Spilleren får hurtigt adgang til sine filtre, kan se effekten før lukning og kan stadig læse kolonnerne længere nede.
- **Bevares.** URL- og sessionstilstand for filtre, sortering og side via `ridersUrlState.js`. Bundarket beholder focus-trap, Escape og `aria-modal` fra `TableTitleBar.tsx`. Bulkpris på Transfers, kontrakt-bulk, træningens bulk-dag, Auktioners sticky budkolonne og skjul-overbudt bevares.
- **Afvigelse fra i dag.** Lærende filterchips, fjernbare aktive chips, live antal og vis/skjul ved rul. De aktive chips erstatter titellinjens aktive-filtertal.

### Gemte filtre · Rytterdatabasen

- **Regel.** Gemte filtre bliver i filterarket som i dag. Tilføj en række ét-tryk-chips over listen. Gratisbrugere ser en låst chip med opgraderingsbesked.
- **Hvorfor.** Spilleren kan genbruge en søgning med ét tryk.
- **Bevares.** Kun Rytterdatabasen. Pro-adgang via `hasProFeatureAccess`, højst 10 gemte filtre og eksisterende opgraderingsvej fra `SavedFiltersBar.jsx`.
- **Afvigelse fra i dag.** Genvejsrækken og den låste chip over listen.

### Rækketryk, sammenligning og ønskeliste · P16 og P18

- **Regel.** Tryk på rækken åbner profilen direkte. Stjernen ligger altid i rækken. Et synligt ⋯ yderst, med 44 × 44 CSS-px trykflade, åbner bundarket med Sammenlign, ønskeliste og Åbn profil. Sammenlign har højst tre ryttere. Vis »Sammenlign (N)« som pille, når en eller flere er valgt.
- **Hvorfor.** Profilen er ét tryk væk, og rækkens øvrige handlinger er synlige og kan nås med touch.
- **Bevares.** Direkte profilnavigation, eksisterende primære rækkehandlinger og Fuld tabel med dens nuværende funktioner.
- **Afvigelse fra i dag.** Stjerne, handlingsark og sammenligningspille gør funktionerne tilgængelige i mobilstandarden. I dag nås sammenligning og ønskeliste på telefon gennem Fuld tabel.

### Bevægelse, trykflader og læsbarhed · P14, P16 og P20

- **Regel.** Brug blød animation, skeleton ved indlæsning og let vibration på touch. Undgå blink. Alle mobillister har mindst 44 × 44 CSS-px trykflader på touch, safe-area og plads over tastaturet, scroll-hint med fallback, `tabindex` på scrollområder, tastatursortering på sorterbare kolonneoverskrifter og respekt for OS-tekststørrelsen.
- **Hvorfor.** Spilleren kan læse og betjene listen med touch og tastatur, også med større tekst og med åbent tastatur.
- **Bevares.** Sideskabelonens afstande, ikoner og typografi, eksisterende bundhandlinger og systemets sikre områder. Hold nabokontrollernes trykflader adskilt.
- **Afvigelse fra i dag.** De ensartede feedback- og tilgængelighedskrav omfatter tastatursortering, som DataTable mangler i dag. Filtersøgning på naturligt sprog er parkeret til fase 2.

Teknisk reference · Modern Web Guidance, `responsive-table`, `form-factor-adaptation`, `scrollability-affordance-hints` og `respect-os-text-scale`.

## Måling og åbne punkter før byg

- [ ] **Målekrav.** `table_control_used` skal logge enhedstype og hvilket filter eller hvilken kolonne der blev brugt. Begræns nyttelasten til enhedstype, side, kontrolnavn og værdi-nøgle. Udelad persondata og fri søgetekst. Mål telefonbrug særskilt før ny vurdering af visningsfaner.
- [ ] **Live antal.** Mål svartid og korrekthed for Rytterdatabasens server-total (`count: exact`) og det klientfiltrerede antal på Auktioner, Transfers og Ranglister. Ved realtime-opdatering skal bundarket forblive åbent med filtrene intakte, også ved Rytterdatabasens silent reload.
- [ ] **Rul og sticky.** Kontrollér på fysisk Android, at overskrifterne forbliver sticky, når filterchips og søgning skjules og kommer tilbage.
- [ ] **Aktive filtre.** Bekræft, at fjernbare chips erstatter filtertallet i `RiderFilters.jsx`’s titleline-layout, mens det aktive filter fortsat kan aflæses og fjernes.
- [ ] **Evnevalg.** Kortlæg telefonens StatsToggle og kolonneark. Et eventuelt fælles valg skal bevare evnevalget.
- [ ] **Kendt hul.** `DevelopmentTabXp` mangler sortering og kolonnevalg under 1024 px. Dokumentet registrerer hullet. Afklaring ligger før et eventuelt byg i den visning.

## Visuelt bevis og test

![Syntetiske wireframes. Før og efter står side om side ved 390 px med røde rammer omkring ændringerne.](../../pr-screens/8243-mobile-audit/mobile-taste-before-after-390.png)

Skitsen viser Rytterdatabasen med samme syntetiske rækker før og efter. Følg P17 med ét annoteret før/efter-billede pr. senere UI-PR. Ejeren ser billederne og giver go før merge.

1. Brug samme data, fane og filtertilstand før og efter ved 390 × 844 og 1440 × 900 i lys og mørk. Brug syntetiske data på GitHub.
2. Prøv 375 px, dansk og engelsk, lange navne, store lokaliserede tal, OS-tekstskalering og en liste der kan rulles til sidste række. Mål faner til kolonneoverskrifter, første rækkes placering og trykflader.
3. Prøv filtrering, søgning, gemte filtre med og uden Pro, tastatursortering, profiltryk, ⋯, stjerne og sammenligning. Kontrollér fokus og Escape i bundark, state efter realtime-opdatering og målingen for faktisk brug af filtre og kolonner.
4. Prøv Fuld tabel ved vandret rul. Navn og data skal følges ad. Udsnit og sortering skal holde ved skift tilbage.
5. Kontrollér sticky overskrifter, bundnavigation, tastatur, sikre områder og sidste række på fysisk Android i portræt og landskab.
6. Ved en senere implementering bruges relevant UI-testtier og preview med før/efter. Ved større pakker gennemføres en testerrunde på staging som del af build-planen.
