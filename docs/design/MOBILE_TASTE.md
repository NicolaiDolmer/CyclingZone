# Mobilvisning i Cycling Zone

Brug samme komponenter, tokens, fonte og ikoner på mobilweb og i Android-appen. En ny flade skal bevare alle funktioner, der er live. Aftal enhver afvigelse med ejeren først. [TASTE](TASTE.md) · [PAGE_TEMPLATES](PAGE_TEMPLATES.md) · [D-047 / #5102](https://github.com/NicolaiDolmer/CyclingZone/issues/5102) · [Ejerbeslutninger 2/12](https://github.com/NicolaiDolmer/CyclingZone/pull/9005#issuecomment-7343839635).

## Vælg visning efter opgaven

| Spillerens opgave | Visning | Eksempel |
|---|---|---|
| Sammenligne ryttere eller hold | T2 med navn og tre datakolonner efter D-047 | Rytterdatabasen viser rating, værdi og potentiale/scout. Løn kan vælges. |
| Sammenligne på bestemte dage eller etaper | Navn og én kolonne pr. dag eller etape i tidsaksens rækkefølge | Etapeoversigten og den godkendte træningsvisning. |
| Læse status for ét emne | Kompakt afsnit eller kort fra den eksisterende sideskabelon | Et statusafsnit på Dashboard med sin handling. |

## Mønstre

### Sammenligningstabellen · D-047, P10 og P21

- **Regel.** Giv navnet plads først, og vis tre datakolonner uden vandret rul ved 375 og 390 CSS-px. En af dem må være sidens primære rækkehandling. Bryd navne ved ordgrænser. Højrestil tabulære tal med samme formattering som på computer. Vis rating som tal uden pil og potentiale som ét fast tal uden bjælke eller interval.
- **Hvorfor.** Spilleren kan sammenligne de samme værdier på én skærm.
- **Bevares.** Trup → Overblik viser rating, værdi og status. Løn kan vælges. Akademiet, Stab og Ønskelisten kan bruge én kolonne til sidens primære rækkehandling. Kolonneknappen med antal, fx `3/5`, åbner kolonnearket. Standardvalget og rækkefølgen måles. Tabeller med fast faglig rækkefølge bevarer den. Bevar `cz:table-cols:v2:*`, `cz.riderRankings.columns`, `cz-planning-squadColumns`, `cz-training-development-xp-columns` og `cz-auctions-*`.
- **Afvigelse fra i dag.** P21 giver filtre deres egen vandrette række under 640 px. Kolonnevalg følger D-047. Visningsfaner Overblik/Kontrakt/Udvikling genovervejes efter mobilmålingen.

### Fuld tabel og tidsakse · D-047

- **Regel.** Åbn Fuld tabel med en neutral kontrol. Hold navneblokken stationær og synkronisér dens rækker med datablokken. Kun datablokken ruller vandret. Vis en indikator for mere indhold til højre. For tidsakser følges rækkefølgen med én kolonne pr. dag eller etape.
- **Hvorfor.** Spilleren kan se ekstra egenskaber og beholde rækkens navn.
- **Bevares.** Fuld tabel med dens nuværende Sammenlign og Ønskeliste, sortering, kolonneorden og aktuelt udsnit. Særlige træningsregler følger TASTE P10 og PAGE_TEMPLATES.
- **Afvigelse fra i dag.** Ingen.

### Filtre, søgning og sticky kolonneoverskrifter · P7, P8, P10, P20 og P21

- **Regel.** Under 640 px vises aktive og hyppige filtre i én vandret chip-række inde i tabelrammen. Nye spillere starter med de hyppigste filtre fra eksisterende, aggregeret brug. Rækkefølgen tilpasses gradvist spillerens egen brug og ligger fast, mens listen betjenes. Aktive chips kan fjernes med kittets stroke-ikon. Brug kittets `Chip.jsx` og `MobileTableChips.jsx`, adskilt fra status-badges. Inaktive kanter har mindst 3:1 kontrast, aktiv tekst mindst 4,5:1 i lys og mørk. Filterknappen åbner et lavt ark med tabulært live-antal i sentence case, EN først: "Show N riders" / "Vis N ryttere" og "Show 1 rider" / "Vis 1 rytter".
- **Regel for rul.** Et forstørrelsesglas folder søgefeltet ud øverst. Ved rul ned skjules kun filterchips og søgning, og ved rul op eller fokus i området vises de igen. Kolonneoverskrifterne forbliver sticky. Brug en passiv scroll-lytter, kun `transform` og `opacity` til bevægelse og ingen animation ved `prefers-reduced-motion` (P14, WCAG 2.4.11).
- **Hvorfor.** Spilleren kan se og fjerne sine filtre, se effekten før lukning og læse kolonnerne under rul.
- **Bevares.** Computerens titellinje med ord og pil, URL- og sessionstilstand for filtre, sortering og side via `ridersUrlState.js` samt kolonneknappen.
- **Afvigelse fra i dag.** De aktive chips erstatter titellinjens aktive-filtertal. Lærende chips, live-antal og vis/skjul indføres først i Rytterdatabasen.

### Gemte filtre · Rytterdatabasen

- **Regel.** Læg gemte filtre som ét-tryk-chips til højre for de aktive filtre i samme vandrette række. Vis mere indhold med et scroll-hint og en fallback, der virker uden scroll-drevet CSS. Gratisbrugere får en låst chip med opgraderingsbesked.
- **Hvorfor.** Spilleren kan genbruge en søgning med ét tryk uden at bruge en ekstra række over data.
- **Bevares.** Gemte filtre i filterarket, Pro-adgang via `hasProFeatureAccess`, højst 10 gemte filtre og eksisterende opgraderingsvej fra `SavedFiltersBar.jsx`.
- **Afvigelse fra i dag.** Genvejene i den fælles chip-række.

### Række og opslag · P7, P8, P16 og P18

- **Regel.** Tre trykmål: navnet åbner profilen, stjernen styrer ønskelisten, og den synlige knap til flere handlinger åbner bundarket. Knappen og langt tryk åbner samme ark. Vis opslagskortet øverst, derefter "Compare" / "Sammenlign" og "Wishlist" / "Ønskeliste" og én guld-knap "Open profile" / "Åbn profil". Sammenlign højst tre ryttere. Vis "Compare (N)" / "Sammenlign (N)" som neutral chip ved et aktivt valg.
- **Tilgængelighed.** Tegn flere handlinger med stroke-ikonet med tre prikker. Knappen er altid synlig, har 44 × 44 CSS-px trykflade, navn med rytteren (fx "Actions for A. Pedersen" / "Handlinger for A. Pedersen"), `aria-expanded` og `aria-haspopup="dialog"` til bundarket. `aria-haspopup="menu"` hører til en menu. Alle handlinger kan nås uden langt tryk (Q20).
- **Bevares.** Profilen er ét tryk væk. Computeren beholder hover-kort og højrekliksmenu. Fuld tabel bevarer sine funktioner.
- **Afvigelse fra i dag.** På telefon samles det separate opslagsikon og rækkemenuen i ét ark for at frigøre plads omkring navnet.

### Bundark · P18 og P20

Nyt bygges på best practice. Gammelt flyttes, når det nye er målt og godt.

- Brug én fælles arkkomponent i `components/ui`, bygget på native `<dialog>` og `showModal()`. Navngiv den med `aria-labelledby`, og sæt `autofocus` på første kontrol. Native dialog står for modal semantik, fokusafgrænsning og inaktiv baggrund. Brug kun `closedby="any"` til ark, hvor tryk udenfor skal lukke.
- Lås sidens scroll, mens arket er åbent. Brug `overscroll-behavior: contain` på dialogen og dens `::backdrop`. Giv baggrunden `overflow: hidden` på `::backdrop`, så den kan standse scroll-kædning. Kontrollér også scroll fra et kort ark og over baggrunden. Bevar safe-area og plads over tastaturet. Test fysisk Android: tilbagebevægelsen lukker arket og bliver på siden.
- Fastlås Escape, fokus tilbage til udløseren og baggrundens scroll-lås i test mod den adfærd, `useModalA11y` leverer i eksisterende ark. Planlæg migrering af de eksisterende ark i ét opfølgningsissue, ét ark ad gangen efter måling af det nye.

### Trykflader, rulleområder og sortering · P14, P16 og P20

- Brug mindst 44 × 44 CSS-px til touch, respektér OS-tekstskalering, og giv plads til sikkert område og åbent tastatur. Brug blød animation, skeleton ved indlæsning og undgå blink.
- Navngiv selvstændige rulleområder fra deres overskrift med `role="region"`, `aria-labelledby` og `tabindex="0"`. Giv vandret rul et scroll-hint med fallback.
- Brug `<button type="button">` i hver sorterbar `<th scope="col">`, `aria-sort` kun på den aktive overskrift og lokaliseret `aria-description` ("Sortable" / "Kan sorteres") på sorteringsknappen. Bevar kolonnenavnet og fokus. Bevar `<tbody>` og dens eksisterende noder ved omordning.
- Teknisk reference: Modern Web Guidance, `responsive-table`, `form-factor-adaptation`, `scrollability-affordance-hints`, `respect-os-text-scale`, `sortable-table`, `context-menu`, `dialog`, `platform-controls-dismiss-dialog` og `prevent-page-scroll-under-modal-dialog`.

## Første byg og måling

- Første byg omfatter kun Rytterdatabasen. StatsToggle og kolonnearket bevares uændret. En eventuel samling er en særskilt beslutning efter måling. Auktioner og Transfers følger efter måling, derefter Ranglister, Trup og øvrige sider. Bevar deres eksisterende funktioner, herunder bulkhandlinger, sticky budkolonne og skjul-overbudt. Filtersøgning på naturligt sprog ligger i fase 2.
- Kendt hul: `DevelopmentTabXp` skal have afklaret sortering og kolonnevalg under 1024 px. Telefonlisten mangler egne sorteringskontroller. Det fælles kolonneark står i titellinjen, og valgene bruges i de udfoldede detaljer. Telefonlistens kolonner er faste. Følges i [#9036](https://github.com/NicolaiDolmer/CyclingZone/issues/9036).
- Lever logning og byg i samme runde. Registrér enhedstype, side, kontrolnavn og værdi-nøgle i `table_control_used` for brug af filtre og kolonner, åbning af arket, valgt handling og lukkemåde (knap, Escape, tryk udenfor eller tilbage). Mål også, om spilleren forlader siden lige efter. Brug hverken rytter-id, persondata eller fri søgetekst i hændelserne.
- Sammenlign tre tal før og efter på telefon: andel sessioner der bruger et filter, andel der forlader listen uden at se en profil, og antal tryk fra liste til profil. Behold ændringen, hvis mindst to forbedres og ingen forværres. Ved få observationer vurderes retningen. Stil ét kort spørgsmål efter en uge: "Is it easier to find riders now?" / "Er det nemmere at finde ryttere nu?".
- Mål live-antallet mod Rytterdatabasens server-total (`count: exact`) og kontrollér svartid. Ved silent reload skal det åbne ark og de valgte filtre overleve. Kontrollér sticky overskrifter ved retningsskift på fysisk Android.

## Visuelt bevis og test

![Rytterdatabasen før og efter ved 390 px i lys og mørk, med rækkearket og røde rammer om ændringerne.](../../pr-screens/8243-mobile-audit/mobile-taste-before-after-390.png)

Skitsen viser samme syntetiske rækker før og efter og bruger rigtige flagbilleder (P17). Ejeren ser det annoterede billede og giver go før merge.

1. Mål fra sidehovedets underkant til overkanten af første række i hver UI-PR med en mobilliste. Ved 375 × 667 må afstanden højst være 130 CSS-px, og mindst seks hele rækker skal være synlige uden rul (TASTE §3 og Q2a). Brug standardtekststørrelse til budgetmålingen og test tekstskalering særskilt.
2. Brug samme data, fane og filtertilstand før og efter ved 390 × 844 og 1440 × 900 i lys og mørk. Kontrollér afstande, trykflader, kontrast, dansk og engelsk, lange navne og lokaliserede tal.
3. Prøv filtre, søgning, gemte filtre med og uden Pro, tastatursortering, profiltryk, flere handlinger, stjerne og sammenligning. Kontrollér fokus, Escape, lukkemåder, scroll-lås, live-antal og hændelser.
4. Prøv Fuld tabel med vandret rul. Hold navn og data synkroniseret, og bevar udsnit og sortering ved skift tilbage.
5. Kontrollér sticky overskrifter, tilbagebevægelse, bundnavigation, tastatur, sikre områder og sidste række på fysisk Android i portræt og landskab.
6. Brug relevant UI-testtier og preview med ét annoteret før/efter-billede. Planlæg testerrunde på staging ved større pakker.
