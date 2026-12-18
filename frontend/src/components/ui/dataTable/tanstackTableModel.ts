// #9074 · Rene hjælpere til TanstackDataTable (testet i node uden React).

/** Over så mange rækker tegnes kun de synlige (+ overscan). */
export const VIRTUALIZE_ROW_THRESHOLD = 100;

/** Skal listen virtualiseres? Kun når tabel-boksen selv scroller. */
export function shouldVirtualize(mode: "auto" | boolean, rowCount: number, hasScrollBox: boolean): boolean {
  if (!hasScrollBox || mode === false) return false;
  if (mode === true) return true;
  return rowCount > VIRTUALIZE_ROW_THRESHOLD;
}

/** Polstringen over og under de tegnede rækker (px). */
export function virtualPadding(items: { start: number; end: number }[], totalSize: number, scrollMargin = 0) {
  if (items.length === 0) return { top: 0, bottom: 0 };
  return {
    top: Math.max(0, items[0].start - scrollMargin),
    bottom: Math.max(0, totalSize - (items[items.length - 1].end - scrollMargin)),
  };
}

/**
 * sortKeys der står på mere end én kolonne. Kolonnesættet må ikke have dubletter:
 * så ville kun den første kolonne blive markeret som sorteret (aria-sort og pil),
 * mens den anden sorterer listen uden at vise det (#9074 tjekliste C).
 */
export function duplicateSortKeys(columns: { sortKey?: string }[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const { sortKey } of columns) {
    if (!sortKey) continue;
    if (seen.has(sortKey)) dupes.add(sortKey);
    seen.add(sortKey);
  }
  return [...dupes];
}

/** Afvis et kolonnesæt med dublet-sortKeys (kastes i udvikling, så fejlen ses før merge). */
export function assertUniqueSortKeys(columns: { sortKey?: string }[], label?: string): void {
  const dupes = duplicateSortKeys(columns);
  if (dupes.length > 0) {
    throw new Error(
      `TanstackDataTable "${label ?? "(uden label)"}": sortKey ${JSON.stringify(dupes)} står på flere kolonner. ` +
        "Hver sortKey må kun eje én kolonne.",
    );
  }
}

/** TanStacks sorteringstilstand fra sidens (sort, sortDir); kolonne-id = kolonnens key. */
export function sortingStateFor(columns: { key: string; sortKey?: string }[], sort: string | undefined, sortDir: string | undefined) {
  const col = sort == null ? null : columns.find((c) => c.sortKey === sort);
  return col ? [{ id: col.key, desc: sortDir === "desc" }] : [];
}


// ── #9329 · Tabelstandarden (TASTE P25, låst 9/12 med B) ──────────────────────

/** Computerens kolonner: `mobileOnly` findes kun på telefonen (#9011, samme regel som DataTable.jsx). */
export function desktopColumns<T extends { mobileOnly?: boolean }>(columns: T[]): T[] {
  return columns.filter((c) => !c.mobileOnly);
}

/**
 * Rammens rulle-form.
 * - "page": siden ruller som én flade; tabellen ruller kun vandret
 *   (single-axis scroll container), overskriften følger siden, og skinnen med
 *   scrollbaren står fast nederst på skærmen (ejerens valg B).
 * - "box": fallback i browsere uden single-axis (Safari, iPhone, Firefox):
 *   tabellens boks måles fra sin egen top, så bunden står på skærmen.
 */
export type FrameMode = "page" | "box";

export const SINGLE_AXIS_QUERY = "named-feature(single-axis-scroll-container)";

export function frameModeFor(supports: ((condition: string) => boolean) | null | undefined): FrameMode {
  try {
    return supports?.(SINGLE_AXIS_QUERY) ? "page" : "box";
  } catch {
    // catch-ok: en browser der ikke kender named-feature() kaster i CSS.supports.
    return "box";
  }
}

/**
 * Skal skinnen (den faste scrollbar nederst) vises? Kun i "page"-formen, og kun
 * når tabellen faktisk er bredere end rammen (ellers er der intet at rulle).
 */
/** Viewporte hvor fallback-boksen må rulle lodret (desktop/tablet, 6+ rækker).
 * Lavere skærme (telefon på tværs) ruller siden; boksen må ikke fange dem (PAGE_TEMPLATES). */
export const SCROLL_BOX_QUERY = "(min-width: 641px) and (min-height: 600px)";

/** Fallback-boksen får kun lodret rul og målt højde på høje nok skærme. */
export function frameBoxed(mode: FrameMode, tallViewport: boolean): boolean {
  return mode === "box" && tallViewport;
}

