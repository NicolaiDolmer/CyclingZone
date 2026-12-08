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


/**
 * aria-rowcount for tabellen: overskriftsrækken + datarækkerne (eller den ene
 * tomme-/indlæsningsrække). Sættes altid, ikke kun ved virtualisering, så
 * skærmlæsere får de samme tal uanset listens længde (#9074 tjekliste F).
 */
export function ariaRowCount(rowCount: number, hasEmptyRow: boolean): number {
  return 1 + (rowCount > 0 ? rowCount : hasEmptyRow ? 1 : 0);
}
