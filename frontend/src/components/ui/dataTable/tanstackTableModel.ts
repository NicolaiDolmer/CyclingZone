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

/** TanStacks sorteringstilstand fra sidens (sort, sortDir); kolonne-id = kolonnens key. */
export function sortingStateFor(columns: { key: string; sortKey?: string }[], sort: string | undefined, sortDir: string | undefined) {
  const col = sort == null ? null : columns.find((c) => c.sortKey === sort);
  return col ? [{ id: col.key, desc: sortDir === "desc" }] : [];
}

