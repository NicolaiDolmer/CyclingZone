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
- **Virtualiseret (over 400 rækker i `StandardDataTable`, 100 i `TanstackDataTable`):** den virtualiserede krop låser kolonnerne til deres målte bredde. Den måler uden summerne (`withoutSums`), så linjen aldrig låses med. Kolonnerne læses og låses én ad gangen; uden sumlinje er tabellen derfor den samme som før, uanset antal rækker.
- **Afviger fra tegningen:** tegningen viser telefonens linje på 40 px med tal og CZ$ på samme linje. Den er 52 px, fordi navnekolonnen og rækkerne skal være uændrede.
- **CZ$ kun i sumlinjen (ejer 17/12, #9447):** beløb i rækkerne er rene tal (`formatNumber`), summen har `CZ$` (`formatCz`). Gælder Værdi og Løn på Mit hold og Løn på Klub.
- **Farver:** `--table-sum` og `--table-sum-rule`. Topkanten er en hairline, aldrig en skygge. Tal i `--text-1` med vægt 650, aldrig guld (P3).
- **Tilgængelighed:** etiketten er `<th scope="row">`, rækken tæller med i `aria-rowcount`, og links, knapper og felter i rækkerne har `scroll-margin-bottom`, så fokus aldrig lander bag linjen.

## 7. Låst af ejeren 17/12 (#9329, #9466)

- Spilleren kan flytte, vise og skjule kolonner i **alle** tabeller, gemt på kontoen. Telefon og computer har hver sin rækkefølge og hvert sit valg. Navnet står altid først. Computer: træk og tastatur. Telefon: pile i kolonnearket. Én knap sætter alt tilbage.
- Standardrækkefølge: Navn, Rating (kun tallet, også på telefon), Bedste rolle nu (én rolle, hele ordet), Potentiale, Naturlig rolle (på én linje), Alder, Værdi, Løn, Kontrakt, Form, Træthed, Status, Evner. Begge roller er synlige fra start på computer. En side må udelade kolonner, aldrig bytte om. Ønskestjernen og Sammenlign er smalle kolonner lige efter navnet, Hold står efter Alder; andre kolonner uden for listen (Omdømme) står efter Status. Ved 1440 px kan de ses uden rul på dansk, engelsk og hollandsk; på spansk og fransk skubber de lange rollenavne Hold ud.
- Ranglister på computer: placeringen har sin egen smalle kolonne «Plads» allerførst; verdensranglisten også «Ændring» lige efter (ejer 23/12). Derefter flag, så navn. Telefonen har dagens tabel. Den grå bjælke under holdnavnet i Stilling fjernes.
- Auktioner på computer (ejer 21/12, #9442) viser som standard Nation, Rytter, ønskestjerne, Rating, Potentiale, Alder, Værdi, Løn, Højeste bud, Status, Tid tilbage, Mærker, Sælger, alle evner og Byd (ejer 26/12; før kun CLM, TMP og PCH). Evnerne må rulle til siden. Status kan sorteres og viser bl.a. «Du fører» / «Overbudt». Ved denne bredde har almindelige rækker med mus samme højde som med kontakten slukket (43 px med Live bud til højre). Budfelt, Byd, + Autobud og menu står på én linje.
- Auktioner og Ønskeliste på computer (ejer 23/12) afløser to valg fra 21/12: rytternavnet skæres aldrig af (hele navnet, på to linjer når pladsen ikke rækker), og «Bedste rolle nu» er sin egen kolonne med hele ordet efter Rating. Byderens og sælgerens navn fylder også højst to linjer. Kolonnerne bruger pladsen, før noget brydes. Live bud er lukket fra start på skærme under 1800 px, og knappen «Live bud» åbner det (huskes på enheden); på bredere skærme står det som før. Med feltet lukket står navnet på én linje, og Sælger og evnerne ses ved at rulle; Byd står fast.
- Auktioner på computer (ejer 23/12): højeste bud, status og tid tilbage kan altid ses ved budfeltet, ved alle bredder, også når der rulles, og når Live bud er åbent. Kolonnerne har `keep`: de står på deres plads i rækkefølgen, men glider aldrig ud bag navnet eller Byd. Live bud er 280 px bredt som før; under 1024 px står det under tabellen.
- Auktioner på computer (ejer 23/12): rækkefølgen er ønskestjerne, Alder, Rating, Bedste rolle nu, Potentiale, Mærker, Værdi, Løn, så de første også kan ses i et smalt vindue. Siden vælger pladsen med `place`; `slot` og den fælles rækkefølge er uændret. I den lille tekst står FLASH og U25 under hinanden.
- En fast kolonne (`keep`), der dækker andre, kan sorteres, men ikke trækkes; den flyttes i kolonnevalget. `widest` på en lang tabel holder rækkerne med de længste navne tegnet, så kolonnerne ikke bliver bredere under rul.
- Tekststørrelsen (ejer 23/12): en tabel med `fitText` (Auktioner, Transfers) har dagens størrelse, når kolonnerne kan være der. Er der for lidt plads, bliver knapper og mærker først smallere (`data-table-snug`); den lille tekst kommer kun, når tabellen ellers stadig skulle rulle. Kolonner i `scrollGroup` (evnerne på Auktioner) tæller ikke med: de ruller, uden at resten bliver mindre.
- Transfers på computer (ejer 26/12): alle dagens kolonner vises fra start, også Sælger og Til salg, og Bedste rolle nu. «Scout igen» er et forstørrelsesglas.
- Navne skæres aldrig af, heller ikke holdnavne på Verden. Er der ikke plads til valgene i titellinjen, går de ned på næste linje.
- Nation er kun flaget på computer, også på Holdprofil (ejer 23/12); landets navn er flagets titel og billedtekst. Kolonneknappen viser ikon og antal, ikke ordet.
- Luft og hele ord (ejer 23/12): mindst 8 px mellem indholdet i to nabokolonner og 3 px mellem evnernes navne; intet skæres af i en celle, der kan ses; overskrifter fylder højst to linjer og deler aldrig et ord. Skal tabellen rulle, vises kun hele kolonner fra start: den kolonne, kanten ville skære over, skubbes helt ud, og pladsen bliver luft. Alt, der kunne ses uden at rulle i den gamle tabel ved 1440 px, kan ses i den nye. Målt af `tests/e2e/9329-table-legibility.spec.ts` for alle brede tabeller.
- Ønskelisten har Naturlig rolle på to linjer på computer (ejer 23/12), så Værdi kan ses ved 1440 px. En besked i Byd-kolonnen på Auktioner fylder højst 12rem.
- Rytterdatabasen på telefon er præcis dagens tabel, også med kontakten tændt (ejer 20/12 og 23/12).
- Sorteringspilen står ved siden af overskriftens tekst. Kun i de smalle evnekolonner (TASTE P22) og i telefonens tre kolonner står den under.
- Auktioner på telefon (ejer 21/12, #9442) bruger ved højst 640 px den hidtidige tabel i begge kontaktstillinger, med mærket over beløbet, samme filterlinje, 2/5-vælger og uændrede valg på enheden.
- Telefon: kantet skifter mellem visninger (Overblik | Evner) til venstre i tabellens top og knappen Kolonner med navn til højre. Ingen runde knapper.
- Telefon, navn: flag og hele navnet på én linje, efternavnet fremhævet (600), intet andet i feltet. Det brydes kun, når der ikke er plads, og forkortes aldrig, heller ikke i Fuld tabel. Trøje- og talentmærker står i Status, ikke i navnefeltet. Tabellen går helt ud til skærmens kanter (ingen ramme i siderne, ingen radius), rækker 44 px.
- Formen følger pladsen, ikke enheden: fra 460 px ramme vises computerens form, også på en tablet. En telefonskærm (højst 640 px) har altid telefonens.
- Et valg skrives aldrig, før kontoens eget er læst; ændringen flettes ind. Kan det ikke gemmes, siger tabellen det, prøver igen og melder ikke «skjult» til skærmlæseren.
- Hver tabel har sin **egen** kontakt, `table_<id>_9329`. Beta får den én dag før alle.
- Kontakten huskes pr. konto og pr. tabel på enheden (24/12). Havde kontoen den nye tabel sidst, vises den straks. Siger svaret slukket, slettes mindet, og næste indlæsning viser den gamle; tabellen skifter aldrig, mens rækkerne står på skærmen.
  - Det ændrer reglen fra #9516 om, at kun et friskt svar må tænde tabellen. Grunden: svaret tog ofte over 800 ms, så spillere med kontakten tændt fik den gamle tabel ved nogle indlæsninger og den nye ved andre.
  - Uændret fra #9516: enhedens eget minde henter kun koden i forvejen, så en anden konto på samme computer arver aldrig tabellen. Uden login eller lager afgør svaret det som før.
  - Kan kontakterne ikke læses, beholder kontoen sin nye tabel og sit minde: ukendt er ikke det samme som slukket.
  - Prisen: slukkes en kontakt, kan en konto se den nye tabel, indtil et svar er nået frem én gang; normalt én indlæsning mere.
  - Gælder kun disse kontakter. Kode: `useTableEngine` i `EngineDataTable.tsx`, prøver i `tests/ui/tableChoicePerAccount9329.vitest.tsx`.

## 8. Den færdige komponent: `StandardDataTable`

Erstatter §3 og §5 punkt 1. Filerne ligger i `frontend/src/components/ui/dataTable/`:

| Fil | Ansvar |
|---|---|
| `StandardDataTable.tsx` | Tabellen: TanStacks `columnOrder`, `columnVisibility`, `columnPinning`; tre former efter rammens bredde |
| `standardColumns.ts` | Standardrækkefølgen og telefonens kolonner (rene regler) |
| `standardStyles.ts` | Rækkehøjde (33 px; 44 px i telefonens form; 45 px ved touch ellers), fast placering, flag og navn |
| `ColumnPanel.tsx`, `useReorderDrag.ts`, `reorderModel.ts` | Kolonnevælgeren og træk |
| `useColumnWidths.ts`, `StandardVirtualRows.tsx` | Stabil bredde; kun synlige rækker tegnes over 400, så markedets opslag alle kan findes med browserens søgning |
| `lib/tableColumnChoice.ts`, `lib/userUiPrefs.ts` | Valget på kontoen: `table_hidden_columns_<id>` og `table_column_order_<id>`, på telefon `table_phone_hidden_columns_<id>` og `table_phone_column_order_<id>` |
| `lib/tableRegistry.ts` + `backend/lib/tableRegistry.js` | Listen over tabeller, kontakter og nøgler |

**Sådan skifter en side:**

1. `const tableEngine = useTableEngine("<id>")` (Trup og Rytterdatabasen: `{ shared: true }`), og `<EngineDataTable engine={tableEngine} standardProps={{ tableId, phoneDefaults, legacyColumns, columnGroups }} ...>`. Slukket kontakt tegner præcis det, siden tegner i dag.
2. Hver kolonne får `sheetLabel` (navnet som tekst) og `slot` (`rating`, `age` ...), hvis den er i standardrækkefølgen. Rækkefølgen i sidens liste er uden betydning for slots.
3. Én værdi pr. celle. `render(row, i, ctx)` får `ctx.form` (`table`, `phone`, `full`), så telefonen kan bryde teksten.
4. Slet sidens egen rækkehøjde, breddeberegning, kolonnevælger og tastaturkode. Det gamle valg på enheden læses med `legacyVisibleList` eller `legacyShownMap`.
   Et gammelt telefonvalg fra `cz:table-cols:v2:*` kan leveres som `legacyPhoneOrder`. Læs det med den gamle tabels telefonkolonner og oversæt til de nye nøgler i den viste rækkefølge. Kontoens telefonrækkefølge har forrang, også når den er nulstillet. Aktivering skriver intet valg. På telefon bruger Auktioner fortsat enhedens valg direkte, jf. §7.
5. Sidens prøver: standardrækkefølgen, 33 px, og at en slukket kontakt er uændret.

`TanstackDataTable`, `accountColumnChoice.ts` og `columnSheet.ts` arkiveres, når den sidste tabel er skiftet.

**Kolonnevælgeren (ejer 17/12):** «Vises» øverst i tabellens rækkefølge (navnet «Altid først», kryds skjuler, træk på computer, pile på telefon), «Skjult» nederst (plus viser). Øverst kan hver gruppe, fx alle evner, skjules eller vises med ét tryk (23/12). Antal ved hver overskrift, «Færdig» øverst, «Sæt tilbage til standard» i arkets faste bund.

**Sådan bruges valgene fra 17/12 på en side:**

| Valg | Sådan |
|---|---|
| «Plads» / «Ændring» | `slot: "rank"` / `slot: "rank_change"`. Begge står fast forrest, før flag og navn. Plads låses med `locked: true`; Ændring kan skjules |
| Status for sig på computer, mærket under beløbet på telefon | Kolonnen får `slot: "status"`, `sortKey` og `phoneColumn: false`; beløbet tegner mærket, når `ctx.form === "phone"` |
| Skifter mellem visninger | `views={{ label, value, onChange, options: [{ value, label, hidden, shown }] }}`. `hidden` er de kolonner, visningen udelader; `shown` vises altid i den, også når spilleren har skjult dem i en anden visning. Kun telefon, medmindre siden selv har et skift på computer (`computer: true`) |
| Ønskestjerne / Sammenlign / Hold | `slot: "watch"` / `slot: "compare"` / `slot: "team"` |
| Navne på højst to linjer | `shrink: true` i `standardProps` og `<TwoLines text={navn} />` (eller `<RiderNameCell twoLines />`) i cellen. Én linje, når der er plads |
| Rammen er lige akkurat fyldt | `tightHeads: true`: kun den kolonne, der sorteres efter, får plads til pilen ved siden af ordet. De andres svage pil står under ordet (Transfers med auto-pris) |
| Tabellen fylder hele pladsen | `fill: true` (Stilling og Verden, ejer 23/12). Ellers er den så bred som sit indhold |
| Dagens tabel på telefon | `isMobile && engine.standard ? { ...engine.before, standard: false } : engine` |
| Kort overskrift (evner) | `header` har hele ordet til skærmlæser og hover, `phoneHeader` viser det på telefon |
| Navnet på telefon | `<RiderNameCell nameOnly={ctx.form !== "table"} />` |
| Rækker delt i grupper (træningsgrupper, #9253) | `sections={[{ key, label, rows, header, actions, empty }]}`: hver gruppe får sin egen linje i samme tabel. Rækkerne sorteres inden for gruppen. Uden «Fuld tabel» |
| Rækkens knap på telefonen | `phoneAlways: true` og `alignEnd: true`: kolonnen viger aldrig, når pladsen er lille |
| Tabel med knapper i en smal ramme | `frameMin={680}`: telefonens form, før en knap ryger ud til højre |
| Celle, der selv viger på en smal telefon | `render(row, i, { form, fit })`: `fit` 0 = god plads, 1 = mindre luft, 2-3 = en kolonne færre. Oplysningen i en kolonne, der viger, skal stå et andet sted i rækken |
| Flag uden egen overskrift | Udelad `header` på flagkolonnen: navnets overskrift dækker begge |
| Kant til kant | Sker af sig selv. Har siden en anden luft end 16 px om tabellen, sætter den `--page-gutter` |

Eksemplerne ses i Storybook under `TASTE/Standard table`.

**Skriften:** ingen kolonnebredde er låst til en bestemt skrift. Bredden måles, når skriften er klar, og loftet på overskrifter er i `ch`.

**Ændres en låst beslutning om en kolonne:** rækkefølgen står ét sted, `STANDARD_COLUMN_ORDER` i `standardColumns.ts`.

**Kendt grænse:** Safari og Firefox har ikke single-axis scroll. Computeren får derfor den målte boks, og i telefonens «Fuld tabel» står overskriften ikke fast dér. I «Fuld tabel» fylder navnet højst to linjer, fordi de to lag skal have samme rækkehøjde; et længere navn gør navnekolonnen bredere.
