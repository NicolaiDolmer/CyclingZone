// #9074 · Den fælles TASTE-tabel på @tanstack/react-table + @tanstack/react-virtual
// (TASTE P22, ejer 3/12). Design og målt baseline: kommentaren på #9074.
//
// Samme prop-kontrakt som den nuværende `DataTable` (ui/DataTable.jsx), så en side
// migreres ved at skifte komponent bag flaget uden at røre sine kolonnedefinitioner.
// Når alle fire sider (rytterdatabasen, Taktik/Hold, Trup, Træning) er over,
// overtager denne navnet `DataTable`, og den gamle krop arkiveres.
//
// Fase 1 (rytterdatabasen):
// - Computer: TanStack ejer rækkemodellen, sorteringstilstanden (manualSorting:
//   serveren sorterer stadig) og kolonnesynligheden. Stylingen er den samme
//   cz-table-recipe (dataTableStyles.js), så tabellen ser ud som i dag.
// - Lange lister (over VIRTUALIZE_ROW_THRESHOLD rækker) virtualiseres med
//   polstringsrækker i <tbody>, så kolonnebredder, sticky overskrift og sticky
//   navnekolonne opfører sig som en almindelig tabel. Under grænsen tegnes alle
//   rækker, så rytterdatabasens 50 rækker er uændrede.
// - Tastatur: pil op/ned flytter fokus til samme kolonne i rækken over/under,
//   Home/End til første/sidste række.
// - Telefon (under 640 px): den ejer-godkendte D-047-gren i DataTable tegnes
//   uændret (chips/kolonneark, to-lags Fuld tabel). Den flyttes ind i fase 2.
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { lazyWithRetry } from "../../../lib/lazyWithRetry.js";
import type { KeyboardEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { columnVisibilityFeature, rowSortingFeature, tableFeatures, useTable } from "@tanstack/react-table";
import { DataTable, renderStickyCell } from "../DataTable.jsx";
import { SortIndicator, SORT_BUTTON, ariaSortFor } from "../SortableTh.jsx";
import { WRAP, TABLE, COUNT, SUMMARY_FOCUS_ROOM, thClass, tdClass, mergeRowProps } from "../dataTableStyles.js";
import { TableRowContext } from "../tableRowContext.js";
import { Segmented } from "../Segmented.jsx";
import TableTitleBar from "../TableTitleBar.tsx";
import { useIsMobileViewport, useMediaQuery } from "../../../hooks/useMediaQuery.ts";
import { SCROLL_BOX_QUERY, ariaRowCount, assertUniqueSortKeys, desktopColumns, frameBoxed, shouldVirtualize, sortingStateFor } from "./tanstackTableModel.ts";
import { TableFrame, useFrameMode } from "./TableFrame.tsx";
import { SummaryRow } from "./SummaryRow.tsx";
import { summaryShown } from "./summaryRowModel.ts";
import type { VirtualRowsApi } from "./VirtualRows.tsx";

const VirtualRows = lazyWithRetry(() => import("./VirtualRows.tsx"));

const VIRTUAL_OVERSCAN = 8;
const ESTIMATED_ROW_PX = 56;
// Mens virtualiserings-koden hentes, tegnes kun de første rækker + en
// afstandsrække i den forventede højde (ikke alle rækker, som ville æde gevinsten).
const VIRTUAL_FALLBACK_ROWS = 30;
// Virtualiseringen måler mod tabel-boksen og virker derfor kun i rammens
// "box"-form på skærme, hvor boksen findes (samme grænse som før). I "page"-formen
// (#9329, siden ruller) tegnes alle rækker; ingen tabel bag flaget har i dag over
// VIRTUALIZE_ROW_THRESHOLD rækker. Virtualisering mod siden følger med den første
// lange tabel, der flyttes over.

// Kolonne- og rækkeformen er sidens (samme løse kontrakt som DataTable.jsx).
type Row = any;
export interface TasteColumn {
  key: string;
  header?: ReactNode;
  render?: (row: Row, i: number) => ReactNode;
  sortKey?: string;
  numeric?: boolean;
  compact?: boolean;
  tight?: boolean | "matrix";
  sticky?: boolean;
  /** #9011/#9329: computer: kolonnen står fast i højre kant (rækkehandling, byd-blok). */
  stickyEnd?: boolean;
  /** #9011: kolonnen findes kun på telefon / kun på computer. */
  mobileOnly?: boolean;
  desktopOnly?: boolean;
  /** #9011: egen overskrift (fx byd-blokkens to sorterbare overskrifter). */
  renderHeader?: (ctx: { sort?: string; sortDir?: string; onSort?: (sortKey: string) => void; mobile: boolean }) => ReactNode;
  /** Kolonnens overskrift på telefon (D-047-grenen); computeren bruger `header`. */
  mobileHeader?: ReactNode;
  fold?: boolean;
  /** #9447: kolonnens tal i sumlinjen, regnet på de viste rækker. Kræver `summaryLabel` på tabellen. */
  summary?: (rows: Row[]) => ReactNode;
  [extra: string]: any;
}

export interface TanstackDataTableProps {
  columns: TasteColumn[];
  rows: Row[];
  rowKey?: (row: Row, i: number) => string | number;
  rowZone?: ((row: Row, i: number) => string | null) | null;
  rowProps?: ((row: Row, i: number) => Record<string, any> | null) | null;
  sort?: string;
  sortDir?: string;
  onSort?: (sortKey: string) => void;
  count?: ReactNode;
  label?: string;
  className?: string;
  dense?: boolean;
  toolbar?: ReactNode;
  empty?: ReactNode;
  mobileDefaults?: string[] | null;
  mobileColumnCount?: number;
  onVisibleColumns?: ((info: { viewport: string; keys: string[] }) => void) | null;
  viewModes?: any;
  titleBar?: any;
  /** Kolonnenøgler der er skjult af kolonnevælgeren (TanStack columnVisibility). */
  hiddenColumns?: Iterable<string> | null;
  /** "auto" = virtualisér over VIRTUALIZE_ROW_THRESHOLD rækker. */
  virtualize?: "auto" | boolean;
  /** #9447: sumlinjens etiket ("I alt · 25 ryttere"). Udeladt = ingen sumlinje. */
  summaryLabel?: ReactNode;
}

const features = tableFeatures({ rowSortingFeature, columnVisibilityFeature });
const EMPTY_ROWS: Row[] = [];

function zoneEdges(zones: (string | null)[], i: number) {
  const zone = zones[i];
  return {
    edgeTop: Boolean(zone) && i > 0 && zones[i - 1] !== zone,
    edgeBottom: Boolean(zone) && i < zones.length - 1 && zones[i + 1] !== zone,
  };
}

export function TanstackDataTable(props: TanstackDataTableProps) {
  const isMobile = useIsMobileViewport();
  const hidden = props.hiddenColumns ? new Set(props.hiddenColumns) : null;
  if (isMobile) {
    // Fase 1: D-047-grenen er uændret. Kolonnevælgerens skjulte kolonner
    // fjernes før, så telefonen viser det samme valg som computeren.
    const { hiddenColumns: _hidden, virtualize: _virtualize, ...rest } = props;
    const columns = hidden ? props.columns.filter((c) => !hidden.has(c.key)) : props.columns;
    return <DataTable {...(rest as any)} columns={columns} />;
  }
  return <DesktopTable {...props} />;
}

function DesktopTable({
  columns: allColumns,
  rows,
  rowKey,
  rowZone = null,
  rowProps = null,
  sort,
  sortDir,
  onSort,
  count = null,
  label,
  className = "",
  dense = false,
  toolbar = null,
  empty = null,
  onVisibleColumns = null,
  viewModes = null,
  titleBar = null,
  hiddenColumns = null,
  virtualize = "auto",
  summaryLabel = null,
}: TanstackDataTableProps) {
  const { t } = useTranslation("common");
  // #9011: `mobileOnly`-kolonner findes ikke på computeren (samme regel som DataTable.jsx).
  const columns = useMemo(() => desktopColumns(allColumns), [allColumns]);

  // Kolonnedefinitionerne til TanStack afhænger kun af kolonnesættets IDENTITET.
  // Siderne sender nye kolonne-literaler hver render med friske closures
  // (sammenlign, ønskeliste); cellerne slår derfor den AKTUELLE kolonne op i
  // `colByKey` ved render i stedet for at fange den i definitionen.
  const signature = columns.map((c) => `${c.key}:${c.sortKey ?? ""}`).join("|");
  const defs = useMemo(
    () =>
      signature
        .split("|")
        .filter(Boolean)
        .map((part) => {
          const [key, sortKey] = part.split(":");
          return { id: key, accessorFn: () => null, enableSorting: Boolean(sortKey) };
        }),
    [signature],
  );
  // #9074 C: to kolonner med samme sortKey ville kun markere den første som
  // sorteret. Kastes i udvikling (og i tests), så kolonnesættet rettes før merge.
  if (import.meta.env.DEV) assertUniqueSortKeys(columns, label);
  const colByKey = new Map(columns.map((c) => [c.key, c]));

  const hiddenKey = hiddenColumns ? [...hiddenColumns].sort().join("|") : "";
  const columnVisibility = useMemo(
    () => Object.fromEntries(hiddenKey.split("|").filter(Boolean).map((key) => [key, false])),
    [hiddenKey],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const sorting = useMemo(() => sortingStateFor(columns, sort, sortDir), [signature, sort, sortDir]); // signaturen ER kolonnesættet

  const data = rows.length ? rows : EMPTY_ROWS;
  const getRowId = useCallback(
    (row: Row, i: number) => (rowKey ? String(rowKey(row, i)) : String(i)),
    [rowKey],
  );
  const table = useTable({
    features,
    columns: defs,
    data,
    getRowId,
    manualSorting: true,
    state: { sorting, columnVisibility },
    onSortingChange: () => {},
    onColumnVisibilityChange: () => {},
  });

  const headers = table.getHeaderGroups()[0]?.headers ?? [];
  const visibleCols = headers.map((h) => colByKey.get(h.column.id)).filter(Boolean) as TasteColumn[];
  const modelRows = table.getRowModel().rows;
  const zones = modelRows.map((row) => (rowZone ? rowZone(row.original, row.index) : null));
  const foldCols = visibleCols.filter((c) => c.fold);
  const hasSummary = summaryShown(summaryLabel, modelRows.length);

  // Målingen af kolonnebrug (samme signal som DataTable: kun kolonnenøgler).
  const visibleSignature = visibleCols.some((c) => c.sticky) ? `desktop:${visibleCols.map((c) => c.key).join(",")}` : "";
  const onVisibleColumnsRef = useRef(onVisibleColumns);
  useEffect(() => {
    onVisibleColumnsRef.current = onVisibleColumns;
  });
  useEffect(() => {
    if (!visibleSignature || typeof onVisibleColumnsRef.current !== "function") return;
    const [viewport, keys] = visibleSignature.split(":");
    onVisibleColumnsRef.current({ viewport, keys: keys.split(",") });
  }, [visibleSignature]);

  // ── Virtualisering ────────────────────────────────────────────────────────
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const theadRef = useRef<HTMLTableSectionElement | null>(null);
  const frameMode = useFrameMode();
  const boxViewport = useMediaQuery(SCROLL_BOX_QUERY);
  const hasScrollBox = frameBoxed(frameMode, boxViewport);
  const virtual = shouldVirtualize(virtualize, modelRows.length, hasScrollBox);
  const [headHeight, setHeadHeight] = useState(0);
  useLayoutEffect(() => {
    if (virtual) setHeadHeight(theadRef.current?.offsetHeight ?? 0);
  }, [virtual, signature]);
  // Virtualiseringen (og @tanstack/react-virtual) hentes først, når en liste er
  // lang nok; korte tabeller som rytterdatabasens 50 rækker betaler intet for den.
  const virtualApi = useRef<VirtualRowsApi | null>(null);

  // ── Tastatur ──────────────────────────────────────────────────────────────
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTableSectionElement>) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const target = event.target as HTMLElement;
      // Felter (fx et tal-input i en celle) beholder deres egne piletaster.
      if (target.closest("input, select, textarea, [contenteditable]")) return;
      const cell = target.closest("td");
      const tr = cell?.closest("tr");
      if (!cell || !tr) return;
      const tbody = tr.parentElement;
      if (!tbody) return;
      const bodyRows = Array.from(tbody.querySelectorAll<HTMLTableRowElement>("tr[data-row-index]"));
      const at = bodyRows.indexOf(tr);
      const column = Array.from(tr.children).indexOf(cell);
      let next: HTMLTableRowElement | undefined;
      if (event.key === "ArrowDown") next = bodyRows[at + 1];
      else if (event.key === "ArrowUp") next = bodyRows[at - 1];
      else if (event.key === "Home") {
        if (virtual) virtualApi.current?.scrollToIndex(0);
        next = bodyRows[0];
      } else {
        if (virtual) virtualApi.current?.scrollToIndex(modelRows.length - 1);
        next = bodyRows[bodyRows.length - 1];
      }
      if (!next) return;
      event.preventDefault();
      const focusIn = (row: HTMLTableRowElement) => {
        const sameCell = row.children[column] as HTMLElement | undefined;
        const el =
          sameCell?.querySelector<HTMLElement>("a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])") ??
          row.querySelector<HTMLElement>("a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])");
        el?.focus({ preventScroll: true });
        el?.scrollIntoView?.({ block: "nearest" });
        // Den sticky overskrift dækker toppen: ryk rækken ned under den.
        const headBottom = theadRef.current?.getBoundingClientRect().bottom;
        const rowTop = row.getBoundingClientRect().top;
        if (headBottom !== undefined && rowTop < headBottom) {
          const scroller = scrollerRef.current;
          const own = scroller && scroller.scrollHeight > scroller.clientHeight;
          if (own) scroller.scrollTop -= headBottom - rowTop;
          else window.scrollBy?.(0, rowTop - headBottom);
        }
      };
      if (virtual && (event.key === "Home" || event.key === "End")) {
        // Rækken tegnes først efter rulningen; vent på netop den (højst ~10 frames).
        const target = event.key === "Home" ? 0 : modelRows.length - 1;
        let tries = 0;
        const waitForRow = () => {
          const row = tbody.querySelector<HTMLTableRowElement>(`tr[data-row-index="${target}"]`);
          if (row) focusIn(row);
          else if (++tries < 10) requestAnimationFrame(waitForRow);
        };
        requestAnimationFrame(waitForRow);
        return;
      }
      focusIn(next);
    },
    [virtual, modelRows.length],
  );

  // Én række. `measure` sættes kun af den virtualiserede krop (dynamisk højde).
  const renderRow = (index: number, measure?: (el: Element | null) => void) => {
    const row = modelRows[index];
    if (!row) return null;
    const edges = zoneEdges(zones, index);
    const original = row.original;
    return (
      <tr
        key={row.id}
        data-row-index={index}
        data-index={measure ? index : undefined}
        ref={measure}
        aria-rowindex={index + 2}
        {...mergeRowProps(zones[index] as never, (rowProps ? rowProps(original, row.index) : null) as never)}
      >
        {visibleCols.map((col) => (
          <td
            key={col.key}
            className={`${tdClass({ numeric: col.numeric, sticky: col.sticky, stickyEnd: col.stickyEnd, zone: zones[index] as never, ...edges, compact: col.compact, tight: col.tight, dense })} ${col.fold ? "hidden sm:table-cell" : ""}`}
          >
            {col.sticky
              ? renderStickyCell(col, original, row.index, foldCols)
              : col.render
                ? col.render(original, row.index)
                : original[col.key]}
          </td>
        ))}
      </tr>
    );
  };

  const titleBarNode = !titleBar
    ? null
    : typeof titleBar === "function"
      ? titleBar(null)
      : <TableTitleBar {...titleBar} columns={titleBar.columns ?? null} />;

  return (
    <div className={className} data-table-engine="tanstack">
      <div className={WRAP}>
        {titleBarNode}
        {(toolbar || viewModes) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-cz-border px-4 py-2.5">
            {toolbar}
            {viewModes && <Segmented className="ms-auto" {...viewModes} />}
          </div>
        )}
        <TableFrame mode={frameMode} scrollerRef={scrollerRef} label={label} tallViewport={boxViewport} layoutKey={`${visibleCols.map((col) => col.key).join(",")}|${modelRows.length}`}>
          <table className={TABLE} aria-label={label} aria-rowcount={ariaRowCount(modelRows.length, Boolean(empty), hasSummary)} data-sortable>
            <thead ref={theadRef}>
              <tr aria-rowindex={1}>
                {headers.map((header) => {
                  const col = colByKey.get(header.column.id);
                  if (!col) return null;
                  const sortable = typeof onSort === "function" && col.sortKey != null && header.column.getCanSort();
                  const active = sortable && header.column.getIsSorted() !== false;
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      className={`${thClass({ numeric: col.numeric, sticky: col.sticky, stickyEnd: col.stickyEnd, compact: col.compact, tight: col.tight, dense })} ${col.fold ? "hidden sm:table-cell" : ""}`}
                      aria-sort={sortable ? ariaSortFor(active, sortDir) : undefined}
                    >
                      {col.renderHeader ? (
                        col.renderHeader({ sort, sortDir, onSort, mobile: false })
                      ) : sortable ? (
                        <button
                          type="button"
                          onClick={() => onSort?.(col.sortKey as string)}
                          aria-description={t("table.sortable")}
                          className={`${SORT_BUTTON} ${col.tight === "matrix" ? "relative" : ""} ${active ? "text-cz-1" : "hover:text-cz-2"}`}
                        >
                          {col.header}
                          <span aria-hidden="true">{"\u2060"}</span>
                          <SortIndicator active={active} dir={sortDir} below={col.tight === "matrix"} />
                        </button>
                      ) : (
                        col.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <TableRowContext.Provider value={true}>
              <tbody
                onKeyDown={onKeyDown}
                className={`[&_:is(a,button):focus-visible]:outline-2 [&_:is(a,button):focus-visible]:outline-offset-2 [&_:is(a,button):focus-visible]:outline-cz-1 ${hasSummary ? SUMMARY_FOCUS_ROOM : ""}`}
              >
                {modelRows.length === 0 && empty && (
                  <tr aria-rowindex={2}>
                    <td colSpan={Math.max(1, visibleCols.length)} className="border-t border-cz-border p-4">
                      {empty}
                    </td>
                  </tr>
                )}
                {virtual ? (
                  <Suspense
                    fallback={
                      <>
                        {modelRows.slice(0, VIRTUAL_FALLBACK_ROWS).map((_, index) => renderRow(index))}
                        {modelRows.length > VIRTUAL_FALLBACK_ROWS && (
                          <tr aria-hidden="true" data-virtual-spacer="">
                            <td
                              colSpan={Math.max(1, visibleCols.length)}
                              style={{
                                height: (modelRows.length - VIRTUAL_FALLBACK_ROWS) * (dense ? 40 : ESTIMATED_ROW_PX),
                                padding: 0,
                                border: 0,
                              }}
                            />
                          </tr>
                        )}
                      </>
                    }
                  >
                    <VirtualRows
                      count={modelRows.length}
                      getKey={(index: number) => modelRows[index]?.id ?? index}
                      scrollerRef={scrollerRef}
                      scrollMargin={headHeight}
                      estimateSize={dense ? 40 : ESTIMATED_ROW_PX}
                      overscan={VIRTUAL_OVERSCAN}
                      colSpan={visibleCols.length}
                      columnsKey={visibleCols.map((col) => col.key).join(",")}
                      apiRef={virtualApi}
                      renderRow={renderRow}
                    />
                  </Suspense>
                ) : (
                  modelRows.map((_, index) => renderRow(index))
                )}
              </tbody>
            </TableRowContext.Provider>
            {hasSummary && (
              <SummaryRow
                columns={visibleCols}
                rows={data}
                label={summaryLabel}
                placement={frameMode}
                rowIndex={modelRows.length + 2}
              />
            )}
          </table>
        </TableFrame>
      </div>
      {count && <div className={COUNT}>{count}</div>}
    </div>
  );
}
