# Tabelstandarden (TASTE P25): spec, teknik og udrulning

> **Status: LÅST 9/12, ejeren valgte B (#9329).** Reglerne står i [TASTE P25](TASTE.md). Dette dokument er den tekniske opskrift, inventeringen og udrulningsrækkefølgen. Variant A findes kun som automatisk fallback i browsere uden single-axis scroll containers.
>
> **Specifikationen er det levende wireframe** med ægte auktioner 8/12: `%OneDrive%\CyclingZone-context\private-handoffs\table-standard-2026-12-08\wireframe.html` (`?v=d-before|d-a|d-b|d-cols|m-before|m-after|m-full`). Billederne ligger samme sted i `shots/` (ægte holdnavne, derfor ikke på GitHub).

## 1. Hvad spilleren mærker

| Regel | Computer (rammen er mindst 641 px) | Telefon (rammen er under 641 px) |
|---|---|---|
| Overskrift | Står fast ved rul ned | Står fast øverst på skærmen, også i «Fuld tabel» |
| Navn | Nation og navn står fast ved rul til siden; rækkehandlingen står fast til højre | D-047: navn og tre tal uden vandret rul; «Fuld tabel» har navneblokken for sig |
| Scrollbar | Altid synlig nederst på skærmen (siden ruller, skinnen står fast; fallback: målt boks) | «Fuld tabel»: fast over bundmenuen |
| Rækker | 33 px; kontroller 26 px; én værdi pr. celle | Som i dag; trykflader 44 px |
| Kolonner | «Kolonner N/M» åbner arket med alle kolonner i grupper | Samme ark, samme valg |
| Bredde | Efter indhold, loft 1600 px (P23) | Rammen |

## 2. Teknik (byg én gang i den fælles `DataTable`)

**Siden ruller, skinnen står fast (låst 9/12), Chrome/Edge 156+. Fallback i `@supports not`:**

```css
.cz-table-scroller { overflow: auto clip; }          /* én-akset: ruller kun vandret */
.cz-table-scroller thead th { position: sticky; top: var(--table-head-top, 0); }  /* følger SIDEN */
.cz-table-scroller .is-name { position: sticky; inset-inline-start: 0; }          /* følger rammen */
.cz-table-rail { position: sticky; inset-block-end: 0; overflow-x: scroll; }      /* scrollbar-skinne */
@supports not named-feature(single-axis-scroll-container) {
  .cz-table-scroller { overflow: auto; max-block-size: calc(100dvh - var(--table-frame-top)); }
  .cz-table-rail { display: none; }                   /* fallback: målt boks */
}
```

- **Skinnen** er en tom `div` med samme `scrollWidth` som tabellen. Den synkroniseres begge veje med `scrollLeft` (passive lyttere) og skjules, når tabellen ikke er bredere end rammen. Tabellens egen scrollbar skjules kun, når skinnen vises.
- **`--table-frame-top`** måles med `getBoundingClientRect` + `ResizeObserver` på rammen. Det erstatter den faste `--table-sticky-offset: 240px`, som er rodårsagen til den manglende scrollbar på Auktioner og Transfers (se §4).
- **Detektion:** `@supports named-feature(single-axis-scroll-container)` og `CSS.supports("named-feature(single-axis-scroll-container)")`. `@supports (overflow: scroll clip)` er ikke nok; den tjekker kun parsing (Chrome-bloggen, 4/9 2026).
- **Container queries:** rammen er `container-type: inline-size`. Telefonformen (D-047) vælges af rammens bredde, så tabellen også ser rigtig ud i et kort eller en dialog (P23). JS-delen (hvilke kolonner der renderes) læser samme grænse via `ResizeObserver`.
- **Hairlines:** cellekanter på 1 px `--border`. CSS gap decorations (Chrome 149+) virker kun på grid, flex og multicol, ikke på `<table>`. Vi beholder `<table>` af hensyn til skærmlæsere og sortering. Gap decorations bruges kun i grid-matricer (fx palmarès-matricen i #6514) med kant som fallback.
- **Scrollbarens farve:** `scrollbar-color: var(--border-strong) var(--bg-subtle)` (mindst 3:1 for tommelen).
- **Tilgængelighed:** rulleområdet er `role="region"` med `aria-labelledby` og `tabindex="0"`. Sortering følger `sortable-table`: knap i `<th>`, `aria-sort` kun på den aktive.
- **Kolonnearket:** én liste pr. tabel, grupperet. Låste kolonner (navn, sidens rækkehandling) kan ikke slås fra. Valget gemmes på kontoen (som Rytterdatabasens `table_hidden_columns_*`). De gamle lokale nøgler læses én gang og flyttes.
- **Fuld tabel på telefon:** datablokken får `overflow: auto clip`, så overskriften følger siden. Skinnen står over bundmenuen (`inset-block-end: var(--bottom-nav-h)`).

**Prøvet i wireframet (Chrome 158):** single-axis virker, overskriften følger siden, navnet står fast, og skinnen viser scrollbaren nederst. **Ikke prøvet:** Safari/iPhone og Firefox (fallback: målt boks), fysisk Android og skærmlæser.

## 3. Hvad der skal til i komponenten før udrulning

`TanstackDataTable` (bag `tanstack_table_9074`) mangler i dag `stickyEnd`, `desktopOnly`/`mobileOnly`, `renderHeader` og `mobileHeader`. Auktioner og Transfers kan derfor ikke flytte over endnu. Første PR efter ejer-ja: de fire felter, rammen (single-axis + skinne + målt top), kolonnearket og testene. Alt bag samme flag.

## 4. Inventering 8/12

| Slags | Antal |
|---|---|
| Fælles `DataTable` / `EngineDataTable` | 35 kald |
| Egen TanStack (`TanstackDataTable` via `EngineDataTable`) | 1 (Rytterdatabase og Trup bag flag) |
| Håndrullede `<table>` | ca. 67 |
| `<Table>`-primitiven (`components/ui/Table.jsx`) | 17 |
| Div-grids der er tabeller | ca. 13 |

- Kun `SCROLLER` (`dataTableStyles.js:41`) og `SeasonCycleSection.jsx:203` har højdeloft. Alle andre brede tabeller har scrollbaren i bunden af tabellen, ofte under skærmkanten.
- **Rodårsagen til den manglende scrollbar på Auktioner** (fra koden, ikke målt i browser): boksen er `100dvh - 240px`, men chromen over den (sidehoved med tre linjer, faner, filterlinjen inde i rammen) er højere. I wireframet ligger scrollbaren 41 px under kanten på 1440 × 900. Rytterdatabasen har kortere chrome og viser den.
- Sticky navnekolonne uden for `DataTable`: kun `SeasonMatrixView.tsx`, `SeasonMatrix.jsx`, `RacePointModelSection.jsx` og `<Table sticky>`.
- Egne kolonnevælgere i dag: `cz-auctions-visible-stats-v3`, `cz-market-visible-stats`, `cz-riders-visible-stats` / `table_hidden_columns_rider_database`, `cz.riderRankings.columns`, `cz-training-development-xp-columns`, `cz:table-cols:v2:*` (mobil).
- Høje rækker: Auktioner (budblok), Transfers (handlingskolonne), Taktik, Træning R5, Træningens udfoldelige rækker.

## 5. Udrulning (én tabel pr. PR, før/efter og ejerens «merge» ved hver)

1. Komponenten (§3) med tests, bag `tanstack_table_9074`.
2. Auktioner, Transfers (feedbacken 6/12).
3. Rytterdatabase, Trup (allerede på TanStack).
4. Ranglister (#9305), Stilling, Ønskeliste, holdprofil.
5. Løbssiden: Taktik (#6177), udtagelse, resultater. Arkiv og palmarès (#6514) bruger standarden fra start.
6. Træning (#9253): tidsakse-undtagelsen (P10) gælder stadig; sticky overskrift, navn og scrollbar gælder også her.
7. `<Table>`-primitiven og de håndrullede tabeller (spiller-sider før admin).

Tabeller med fast faglig rækkefølge beholder `data-sort-exempt`. Hver PR måler rækker over folden og scrollbarens position før og efter.

## 6. Låst af ejeren 17/12 (#9329, #9466)

- Spilleren kan flytte, vise og skjule kolonner i **alle** tabeller, gemt på kontoen. Navnet står altid først. Computer: træk og tastatur. Telefon: pile i kolonnearket. Én knap sætter alt tilbage.
- Standardrækkefølge: Navn, Rating, Potentiale, Type, Alder, Værdi, Løn, Kontrakt, Form, Træthed, Status, Evner. En side må udelade kolonner, aldrig bytte om. Kolonner uden for listen (Hold, Omdømme, Sammenlign) står efter Status.
- Hver tabel har sin **egen** kontakt, `table_<id>_9329`. Beta får den én dag før alle.

## 7. Den færdige komponent: `StandardDataTable`

Erstatter §3 og §5 punkt 1. Filerne ligger i `frontend/src/components/ui/dataTable/`:

| Fil | Ansvar |
|---|---|
| `StandardDataTable.tsx` | Tabellen: TanStacks `columnOrder`, `columnVisibility`, `columnPinning`; tre former efter rammens bredde |
| `standardColumns.ts` | Standardrækkefølgen og telefonens kolonner (rene regler) |
| `standardStyles.ts` | Rækkehøjde (33 px, 45 px ved touch), fast flag og navn |
| `ColumnPanel.tsx`, `useReorderDrag.ts`, `reorderModel.ts` | Kolonnevælgeren og træk |
| `useColumnWidths.ts`, `StandardVirtualRows.tsx` | Stabil bredde; kun synlige rækker tegnes over 100 |
| `lib/tableColumnChoice.ts` | Valget på kontoen (`table_hidden_columns_<id>`, `table_column_order_<id>`) |
| `lib/tableRegistry.ts` + `backend/lib/tableRegistry.js` | Listen over tabeller, kontakter og nøgler |

**Sådan skifter en side:**

1. `const tableEngine = useTableEngine("<id>")` (Trup og Rytterdatabasen: `{ shared: true }`), og `<EngineDataTable engine={tableEngine} standardProps={{ tableId, phoneDefaults, legacyColumns, columnGroups }} ...>`. Slukket kontakt tegner præcis det, siden tegner i dag.
2. Hver kolonne får `sheetLabel` (navnet som tekst) og `slot` (`rating`, `age` ...), hvis den er i standardrækkefølgen. Rækkefølgen i sidens liste er uden betydning for slots.
3. Én værdi pr. celle. `render(row, i, ctx)` får `ctx.form` (`table`, `phone`, `full`), så telefonen kan bryde teksten.
4. Slet sidens egen rækkehøjde, breddeberegning, kolonnevælger og tastaturkode. Det gamle valg på enheden læses med `legacyVisibleList` eller `legacyShownMap`.
5. Sidens prøver: standardrækkefølgen, 33 px, og at en slukket kontakt er uændret.

`TanstackDataTable`, `accountColumnChoice.ts` og `columnSheet.ts` arkiveres, når den sidste tabel er skiftet.

**Kendt grænse:** Safari og Firefox har ikke single-axis scroll. Computeren får derfor den målte boks, og i telefonens «Fuld tabel» står overskriften ikke fast dér.
