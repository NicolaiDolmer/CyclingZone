// #8501 (ejer 25/12, D1): resultatlisten i v6 viser top 10 og derefter managerens egne ryttere
// med deres rigtige placering, også udgåede. "Vis alle" åbner hele listen. Ren model uden React.
import { rowTeamId, type ResultsControlsRow } from "./resultsControlsModel.ts";

export const RESULT_TOP_COUNT = 10;

export interface ResultListInput<R, D> {
  rows: readonly R[];
  dnfRows: readonly D[];
  ownTeamId: string | number | null | undefined;
  /** Spilleren har trykket "Vis alle". */
  expanded: boolean;
  /** En søgning eller et filter er slået til: så står alle fund. */
  filtering: boolean;
  limit?: number;
}

export interface ResultListView<R, D> {
  /** Foldet liste: top 10. Ellers hele listen. */
  rows: R[];
  /** Udgåede i selve listen (kun når den ikke er foldet). */
  dnfRows: D[];
  /** Egne ryttere uden for top 10, i rækkefølge, og egne udgåede. Kun når listen er foldet. */
  ownRows: R[];
  ownDnfRows: D[];
  collapsed: boolean;
  /** Der er mindst én række, som kun "Vis alle" viser. */
  collapsible: boolean;
}

export function resultListView<R extends ResultsControlsRow, D extends ResultsControlsRow>(
  { rows, dnfRows, ownTeamId, expanded, filtering, limit = RESULT_TOP_COUNT }: ResultListInput<R, D>,
): ResultListView<R, D> {
  const own = (row: ResultsControlsRow) => ownTeamId != null && rowTeamId(row) === String(ownTeamId);
  const ownRows = rows.slice(limit).filter(own);
  const ownDnfRows = dnfRows.filter(own);
  const hidden = Math.max(0, rows.length - limit) + dnfRows.length - ownRows.length - ownDnfRows.length;
  const collapsible = !filtering && hidden > 0;
  if (!collapsible || expanded) return { rows: [...rows], dnfRows: [...dnfRows], ownRows: [], ownDnfRows: [], collapsed: false, collapsible };
  return { rows: rows.slice(0, limit), dnfRows: [], ownRows, ownDnfRows, collapsed: true, collapsible };
}

/** Hvor egne etapeplaceringer står: samlet i listen, eller i kortet "Din dag" øverst eller nederst i spalten. */
export type OwnRidersPlace = "list" | "top" | "bottom";

/**
 * Kortet "Din dag" vises, når etapens liste ikke selv har egne ryttere samlet, så de aldrig er sværere
 * at finde: øverst ved hele feltet eller et andet hold, nederst under en søgning, så intet andet flytter sig.
 */
export function ownRidersPlace<R extends ResultsControlsRow, D extends ResultsControlsRow>(
  { allRows, dnfRows, ownTeamId, expanded, filtering, chosenTeamId, limit = RESULT_TOP_COUNT }:
  { allRows: readonly R[]; dnfRows: readonly D[]; ownTeamId: string | number | null | undefined; expanded: boolean; filtering: boolean; chosenTeamId: string | number | null | undefined; limit?: number },
): OwnRidersPlace {
  if (ownTeamId == null) return "list";
  if (chosenTeamId != null) return String(chosenTeamId) !== String(ownTeamId) ? "top" : filtering ? "bottom" : "list";
  const full = resultListView({ rows: allRows, dnfRows, ownTeamId, expanded, filtering: false, limit });
  if (!full.collapsed && full.collapsible) {
    const own = (row: ResultsControlsRow) => rowTeamId(row) === String(ownTeamId);
    const allAtTop = allRows.some(own) && !allRows.slice(limit).some(own) && !dnfRows.some(own);
    if (!allAtTop) return "top";
  }
  return filtering ? "bottom" : "list";
}

/** Navnet i to dele, så flaget følger første ord og DIG-mærket sidste ord, når et langt navn bryder. */
export function splitNameForWrap(name: string): { first: string; middle: string; last: string } {
  const parts = name.match(/[^\s-]+[\s-]*/g) ?? [name];
  if (parts.length < 2) return { first: name, middle: "", last: "" };
  return { first: parts[0], middle: parts.slice(1, -1).join(""), last: parts[parts.length - 1] };
}
