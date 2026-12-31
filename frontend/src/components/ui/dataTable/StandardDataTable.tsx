// #9329 · Den færdige fælles tabel (docs/design/TABLE_STANDARD.md §7). Alle spillets
// tabeller skifter til den, én ad gangen, bag hver sin kontakt (lib/tableRegistry.ts).
//
// TanStack ejer tabellens tilstand: rækkefølge (columnOrder), synlighed
// (columnVisibility), faste kolonner (columnPinning) og sortering. Siden leverer kun
// kolonner og rækker og siger med `slot`, HVAD en kolonne er; standardrækkefølgen,
// spillerens eget valg (kontoen) og kolonnevælgeren følger med.
//
// Tre former efter RAMMENS bredde, ikke skærmens:
//   table  fra 460 px ramme på skærme over 640 px: 33 px rækker, flag + navn fast til venstre, overskrift og
//          scrollbar altid på skærmen (TableFrame)
//   phone  flag + navn + tre kolonner, ingen vandret rul (D-047)
//   full   telefonens «Fuld tabel»: navnet og tallene i hver sit lag (D-047)
import { Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MutableRefObject, ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  columnOrderingFeature,
  columnPinningFeature,
  columnVisibilityFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { lazyWithRetry } from "../../../lib/lazyWithRetry.js";
import { logEvent } from "../../../lib/logEvent.js";
import { moveBefore, moveStep, useTableColumnChoice, type LegacyColumns } from "../../../lib/tableColumnChoice.ts";
import type { TableId } from "../../../lib/tableRegistry.ts";
import { useIsMobileViewport, useMediaQuery } from "../../../hooks/useMediaQuery.ts";
import { COUNT, MOBILE_SCROLLER, SUMMARY_FOCUS_ROOM, WRAP, mergeRowProps } from "../dataTableStyles.js";
import { SORT_BUTTON, SortIndicator, ariaSortFor } from "../SortableTh.jsx";
import { TableRowContext } from "../tableRowContext.js";
import TableTitleBar from "../TableTitleBar.tsx";
import { tableControlPayload, type TitleBarColumns } from "../tableTitleBar.ts";
import { ColumnPanel, ColumnPanelReset, ColumnSaveProblem, type PanelColumn } from "./ColumnPanel.tsx";
import { SummaryRow } from "./SummaryRow.tsx";
import { summaryShown } from "./summaryRowModel.ts";
import { TableFrame, useFrameMode } from "./TableFrame.tsx";
import {
  PHONE_COLUMNS,
  ROW_PX,
  TABLE_FRAME_MIN,
  PHONE_ROW_PX,
  TOUCH_ROW_PX,
  VIRTUAL_ROWS_OVER,
  choiceColumns,
  columnProblems,
  inStandardOrder,
  isFixed,
  isLead,
  isLocked,
  phoneKeys,
  phoneOrder,
  pinnedColumns,
  sortChoices,
  viewColumnsHidden,
  viewColumnsShown,
  type StandardSlot,
} from "./standardColumns.ts";
import { sectionLayout, type SectionLayout } from "./sectionLayout.ts";
import TwoLines from "../TwoLines.tsx";
import { HEAD_TEXT, headWrap, bodyCellClass, gutter, headCellClass, pinStyle, sectionHeadClass, type Pin, type TableForm } from "./standardStyles.ts";
import { SCROLL_BOX_QUERY, ariaRowCount, assertUniqueSortKeys, frameBoxed, sortingStateFor } from "./tanstackTableModel.ts";
import { useColumnWidths } from "./useColumnWidths.ts";
import { useReorderDrag } from "./useReorderDrag.ts";
import type { VirtualRowsApi } from "./StandardVirtualRows.tsx";

const StandardVirtualRows = lazyWithRetry(() => import("./StandardVirtualRows.tsx"));

/** Rækken med den længste af hver tekst. */
function longestRows(texts: (readonly (string | null | undefined)[])[]): number[] {
  const best: { index: number; length: number }[] = [];
  texts.forEach((list, index) => list.forEach((text, i) => {
    if (text && text.length > (best[i]?.length ?? 0)) best[i] = { index, length: text.length };
  }));
  return [...new Set(best.filter(Boolean).map(({ index }) => index))];
}

/** Overskrifternes plads i rækken, og hvor de er tegnet, når de står fast (`keep`). */
function headPlaces(table: HTMLTableElement | null) {
  let end = table?.getBoundingClientRect().left ?? 0;
  return Array.from(table?.querySelectorAll<HTMLElement>("thead th[data-col-key]") ?? [], (th) => {
    const { left, right, width } = th.getBoundingClientRect();
    const start = end;
    end += width;
    const stuck = th.dataset.colKeep == null || Math.abs(left - start) <= 1 ? null : left > start ? "left" : "right";
    return { key: th.dataset.colKey ?? "", start, end, left, right, stuck, movable: th.dataset.movable != null };
  });
}

/**
 * Tastatur: et felt med fokus må ikke stå bag de faste kolonner (WCAG 2.4.11). Browseren kender
 * kun rammens kanter, så kolonnen rulles fri af navnet, handlingen og de kolonner, der altid kan ses.
 */
function showFocused(target: HTMLElement, table: HTMLTableElement | null, frame: HTMLElement | null) {
  const cell = target.closest<HTMLTableCellElement>("th, td");
  if (!table || !frame || !cell || !target.matches(":focus-visible")) return;
  const heads = Array.from(table.tHead?.rows[0]?.cells ?? []);
  const at = cell.cellIndex;
  const isPinned = (th: HTMLElement | undefined) => th?.dataset.colPin != null || th?.dataset.colKeep != null;
  if (!heads[at] || heads.length !== cell.parentElement?.children.length || isPinned(heads[at])) return;
  const fixed = (list: HTMLElement[]) => list.filter(isPinned).reduce((total, th) => total + th.getBoundingClientRect().width, 0);
  const box = frame.getBoundingClientRect();
  const from = box.left + frame.clientLeft + fixed(heads.slice(0, at));
  const to = box.left + frame.clientLeft + frame.clientWidth - fixed(heads.slice(at + 1));
  const { left, right } = cell.getBoundingClientRect();
  if (left < from || right - left > to - from) frame.scrollLeft += left - from;
  else if (right > to) frame.scrollLeft += right - to;
}

// Rækkens form er sidens egen.
type Row = any;
type RowProps = Record<string, any>;

/** `fit`: hvor trang telefonens form er. 0 = god plads, 1 = mindre luft, 2 og 3 = en kolonne færre. */
export interface CellContext {
  form: TableForm;
  fit: 0 | 1 | 2 | 3;
}

export interface StandardColumn {
  key: string;
  /** Hvad kolonnen er. Afgør pladsen i standardrækkefølgen; udeladt = efter Status, før Evner. */
  slot?: StandardSlot;
  /** Kolonnens navn som tekst: i kolonnevælgeren og for skærmlæsere. */
  sheetLabel: string;
  header?: ReactNode;
  /** Overskriften ved siden af navnet på telefonen, hvor der er plads til hele ordet. */
  phoneHeader?: string;
  render?: (row: Row, index: number, ctx: CellContext) => ReactNode;
  sortKey?: string;
  numeric?: boolean;
  compact?: boolean;
  tight?: boolean | "matrix" | "beforeMatrix";
  /** Står fast i højre kant på computer (rækkehandling, byd). */
  stickyEnd?: boolean;
  /**
   * Kan altid ses på computer: kolonnen står på sin plads og ruller med, indtil den når det faste
   * navn eller den faste kolonne til højre, og bliver så stående dér (pris, status og tid på Auktioner).
   */
  keep?: boolean;
  /** Kan ikke skjules. Navnet er altid låst. */
  locked?: boolean;
  defaultHidden?: boolean;
  wasHidden?: boolean;
  /** false: telefonen viser værdien i en anden celle (fx mærket under beløbet), så kolonnen er kun i Fuld tabel. */
  phoneColumn?: boolean;
  /** true: telefonen viser altid kolonnen (rækkens handling). Mangler der plads, viger en anden. */
  phoneAlways?: boolean;
  /** Højrestillet uden talskrift (rækkens knap). Tal bruger `numeric`. */
  alignEnd?: boolean;
  /** Gruppe med fælles «Vis alle» / «Skjul alle» i kolonnevælgeren. */
  group?: string;
  /** Kolonnens tal i sumlinjen, regnet på de viste rækker. Kræver `summaryLabel` på tabellen. */
  summary?: (rows: Row[]) => ReactNode;
  /** Kolonnen har altid plads til hele summen på én linje (tal og enhed). */
  summaryKeep?: boolean;
  /** Egen overskrift (fx to sorterbare ord). */
  renderHeader?: (ctx: { sort?: string; sortDir?: string; onSort?: (sortKey: string) => void; form: TableForm }) => ReactNode;
  [extra: string]: any;
}

/**
 * Et afsnit af rækker med sin egen linje øverst (fx en træningsgruppe). Rækkerne i `rows` står
 * i afsnittenes orden, og hvert afsnit tager de næste `rows` af dem. Hvert afsnit er sin egen
 * `<tbody>`, så skærmlæsere hører afsnittets navn sammen med rækken.
 */
export interface StandardSection {
  key: string;
  /** Afsnittets navn som tekst: det korte navn, skærmlæseren siger. */
  label: string;
  /** Antal rækker i afsnittet. */
  rows: number;
  header: (ctx: { form: TableForm }) => ReactNode;
  /** Afsnittets egne knapper, i linjens højre side. */
  actions?: ((ctx: { form: TableForm }) => ReactNode) | null;
  /** Vises, når afsnittet ingen rækker har. */
  empty?: ReactNode;
  testId?: string;
}

export interface StandardDataTableProps {
  tableId: TableId;
  /** Disable for rows with unsaved input that must stay mounted while scrolling. */
  virtualize?: boolean;
  /** En lang tabel: rækkens tekster, der kan gøre en kolonne bred (fx navn og hold). Rækken med den længste af hver er altid tegnet. */
  widest?: (row: Row) => readonly (string | null | undefined)[];
  /**
   * Er rammen for smal til alt på én linje, må celler med almindelig ombrydning (TwoLines)
   * bryde, før tabellen ruller til siden. Uden dette er hver kolonne altid så bred som sit indhold.
   */
  shrink?: boolean;
  /**
   * Til en tabel, der lige akkurat fylder rammen: kun den kolonne, der sorteres efter, får plads
   * til pilen ved siden af ordet. De andres svage pil (ved peg og fokus) står under ordet.
   */
  tightHeads?: boolean;
  /**
   * Tabellen har to tekststørrelser: den almindelige, og en mindre, der kun bruges, når kolonnerne
   * ellers ikke kan være i rammen. Siden giver den lille form med `data-[table-text=small]:`.
   * Før det prøves `data-[table-snug]:`: smallere knapper og mærker, men samme tekststørrelse.
   */
  fitText?: boolean;
  /** Kolonnerne i denne gruppe må rulle til siden: de gør aldrig teksten lille i de andre (ejer 26/12). */
  scrollGroup?: string;
  /** Så smal må rammen være, før telefonens form bruges. Kun for en tabel med få kolonner. */
  frameMin?: number;
  /** Tabellen fylder hele pladsen, også når kolonnerne er smallere (ranglisterne, ejer 23/12). */
  fill?: boolean;
  columns: StandardColumn[];
  rows: Row[];
  rowKey?: (row: Row, index: number) => string | number;
  rowZone?: ((row: Row, index: number) => string | null) | null;
  rowProps?: ((row: Row, index: number) => RowProps | null) | null;
  sort?: string;
  sortDir?: string;
  onSort?: (sortKey: string) => void;
  label?: string;
  count?: ReactNode;
  empty?: ReactNode;
  /** Rækkerne delt i afsnit med hver sin linje. Uden «Fuld tabel» og uden virtualisering. */
  sections?: readonly StandardSection[] | null;
  className?: string;
  /** Titellinjen: props til TableTitleBar, eller en funktion der får kolonnevælgeren. */
  titleBar?: ((columns: TitleBarColumns) => ReactNode) | Record<string, any> | null;
  columnGroups?: { key: string; label: string }[];
  /** Telefonens tre kolonner, indtil spilleren selv flytter noget. */
  phoneDefaults?: string[] | null;
  /** Device selection before migration, separate from the reset defaults. */
  legacyPhoneOrder?: () => string[];
  /**
   * Telefonens visninger (Overblik | Evner) som kantet skifter i titellinjen. `hidden` er de
   * kolonner, visningen ikke bruger; spillerens valg røres ikke. Computeren viser alt.
   */
  views?: TableViews | null;
  /**
   * Tænder sumlinjen nederst (TABLE_STANDARD §6) og er dens etiket. Kun computerens form:
   * den eneste side med en sumlinje, Mit hold, har sin egen tabel på telefonen.
   */
  summaryLabel?: ReactNode;
  /**
   * Alt undtagen evnerne skal kunne ses uden vandret rul (Mit hold, ejer 23/12). Er rammen for
   * smal til én linje pr. celle, sættes `data-two-lines` på tabellen (`group/table`), og siden
   * lader sine lange celler bruge to linjer ("small": også lidt mindre tekst).
   */
  twoLinesWhenNarrow?: boolean;
  /** Når den skifter, måles kolonner og tekststørrelse forfra (fx nuværende trup og næste sæson). Ikke til filtre: dér skal kolonnerne stå stille. */
  measureKey?: string;
  /** Et ældre valg på enheden, der bruges, til kontoen har et. */
  legacyColumns?: LegacyColumns | null;
  onVisibleColumns?: ((info: { viewport: string; keys: string[] }) => void) | null;
}

export interface TableViews {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Siden har selv et skift på computer, så visningens `hidden` og `shown` gælder også dér. */
  computer?: boolean;
  /** `hidden`: bruges ikke i visningen. `shown`: vises altid i den, uanset spillerens valg i en anden. */
  options: { value: string; label: string; hidden?: Iterable<string>; shown?: Iterable<string> }[];
}

type Part = "all" | "names" | "data";
type Measure = (el: Element | null) => void;

const features = tableFeatures({ rowSortingFeature, columnVisibilityFeature, columnOrderingFeature, columnPinningFeature });
const NO_ROWS: Row[] = [];
const FIRST_ROWS = 30;
const FOCUSABLE = "a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])";
const FOCUS_RING =
  "[&_:is(a,button):focus-visible]:outline-2 [&_:is(a,button):focus-visible]:outline-offset-2 [&_:is(a,button):focus-visible]:outline-cz-1";
// To linjer pr. celle: 42 px rækker, og flag og navn har samme luft til siderne som de andre.
const TWO_LINE_TABLE = "group/table [&[data-two-lines]_tbody_td]:h-[42px] pointer-coarse:[&[data-two-lines]_tbody_td]:h-[45px] [&[data-two-lines]_:is(th,td):first-child]:pl-2 [&[data-two-lines]_:is([data-cell=name],[data-col-slot=name])]:px-2 [&:is([data-two-lines=tight],[data-two-lines=small])_:is([data-cell=name],[data-col-slot=name])]:pr-1.5! [&:is([data-two-lines=tight],[data-two-lines=small])_:is(th,td):last-child]:pl-1.5 [&:is([data-two-lines=tight],[data-two-lines=small])_:is(th,td):last-child]:pr-1";
// Piletasterne ruller selve rækken frem; samme plads som SUMMARY_FOCUS_ROOM.
const ROW_FOCUS_ROOM = "[&_tr]:[scroll-margin-bottom:calc(var(--cz-mobile-nav-offset,0px)_+_6rem)]";

// Navnet forkortes aldrig (ejer 17/12). Computer: hele navnet på én linje, og kolonnen
// retter sig efter det. Telefonen: det brydes mellem ord. Fuld tabel er to lag med samme
// faste rækkehøjde, så dér er der plads til to linjer; er et navn længere, bliver kolonnen
// bredere (useNameRoom).
const NAME_BOX: Record<TableForm, string> = {
  table: "",
  phone: "min-w-24 leading-tight",
  full: "w-max min-w-24 whitespace-normal leading-tight",
};
/** Fuld tabel: navnets bredde, fra den smalleste. Den første, hvor alle navne kan være der, bruges. */
const NAME_ROOM = ["min(45cqi,12rem)", "60cqi", "75cqi"] as const;
/** To linjer navn i Fuld tabel (2 × 17,5 px). */
const TWO_LINES_PX = 36;

// Telefon (ejer 17/12): tabellen går helt ud til skærmens kanter, uden ramme i siderne og
// uden runde hjørner. Luften er sidens egen (Layouts px-4); en side med en anden luft om
// tabellen sætter `--page-gutter`.
const BLEED = "max-sm:mx-[calc(-1*var(--page-gutter,1rem))] max-sm:w-[calc(100%+2*var(--page-gutter,1rem))]";

/**
 * Rammens plads, målt på rammen selv, og formen, der følger af den: er der plads til
 * computerens form, bruges den, også på en tablet. Bredden er med, så alt, der er målt i en
 * bredde, måles igen i en anden (en drejet telefon, et foldet panel).
 */
function useFrame(ref: RefObject<HTMLElement | null>, min: number): { narrow: boolean; width: number } {
  const phoneScreen = useIsMobileViewport();
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      // 0 px = skjult (en lukket fane); behold formen.
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return { narrow: phoneScreen || (width > 0 && width < min), width };
}

/** Skriften kan ændre bredderne, når den er hentet. */
function useFontsReady(): boolean {
  const [ready, setReady] = useState(() => typeof document === "undefined" || document.fonts?.status !== "loading");
  useEffect(() => {
    let current = true;
    void document.fonts?.ready.then(() => {
      if (current) setReady(true);
    });
    return () => {
      current = false;
    };
  }, []);
  return ready;
}

/**
 * Telefonen viser tre kolonner ved siden af navnet (D-047). Er der ikke plads, får
 * kolonnerne først mindre luft; hjælper det ikke, vises en kolonne færre. Et navn, der ville
 * brydes, får også den mindre luft, før det brydes.
 */
const PHONE_STEPS = [
  { count: PHONE_COLUMNS, dense: false, fit: 0 },
  { count: PHONE_COLUMNS, dense: true, fit: 1 },
  { count: PHONE_COLUMNS - 1, dense: true, fit: 2 },
  { count: 1, dense: true, fit: 3 },
] as const;

function usePhoneFit(frameRef: RefObject<HTMLElement | null>, active: boolean, resetKey: string): (typeof PHONE_STEPS)[number] {
  const [fit, setFit] = useState({ resetKey, step: 0 });
  const step = fit.resetKey === resetKey ? fit.step : 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  useLayoutEffect(() => {
    const el = frameRef.current;
    if (!active || !el || step >= PHONE_STEPS.length - 1) return;
    const broken = () => Array.from(el.querySelectorAll<HTMLElement>("[data-name-stack]")).some((name) => (name.querySelector<HTMLElement>("[data-name-line]") ?? name).offsetHeight > 24);
    if (el.scrollWidth > el.clientWidth + 1 || (step === 0 && broken())) setFit({ resetKey, step: step + 1 });
  });
  return PHONE_STEPS[step];
}

/** Fuld tabel: den smalleste bredde, hvor intet navn fylder mere end to linjer eller stikker ud. */
function useNameRoom(layerRef: RefObject<HTMLElement | null>, active: boolean, resetKey: string): string {
  const [room, setRoom] = useState({ resetKey, step: 0 });
  const step = room.resetKey === resetKey ? room.step : 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  useLayoutEffect(() => {
    if (!active || step >= NAME_ROOM.length - 1) return;
    const names = Array.from(layerRef.current?.querySelectorAll<HTMLElement>("[data-name-stack]") ?? []);
    if (names.some((name) => name.offsetHeight > TWO_LINES_PX || name.scrollWidth > name.clientWidth + 1)) setRoom({ resetKey, step: step + 1 });
  });
  return NAME_ROOM[step];
}

export function StandardDataTable({
  tableId,
  virtualize = true,
  widest,
  shrink = false,
  fill = false,
  tightHeads = false,
  fitText = false,
  scrollGroup,
  frameMin = TABLE_FRAME_MIN,
  columns: pageColumns,
  rows,
  rowKey,
  rowZone = null,
  rowProps = null,
  sort,
  sortDir,
  onSort,
  label,
  count = null,
  empty = null,
  sections: pageSections = null,
  className = "",
  titleBar = null,
  columnGroups = [],
  phoneDefaults = null,
  legacyPhoneOrder,
  views = null,
  summaryLabel = null,
  twoLinesWhenNarrow = false,
  measureKey = "",
  legacyColumns = null,
  onVisibleColumns = null,
}: StandardDataTableProps) {
  const { t, i18n } = useTranslation("common");
  const outerRef = useRef<HTMLDivElement | null>(null);
  const { narrow, width: frameWidth } = useFrame(outerRef, frameMin);
  const touch = useMediaQuery("(pointer: coarse)");
  const [fullTable, setFullTable] = useState(false);
  const form: TableForm = !narrow ? "table" : fullTable && !pageSections?.length ? "full" : "phone";

  const columns = inStandardOrder(pageColumns);
  const signature = columns.map((c) => `${c.key}:${c.sortKey ?? ""}:${c.slot ?? ""}:${c.stickyEnd ? 1 : 0}`).join("|");
  if (import.meta.env.DEV) {
    assertUniqueSortKeys(columns, label);
    const problems = columnProblems(columns);
    if (problems.length) throw new Error(`StandardDataTable "${tableId}": ${problems.join("; ")}`);
  }

  // ── Spillerens valg ───────────────────────────────────────────────────────
  // Computeren og telefonen har hver sin standard og hvert sit valg på kontoen (ejer 17/12).
  const phoneFirst = phoneDefaults?.join(",") ?? "";
  const defaultOrder = useMemo(() => {
    const standard = columns.filter((c) => !isFixed(c)).map((c) => c.key);
    return narrow ? phoneOrder(standard, phoneFirst.split(",")) : standard;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  }, [signature, narrow, phoneFirst]);
  const [deviceOrder] = useState(() => legacyPhoneOrder?.());
  const choice = useTableColumnChoice(tableId, choiceColumns(columns), defaultOrder, {
    phone: narrow, legacy: legacyColumns,
    initialOrder: narrow && deviceOrder ? phoneOrder(defaultOrder, deviceOrder) : undefined,
  });
  const { order } = choice;
  const orderKey = order.join(",");
  const outOfView = viewColumnsHidden(views, narrow);
  if (form === "phone") for (const c of columns) if (c.phoneColumn === false) outOfView.add(c.key);
  // Spillerens valg, undtagen i en visning, der altid viser kolonnen. Det gemte valg røres ikke.
  const alwaysInView = viewColumnsShown(views, narrow);
  const hiddenByChoice = new Set([...choice.hidden].filter((key) => !alwaysInView.has(key)));
  const hiddenKey = columns
    .filter((c) => hiddenByChoice.has(c.key) || outOfView.has(c.key))
    .map((c) => c.key)
    .join(",");
  const hiddenNow = new Set(hiddenKey.split(","));

  // Måling af brugen: én hændelse pr. kontrol pr. besøg, kun kolonnens nøgle. Vis og skjul
  // logges hver gang med retningen, så det sidste valg altid kan ses.
  const logged = useRef(new Set<string>());
  const track = (control: string, item: string | null = null) => {
    const id = `${control}:${item ?? ""}`;
    if (logged.current.has(id)) return;
    logged.current.add(id);
    logEvent("table_control_used", tableControlPayload(tableId, control, item));
  };
  const saveOrder = (key: string, next: readonly string[]): Promise<boolean> => {
    track("column-move", key);
    return choice.move(key, next);
  };

  // ── TanStack ──────────────────────────────────────────────────────────────
  const defs = useMemo(
    () => columns.map((c) => ({ id: c.key, accessorFn: () => null, enableSorting: Boolean(c.sortKey) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
    [signature],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const columnPinning = useMemo(() => pinnedColumns(columns), [signature]);
  /* eslint-disable react-hooks/preserve-manual-memoization -- #9539: fundet, da #5271 udvidede ESLint til TypeScript */
  const columnVisibility = useMemo(
    () => Object.fromEntries(hiddenKey.split(",").filter(Boolean).map((key) => [key, false])),
    [hiddenKey],
  );
  /* eslint-enable react-hooks/preserve-manual-memoization */
  const columnOrder = useMemo(() => orderKey.split(","), [orderKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const sorting = useMemo(() => sortingStateFor(columns, sort, sortDir), [signature, sort, sortDir]);
  const getRowId = useCallback((row: Row, i: number) => (rowKey ? String(rowKey(row, i)) : String(i)), [rowKey]);
  const table = useTable({
    features,
    columns: defs,
    data: rows.length ? rows : NO_ROWS,
    getRowId,
    manualSorting: true,
    state: { sorting, columnVisibility, columnOrder, columnPinning },
    onSortingChange: () => {},
    onColumnVisibilityChange: () => {},
    onColumnOrderChange: () => {},
    onColumnPinningChange: () => {},
  });
  // Cellerne slår sidens AKTUELLE kolonne op, så friske closures (sammenlign, stjerne) virker.
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const shownCols = (table.getHeaderGroups()[0]?.headers ?? [])
    .map((header) => byKey.get(header.column.id))
    .filter((c): c is StandardColumn => Boolean(c));
  const modelRows = table.getRowModel().rows;
  const hasRows = modelRows.length > 0;
  const sections = pageSections?.length ? pageSections : null;
  const layout = sections ? sectionLayout(sections) : null;
  const hasSummary = form === "table" && summaryShown(summaryLabel, modelRows.length);
  const zones = modelRows.map((row) => (rowZone ? rowZone(row.original, row.index) : null));

  // ── Form og kolonner ──────────────────────────────────────────────────────
  const phoneFrameRef = useRef<HTMLDivElement | null>(null);
  const fonts = useFontsReady();
  const nameLayerRef = useRef<HTMLDivElement | null>(null);
  const nameRoom = useNameRoom(nameLayerRef, form === "full", `${frameWidth}|${fonts}|${hasRows}`);
  const { count: phoneCount, dense, fit } = usePhoneFit(phoneFrameRef, form === "phone", `${orderKey}|${hiddenKey}|${i18n.language}|${hasRows}|${frameWidth}|${fonts}`);
  const phoneFixed = shownCols.filter((c) => c.phoneAlways).map((c) => c.key);
  const onPhone = new Set([
    ...phoneFixed,
    ...phoneKeys(order.filter((key) => !phoneFixed.includes(key)), hiddenNow, Math.max(0, phoneCount - phoneFixed.length)),
  ]);
  const lead = shownCols.filter(isLead);
  const data = shownCols.filter((c) => !lead.includes(c));
  const visibleCols = form === "phone" ? [...lead, ...data.filter((c) => onPhone.has(c.key))] : shownCols;
  const visibleKeys = visibleCols.map((c) => c.key).join(",");

  const onVisibleRef = useRef(onVisibleColumns);
  useEffect(() => {
    onVisibleRef.current = onVisibleColumns;
  });
  const viewport = form === "table" ? "desktop" : form === "phone" ? "mobile" : "mobile-full";
  useEffect(() => {
    onVisibleRef.current?.({ viewport, keys: visibleKeys.split(",") });
  }, [viewport, visibleKeys]);

  // ── Rul og virtualisering ─────────────────────────────────────────────────
  const frameMode = useFrameMode();
  const boxViewport = useMediaQuery(SCROLL_BOX_QUERY);
  const boxed = form === "table" && frameBoxed(frameMode, boxViewport);
  const rowPx = form === "phone" ? PHONE_ROW_PX : form === "table" && !touch ? ROW_PX : TOUCH_ROW_PX;
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const contentKey = `${visibleKeys.split(",").sort().join()}|${i18n.language}|${fonts}|${touch}|${frameWidth}`;
  // Hvor meget tabellen har måttet klemme sig: 1 = smalle knapper og mærker, 2 = også lille tekst.
  const [squeeze, setSqueeze] = useState({ key: "", level: 0 });
  const level = fitText && form === "table" && squeeze.key === contentKey ? squeeze.level : 0;
  const smallText = level === 2;
  useColumnWidths(
    tableRef,
    form === "table",
    hasRows,
    `${contentKey}|${measureKey}|${level}|${tightHeads || touch ? sort : ""}`,
    { shrink: shrink || fill || twoLinesWhenNarrow, virtual: virtualize && rows.length > VIRTUAL_ROWS_OVER, rows: rows.length, twoLines: twoLinesWhenNarrow },
  );

  // Den lille tekst kun, hvor pladsen kræver det (ejer 23/12). Efter breddemålingen, og hver
  // gang rækker eller kolonner er nye: de kan have bragt bredere indhold.
  useLayoutEffect(() => {
    const frame = tableRef.current?.parentElement;
    if (!fitText || form !== "table" || smallText || !hasRows || !frame) return;
    const mayScroll = new Set(scrollGroup && level === 1 ? columns.filter((c) => c.group === scrollGroup).map((c) => c.key) : []);
    const outside = [...frame.querySelectorAll<HTMLElement>("thead th[data-col-key]")]
      .reduce((sum, th) => sum + (mayScroll.has(th.dataset.colKey!) ? th.offsetWidth : 0), 0);
    if (frame.scrollWidth - outside > frame.clientWidth + 1) setSqueeze({ key: contentKey, level: level + 1 });
  }, [fitText, scrollGroup, form, smallText, hasRows, contentKey, level, rows, columns]);

  // ── Flyt en kolonne i overskriften ────────────────────────────────────────
  const [message, setMessage] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    const key = refocus.current;
    refocus.current = null;
    if (!key) return;
    const th = tableRef.current?.querySelector<HTMLElement>(`th[data-col-key="${CSS.escape(key)}"]`);
    const button = th?.querySelector<HTMLElement>("button");
    button?.focus({ preventScroll: true });
    th?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Overskriften beholder ofte fokus under flytningen, så onFocus kommer ikke af sig selv.
    if (button) showFocused(button, tableRef.current, scrollerRef.current);
  }, [orderKey]);
  const moveInHeader = (key: string, next: readonly string[], keyboard: boolean) => {
    if (next.every((k, i) => k === order[i])) return;
    refocus.current = keyboard ? key : null;
    const seen = next.filter((k) => !hiddenNow.has(k));
    const text = t("table.columns.moved", {
      column: byKey.get(key)?.sheetLabel ?? key,
      position: seen.indexOf(key) + 1,
      total: seen.length,
    });
    setMessage("");
    // Skærmlæseren hører først om flytningen, når den er gemt; ellers melder fejllinjen sig.
    void saveOrder(key, next).then((ok) => {
      if (ok) setMessage(text);
    });
  };
  const drag = useReorderDrag({
    axis: "x",
    scroller: scrollerRef,
    // Kolonnens plads i rækken. En kolonne, der står fast et andet sted (`keep`), er ikke et mål,
    // og det er de kolonner, den dækker, heller ikke: man kan kun slippe der, hvor man kan se.
    slots: () => {
      const places = headPlaces(tableRef.current);
      const from = Math.max(-Infinity, ...places.filter((p) => p.stuck === "left").map((p) => p.right));
      const to = Math.min(Infinity, ...places.filter((p) => p.stuck === "right").map((p) => p.left));
      return places.filter((p) => p.movable).map((p) => {
        const middle = (p.start + p.end) / 2;
        return { key: p.key, start: p.start, end: p.end, covered: Boolean(p.stuck) || middle <= from || middle >= to };
      });
    },
    onDrop: (key, before) => moveInHeader(key, moveBefore(order, key, before), false),
  });

  // ── Celler ────────────────────────────────────────────────────────────────
  const nameId = useId();
  const pinOf = (c: StandardColumn): Pin =>
    c.slot === "name" ? "name" : isLead(c) ? "lead" : c.stickyEnd ? "end" : null;
  const keeps = (c: StandardColumn) => form === "table" && Boolean(c.keep) && !pinOf(c);
  // Telefonen: overskriften «Navn» dækker flag og navn og begynder, hvor flaget begynder.
  // #9329 (ejer 20/12): kan Nation sorteres, står dens egen trykflade over flagene som i den
  // gamle tabel, og «Navn» begynder over navnet.
  const nationSortable = typeof onSort === "function" && lead.some((c) => c.slot === "nation" && c.sortKey != null);
  // Har flaget ingen egen overskrift (`header` udeladt), gælder det samme på computeren.
  const flagCol = lead.find((c) => c.slot === "nation");
  const flagSilent = flagCol != null && flagCol.header == null;
  const overFlag =
    !flagCol || nationSortable || (form === "table" && !flagSilent) ? ""
    : form === "table" ? "relative -left-[31px]"
    : dense && form === "phone" ? "relative -left-[25px]" : "relative -left-[27px]";
  const keepEdge = (c: StandardColumn, step: -1 | 1) => {
    const next = visibleCols[visibleCols.indexOf(c) + step];
    return keeps(c) && !(next && keeps(next));
  };
  const shape = (c: StandardColumn) => ({ form, pin: pinOf(c), keep: keeps(c) ? c.key : undefined, keepStart: keepEdge(c, -1), keepEnd: keepEdge(c, 1), slot: c.slot, numeric: c.numeric, alignEnd: c.alignEnd, tight: c.tight, dense: form === "phone" && dense });

  const arrowBelow = (c: StandardColumn, active: boolean) => c.tight === "matrix" || form === "phone" || (tightHeads && !active);

  const headerRow = (cols: StandardColumn[], fixedHead: boolean) => (
    <tr aria-rowindex={1}>
      {cols.map((col) => {
        const sortable = typeof onSort === "function" && col.sortKey != null;
        const active = sortable && sort === col.sortKey;
        const movable = form === "table" && !isFixed(col);
        const head = form === "phone" && col.phoneHeader ? col.phoneHeader : col.header;
        // Tre ord eller flere ville ellers fylde tre linjer, når kolonnen er smal (ejer 23/12: højst to).
        const longHead = form === "table" && typeof head === "string" && head.trim().split(/\s+/).length > 2;
        return (
          <th
            key={col.key}
            scope="col"
            data-col-key={col.key}
            data-col-slot={col.slot}
            data-col-pin={pinOf(col) ?? undefined}
            data-col-keep={keeps(col) ? "" : undefined}
            data-movable={movable ? "" : undefined}
            aria-sort={sortable ? ariaSortFor(active, sortDir) : undefined}
            className={headCellClass({ ...shape(col), movable, dragging: drag.dragging === col.key, fixedHead })}
            style={pinStyle(shape(col))}
            // En kolonne, der står fast et andet sted, kan kun sorteres; den flyttes i kolonnevalget.
            onPointerDown={movable ? (e) => {
              if (!headPlaces(tableRef.current).some((p) => p.key === col.key && p.stuck)) drag.onPointerDown(col.key, e);
            } : undefined}
            onKeyDown={
              movable
                ? (e) => {
                    if (!e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                    e.preventDefault();
                    moveInHeader(col.key, moveStep(order, col.key, e.key === "ArrowLeft" ? -1 : 1, hiddenNow), true);
                  }
                : undefined
            }
          >
            {col.slot === "nation" && (form !== "table" || (flagSilent && !sortable)) ? (
              // Telefonen: flaget er hele kolonnen, så ordet er kun for skærmlæsere. Kan kolonnen
              // sorteres, er hele overskriften en trykflade med pilen, som i den gamle tabel.
              sortable ? (
                <button
                  type="button"
                  onClick={() => onSort?.(col.sortKey as string)}
                  aria-description={t("table.sortable")}
                  data-testid="nation-sort"
                  className={`${SORT_BUTTON} relative text-center ${active ? "text-cz-1" : "hover:text-cz-2"}`}
                >
                  {/* Usynligt ord, så trykfladen har overskriftens højde. */}
                  <span className={HEAD_TEXT}>
                    <span aria-hidden="true" className="invisible">&nbsp;</span>
                    <span className="sr-only">{col.sheetLabel}</span>
                    <SortIndicator active={active} dir={sortDir} below />
                  </span>
                </button>
              ) : (
                <span className="sr-only">{col.sheetLabel}</span>
              )
            ) : col.renderHeader ? (
              col.renderHeader({ sort, sortDir, onSort, form })
            ) : sortable ? (
              <button
                type="button"
                onClick={() => onSort?.(col.sortKey as string)}
                aria-description={movable ? `${t("table.sortable")}. ${t("table.columns.moveKeys")}` : t("table.sortable")}
                aria-keyshortcuts={movable ? "Shift+ArrowLeft Shift+ArrowRight" : undefined}
                className={`${SORT_BUTTON} ${col.slot === "name" ? overFlag : ""} ${active ? "text-cz-1" : "hover:text-cz-2"}`}
              >
                <span className={`${HEAD_TEXT} ${headWrap(typeof head === "string" ? head : col.sheetLabel)} ${longHead ? "max-w-none!" : ""}`}>
                  {longHead ? <TwoLines text={head} /> : head}
                  {/* Pilen står ved siden af ordet og kan ikke brydes ned på sin egen linje. Under ordet
                      står den kun i de smalle evnekolonner (TASTE P22) og i telefonens tre kolonner. */}
                  {!arrowBelow(col, active) && <span aria-hidden="true">{"\u2060"}</span>}
                  <SortIndicator active={active} dir={sortDir} below={arrowBelow(col, active)} />
                </span>
              </button>
            ) : (
              <span className={`${HEAD_TEXT} ${col.slot === "name" ? overFlag : ""}`}>{head}</span>
            )}
          </th>
        );
      })}
    </tr>
  );

  // eslint-disable-next-line react/display-name -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const rowRenderer = (cols: StandardColumn[], part: Part) => (index: number, measure?: Measure) => {
    const row = modelRows[index];
    if (!row) return null;
    const zone = zones[index];
    const edgeTop = Boolean(zone) && index > 0 && zones[index - 1] !== zone;
    const edgeBottom = Boolean(zone) && index < zones.length - 1 && zones[index + 1] !== zone;
    return (
      <tr
        key={row.id}
        data-row-index={index}
        data-index={measure ? index : undefined}
        ref={measure}
        aria-rowindex={layout ? layout.rowIndex(index) : index + 2}
        aria-labelledby={part === "data" ? `${nameId}-${index}` : undefined}
        {...mergeRowProps(zone as never, (rowProps ? rowProps(row.original, row.index) : null) as never)}
      >
        {cols.map((col) => {
          const content = col.render ? col.render(row.original, row.index, { form, fit: form === "phone" ? fit : 0 }) : row.original[col.key];
          const isName = col.slot === "name";
          return (
            <td
              key={col.key}
              id={isName && part === "names" ? `${nameId}-${index}` : undefined}
              data-cell={isName ? "name" : undefined}
              className={bodyCellClass({ ...shape(col), zone, edgeTop, edgeBottom })}
              style={pinStyle(shape(col))}
            >
              {isName ? (
                <div
                  className={NAME_BOX[form]}
                  style={form === "full" ? { maxWidth: nameRoom } : undefined}
                  data-name-stack={form === "table" ? undefined : ""}
                >
                  {content}
                </div>
              ) : (
                content
              )}
            </td>
          );
        })}
      </tr>
    );
  };

  // ── Tastatur ──────────────────────────────────────────────────────────────
  const virtualApi = useRef<VirtualRowsApi | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    // Felter i en celle beholder deres egne piletaster.
    if (target.closest("input, select, textarea, [contenteditable], [role='menu'], [role='listbox']")) return;
    const cell = target.closest("td");
    const tr = cell?.closest<HTMLTableRowElement>("tr[data-row-index]");
    // Hele tabellen, så piletasterne også går fra ét afsnit til det næste.
    const root = event.currentTarget.closest("table");
    if (!root || !cell || !tr) return;
    const from = Number(tr.dataset.rowIndex);
    const last = modelRows.length - 1;
    const to = event.key === "Home" ? 0 : event.key === "End" ? last : from + (event.key === "ArrowDown" ? 1 : -1);
    if (to < 0 || to > last || to === from) return;
    event.preventDefault();
    const column = Array.from(tr.children).indexOf(cell);
    let tries = 0;
    const focusRow = () => {
      const row = root.querySelector<HTMLTableRowElement>(`tr[data-row-index="${to}"]`);
      if (!row) {
        // Rækken er ikke tegnet endnu: rul til den og vent på netop den.
        if (tries === 0) virtualApi.current?.scrollToIndex(to);
        tries += 1;
        if (tries < 20) requestAnimationFrame(focusRow);
        return;
      }
      // Samme kolonne; har den intet at trykke på, så navnet (aldrig flaget).
      const el =
        row.children[column]?.querySelector<HTMLElement>(FOCUSABLE) ??
        row.querySelector<HTMLElement>(`[data-cell="name"] :is(${FOCUSABLE})`);
      if (!el) return;
      el.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
      // Den faste overskrift dækker toppen: rul rækken fri af den. Det er <th>, der står
      // fast; <thead> selv ruller med væk.
      const head = root.querySelector("thead th")?.getBoundingClientRect().bottom ?? 0;
      const top = row.getBoundingClientRect().top;
      if (top < head) (boxed ? scrollerRef.current : window)?.scrollBy(0, top - head);
    };
    focusRow();
  };

  const sectionBodies = (cols: StandardColumn[], list: readonly StandardSection[], at: SectionLayout) => {
    const renderRow = rowRenderer(cols, "all");
    // Knapperne står over de to sidste kolonner; navnet får resten.
    const actionSpan = Math.min(2, Math.max(1, cols.length - 1));
    return (
      <TableRowContext.Provider value={true}>
        {list.map((section, i) => {
          const actions = section.actions?.({ form });
          return (
            <tbody key={section.key} onKeyDown={onKeyDown} className={FOCUS_RING} data-testid={section.testId}>
              <tr aria-rowindex={at.headIndex[i]} data-section={section.key}>
                <th scope="rowgroup" abbr={section.label} colSpan={cols.length - (actions ? actionSpan : 0)} className={sectionHeadClass({ form })}>
                  {section.header({ form })}
                </th>
                {actions && <td colSpan={actionSpan} className={sectionHeadClass({ form, end: true })}>{actions}</td>}
              </tr>
              {section.rows === 0 && section.empty && (
                <tr aria-rowindex={at.headIndex[i] + 1}>
                  <td colSpan={cols.length} className="border-t border-cz-border px-4 py-2 text-xs text-cz-3">{section.empty}</td>
                </tr>
              )}
              {Array.from({ length: section.rows }, (_, n) => renderRow(at.start[i] + n))}
            </tbody>
          );
        })}
      </TableRowContext.Provider>
    );
  };

  const always = widest && virtualize && modelRows.length > VIRTUAL_ROWS_OVER ? longestRows(modelRows.map((row) => widest(row.original))) : [];
  const body = (cols: StandardColumn[], part: Part) => sections && layout ? sectionBodies(cols, sections, layout) : (
    <StandardBody
      key={form}
      cols={Math.max(1, cols.length)}
      count={modelRows.length}
      virtualize={virtualize}
      always={always}
      scroll={boxed ? "box" : "window"}
      scrollerRef={scrollerRef}
      rowPx={rowPx}
      measured={form === "phone"}
      getKey={(index) => modelRows[index]?.id ?? index}
      apiRef={part === "data" ? undefined : virtualApi}
      renderRow={rowRenderer(cols, part)}
      onKeyDown={onKeyDown}
      empty={part === "data" ? null : empty}
      summaryRoom={hasSummary}
    />
  );

  // ── Kolonnevælgeren ───────────────────────────────────────────────────────
  const inSheet = columns.filter((c) => !outOfView.has(c.key));
  const toPanel = (c: StandardColumn): PanelColumn => ({
    key: c.key,
    label: c.sheetLabel,
    locked: isLocked(c) || alwaysInView.has(c.key),
    fixed: isFixed(c),
    group: c.group,
  });
  const movableInSheet = order.map((key) => inSheet.find((c) => c.key === key)).filter((c): c is StandardColumn => Boolean(c));
  const panelColumns = [
    ...inSheet.filter((c) => isFixed(c) && !c.stickyEnd),
    ...movableInSheet,
    ...inSheet.filter((c) => c.stickyEnd),
  ].map(toPanel);
  const columnsControl: TitleBarColumns = {
    label: t("table.titleBar.columns"),
    count: form === "phone" ? visibleCols.length : inSheet.filter((c) => !hiddenByChoice.has(c.key)).length,
    total: inSheet.length,
    items: [],
    onToggle: () => {},
    panel: (
      <ColumnPanel
        columns={panelColumns}
        hidden={hiddenByChoice}
        groups={columnGroups}
        arrows={narrow || touch}
        phoneCount={narrow ? phoneCount : null}
        onToggle={(key) => {
          const show = choice.hidden.has(key);
          logEvent("table_control_used", tableControlPayload(tableId, "column", key, show));
          return choice.setHidden([key], !show);
        }}
        onToggleGroup={(group, keys, hide) => {
          logEvent("table_control_used", tableControlPayload(tableId, hide ? "column-group-hide" : "column-group-show", group, !hide));
          void choice.setHidden(keys, hide);
        }}
        onOrder={saveOrder}
        onOpen={setPanelOpen}
      />
    ),
    panelFooter: (
      <ColumnPanelReset
        canReset={choice.changed}
        onReset={() => {
          track("columns-reset");
          return choice.reset();
        }}
        problem={choice.problem}
        onRetry={choice.retry}
      />
    ),
    // «Fuld tabel» er to lag, og en afsnitslinje kan ikke deles mellem dem.
    footer: narrow && !sections
      ? { label: t("table.fullTable"), checked: fullTable, onToggle: () => setFullTable((on) => !on) }
      : null,
    view: narrow && views ? { label: views.label, value: views.value, options: views.options, onChange: views.onChange } : null,
    // #9516: alle sorterbare kolonner med hele ordet, også de skjulte (de står sidst).
    sortable: sortChoices(columns, order, hiddenByChoice),
  };
  const bar = !titleBar ? null : typeof titleBar === "function" ? (
    titleBar(columnsControl)
  ) : (
    <TableTitleBar page={tableId} {...titleBar} columns={columnsControl} />
  );

  // `relative` på tabellerne: skjult tekst til skærmlæsere (absolut placeret) bliver inde i
  // rulleområdet. Uden den gør den siden bredere end skærmen i Safari.
  const tableProps = {
    "aria-label": label,
    "aria-rowcount": layout ? layout.total : ariaRowCount(modelRows.length, Boolean(empty), hasSummary),
  };
  const layoutKey = `${visibleKeys}|${modelRows.length}`;
  const pageHead = frameMode === "page";
  return (
    <div ref={outerRef} className={`@container w-full ${BLEED} ${className}`} data-table-engine="standard" data-table-form={form} data-table-text={smallText ? "small" : undefined} data-table-snug={level > 0 ? "" : undefined}>
      <div className={`${WRAP} max-sm:rounded-none max-sm:border-x-0 ${form === "table" ? (fill ? "w-full" : "w-fit min-w-[min(100%,40rem)] max-w-full") : ""}`}>
        {/* Titellinjen må ikke gøre rammen bredere end tabellen (w-0 min-w-full). */}
        {bar && <div className="w-0 min-w-full">{bar}</div>}
        {!panelOpen && (
          <div className="w-0 min-w-full">
            <ColumnSaveProblem problem={choice.problem} onRetry={choice.retry} className="border-b border-cz-border px-4" />
          </div>
        )}
        {form === "table" && (
          <div ref={wrapRef} className="relative" onFocus={(e) => showFocused(e.target, tableRef.current, scrollerRef.current)}>
            <TableFrame mode={frameMode} scrollerRef={scrollerRef} label={label} tallViewport={boxViewport} layoutKey={layoutKey}>
              <table ref={tableRef} className={`relative ${shrink ? "w-auto" : "w-max"} min-w-full border-collapse ${twoLinesWhenNarrow ? TWO_LINE_TABLE : ""}`} data-sortable {...tableProps}>
                <thead>{headerRow(visibleCols, true)}</thead>
                {body(visibleCols, "all")}
                {hasSummary && (
                  <SummaryRow
                    columns={visibleCols.map((c) => ({ ...c, sticky: c.slot === "name" }))}
                    rows={rows}
                    label={summaryLabel}
                    placement={frameMode}
                    rowIndex={modelRows.length + 2}
                    spaceOf={(c) => gutter(shape(c as StandardColumn))}
                  />
                )}
              </table>
            </TableFrame>
            {drag.drop && (
              <div
                aria-hidden="true"
                data-testid="column-drop-line"
                className="pointer-events-none absolute inset-y-0 z-table-corner w-0.5 -translate-x-1/2 bg-cz-1"
                // eslint-disable-next-line react-hooks/refs -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
                style={{ left: drag.drop.at - (wrapRef.current?.getBoundingClientRect().left ?? 0) }}
              />
            )}
          </div>
        )}
        {form === "phone" && (
          <div ref={phoneFrameRef} className={MOBILE_SCROLLER}>
            <table className="relative w-full border-collapse" data-sortable {...tableProps}>
              <thead>{headerRow(visibleCols, true)}</thead>
              {body(visibleCols, "all")}
            </table>
          </div>
        )}
        {form === "full" && (
          <div className="flex">
            <div ref={nameLayerRef} className="flex-none border-r border-cz-border">
              <table className="relative border-collapse" data-sortable {...tableProps}>
                <thead>{headerRow(lead, pageHead)}</thead>
                {body(lead, "names")}
              </table>
            </div>
            <div className="min-w-0 flex-1">
              <TableFrame mode={frameMode} scrollerRef={scrollerRef} label={t("table.moreRight")} tallViewport={false} layoutKey={layoutKey}>
                <table className="relative w-max min-w-full border-collapse" data-sortable {...tableProps}>
                  <thead>{headerRow(data, pageHead)}</thead>
                  {body(data, "data")}
                </table>
              </TableFrame>
            </div>
          </div>
        )}
      </div>
      <div role="status" className="sr-only">
        {message}
      </div>
      {count && <div className={`${COUNT} max-sm:px-4`}>{count}</div>}
    </div>
  );
}

interface StandardBodyProps {
  virtualize: boolean;
  always: readonly number[];
  cols: number;
  count: number;
  scroll: "window" | "box";
  scrollerRef: RefObject<HTMLDivElement | null>;
  rowPx: number;
  measured: boolean;
  getKey: (index: number) => string | number;
  apiRef?: MutableRefObject<VirtualRowsApi | null>;
  renderRow: (index: number, measure?: Measure) => ReactNode;
  onKeyDown: (event: KeyboardEvent<HTMLTableSectionElement>) => void;
  empty: ReactNode;
  /** En fast sumlinje dækker bunden: en række med fokus skal stå fri af den. */
  summaryRoom: boolean;
}

function StandardBody({ virtualize, always, cols, count, scroll, scrollerRef, rowPx, measured, getKey, apiRef, renderRow, onKeyDown, empty, summaryRoom }: StandardBodyProps) {
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const firstRows = (n: number) => Array.from({ length: n }, (_, index) => renderRow(index));
  return (
    <TableRowContext.Provider value={true}>
      <tbody ref={bodyRef} onKeyDown={onKeyDown} className={summaryRoom ? `${FOCUS_RING} ${SUMMARY_FOCUS_ROOM} ${ROW_FOCUS_ROOM}` : FOCUS_RING}>
        {count === 0 && empty && (
          <tr aria-rowindex={2}>
            <td colSpan={cols} className="border-t border-cz-border p-4">
              {/* Beskeden følger rammen, og dens længde gør ikke tabellen bredere. */}
              <div className="contain-inline-size sticky left-4 w-full max-w-[calc(100cqi-2rem-2px)]">{empty}</div>
            </td>
          </tr>
        )}
        {virtualize && count > VIRTUAL_ROWS_OVER ? (
          <Suspense
            fallback={
              <>
                {firstRows(FIRST_ROWS)}
                <tr aria-hidden="true" data-virtual-spacer="">
                  <td colSpan={cols} style={{ height: (count - FIRST_ROWS) * rowPx, padding: 0, border: 0 }} />
                </tr>
              </>
            }
          >
            <StandardVirtualRows
              count={count}
              getKey={getKey}
              scroll={scroll}
              scrollerRef={scrollerRef}
              bodyRef={bodyRef}
              rowPx={rowPx}
              measured={measured}
              colSpan={cols}
              always={always}
              apiRef={apiRef}
              renderRow={renderRow}
            />
          </Suspense>
        ) : (
          firstRows(count)
        )}
      </tbody>
    </TableRowContext.Provider>
  );
}
