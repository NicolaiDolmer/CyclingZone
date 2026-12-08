# Cycling Zone designsystem: forslag (TASTE-programmet, #9065)

> Status: **forslag til ejeren 3/12-2026.** Intet her er bindende, før ejeren har set billederne og sagt go pr. komponent. Bindende i dag er stadig [TASTE.md](TASTE.md), [PAGE_TEMPLATES.md](PAGE_TEMPLATES.md) og [DESIGN_TOKENS.md](DESIGN_TOKENS.md). Når en del er godkendt, flyttes reglen herind som bindende, og forslagsmærket fjernes for netop den del.

## 0. Hvorfor, i én sætning

Spillet har de rigtige byggeklodser i `frontend/src/components/ui/`, men siderne bruger dem kun delvist og bygger resten selv, så spilleren møder flere måder at gøre det samme på. Systemet herunder giver **én komponent pr. mønster**, **én måde at bruge den på** og **en vagt, der holder det sådan**.

Ejerens krav (3/12, #8737): flest mulige faste komponenter · ensartet spil uden unødige mentale modeller · verdensklasse, der udfordrer status quo · **ingen UI eller UX må blive dårligere** · moderne best practice.

## 1. Sådan hænger dokumenterne sammen

| Dokument | Svarer på | Ændres af |
|---|---|---|
| [TASTE.md](TASTE.md) | *Hvorfor* og *hvad er godt*: principper, forbudsliste, dommer-tjekliste | Ejeren |
| [PAGE_TEMPLATES.md](PAGE_TEMPLATES.md) | Hvordan en *side* er bygget: T1, T2, T3, bredde, hoved | Ejeren |
| [MOBILE_TASTE.md](MOBILE_TASTE.md) | Hvordan tabeller og overlays opfører sig på telefon (forslag fra #9005) | Ejeren |
| [DESIGN_TOKENS.md](DESIGN_TOKENS.md) | Hvor farverne bor, og hvordan de genereres | Teknisk |
| **DESIGN_SYSTEM.md** (denne) | Hvilke *komponenter* der findes, deres API, tilstande og regler | Ejeren godkender billeder, Claude skriver |
| Komponentkataloget (Storybook) | Den levende udgave af denne fil: hver komponent i alle tilstande | Følger koden |

Princippet fra #8737 beslutning 1 gælder: **tokens → komponentkatalog → TASTE som principper og tjekliste, der henviser til kataloget.** Koden er sandheden (#4622).

## 2. Status nu: opgørelsen

Den fulde opgørelse står i [UI_INVENTORY_2026-12-03.md](UI_INVENTORY_2026-12-03.md). Tallene er talt 3/12 på `main` (`763757e4d`) med ripgrep i 511 jsx/tsx-filer uden for `components/ui` (97 sider). Antallet af mentale modeller er et skøn; resten er optalt. Grupperingen er heuristisk, så tallene for håndrullet er nedre grænser.

| Mønster | Kanonisk komponent (filer) | Håndrullet ved siden af | Mentale modeller |
|---|---|---|---|
| Knapper | `Button` 143, `buttonClass` 49 | 690 rå `<button>` i 228 filer, 12 klassegrupper; 20 håndrullede guld-knapper | 7 |
| Badges og piller | `StatusBadge` 10, `CategoryTag` 6, `Chip` 2 | 171 spans i 94 filer, ca. 37 lokale badge-komponenter, mindst 50 kombinationer | 6 |
| Loading | `PageLoader` 49, `Skeleton` 59 | 12 rå spinners, 35 rå tekst-divs, 5 egne skeletons | 6 |
| Tabeller | `DataTable` 24, `Table` 12 | 65 rå `<table>`, 19 signaturer; 25 filer med egen sortering | 5 |
| Faner | `Tabs` 27, `Segmented` 22 | 10 egne fanerækker, 56 skifte-knapper | 5 |
| Filtre og søgning | `FilterBar` 7 | 61 rå select, 91 rå input, 15 egne søgefelter | 5 |
| Sidehoveder | `PageHeader` 38 | 13 sider med eget `h1`, 9 opskrifter | 5 |
| Kort | `Card`/`Section` 57/82 | 240 egne kort i 134 filer | 4 |
| Tomme tilstande | `EmptyState` 82 | ca. 110 inline | 4 |
| Fejl | `ErrorState` 71 | 100 egne fejl-divs og røde linjer | 4 |
| Rytternavne | `RiderLink` 50 | 15 rå links, 59 filer sætter navnet sammen selv | 4 |
| Modaler | `Modal` 29 | 21 egne `fixed inset-0`, 9 med `shadow-2xl` | 4 |
| Tooltips | `Tooltip` 9, hover-kort 50 | 286 native `title=` i 124 filer | 4 |
| Formularer | `Field` 8 | 128 rå input, 177 rå label | 3 |
| Tal | `formatNumber` 105, `formatCz` 16 | 59 `toLocaleString` med fast locale, 153 håndskrevne `CZ$` | 2 |

**Det, der allerede er godt:** tokens holder. Ingen `rounded-md/lg/xl`, ingen gradienter, ingen blur, ingen emoji i spillervendt kode, ét eget ikonsæt på 68 stroke-ikoner. Sidebredderne følger T1/T2/T3 på de fleste sider.

**Konklusionen:** problemet er ikke tokens, men at kittets komponenter kun bruges en del af tiden. 57 % af alle knapper er håndrullede, badges findes i mindst 50 udgaver, og loading, tom og fejl bygges oftere i hånden end med kittet. Det er her, de mange mentale modeller kommer fra.

Andre fund, der hører med:
- 95 bare `rounded` (4 px), 20 `rounded-sm` og 27 `rounded-[1-4px]` ved siden af 1.206 korrekte 5 px.
- 19 skygger uden for overlays og 11 venstre-bjælker i 7 filer.
- Layoutet kapper alle ruter uden for `WIDE_CONTENT_ROUTES` til `max-w-6xl`, så 1600 px når sandsynligvis aldrig frem på enkelte T2-sider (kun læst i koden, ikke målt i browser).
- Dashboard, SeasonFinanceReport, ProfilePage, FinancePage og RacePointsPage afviger fra skabelonbredden.

## 3. Tokens

Tokens er den eneste kilde til værdier. En komponent må ikke have en farve, en afstand, en radius eller en varighed, der ikke er et token.

### 3.1 Farver (findes)
`frontend/src/theme/tokens.json` (DTCG 2025.10) genererer lys, mørk og graf-paletten. Behold. Tilføj:
- **Kontrast-rettelserne fra #9023** (181 af 229 axe-fund ligger i få tokens). Rettes i tokenet, ikke på siden.
- **Farveblind-tilstand (#7988)** som tredje sæt værdier for status- og graffarver, valgt i indstillinger. Farve står aldrig alene: status har altid ikon eller tekst (TASTE P8).

### 3.2 Typografi (findes delvist, navngives)
Skalaen findes i praksis, men kun 10 og 11 px har navne. Forslag: navngiv hele skalaen, så `text-[15px]` og lignende kan forbydes.

| Token | Størrelse / linje | Bruges til |
|---|---|---|
| `text-3xs` | 10 / 1.3 | stat-labels, zone-piller, akser |
| `text-2xs` | 11 / 1.35 | tabeloverskrifter, meta |
| `text-xs` | 12 / 1.4 | sekundær tekst, små knapper |
| `text-sm` | 13 / 1.45 | brødtekst i tabeller, undertitel |
| `text-body` | 14 / 1.5 | brødtekst |
| `text-card-title` | 15 / 1.35, 600 | korttitel, menupunkt |
| `text-page-title` | 20 / 1.2, 700 | sidetitel (Inter Tight) |
| `text-display-*` | Bebas, kun hero-navn (TASTE P4) | rytterens og løbets navn |

Brødskriften afgøres i #8698 (3 par på rigtige sider). Systemet er bygget, så skiftet er ét token.

### 3.3 Afstande (nyt, #9061)
Tailwinds 4 px-gitter bliver, men siderne må kun bruge **semantiske afstande**. Værdierne er dem, PAGE_TEMPLATES allerede kræver, så intet flytter sig ved indførslen; tætheden justeres bagefter på billeder.

| Token | Desktop | Mobil (<640) | Hvor |
|---|---|---|---|
| `--space-page-x` | 32 | 16 | sidens sidepadding |
| `--space-page-top` | 28 | 16 | over sidehovedet |
| `--space-header` | 24 | 16 | under sidehovedet |
| `--space-stack` | 14 | 12 | mellem kort |
| `--space-card` | 20 | 16 | inde i kort |
| `--space-card-head` | 16 | 12 | under korttitel |
| `--row-dense` / `--row` | 36 / 44 | 44 / 48 | tabelrækker (mobil = trykflade) |
| `--space-inline` | 8 | 8 | mellem ikon og tekst, chips |

### 3.4 Radius, kanter, skygger
- Radius: **kun `rounded-cz` (5 px) og `rounded-cz-pill`.** Alt andet er forbudt (TASTE §3) og fanges allerede af `lint-ui-slop.mjs`.
- Kanter: 1 px hairline `--border`; fokus- og valgt-tilstand bruger `--border-strong` eller guld.
- Skygger: **ingen**, undtagen `--shadow-overlay` på dialog, menu, popover og toast.

### 3.5 Bevægelse (findes, låses)
`--dur-fast` / `--dur` / `--dur-slow` (150 / 200 / 250 ms) og `--ease`. Alt respekterer `prefers-reduced-motion`. Bevægelse forklarer (P14): åbning af ark, sortering, tal der tæller op. View Transitions mellem liste og detalje er næste skridt (#8737 punkt 9).

### 3.6 Lag (findes)
z-skalaen i `index.css` (dropdown 1000 → toast 1400) er låst af `zIndexScale.test.js`. Når overlays flyttes til `<dialog>` og `popover` (§4), ligger de i browserens top-lag, og skalaen bruges kun til sticky og nav.

### 3.7 Skift til container queries
Komponenter tilpasser sig **deres egen bredde** med `@container`, ikke skærmens. En tabel i et sidepanel skal opføre sig som en tabel på telefon. Mediaquery `640px` bliver kun til sidens ramme (padding, sidebar, bundmenu). (Modern Web Guidance: `size-aware-styling`, Baseline siden 2023.)

## 4. Komponenterne: én pr. mønster

Hver komponent har: varianter, størrelser, **alle tilstande**, tastatur og skærmlæser, mobil-adfærd og én regel for, hvornår den bruges. Kataloget viser alle kombinationer. "Findes" betyder, at komponenten er i `components/ui` i dag; "Nyt" betyder, at den skal laves.

### 4.1 Fælles tilstandsmatrix
Alle interaktive komponenter skal vise og teste:

| Tilstand | Krav |
|---|---|
| Standard | tokens, intet andet |
| Hover | kun på `(hover: hover)`, aldrig den eneste besked |
| Fokus | `:focus-visible` 2 px `--accent-t`, 1 px offset (låst i `focusRing.test.js`) og aldrig dækket af sticky hoved eller tooltip (WCAG 2.4.11) |
| Trykket | `active:translate-y-px` eller farveskift, 0 ms forsinkelse |
| Deaktiveret | 40 % opacitet **og en grund** (tooltip eller linje), fordi en død knap uden forklaring er et fund (#4815) |
| Henter | knappen beholder sin bredde, label skifter til "Gemmer …", spinner kun i knappen, aldrig i kort (skeleton der) |
| Fejl | tekst under feltet, `aria-describedby`, rød kant først efter interaktion (`:user-invalid`) |
| Gemt | "Saved" / "Gemt" i 2 s (PAGE_TEMPLATES) |

### 4.2 Katalog

| Mønster | Komponent | Status | Hovedregler |
|---|---|---|---|
| Knap | `Button` (`primary`, `secondary`, `ghost`, `danger`; `sm`, `md`, `lg`) | Findes | Ét guld pr. visning. Håndrullet `<button className>` forbydes på sider, der er flyttet over. Ny prop `loading`, ny prop `disabledReason`. |
| Stille handling | `SectionAction` ("Se alle" + chevron) | Findes | Eneste link-handling i korthoveder. |
| Link | `Link`, `RiderLink`, `TeamLink`, `RaceLink` | Findes delvist | Hvert navn er et link med samme udseende (P12). `TeamLink` laves. |
| Sidehoved | `PageHeader` | Findes | Alle sider. Titel, én undertitel, handlingsklynge (PAGE_TEMPLATES). Frist og guld-knap bor her. |
| Kort | `Section` / `Card` | Findes | Én opskrift. Ingen kort i kort, ingen venstre-bjælke. |
| Faner | `Tabs` (URL-styret `?tab=`) | Findes | Sidens hovedopdeling. Fanen huskes i URL'en, så tilbage-knappen virker. |
| Visningsvalg | `Segmented` | Findes | 2-4 valg inden for samme data (fx "Overblik / Fuld tabel"). Aldrig piller. |
| Filtre og søgning | `FilterBar` + `TableTitleBar` | Findes | I tabellens ramme (P21). Chips på telefon, kolonneknap på computer. |
| Tabel | `DataTable` | Findes | Se §5. Rå `<table>` forbydes på sider, der er flyttet over. |
| Tal | `Num` (nyt) | Nyt | Wrapper om `formatCz` og venner: tabulære tal, enhed, højrestillet, ét format pr. slags tal (P13). |
| Rytternavn | `RiderNameCell` (nyt, samler eksisterende) | Nyt | Person-ikonet (rytterkortet) foran navnet, navnet som link, mestertrøje og talentmærke til højre for navnet på samme linje, også på mobil. Navnet afkortes med "...", mærkerne aldrig. Nation, alder, status og type har hver deres kolonne, også på mobil (ejer 3/12, #9065). Ikoner må ikke falde ud. Bryder kun ved ordgrænser. |
| Status | `StatusBadge` | Findes | Fire prioritetssignaler (P8), altid ikon eller tekst ud over farve. |
| Kategori og filterchip | `CategoryTag`, `Chip` | Findes | Neutrale. Aldrig runde "AI-piller" som knapper (#8280). |
| Tom | `EmptyState` | Findes | Én handlingssætning og én knap (P6). |
| Fejl | `ErrorState` | Findes | Hvad gik galt, prøv igen-knap, ingen stack. |
| Henter | `Skeleton` i kort, `PageLoader` for hele siden | Findes | Skeleton i kortets egen form. Ingen spinner i kort. |
| Dialog | `Modal` → `<dialog>` | Findes, ombygges | Native `showModal()`: top-lag, fokusfælde, Esc og tilbage-gestus gratis. `closedby` bevidst valgt. `overscroll-behavior: contain`. (MWG `dialog`) |
| Ark på telefon | `Sheet` (nyt, på `<dialog>`) | Nyt | Ét fælles bundark (P18, MOBILE_TASTE), samme indhold som hover-kortet på computer. |
| Menu | `Menu` / `Dropdown` | Findes | Rækkemenu og højreklik (P18). Popover API med anchor-positionering og fallback. |
| Tooltip | `Tooltip` (#9064) | Findes, ombygges | `popover` + anchor-positionering, åbnes også ved tryk og fokus. `title=` forbydes på interaktive elementer. (MWG `position-aware-tooltips`) |
| Hover-kort | `RiderHoverCard` | Findes | Én for ryttere, samme mønster for hold og løb. |
| Formular | `Field` + `Input`, `Select`, `Checkbox`, `Radio`, `Toggle`, `AmountInput`, `Textarea` | Findes | Label altid synlig, hjælp over feltet, fejl efter interaktion (`:user-invalid`), `autocomplete` sat. (MWG `validate-input-after-interaction`) |
| Besked | `Toast` | Findes | Kun kvitteringer og fejl, der ikke hører til et felt. `aria-live`. |
| Fremdrift | `ProgressMeter` | Findes | Måler, aldrig pynt. |
| Nøgletal | `HeroStats` | Findes | Kun i T3-heroen, aldrig en "stat strip" under et hoved (TASTE §3). |

### 4.3 API-regler for alle komponenter
1. **Variant frem for className.** Udseende vælges med props (`variant`, `size`, `tone`). `className` må kun sætte layout (margin, grid-placering), aldrig farve, radius eller skygge. En source-test pr. komponent låser det (som `card.source.test.js` gør i dag).
2. **Ét navn pr. begreb.** `tone` for farvebetydning (`neutral`, `positive`, `warning`, `danger`, `accent`), `size` for størrelse (`sm`, `md`, `lg`), `density` for tabeller (`comfortable`, `dense`).
3. **Tilgængelighed er indbygget.** Komponenten sætter rolle, label-kobling og tastatur; siden kan ikke glemme det.
4. **Tekst kommer udefra.** Ingen hårdkodet tekst i kittet; alt via i18n med EN først.
5. **Native før bibliotek.** `<dialog>`, `popover`, `:user-invalid`, container queries. Radix (#8737 punkt 17) bruges kun, hvor platformen ikke rækker (fx kombineret søg-og-vælg).

## 5. Tabelstandarden

`DataTable` er den eneste tabel. Reglerne er TASTE P5, P10, P12, P13, P21 og MOBILE_TASTE (#9005), samlet:

- **Struktur:** semantisk `<table>`, `<caption>` eller `aria-label`, kolonneoverskrifter i sentence case, rytterens navn som rækkeoverskrift.
- **Sortering:** alle kolonner fra dag ét (`tableSortIntent.test.js`), undtagen hvor rækkefølgen er indholdet (`data-sort-exempt`). Kun den aktive sortering viser en pil. Hover og fokus viser en svag pil (ejer 3/12, #9065). Mønsteret er modern-web-guidance `sortable-table`: en `<button type="button">` i hver `<th scope="col">`, `aria-sort` kun på den aktive `<th>`, `aria-description="Sortable"` på knappen, og pilen er `aria-hidden` og styres af `th[aria-sort]`.
- **Standardkolonner:** De kolonner, spillerne bruger mest, afgjort ud fra målte data (`table_control_used`). Uden data vælges en midlertidig standard, og målingen nævnes i PR’en.
- **Sticky:** overskriften klæber; navnekolonnen klæber vandret på computer.
- **Tal:** højrestillet, tabulære, enhed i overskriften, ikke i hver celle.
- **Tæthed:** `comfortable` (44 px) som standard, `dense` (36 px) til lange lister på computer. Telefon er altid mindst 44 px.
- **Kontroller i rammen:** titel, søgning, filtre og kolonneknap i `TableTitleBar` (P21).
- **Telefon (D-047):** navn + tre kolonner, "Full table" / "Fuld tabel" som neutral kontrol, chips til at bytte kolonner. Ingen vandret rulning i standardvisningen. Tidsakse-tabeller er undtaget (PAGE_TEMPLATES).
- **Lange lister:** `content-visibility: auto` med `contain-intrinsic-size` på rækkeblokke under folden. (MWG `defer-rendering-heavy-content`)
- **Tilstande:** henter (skeleton-rækker i tabellens egen form), tom (handlingssætning i tabellen), fejl (i tabellen; rammen står altid).
- **Fælles kolonnerækkefølge** for rytterlister (#8595).

## 6. Mobilregler

Mobil er det samme spil (P10, P20). Fra MOBILE_TASTE, samlet til komponentkrav:
- Trykflader mindst 44 × 44 px (P16); kittet sørger for det med `pointer: coarse`.
- 16 px sidepadding; ingen vandret rulning på siden (vagt #9059).
- `dvh` i stedet for `vh`; sikkerhedsmargener med `env(safe-area-inset-*)`.
- Overlays er ét bundark (`Sheet`), aldrig hover.
- Bundmenuen (#8737 punkt 10) og sidehovedets handlingsklynge bryder under titlen.
- App = mobilsiden (PWA, TWA). Ingen app-egne komponenter.

## 7. Tilgængelighed

Krav: **WCAG 2.2 AA** (#8737 beslutning 18).
- Kontrast 4,5:1 for tekst og 3:1 for store tal, kanter og ikoner i lys og mørk (#9023).
- Farve står aldrig alene (#7988).
- Fokus synlig og aldrig skjult af sticky hoved eller tooltip (2.4.11).
- Trykflade-minimum 24 px (2.5.8); vi kræver 44 px på telefon.
- Alt kan nås med tastatur: faner med piletaster, dialog med fokusfælde og fokusretur, menu med piletaster og Esc.
- Skærmlæser: status annonceres (`aria-live`), fejl kobles til felter, ikoner uden tekst har label.
- Reduceret bevægelse respekteres.
- **Vagt:** axe i Playwright på kataloget og top 10 sider; nye fund blokerer, gamle står i baseline og kan kun falde (#7993).

**Tjek af første wireframe (mærker og navnecelle, mørkt tema, 3/12):**

| Element | Forgrund / baggrund | Kontrast | Krav | OK |
|---|---|---|---|---|
| Neutralt mærke, tekst | `--text-2` på `--bg-card` | 6,82:1 | 4,5:1 | ja |
| "On auction", tekst | warning på 12 % warning-tone | 7,04:1 | 4,5:1 | ja |
| Neutralt mærke, kant | `--border` på `--bg-card` | 1,29:1 | 3:1 hvis kanten bærer betydning | ja, fordi teksten bærer betydningen; kanten er pynt |
| Værdi i sorteret kolonne | `--text-1` på `--bg-card` | 15,12:1 | 4,5:1 | ja |

Krav til bygget: flaget får landets navn som tekstalternativ (`Flag` gør det allerede); den sorterede kolonne får `aria-sort` på overskriften, fordi pilen alene ikke læses op; "On auction" er tekst, så farven står ikke alene. Lyst tema måles, før komponenten merges.

## 8. Kataloget: Storybook eller en side i appen?

Ejeren valgte **Storybook + tokens-fil** 25/11 (#8737 beslutning 5). Der findes også en katalogside i appen i dag: `/ui` (`KitchenSinkPage.jsx`, 455 linjer) med et Playwright-billede.

**Anbefaling: Storybook, som besluttet, og `/ui` udfases, når Storybook dækker det samme.**

| | Storybook 9 (Vite) | `/ui` i appen |
|---|---|---|
| Fordel | Hver komponent isoleret i alle tilstande og varianter; kontroller; a11y-tilføjelse (axe) pr. historie; dokumentation ved siden af; Playwright-billeder pr. historie giver præcise diffs; standard i branchen (Polaris, Primer, Atlassian) | Findes allerede; ingen ny afhængighed; bruger appens rigtige CSS og router |
| Ulempe | Ny afhængighed og byggetrin (kun devDependency, intet i spillerens pakke); opsætning tager en PR; skal holdes i takt med koden | Én lang side; svært at vise alle tilstande; billedtest på hele siden drukner små fejl (se kommentaren i `kitchen-sink.spec.js`); ingen dokumentation pr. komponent |
| Pris | 0 kr. (Chromatic fravælges; billeder tages med vores egen Playwright, ingen nye løbende udgifter) | 0 kr. |

**Alternativ**, hvis ejeren vil spare opsætningen: udbyg `/ui` med én underside pr. komponent (`/ui/button`) og samme Playwright-billeder. Det er billigere nu, men vi ender med at bygge en dårligere Storybook selv.

Storybook-bygget udgives på Vercel-preview (gratis), så ejeren kan åbne kataloget på telefonen.

## 9. "Ingen forværring"-garantien

Før en ny komponent erstatter en gammel på en side:
1. **Billeder før:** Playwright-billeder af hver berørt side i alle 3 projekter (desktop Chromium, mobil Chromium, mobil WebKit) gemmes som baseline.
2. **Billeder efter** i samme 3 projekter; forskellen vises side om side for ejeren med røde rammer om ændringerne.
3. **TASTE-tjeklisten** scores før og efter. Scoren må ikke falde på noget spørgsmål.
4. **Adfærd:** tastatur, fokus, tryk og alle tilstande testes i kataloget og på siden.
5. **Ydelse:** første indlæsning og siden må ikke blive tungere (bundle-gate) og ikke flytte sig (CLS).
6. Hvis noget bliver dårligere på ét punkt, er det et stop, ikke en afvejning. Ejeren afgør undtagelser.

## 10. Hvornår er en UI-ændring færdig (forslag til #9062)
1. Bygget af kittets komponenter; ingen nye håndrullede mønstre (ratchet).
2. TASTE-tjeklisten bestået, score i PR'en.
3. Før og efter side om side ved 1440 og 390 med røde rammer.
4. Billeder i alle 3 Playwright-projekter.
5. Tilstande dækket: henter, tom, fejl, lang tekst, engelsk og dansk, lys og mørk.
6. axe uden nye fund; tastatur og fokus tjekket; 44 px på telefon.
7. Intet overløb, ingen vandret rulning.
8. Patch note og hjælpetekst, hvis spillerne mærker det.
9. Ejeren har set billedet og sagt go.

## 11. Vagter (CI)

| Vagt | Findes | Næste |
|---|---|---|
| Rå hex, Tailwind-standardfarver, forkert radius, emoji | `lint-ui-slop.mjs` (ratchet) | behold |
| Pile og glyffer som ikoner, skygger, gradienter, `text-[Npx]` | `check-anti-slop.mjs` (ratchet) | behold |
| Håndrullede knapper, tabeller, modaler, faner, `title=` | nej | ny ratchet pr. fil ud fra opgørelsen |
| Vilkårlige afstande på flyttede sider | nej | ny, efter #9061 |
| Billeder af katalog og top 10 | delvist (`/ui`) | #8074 |
| axe | delvist | #7993 |
| Overløb | nej | #9059 |

## 12. Rækkefølgen for komponenterne

Først det, flest sider og flest spillere møder, og som har flest varianter i opgørelsen. Hver komponent: levende wireframe → ejerens go → byg i katalog → flyt siderne i bølger.

Ud fra opgørelsen (flest varianter × flest sider):

| # | Komponent | Hvorfor først | Status |
|---|---|---|---|
| 1 | **Badge** (én anatomi) + **RiderNameCell** | 6 modeller, ca. 37 lokale komponenter; står i hver rytterliste | 01 vist 3/12, ejerens rettelser i 01b (#9065) |
| 2 | **Button** (alle varianter + `loading`, `disabledReason`) | 690 håndrullede, 7 modeller | Næste wireframe |
| 3 | **Tilstande**: `Skeleton`, `EmptyState`, `ErrorState` | 4-6 opskrifter hver, på næsten alle sider | |
| 4 | **PageHeader** på alle sider | 13 sider uden, 9 opskrifter | |
| 5 | **DataTable** som eneste tabel + `Num` | 65 rå tabeller, 25 egne sorteringer | |
| 6 | **Tabs / Segmented** | 10 egne fanerækker, 56 skifte-knapper | |
| 7 | **Dialog / Sheet** på `<dialog>` | 21 egne modaler | |
| 8 | **Tooltip** (#9064) | 286 `title=` | |
| 9 | **Field** og formularer | 177 rå labels | |
| 10 | **Card / Section** oprydning | 240 egne kort | |

## 13. Spørgsmål til ejeren (ét ad gangen, i rækkefølge)

1. **Mærker og navnecellen** (billeder i `taste/01-*`): må typen stå som almindelig tekst og miste guld, og må "AUC" blive til mærket "On auction" / "Auction" med ikon? Anbefaling: ja.
2. **Kataloget:** Storybook som besluttet 25/11, og `/ui` udfases bagefter? Anbefaling: ja (§8).
3. **Afstandsskalaen** (§3.3) indføres med dagens værdier og justeres derefter på billeder? Anbefaling: ja.
4. **Knappen** (næste wireframe): må de 121 grå "sekundær-lignende" og 102 understregede tekstknapper samles i `secondary` og `ghost`?

## Kilder
- Modern Web Guidance: `dialog`, `position-aware-tooltips`, `responsive-table`, `validate-input-after-interaction`, `size-aware-styling`, `defer-rendering-heavy-content` (hentet 3/12).
- WCAG 2.2: 2.4.11 Focus Not Obscured, 2.5.8 Target Size (Minimum).
- DTCG Format 2025.10.
- #8737 (byggeplan og beslutninger 25/11), #9065 (programmet), #9005 (MOBILE_TASTE).
