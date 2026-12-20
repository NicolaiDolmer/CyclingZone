import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SortIndicator, SORT_BUTTON, ariaSortFor } from "./SortableTh.jsx";
import { WRAP, SCROLLER, MOBILE_SCROLLER, TABLE, COUNT, SUMMARY_FOCUS_ROOM, thClass, tdClass, mergeRowProps, zonePillClass } from "./dataTableStyles.js";
import { TableRowContext } from "./tableRowContext.js";
import { SENTENCE_CASE } from "./sentenceCase.ts";
import { Segmented } from "./Segmented.jsx";
import TableTitleBar from "./TableTitleBar.tsx";
import { ChevronRightIcon, TableIcon } from "./icons/index.jsx";
import { SummaryRow } from "./dataTable/SummaryRow.tsx";
import { summaryShown } from "./dataTable/summaryRowModel.ts";
import { useIsMobileViewport } from "../../hooks/useMediaQuery.ts";
import {
  MOBILE_COLUMN_COUNT,
  applyMobileChipOrder,
  defaultMobileColumnKeys,
  mobileColumnLabel,
  mobileLeadColumns,
  mobileColumnsSignature,
  mobileSwappableColumns,
  orderMobileChips,
  orderMobileColumns,
  readMobileColumnKeys,
  swapMobileColumn,
  writeMobileColumnKeys,
} from "./mobileTableColumns.ts";