export function showRail(mode: FrameMode, scrollWidth: number, clientWidth: number): boolean {
  return mode === "page" && scrollWidth - clientWidth > 1;
}

/**
 * Boksens højde i fallback-formen: skærmens højde minus rammens målte top
 * (afstanden fra dokumentets top) og bundmenuen. Erstatter den faste
 * `--table-sticky-offset: 240px`, som er rodårsagen til, at scrollbaren lå under
 * skærmkanten på Auktioner (#9329). Mindst MIN_BOX_PX, så en ramme langt nede på
 * siden stadig viser et par rækker.
 */
export const MIN_BOX_PX = 240;
export function boxMaxHeightCss(frameTop: number | null | undefined): string {
  const top = typeof frameTop === "number" && Number.isFinite(frameTop) && frameTop > 0 ? Math.round(frameTop) : 0;
  return `max(${MIN_BOX_PX}px, calc(100dvh - ${top}px - var(--cz-mobile-nav-offset, 0px)))`;
}

// ── Kolonnearket (TASTE P25 punkt 5) ─────────────────────────────────────────

export interface SheetColumn {
  key: string;
  /** Tekst i arket (kolonnens header er ofte en node). */
  label: string;
  /** Gruppe i arket (fx "Rytter", "Niveau", "Evner"). Udeladt = "Andet". */
  group?: string;
  /** Kan ikke slås fra (navnet og sidens rækkehandling). */
  locked?: boolean;
}

export interface SheetGroup {
  key: string;
  items: { key: string; label: string; checked: boolean; disabled: boolean }[];
  /** Alle valgbare kolonner i gruppen vises. */
  allShown: boolean;
  /** Ingen valgbare kolonner i gruppen vises. */
  allHidden: boolean;
}

export const OTHER_GROUP = "other";

/** Arkets grupper i kolonnernes rækkefølge (første forekomst afgør gruppens plads). */
export function columnSheetGroups(columns: SheetColumn[], hidden: ReadonlySet<string>): SheetGroup[] {
  const groups = new Map<string, SheetGroup>();
  for (const col of columns) {
    const key = col.group || OTHER_GROUP;
    let group = groups.get(key);
    if (!group) {
      group = { key, items: [], allShown: true, allHidden: true };
      groups.set(key, group);
    }
    const checked = col.locked ? true : !hidden.has(col.key);
    group.items.push({ key: col.key, label: col.label, checked, disabled: Boolean(col.locked) });
    if (!col.locked) {
      if (checked) group.allHidden = false;
      else group.allShown = false;
    }
  }
  return [...groups.values()];
}

/** "N/M" i kolonneknappen: viste ud af alle (låste tæller med, de vises altid). */
export function columnCounts(columns: SheetColumn[], hidden: ReadonlySet<string>): { count: number; total: number } {
  const count = columns.filter((c) => c.locked || !hidden.has(c.key)).length;
  return { count, total: columns.length };
}

/** Nyt skjult-sæt efter «Vis alle» / «Skjul alle» i én gruppe. Låste kolonner skjules aldrig. */
export function setGroupHidden(
  columns: SheetColumn[],
  hidden: ReadonlySet<string>,
  group: string,
  hide: boolean,
): Set<string> {
  const next = new Set(hidden);
  for (const col of columns) {
    if ((col.group || OTHER_GROUP) !== group || col.locked) continue;
    if (hide) next.add(col.key);
    else next.delete(col.key);
  }
  return next;
}

/** Låste kolonner må aldrig stå i det skjulte sæt (fx et gammelt valg på enheden). */
export function withoutLocked(columns: SheetColumn[], hidden: ReadonlySet<string>): Set<string> {
  const locked = new Set(columns.filter((c) => c.locked).map((c) => c.key));
  return new Set([...hidden].filter((key) => !locked.has(key)));
}

/**
 * aria-rowcount for tabellen: overskriftsrækken + datarækkerne (eller den ene
 * tomme-/indlæsningsrække). Sættes altid, ikke kun ved virtualisering, så
 * skærmlæsere får de samme tal uanset listens længde (#9074 tjekliste F).
 * Sumlinjen (#9447) tæller med som den sidste række.
 */
export function ariaRowCount(rowCount: number, hasEmptyRow: boolean, hasSummary = false): number {
  return 1 + (rowCount > 0 ? rowCount : hasEmptyRow ? 1 : 0) + (hasSummary ? 1 : 0);
}
