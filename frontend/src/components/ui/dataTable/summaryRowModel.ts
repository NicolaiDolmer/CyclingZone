// #9447 · Rene hjælpere til sumlinjen (SummaryRow.tsx), testet i node uden React.

/**
 * Hvor linjen står fast:
 * - "page": siden ruller; linjen står nederst på skærmen, over bundmenuen og over
 *   skinnen med tabellens scrollbar.
 * - "box": tabellens egen boks ruller; linjen står i boksens bund.
 * - "static": linjen er bare tabellens sidste række (telefonens «Fuld tabel», hvor
 *   datablokken selv er en scroll-container, og overskriften heller ikke er låst).
 */
export type SummaryPlacement = "page" | "box" | "static";

export interface SummaryColumn<Row = any, Node = any> {
  key: string;
  sticky?: boolean;
  stickyEnd?: boolean;
  numeric?: boolean;
  compact?: boolean;
  tight?: boolean | "matrix";
  fold?: boolean;
  /** Kolonnens tal i sumlinjen, regnet på de viste rækker. Udeladt = tom celle. */
  summary?: (rows: Row[]) => Node;
  [extra: string]: any;
}

/** Skinnens målte højde (TableFrame); 0 når der ingen skinne er. */
export const RAIL_HEIGHT_VAR = "--table-rail-height";

/** Er sumlinjen tændt? Kun når siden har givet en etiket, og der er rækker at lægge sammen. */
export function summaryShown(label: unknown, rowCount: number): boolean {
  return label != null && label !== false && label !== "" && rowCount > 0;
}

export function summaryBottomCss(placement: Exclude<SummaryPlacement, "static">): string {
  return placement === "page" ? `calc(var(--cz-mobile-nav-offset, 0px) + var(${RAIL_HEIGHT_VAR}, 0px))` : "0px";
}

/**
 * Deler kolonnerne i etikettens plads og tallenes celler. Etiketten står over
 * kolonnerne til og med navnet (nation + navn). Uden navnekolonne står den over den
 * første kolonne. `spanEmpty` (telefonen) lader den også brede sig over de næste
 * kolonner uden tal, så "I alt · 25 ryttere" står på én linje som på tegningen.
 * `labelled: false` giver kun tallenes celler (datablokken i telefonens «Fuld tabel»).
 */
export function summaryCells<C extends SummaryColumn>(columns: C[], { spanEmpty = false, labelled = true } = {}) {
  if (!labelled) return { labelSpan: 0, leadCount: 0, pinned: false, cells: columns };
  const nameAt = columns.findIndex((c) => c.sticky);
  const pinned = nameAt >= 0;
  const leadCount = pinned ? nameAt : 0;
  let labelSpan = Math.min(columns.length, pinned ? nameAt + 1 : 1);
  if (spanEmpty) while (labelSpan < columns.length && !columns[labelSpan].summary) labelSpan += 1;
  return { labelSpan, leadCount, pinned, cells: columns.slice(labelSpan) };
}