// #2849 bølge 0 — DEN kanoniske wide-data-tabel (T2, docs/design/PAGE_TEMPLATES.md).
//
// Kolonne-def: {
//   key,          // felt-nøgle; default-celleindhold er row[key]
//   header,       // header-label
//   numeric,      // true → højrestillet font-data tabular
//   compact,      // true → halv vandret gutter (px-2); til smalle ét-tals-kolonner
//   tight,        // true → mindste gutter (px-1) til smalle tal-kolonner;
//                 // "matrix" → px-0.5 til evne-matrixen (AbilityValue, ejer 4/12)
//   sticky,       // true → entity-/navnekolonnen (desktop: pinned; mobil: navneblok)
//   render,       // (row, i) => node — celleindhold
//   subline,      // kun sticky: (row, i) => node — text-3xs uppercase underlinje
//   sublineIndent,// kun sticky: true → pl-[17px] så underlinjen flugter forbi JerseyDot
//   fold,         // true → skjules ≤640px og foldes ind i sticky-cellens underlinje
//   foldValue,    // (row) => string — tekstværdi til mobil-fold (default row[key])
//   mobileLabel,  // chip-label på mobil når `header` ikke er ren tekst
//   mobileHeader, // kolonne-header ≤640px (fx sidens eksisterende korte label);
//                 // default `header`. #5471: på 390px er tallenes headere det der
//                 // afgør hvor meget plads navnet får — ét langt ord (PRÆMIEPENGE)
//                 // kostede navnekolonnen ~40px.
//   sortKey,      // gør headeren sorterbar når onSort er sat
//   mobileLead,   // #9065: smal kolonne FORAN navnet på mobil (nationens flag)
//   mobilePinned, // #9065: altid synlig efter navnet på mobil (alder, status); ingen chip
//   mobileOrder,  // #9065: orden på mobil (lavest først) uden at ændre desktop
//   mobileOnly,   // #9011: kolonnen findes kun ≤640px (fx Rating + Potentiale i én kolonne)
//   desktopOnly,  // #9011: kolonnen findes kun >640px
//   stickyEnd,    // #9011: desktop: kolonnen står fast i højre kant (handling/byd-blok)
//   renderHeader, // #9011: ({ sort, sortDir, onSort, mobile }) => node — egen header
//                 // (fx byd-blokkens to sorterbare overskrifter Højeste bud · Tid)
//   summary,      // #9447: (rows) => node — kolonnens tal i sumlinjen (kun når tabellen
//                 // har `summaryLabel`); regnes på de viste rækker
// }
//
// rowZone(row, i) => "success" | "danger" | null styrer zone-row-tints; 2px
// separatorer beregnes automatisk på zone-grænserne (ikke mod tabellens kant).
//
// rowProps(row, i) => { ref?, onClick?, className?, ...andre <tr>-props } — valgfrit
// per-række-hook (#2849 bølge 1). className KONKATENERES EFTER den zone-afledte
// klasse (så caller-klasser, fx en selektions-ring, kan style oven på zone-tint/
// hover); øvrige props (ref, onClick, data-*, …) spredes uændret på <tr>.
// `dense` (#2906): halveret lodret cellepolstring for tabeller hvor antallet af
// rækker pr. skærm er pointen (truppen: 30 ryttere). Default = T2's 13px-rytme.
//
// ── Mobil ≤640px: D-047 (ejer 10/9 kl. 15:20, #5102) ────────────────────────
// Standardtilstanden er navnekolonnen + PRÆCIS tre datakolonner UDEN vandret
// scroll. En chip-række over tabellen bytter kolonner (valget huskes pr.
// KOLONNESÆT, ikke pr. oversat label), og "Fuld tabel" åbner alle kolonner som
// TO-LAGS: navneblokken er sin egen kolonne ved siden af en scrollbar datablok —
// ikke CSS sticky, så #5060's fejlklasse ikke kan opstå igen. Sortering og
// kolonneorden er desktopens. Sticky-kolonne + vandret scroll som DEFAULT er
// dermed væk (afløser TASTE P10 fork 6 / PAGE_TEMPLATES T2 "Mobile ≤640px").
// Desktop er uændret.
//
//   mobileDefaults: ["ovr", "value", "salary"]  // sidens tre standardkolonner
//
// `viewModes` (#8278, rettelse 13): tabellens visnings-tilstand (fx Overblik /
// Evner) som { label, value, onChange, options }. Desktop: kittets Segmented
// yderst til højre i toolbaren, præcis som siderne selv lagde den før. Mobil:
// de første piller i chip-rækken, så tilstanden ikke fylder sin egen række på
// 70 px inde i tabelkortet (audit 16/11, P1/P5).
//
// "Ingen vandret scroll" er HÅNDHÆVET, ikke håbet: standardtilstanden ligger i
// MOBILE_SCROLLER (overflow-x: clip), og navnecellen wrapper i stedet for at
// stå på én nowrap-linje, så et langt rytternavn eller et 8-cifret beløb bliver
// to linjer i stedet for at skubbe tabellen ud over 375px.
//
// #4982/#5471 (ejer 21/9): på mobil er der INGEN lodret boks om tabellen — siden
// scroller på den normale måde, og overskriften følger SIDEN (sticky mod
// skærmens top), fordi hverken WRAP eller MOBILE_SCROLLER er scroll-containere.
//
// TASTE §3 (ejerens AI-slop-krav i D-047): ingen gradienter, ingen skygger,
// ingen rå hex — og "Fuld tabel" er en NEUTRAL kontrol, aldrig gold: guld er
// sidens ene primary, og en kolonne-kontrol er ikke sidens primære handling.
export function DataTable({
  columns: allColumns,
  rows,
  rowKey,
  rowZone = /** @type {any} */ (null),
  rowProps = /** @type {any} */ (null),
  sort = /** @type {any} */ (undefined),
  sortDir = /** @type {any} */ (undefined),
  onSort = /** @type {any} */ (undefined),
  count = /** @type {any} */ (null),
  label = /** @type {any} */ (undefined),
  className = "",
  dense = false,
  toolbar = /** @type {any} */ (null),
  empty = /** @type {any} */ (null),
  mobileDefaults = /** @type {any} */ (null),
  mobileColumnCount = MOBILE_COLUMN_COUNT,
  onVisibleColumns = /** @type {any} */ (null),
  viewModes = /** @type {any} */ (null),
  titleBar = /** @type {any} */ (null),
  // #9011: telefonens mindste navnebredde. Markedstabellerne har en handlings-
  // kolonne (···) mere end rytterdatabasen og skal stadig holde sig i 390px.
  mobileNameMinClass = "min-w-24",
  // #9447: sumlinjens etiket ("I alt · 25 ryttere"). Udeladt = ingen sumlinje.
  summaryLabel = /** @type {any} */ (null),
}) {
  const { t } = useTranslation("common");
  const isMobile = useIsMobileViewport();
  // #9011: kolonner der kun hører til den ene skærmstørrelse (Transfers/Auktioner
  // samler Rating + Potentiale i én kolonne på telefon, to kolonner på computer).
  const columns = allColumns.filter((c) => (isMobile ? !c.desktopOnly : !c.mobileOnly));
  const zones = rows.map((row, i) => (rowZone ? rowZone(row, i) : null));
  const foldCols = columns.filter((c) => c.fold);
  const entityCol = columns.find((c) => c.sticky) ?? null;
  const swappable = mobileSwappableColumns(columns);
  // Kolonnerne bærer render/tight m.m. ud over MobileColumnLike; typen følger kalderen.
  const leadCols = /** @type {any[]} */ (mobileLeadColumns(columns));
  const columnCount = mobileColumnCount;
  const hasSummary = summaryShown(summaryLabel, rows.length);

  // #4625 → D-047: navnekolonnen er stadig den kolonne alt andet hænger på —
  // uden den ved mobil-standarden ikke hvad navneblokken er, og tabellen falder
  // tilbage til den gamle vandrette scroller. Dev-warning (ikke kast — DataTable
  // bruges af snesevis af sider) så nye tabeller ikke stille mister mønsteret.
  if (import.meta.env.DEV && rows.length > 0 && !entityCol) {
    console.error(
      `DataTable "${label ?? "(uden label)"}": ingen kolonne har sticky:true. ` +
        "Mobil-standarden (D-047, #5102) bygger paa en entity-/navnekolonne — marker den `sticky: true` " +
        "(docs/design/PAGE_TEMPLATES.md#t2-wide-data-page)."
    );
  }

  const [mobileKeys, setMobileKeys] = useState(() => defaultMobileColumnKeys(columns, mobileDefaults, columnCount));
  const [fullTable, setFullTable] = useState(false);
  // En `mobileDefaults`-nøgle der peger på en fold- eller sticky-kolonne (eller
  // på en kolonne der er blevet omdøbt) bliver STILLE kasseret, og pladsen
  // fyldes af den første numeriske kolonne i stedet. Akademiet ramte præcis det
  // (`value` er `fold: true` dér), og ingen kunne se det uden at tælle
  // kolonner i en telefon. Dev-warning, ikke kast — samme linje som ovenfor.
  // Kun på telefon: computeren filtrerer `mobileOnly`-kolonner fra (#9011), så
  // en mobil standardkolonne ville ellers fejlmeldes ved hver render.
  if (import.meta.env.DEV && mobileDefaults && isMobile) {
    const valid = new Set(swappable.map((c) => c.key));
    const unknown = mobileDefaults.filter((key) => !valid.has(key));
    if (unknown.length > 0) {
      console.error(
        `DataTable "${label ?? "(uden label)"}": mobileDefaults ${JSON.stringify(unknown)} findes ikke som ` +
          "byttebare kolonner (fold/sticky-kolonner kan ikke vaere standardkolonner) og ignoreres. " +
          "Refs #5102."
      );
    }
  }

  // Kolonnesættets IDENTITET (nøgler + sticky/fold-roller), ikke de nye
  // array-referencer hver render. Den er også localStorage-nøglens grundlag, så
  // en closure der er fanget på denne signatur kan aldrig skrive til en anden
  // nøgle end den nuværende render ville.
  const columnSignature = mobileColumnsSignature(columns);
  const defaultsSignature = (mobileDefaults ?? []).join("|");

  // Chip-rækkens ORDEN fryses pr. kolonnesæt: de valgte først, men KUN som de
  // stod da tabellen åbnede. Rækkefølgen må ikke ændre sig mens fingeren er på
  // skærmen — en række der omarrangerer sig under trykket gør næste tryk på
  // samme sted til et tryk på en anden kolonne (fejlklik-generator på mobil).
  const [chipOrder, setChipOrder] = useState(() =>
    orderMobileChips(columns, defaultMobileColumnKeys(columns, mobileDefaults, columnCount)).map((c) => c.key)
  );

  // Kalderne sender nye `columns`/`mobileDefaults`-literaler hver render, men
  // kun kolonnesættets IDENTITET (signaturen ovenfor) må udløse arbejde. De
  // friske arrays bor derfor i en ref i stedet for i dependency-arrays: refs er
  // stabile, så kravet om komplette dependencies kan opfyldes uden at
  // undertrykke reglen. Opdateringen sker i en effekt (aldrig under render) og
  // er DEKLARERET FØRST, så den har skrevet de friske arrays før effekten
  // nedenfor læser dem.
  const latestColumnsRef = useRef({ columns, mobileDefaults, columnCount });
  useEffect(() => {
    latestColumnsRef.current = { columns, mobileDefaults, columnCount };
  });

  // Læs det huskede valg EFTER mount (localStorage er per-browser og må ikke
  // gøre first render afhængig af en I/O der kan kaste i et privat vindue).
  useEffect(() => {
    const latest = latestColumnsRef.current;
    const stored = readMobileColumnKeys(latest.columns, latest.mobileDefaults, latest.columnCount);
    setMobileKeys(stored);
    setChipOrder(orderMobileChips(latest.columns, stored).map((c) => c.key));
  }, [columnSignature, defaultsSignature, columnCount]);

  const pickColumn = useCallback((key) => {
    setMobileKeys((current) => {
      const next = swapMobileColumn(current, key, latestColumnsRef.current.columnCount);
      writeMobileColumnKeys(latestColumnsRef.current.columns, next);
      return next;
    });
  }, []);

  const mobileStandard = isMobile && Boolean(entityCol);
  const hasChips = mobileStandard && swappable.length > columnCount;
  // #9065: faste kolonner (mobilePinned) står med i begge tilstande; uden chips er
  // alle byttebare kolonner "valgt". "Fuld tabel" viser alle datakolonner.
  const visibleMobileCols = /** @type {any[]} */ (orderMobileColumns(
    columns,
    hasChips && !fullTable ? mobileKeys : swappable.map((c) => c.key)
  ));
  const fullTableCols = columns.filter((c) => !c.sticky && !c.fold);
  // #9065: flere synlige kolonner end standardens tre (faste + lead) => smal
  // gutter (px-1) paa datacellerne, som 01c's 4 px. Ellers presser luften
  // navnet og skubber sidste kolonne ud over 390 px. Tabeller med tre er uaendrede.
  const tightMobile = leadCols.length + visibleMobileCols.length > MOBILE_COLUMN_COUNT;

  // #9065: maaling af kolonnebrug. Siden faar de VISTE kolonnenoegler (aldrig
  // raekkedata), saa den kan logge hvilke kolonner spillere faktisk kigger paa.
  const visibleKeys = !entityCol
    ? []
    : mobileStandard
      ? fullTable
        ? fullTableCols.map((c) => c.key)
        : [...leadCols, ...visibleMobileCols].map((c) => c.key)
      : columns.map((c) => c.key);
  const visibleSignature = `${mobileStandard ? (fullTable ? "full" : "mobile") : "desktop"}:${visibleKeys.join(",")}`;
  const onVisibleColumnsRef = useRef(onVisibleColumns);
  useEffect(() => {
    onVisibleColumnsRef.current = onVisibleColumns;
  });
  useEffect(() => {
    // Signaturen ER kolonnesaettet, saa effekten afhaenger kun af den.
    const [viewport, keys] = visibleSignature.split(":");
    if (typeof onVisibleColumnsRef.current !== "function" || !keys) return;
    onVisibleColumnsRef.current({ viewport, keys: keys.split(",") });
  }, [visibleSignature]);

  // #8280 (P21): med en titellinje er kolonnevalget en knap i linjen (ark), ikke en
  // chip-række over tabellen. Samme state og samme FIFO-bytte som chip-rækken.
  // Rene handlings-kolonner uden tekst-label og uden sortering (ikon-headere som
  // sammenlign/ønskeliste) vises ikke som rækker i arket: et rå kolonne-nøgle-navn er
  // ingen oversat label. Datakolonner (sorterbare, eller med tekst/mobileLabel) er altid med.
  const isPickableColumn = (col) =>
    mobileColumnLabel(col) !== col.key || typeof col.header === "string" || col.sortKey != null;
  const pickableColumns = swappable.filter(isPickableColumn);
  const mobileColumnsControl =
    titleBar && hasChips
      ? {
          count: fullTable ? pickableColumns.length : columnCount,
          total: pickableColumns.length,
          hint: t("table.titleBar.swapHint"),
          items: applyMobileChipOrder(columns, chipOrder).filter(isPickableColumn).map((col) => ({
            key: col.key,
            label: mobileColumnLabel(col),
            checked: mobileKeys.includes(col.key),
            disabled: fullTable,
          })),
          onToggle: pickColumn,
          footer: { label: t("table.fullTable"), checked: fullTable, onToggle: () => setFullTable((v) => !v) },
        }
      : null;

  if (mobileStandard) {
    return (
      <div className={className}>
        {((hasChips && !titleBar) || viewModes) && (
          <MobileColumnChips
            columns={hasChips && !titleBar ? applyMobileChipOrder(columns, chipOrder) : []}
            selected={mobileKeys}
            onPick={pickColumn}
            fullTable={fullTable}
            onToggleFullTable={hasChips && !titleBar ? () => setFullTable((v) => !v) : undefined}
            modes={viewModes}
            t={t}
          />
        )}
        <div className={WRAP}>
          {renderTitleBar(titleBar, mobileColumnsControl)}
          {toolbar && (
            <div className="flex flex-wrap items-center gap-2 border-b border-cz-border px-4 py-2.5">{toolbar}</div>
          )}
          {hasChips && fullTable ? (
            <MobileFullTable
              entityCol={entityCol}
              dataCols={fullTableCols}
              rows={rows}
              rowKey={rowKey}
              rowProps={rowProps}
              zones={zones}
              foldCols={foldCols}
              sort={sort}
              sortDir={sortDir}
              onSort={onSort}
              label={label}
              dense={dense}
              empty={empty}
              summaryLabel={hasSummary ? summaryLabel : null}
              t={t}
            />
          ) : (
            <div className={MOBILE_SCROLLER}>
              <table className={TABLE} aria-label={label} data-sortable>
                <TableHead
                  columns={[...leadCols, entityCol, ...visibleMobileCols]}
                  sort={sort}
                  sortDir={sortDir}
                  onSort={onSort}
                  dense={dense}
                  mobile
                  tightCells={tightMobile}
                />
                <TableRowContext.Provider value={true}>
                  <tbody className={hasSummary ? SUMMARY_FOCUS_ROOM : undefined}>
                    <EmptyRow rows={rows} empty={empty} colSpan={leadCols.length + visibleMobileCols.length + 1} />
                    {rows.map((row, i) => {
                      const edges = zoneEdges(zones, i);
                      return (
                        <tr key={rowKey ? rowKey(row, i) : i} {...mergeRowProps(zones[i], rowProps ? rowProps(row, i) : null)}>
                          {/* #9065: lead-kolonner (nationens flag) staar foran navnet
                              med mindste gutter og krymper til indholdet. */}
                          {leadCols.map((col) => (
                            <td
                              key={col.key}
                              className={`${tdClass({ zone: zones[i], ...edges, compact: true, tight: true, dense })} w-px pe-0`}
                            >
                              {col.render ? col.render(row, i) : row[col.key]}
                            </td>
                          ))}
                          {/* w-full + max-w-0: navnekolonnen tager den plads der
                              er tilovers og GIVER den fra sig igen naar tallene
                              bliver brede — sammen med `wrap` nedenfor er det
                              det der holder tabellen inden for 375px. */}
                          <td className={`${tdClass({ ...edges, zone: zones[i], compact: true, dense })} w-full max-w-0 ${mobileNameMinClass}`}>
                            {renderStickyCell(entityCol, row, i, foldCols, true)}
                          </td>
                          {visibleMobileCols.map((col) => (
                            <td
                              key={col.key}
                              className={tdClass({
                                numeric: col.numeric,
                                zone: zones[i],
                                ...edges,
                                compact: true,
                                tight: col.tight || tightMobile,
                                dense,
                              })}
                            >
                              {col.render ? col.render(row, i) : row[col.key]}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </TableRowContext.Provider>
                {hasSummary && (
                  <SummaryRow
                    columns={[...leadCols, entityCol, ...visibleMobileCols]}
                    rows={rows}
                    label={summaryLabel}
                    placement="page"
                    mobile
                    tightCells={tightMobile}
                  />
                )}
              </table>
            </div>
          )}
        </div>
        {count && <div className={COUNT}>{count}</div>}
      </div>
    );
  }

  return (
    <div className={className}>
      <div className={WRAP}>
        {renderTitleBar(titleBar, null)}
        {/* #4628 (slice 3 af #4622) — tabellens egen kontrol-bjaelke. Kontroller
            der KUN styrer tabellen (gruppe-filtre, visnings-segmenter) laa foer
            som en fritsvaevende raekke mellem sidehovedet og tabellen; det er
            praecis PAGE_TEMPLATES' "no orphan action rows" og audit 2026-09's
            fund paa Mit hold. Inde i tabellens hairline-ramme, adskilt af den
            samme 1px-regel som headeren, hoerer de synligt til tabellen. */}
        {(toolbar || viewModes) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-cz-border px-4 py-2.5">
            {toolbar}
            {viewModes && <Segmented className="ms-auto" {...viewModes} />}
          </div>
        )}
        <div className={SCROLLER}>
          <table className={TABLE} aria-label={label} data-sortable>
            <TableHead columns={columns} sort={sort} sortDir={sortDir} onSort={onSort} dense={dense} />
            <TableRowContext.Provider value={true}>
              <tbody className={hasSummary ? SUMMARY_FOCUS_ROOM : undefined}>
                {/* PAGE_TEMPLATES "Canonical states": for tabeller swappes
                    <tbody>, ikke hele kortet — headeren og toolbaren bliver
                    monteret. #4628: uden det forsvandt filter-kontrollerne
                    sammen med raekkerne, saa et filter der tømte tabellen ikke
                    kunne slaas fra igen. */}
                <EmptyRow rows={rows} empty={empty} colSpan={columns.length} />
                {rows.map((row, i) => {
                  const edges = zoneEdges(zones, i);
                  return (
                    <tr key={rowKey ? rowKey(row, i) : i} {...mergeRowProps(zones[i], rowProps ? rowProps(row, i) : null)}>
                      {columns.map((col) => (
                        <td
                          key={col.key}
                          className={`${tdClass({ numeric: col.numeric, sticky: col.sticky, stickyEnd: col.stickyEnd, zone: zones[i], ...edges, compact: col.compact, tight: col.tight, dense })} ${col.fold ? "hidden sm:table-cell" : ""}`}
                        >
                          {col.sticky
                            ? renderStickyCell(col, row, i, foldCols)
                            : col.render
                              ? col.render(row, i)
                              : row[col.key]}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </TableRowContext.Provider>
            {hasSummary && <SummaryRow columns={columns} rows={rows} label={summaryLabel} placement="box" />}
          </table>
        </div>
      </div>
      {count && <div className={COUNT}>{count}</div>}
    </div>
  );
}

// #8280 (P21): `titleBar` er enten props til <TableTitleBar> eller en funktion
// (columnsControl) => node, så en side med sin egen filter-komponent kan bygge
// linjen selv og stadig få tabellens kolonne-valg med.
function renderTitleBar(titleBar, columnsControl) {
  if (!titleBar) return null;
  if (typeof titleBar === "function") return titleBar(columnsControl);
  return <TableTitleBar {...titleBar} columns={columnsControl ?? titleBar.columns ?? null} />;
}

function zoneEdges(zones, i) {
  const zone = zones[i];
  return {
    edgeTop: Boolean(zone) && i > 0 && zones[i - 1] !== zone,
    edgeBottom: Boolean(zone) && i < zones.length - 1 && zones[i + 1] !== zone,
  };
}

function EmptyRow({ rows, empty, colSpan }) {
  if (rows.length > 0 || !empty) return null;
  return (
    <tr>
      <td colSpan={colSpan} className="border-t border-cz-border p-4">
        {empty}
      </td>
    </tr>
  );
}

// Delt <thead>. `mobile` slaar fold-skjulet fra (mobil-standarden vaelger selv
// hvilke kolonner der vises) og `stickyHeader:false` bruges af to-lags-
// tilstanden, hvor to separate tabeller skal have PRAECIS samme header-adfaerd.
function TableHead({ columns, sort, sortDir, onSort, dense, mobile = false, stickyHeader = true, tightCells = false }) {
  const { t } = useTranslation("common");
  return (
    <thead>
      <tr>
        {columns.map((col) => {
          const sortable = typeof onSort === "function" && col.sortKey != null;
          const active = sortable && sort === col.sortKey;
          const label = mobile && col.mobileHeader != null ? col.mobileHeader : col.header;
          return (
            <th
              key={col.key}
              // mobile ⇒ compact gutter (px-2) på ALLE celler: på 393px er de
              // 16px ekstra pr. kolonne forskellen på at tabellen passer og på
              // at den skubber sig selv ud over kanten (målt, ikke gættet).
              scope="col"
              className={`${thClass({ numeric: col.numeric, sticky: !mobile && col.sticky, stickyEnd: !mobile && col.stickyEnd, compact: mobile || col.compact, tight: col.tight || (mobile && (col.mobileLead || (tightCells && !col.sticky))), dense, stickyHeader, wrap: mobile })} ${!mobile && col.fold ? "hidden sm:table-cell" : ""}`}
              aria-sort={sortable ? ariaSortFor(active, sortDir) : undefined}
            >
              {/* #9065: sortable-table-mønstret. Klikket ejes af en <button> inde i
                  <th> (tastatur + skærmlæser), aria-sort står kun på den aktive
                  kolonne, og kun den aktive viser en pil (ejer 3/12). */}
              {col.renderHeader ? (
                col.renderHeader({ sort, sortDir, onSort, mobile })
              ) : sortable ? (
                <button
                  type="button"
                  onClick={() => onSort(col.sortKey)}
                  aria-description={t("table.sortable")}
                  className={`${SORT_BUTTON} ${col.tight === "matrix" ? "relative" : ""} ${active ? "text-cz-1" : "hover:text-cz-2"}`}
                >
                  {label}
                  {/* #8278: U+2060 (word joiner) binder pilen til sidste ord, så en smal
                      mobilkolonne ikke knækker "RATING" og pilen over to linjer. */}
                  <span aria-hidden="true">{"\u2060"}</span>
                  <SortIndicator active={active} dir={sortDir} below={col.tight === "matrix"} />
                </button>
              ) : (
                label
              )}
            </th>
          );
        })}
      </tr>
    </thead>
  );
}

// D-047's chip-raekke. text-2xs uppercase som al anden meta i systemet, hairline
// og 999px-pille (den ENE plads hvor pille-radius er tilladt, TASTE fork 6).
// Aktiv kolonne = --text-1-kant.
//
// "Fuld tabel" er NEUTRAL (--text-1), aldrig gold: TASTE P3 giver hvert view
// PRAECIS EEN gold primary, og paa hver af de sider tabellen bor paa er den
// allerede brugt (auktions-banneret paa Mit hold, saldoen, den aktive fane).
// En kolonne-kontrol er heller ikke sidens primaere handling. Derfor er der
// ingen tone-prop at saette forkert.
//
// Raekken har hverken maske, gradient eller skygge (TASTE §3): den halvt
// synlige chip i hoejre kant ER affordancen, praecis som i en hvilken som helst
// vandret chip-raekke paa en telefon. Ordenen er FRYSSET af DataTable, saa et
// tryk aldrig flytter chippen under fingeren; derfor ruller raekken heller ikke
// tilbage til start af sig selv.
//
// #8278 (rettelse 13): `modes` (DataTable's `viewModes`) står FØRST i rækken som
// piller med samme opskrift, adskilt fra kolonne-chipsene af en hairline. Det er
// en visnings-tilstand (radio-agtig, aria-pressed), ikke en kolonne, og den
// ruller med rækken, så "Fuld tabel" bliver stående i højre kant.
function MobileColumnChips({ columns, selected, onPick, fullTable, onToggleFullTable, modes = /** @type {any} */ (null), t }) {
  const base =
    "flex-none inline-flex items-center gap-1.5 rounded-cz-pill border px-2.5 min-h-[32px] " +
    `font-data text-2xs font-semibold uppercase tracking-[.06em] ${SENTENCE_CASE} transition-colors duration-150 ` +
    "[@media(max-width:640px),(pointer:coarse)]:min-h-11 [@media(max-width:640px),(pointer:coarse)]:min-w-11";
  return (
    <div className="mb-2 flex items-center gap-1.5">
      {/* #8278: rækken ruller som én, men "Vælg kolonner"-gruppen indeholder KUN
          kolonne-chips; visnings-tilstanden er sin egen gruppe ved siden af, så
          en skærmlæser (og testenes gruppe-opslag) ikke blander de to. */}
      <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
        {modes && (
          <div role="group" aria-label={modes.label} className="flex flex-none gap-1.5">
            {modes.options.map((option) => {
              const active = option.value === modes.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  title={option.title}
                  disabled={option.disabled === true}
                  onClick={active ? undefined : () => modes.onChange(option.value)}
                  className={`${base} ${active ? "cursor-default border-cz-1 text-cz-1" : "border-cz-border text-cz-2 hover:text-cz-1"}`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
        {modes && columns.length > 0 && <span aria-hidden="true" className="w-px flex-none self-stretch bg-cz-border" />}
        {columns.length > 0 && (
        <div role="group" aria-label={t("table.columnsLabel")} className="flex flex-none gap-1.5">
        {columns.map((col) => {
          const active = selected.includes(col.key);
          return (
            <button
              key={col.key}
              type="button"
              onClick={() => onPick(col.key)}
              aria-pressed={active}
              disabled={fullTable}
              className={`${base} ${
                active ? "border-cz-1 text-cz-1" : "border-cz-border text-cz-2 hover:text-cz-1"
              } ${fullTable ? "opacity-40" : ""}`}
            >
              {mobileColumnLabel(col)}
            </button>
          );
        })}
        </div>
        )}
      </div>
      {onToggleFullTable && (
        <button
          type="button"
          onClick={onToggleFullTable}
          aria-pressed={fullTable}
          className={`${base} ${fullTable ? "border-cz-1 bg-cz-1 text-cz-card" : "border-cz-1 text-cz-1"}`}
        >
          <TableIcon size={14} aria-hidden="true" />
          {t("table.fullTable")}
        </button>
      )}
    </div>
  );
}

// To-lags "Fuld tabel" (D-047): navneblokken er sin EGEN tabel ved siden af en
// vandret scrollbar datablok. Ikke CSS sticky — #5060 viste at en sticky kolonne
// over en scroller er den skroebelige del. Prisen er at raekkehoejderne skal
// synkroniseres i JS; det er en maaling, ikke et layout-hack, og den koerer kun
// paa mobil.
function MobileFullTable({
  entityCol,
  dataCols,
  rows,
  rowKey,
  rowProps,
  zones,
  foldCols,
  sort,
  sortDir,
  onSort,
  label,
  dense,
  empty,
  summaryLabel = /** @type {any} */ (null),
  t,
}) {
  const nameRef = useRef(null);
  const dataRef = useRef(null);
  const scrollerRef = useRef(null);
  // To-lags-tilstanden splitter en raekke over to tabeller. Uden en eksplicit
  // kobling mister datablokkens raekke sit navn — baade for skaermlaesere og for
  // enhver "find raekken der hedder X"-logik. Navnecellen faar et id, og
  // datablokkens <tr> peger paa det med aria-labelledby.
  const uid = useId();
  const nameCellId = (i) => `${uid}-name-${i}`;
  const [headerHeight, setHeaderHeight] = useState(0);
  const [atEnd, setAtEnd] = useState(true);

  // Raekke-IDENTITET, ikke raekke-ANTAL: en sortering, et filter der giver samme
  // antal, eller en async efterfyldning skifter hoejder uden at aendre laengden,
  // og fordi sync() laaser en inline `height` paa hver <tr> aendrer tabellens
  // samlede hoejde sig ikke noedvendigvis — saa ResizeObserver fanger det heller
  // ikke. Signaturen fanger raekkeskift; MutationObserver nedenfor fanger
  // indhold der aendrer sig inde i en uaendret raekke.
  const rowSignature = rows.map((row, i) => (rowKey ? rowKey(row, i) : i)).join("|");

  useLayoutEffect(() => {
    const nameTable = nameRef.current;
    const dataTable = dataRef.current;
    if (!nameTable || !dataTable) return undefined;

    let frame = 0;
    let observer = null;
    const sync = () => {
      const left = Array.from(nameTable.rows);
      const right = Array.from(dataTable.rows);
      const n = Math.min(left.length, right.length);
      for (let i = 0; i < n; i += 1) {
        left[i].style.height = "";
        right[i].style.height = "";
      }
      const heights = [];
      for (let i = 0; i < n; i += 1) {
        heights.push(Math.max(left[i].getBoundingClientRect().height, right[i].getBoundingClientRect().height));
      }
      for (let i = 0; i < n; i += 1) {
        left[i].style.height = `${heights[i]}px`;
        right[i].style.height = `${heights[i]}px`;
      }
      setHeaderHeight(heights[0] ?? 0);
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };

    sync();
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(schedule);
      observer.observe(nameTable);
      observer.observe(dataTable);
    }
    // Indhold der aendrer sig INDE i en uaendret raekke (scouting-stjerner der
    // lander, en styrke der bliver hentet) aendrer ikke tabellens maalte hoejde,
    // fordi raekkehoejderne er laast inline. Uden denne observer ville de to lag
    // stille glide fra hinanden uden at noget rettede op paa det.
    let mutations = null;
    if (typeof MutationObserver !== "undefined") {
      mutations = new MutationObserver(schedule);
      const opts = { childList: true, subtree: true, characterData: true };
      mutations.observe(nameTable, opts);
      mutations.observe(dataTable, opts);
    }
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [rowSignature, dataCols.length, dense]);

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
  }, []);

  useEffect(() => {
    onScroll();
  }, [onScroll, rowSignature, dataCols.length]);

  const entityLabel = mobileColumnLabel(entityCol);

  // #4982/#5471: ingen lodret boks om de to lag laengere (den var SCROLLER med
  // `max-h`) — siden scroller. Kun datablokken scroller, og kun vandret.
  // Overskrifterne er i forvejen ikke sticky her (begge blokke slaar den laaste
  // overskrift fra), saa intet mistes ved at boksen forsvinder.
  return (
    <div>
      <div className="relative flex">
        <div className="flex-none border-r border-cz-border bg-cz-card">
          <table className={TABLE} ref={nameRef} aria-label={`${label ?? ""} · ${entityLabel}`.trim()} data-sortable>
            <TableHead
              columns={[entityCol]}
              sort={sort}
              sortDir={sortDir}
              onSort={onSort}
              dense={dense}
              mobile
              stickyHeader={false}
            />
            <TableRowContext.Provider value={true}>
              <tbody>
                <EmptyRow rows={rows} empty={empty} colSpan={1} />
                {rows.map((row, i) => (
                  <tr key={rowKey ? rowKey(row, i) : i} {...mergeRowProps(zones[i], rowProps ? rowProps(row, i) : null)}>
                    <td id={nameCellId(i)} className={tdClass({ zone: zones[i], ...zoneEdges(zones, i), dense })}>
                      {renderStickyCell(entityCol, row, i, foldCols)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableRowContext.Provider>
            {/* #9447: i Fuld tabel står sumlinjen som sidste række i begge lag (ikke fast,
                som overskriften heller ikke er det her); højderne synkroniseres med resten. */}
            {summaryLabel && <SummaryRow columns={[entityCol]} rows={rows} label={summaryLabel} labelId={`${uid}-summary`} placement="static" />}
          </table>
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto" ref={scrollerRef} onScroll={onScroll}>
          <table className={`${TABLE} w-max min-w-full`} ref={dataRef} aria-label={label} data-sortable>
            <TableHead
              columns={dataCols}
              sort={sort}
              sortDir={sortDir}
              onSort={onSort}
              dense={dense}
              mobile
              stickyHeader={false}
            />
            <TableRowContext.Provider value={true}>
              <tbody>
                {/* Navneblokken faar den rigtige tomme tilstand; datablokken
                    faar en TOM modsvarende raekke, saa de to lag har lige mange
                    <tr> og hoejde-synkroniseringen ogsaa rammer tom-raekken. */}
                <EmptyRow rows={rows} empty={empty ? <span aria-hidden="true">&nbsp;</span> : null} colSpan={dataCols.length} />
                {rows.map((row, i) => {
                  const edges = zoneEdges(zones, i);
                  return (
                    <tr
                      key={rowKey ? rowKey(row, i) : i}
                      aria-labelledby={nameCellId(i)}
                      {...mergeRowProps(zones[i], rowProps ? rowProps(row, i) : null)}
                    >
                      {dataCols.map((col) => (
                        <td
                          key={col.key}
                          className={tdClass({
                            numeric: col.numeric,
                            zone: zones[i],
                            ...edges,
                            compact: col.compact,
                            tight: col.tight,
                            dense,
                          })}
                        >
                          {col.render ? col.render(row, i) : row[col.key]}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </TableRowContext.Provider>
            {summaryLabel && <SummaryRow columns={dataCols} rows={rows} placement="static" labelled={false} labelledBy={`${uid}-summary`} />}
          </table>
        </div>
        {/* "Der er mere til hoejre"-mærket. Opak kort-baggrund + hairline mod
            venstre — INGEN gradient og ingen skygge (TASTE §3, ejerens
            AI-slop-krav i D-047). Det staar i header-baandet, hvor cellerne
            alligevel har kort-baggrund, saa en hairline er nok til at skille
            det fra den kolonne der ruller ind under det. */}
        {!atEnd && (
          <div
            className="pointer-events-none absolute right-0 top-0 flex items-center justify-end border-l border-cz-border bg-cz-card px-2 text-cz-3"
            style={headerHeight ? { height: `${headerHeight}px` } : undefined}
            title={t("table.moreRight")}
          >
            <ChevronRightIcon size={14} aria-hidden="true" />
          </div>
        )}
      </div>
    </div>
  );
}

// Den foldede meta-linje er EN streng, men "Klatrer/GC" er EET ord for
// browseren. Uden en brydningsmulighed ved "/" falder linjen tilbage paa
// `wrap-break-word` og braekker midt i ordet ("SPURT/ROULEU" / "R", maalt 19/9 paa
// 412 px). `<wbr>` er praecis dét HTML-element: en frivillig brydning der
// hverken tegner noget eller aendrer `textContent` — teksten er den samme for
// skaermlaesere, tests og tekst-vagten. Refs #5383.
function withBreakHints(value) {
  // #7032: foldValue maa ogsaa returnere en node (fx et flag) — kun tekst brydes.
  if (typeof value !== "string") return value;
  const parts = String(value).split("/");
  if (parts.length === 1) return value;
  // Brydningen ligger EFTER skraastregen, saa "SPURT/" bliver staaende paa den
  // foerste linje — ikke "/ROULEUR" paa den naeste.
  return parts.flatMap((part, index) =>
    index === parts.length - 1 ? [part] : [`${part}/`, <wbr key={`wbr-${index}`} />],
  );
}

// Sticky-celle: navnelinje 13.5/500 + text-3xs uppercase underlinje. På mobil
// foldes `fold`-kolonnernes værdier ind forrest i underlinjen (" · "-adskilt).
//
// `wrap` (mobil-standardtilstanden, D-047): navnet må BRYDE til to linjer i
// stedet for at stå på én nowrap-linje. Det er dét der gør "ingen vandret
// scroll" til en garanti frem for et held: uden det skubber et langt rytternavn
// eller et bredt beløb tabellen ud over 375px, og desktopens scroller ville
// snige sig tilbage ad bagvejen. `min-w-0` er nødvendig, fordi flex-børn ellers
// har `min-width: auto` og nægter at krympe under deres indhold.
export function renderStickyCell(col, row, i, foldCols, wrap = false) {
  // `renderShort` (#5383): mobilens KORTE navneform. Ejeren valgte den 18/9
  // (#5350, bygget i #5397 som `riderShortName`) — "A. Pedersen" paa EEN linje
  // frem for "Ada / Pedersen" paa to. Den er opt-in pr. kolonne og ikke
  // udledt af den faerdige streng: kun siden kender fornavn og efternavn, og
  // et gaet paa hvor et navn deles ("van der Poel") ville vaere forkert. Sider
  // uden `renderShort` faar det fulde navn, som hellere maa bryde til to
  // linjer end blive klippet — navne forkortes ikke paa maa og faa.
  const primary = wrap && col.renderShort ? col.renderShort(row, i) : col.render ? col.render(row, i) : row[col.key];
  const sub = col.subline ? col.subline(row, i) : null;
  const folded = foldCols
    .map((c) => (c.foldValue ? c.foldValue(row) : row[c.key]))
    .filter((v) => v != null && v !== "");
  const indent = col.sublineIndent ? "pl-[17px]" : "";
  // `wrap-break-word`: uden det saetter det laengste ORD i navnet kolonnens
  // min-bredde, og en raekke med en bred handlingsknap kan saa ikke laengere
  // give plads — tabellen bliver bredere end telefonen. Med det kan
  // navnekolonnen altid krympe, og et navn brydes hellere end at tabellen
  // scroller (D-047's raekkefoelge af prioriteter).
  // `**:whitespace-normal` (#5383): cellens indhold kommer fra SIDEN, og
  // flere sider saetter `whitespace-nowrap` paa selve navne-linket, fordi det er
  // rigtigt paa desktop. Paa mobil slaar det cellens `wrap-break-word` ihjel — maalt
  // 19/9 stak rytternavne og den foldede meta-linje 3-84 px ud over deres egen
  // <td> paa 412 px. D-047's "ingen vandret scroll" maa ikke afhaenge af at hver
  // enkelt side husker at lade vaere: mobil-tilstanden overstyrer descendants.
  //
  // #5471 — REGEL for sider der saetter badges ved siden af navnet: linjen
  // herunder er EEN flex-linje uden wrap, og `*:min-w-0` lader hvert barn
  // krympe. Er badges `shrink-0` og tilsammen bredere end cellen (ca. 90px paa
  // 390px), faar navnet 0px og braekkes tegn for tegn (ranglisten 21/9: en
  // raekke paa 500px med et Founder-maerke og intet navn). Navn + badges skal
  // derfor vaere EET barn med egen `flex-wrap` (RiderNameCell, StandingsPage),
  // saa badges rykker ned paa naeste linje i stedet for at tage navnets plads.
  // `flex-wrap` her paa hele linjen er proevet og maalt: det lod et ledende
  // ikon (troejeprikken foran et rytternavn) staa alene paa foerste linje, fordi
  // flex bryder mellem boernene og ikke inde i navnet.
  const nowrap = wrap
    ? "min-w-0 wrap-normal *:min-w-0 **:whitespace-normal" /* #8280: navnet brydes kun mellem ord, aldrig midt i et ord */
    : "whitespace-nowrap";
  return (
    <>
      {/* `data-name-stack` fortæller RiderNameCell, at den står i mobilens
          navnecelle. #9065 (ejer 3/12): trøje og talentstjerne står til højre
          for navnet på samme linje; navnet bryder kun mellem ord, og status-
          mærker kan rykke ned på linjen under. Kun mobil-standarden sætter
          attributten, så desktop og "Fuld tabel" er uændrede. */}
      <span
        className={`flex items-center gap-2 text-[13.5px] font-medium text-cz-1 ${nowrap}`}
        data-name-stack={wrap ? "" : undefined}
      >
        {primary}
      </span>
      {/* #5383: den foldede meta-linje er den laengste tekst i cellen og stak
          indtil 19/9 op til 84 px ud over sin egen <td> paa 412 px. Den maa
          IKKE loeses med ellipsis: ryttertypen er linjens vigtigste oplysning,
          `title` kan ikke naas paa en touch-skaerm, og ejeren (og de fleste
          spillere) er paa Android. Den bliver derfor i sin egen celle og bryder
          i stedet: `min-w-0` + normal whitespace lader den ombryde ved " · ",
          og `wrap-break-word` er sidste vaern mod et enkelt ord der er bredere end
          kolonnen. At den kan NOEJES med to linjer er copy'ens ansvar —
          RidersPage og AcademyPage folder ryttertypen ind med repoets korte
          type-etiketter (riderTypes.short.*). */}
      {(sub != null || folded.length > 0) && (
        <span
          className={`mt-0.5 block font-data text-3xs uppercase tracking-wider text-cz-3 ${SENTENCE_CASE} ${wrap ? "min-w-0 wrap-break-word **:whitespace-normal" : "whitespace-nowrap"} ${indent}`}
        >
          {folded.length > 0 && (
            // #9447: samme brudpunkt som useIsMobileViewport (max-width: 640px). `sm:hidden`
            // skjulte linjen allerede ved præcis 640 px, hvor telefonens tabel stadig vises.
            <span className="hidden [@media(max-width:640px)]:inline">
              {folded.flatMap((value, index) => [
                index > 0 ? " · " : null,
                ...[].concat(withBreakHints(value)),
              ])}
              {sub != null && " · "}
            </span>
          )}
          {sub}
        </span>
      )}
    </>
  );
}

// text-3xs uppercase zone-/status-pill — samme recipe overalt hvor rækker danner
// zoner (standings-zoner, listings der lukker, "New" osv.).
export function ZonePill({ tone = "neutral", className = "", children }) {
  return <span className={`${zonePillClass(tone)} ${className}`}>{children}</span>;
}
