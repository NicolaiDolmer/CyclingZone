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

## 6. Sumlinjen (ejer 17/12, #9447 valg 3: Forslag 1)

En valgfri sidste række, der lægger sammen under hver kolonne. Den erstatter rækken med store tal over tabellen. **Slukket som standard; gælder Mit hold først.** En ny side får den først efter ejerens ja.

```jsx
<EngineDataTable summaryLabel={t("…", { count: rows.length })} columns={[
  { key: "value", …, summary: (rows) => formatCz(sum(rows)) },
]} />
```

| Regel | Computer | Telefon |
|---|---|---|
| Hvad | Etiketten står over kolonnerne til og med navnet og flugter med den første kolonne, hvert tal under sin egen kolonne | Samme række; kun de kolonner, spilleren har valgt. Etiketten må brede sig over kolonner uden tal |
| Hvilke rækker | Altid de viste. Tabellen kalder selv `summary(rows)`, så tallene følger filteret | Som computer |
| Hvor | Fast nederst på skærmen, over skinnen. I fallback-boksen: fast i boksens bund | Fast lige over bundmenuen (`--cz-mobile-nav-offset`), runde hjørner kun øverst |
| «Fuld tabel» | | Sidste række i begge lag, ikke fast (overskriften er heller ikke låst der) |
| Bredde, når tabellen ikke kan rulle vandret | Linjen gør aldrig tabellen bredere. Kolonnerne deler pladsen, så summen står på én linje, når der er plads; ellers falder CZ$ ned under tallet. Prisen: navnekolonnen kan blive smallere end uden linjen (målt op til 37 px med mange kolonner; op til 155 px på en bred skærm med få kolonner, hvor den ellers får al luften), og i et smalt bånd af bredder kan kolonner med tekst, der må brydes, give højere rækker | Linjen ændrer hverken tabellens bredde, navnekolonnen eller rækkernes højde. CZ$ falder ned under tallet. Er summen bredere end sin kolonne, stikker den ud til venstre for den (målt op til 24 px ved summer under 10 mio., 35 px ved 108.000.000 CZ$) |
| Bredde, når tabellen kan rulle vandret | En sum står aldrig uden for sin egen kolonne: hele tallet tæller med i kolonnens bredde. CZ$ må falde ned under tallet, så linjen ikke skubber de sidste kolonner ud (ejer 17/12). Uden tallets plads kunne 10.800.000 CZ$ læses som 0,000 CZ$ bag den fastlåste etiket | Standardtabellen ruller ikke. I «Fuld tabel» tæller summen også fuldt med |
| Nødform | Ville to tekster stå under 8 px fra hinanden, får hver sum sin egen linje i 11 px, stadig under sin egen kolonne. Den eneste målte nødform | Som computer. Almindelig på telefon, når både værdi og løn er valgt |
| Højde | 40 px på én linje, 52 px når CZ$ eller etiketten brydes | 52 px. 68 px med en lang etiket og tre summer på 320 px; højst 84 px (fire linjer) |
| Etiket | Brydes hellere, end den skæres. Rullet vandret bliver den stående inden for navnets bredde | Brydes hellere, end den skæres |
| Beløb | Rene tal i rækkerne, CZ$ kun i sumlinjen (ejer 17/12) | Som computer |
| Ingen rækker | Ingen sumlinje | Ingen sumlinje |

- **Teknik:** linjen er tabellens `<tfoot>` (`dataTable/SummaryRow.tsx`), så den har rækkernes kolonnebredder. Pladsen er almindelig CSS (`summaryTextClass`): feltet er `minmax(0, max-content)`, altså et ønske om bredde uden et krav. Kun to spørgsmål måles: kan tabellen rulle vandret (`data-fit="wide"`), og støder to tekster sammen (`data-fit="rows"`)? Der måles, når kolonnesættet skifter, og når rammen, en overskrift eller en tekst på linjen får en ny størrelse, ikke ved hver gentegning. Linjen virker i både `TanstackDataTable` og den gamle `DataTable`, altså med `tanstack_table_9074` både tændt og slukket.
- **Over 100 rækker:** den virtualiserede krop låser kolonnerne til deres målte bredde. Den måler uden summerne (`withoutSums`), så linjen aldrig låses med. Kolonnerne læses og låses én ad gangen; uden sumlinje er tabellen derfor den samme som før, uanset antal rækker.
- **Afviger fra tegningen:** tegningen viser telefonens linje på 40 px med tal og CZ$ på samme linje. Den er 52 px, fordi navnekolonnen og rækkerne skal være uændrede.
- **CZ$ kun i sumlinjen (ejer 17/12, #9447):** beløb i rækkerne er rene tal (`formatNumber`), summen har `CZ$` (`formatCz`). Gælder Værdi og Løn på Mit hold og Løn på Klub.
- **Farver:** `--table-sum` og `--table-sum-rule`. Topkanten er en hairline, aldrig en skygge. Tal i `--text-1` med vægt 650, aldrig guld (P3).
- **Tilgængelighed:** etiketten er `<th scope="row">`, rækken tæller med i `aria-rowcount`, og links, knapper og felter i rækkerne har `scroll-margin-bottom`, så fokus aldrig lander bag linjen.
