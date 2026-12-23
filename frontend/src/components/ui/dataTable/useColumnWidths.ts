// #9329 · Kolonnernes bredde: efter indhold, men stabil. En kolonne bliver aldrig
// smallere, mens man søger, sorterer eller ruller, så tallene ikke hopper under øjnene.
// Den må gerne blive bredere, når der kommer bredere indhold. `resetKey` (kolonner,
// sprog, form) starter forfra. Er tabellen tom et øjeblik (en søgning henter), holdes
// bredderne uden at blive målt.
//
// Samtidig måles placeringen, ændringen og flaget, så navnet kan låses lige til højre for dem.
import { useLayoutEffect, useRef, type RefObject } from "react";
import { withoutSums } from "./summaryRowModel.ts";

/** Navnets afstand til venstre kant (placering + ændring + flag). */
export const LEAD_VAR = "--table-lead";
/** Flagets afstand til venstre kant (placering + ændring). */
export const NATION_VAR = "--table-nation";
/** Ændringens afstand til venstre kant (placeringen). */
export const RANK_VAR = "--table-rank";

export function useColumnWidths(tableRef: RefObject<HTMLTableElement | null>, enabled: boolean, hasRows: boolean, resetKey: string, exact = false): void {
  const held = useRef<{ resetKey: string; widths: Map<string, number> }>({ resetKey: "", widths: new Map() });
  // Uden afhængigheder med vilje: enhver tegning kan have bragt bredere indhold.
  useLayoutEffect(() => {
    const table = tableRef.current;
    const heads = table ? Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th[data-col-key]")) : [];
    if (!table || !heads.length) return;
    if (!enabled || held.current.resetKey !== resetKey) {
      for (const th of heads) th.style.minWidth = "";
      held.current = { resetKey, widths: new Map() };
    }
    if (enabled && !hasRows) return;
    const { widths } = held.current;
    // Læs alt først, skriv bagefter: ét layout i stedet for ét pr. kolonne.
    // Uden sumlinjens tal: de kræver selv deres plads og må ikke låse kolonnen bredere end rækkerne.
    let now: number[] = [];
    withoutSums(table, () => {
      // `exact`: hele pixels rundet op på 20 kolonner gør en tabel, der lige passer, 3-4 px bredere
      // end sin ramme, og så kommer der en scrollbar uden noget at rulle til.
      now = heads.map((th) => (exact ? Math.floor(th.getBoundingClientRect().width * 64) / 64 : Math.ceil(th.getBoundingClientRect().width)));
    });
    heads.forEach((th, i) => {
      const key = th.dataset.colKey ?? "";
      const width = Math.max(now[i], widths.get(key) ?? 0);
      widths.set(key, width);
      if (enabled && th.style.minWidth !== `${width}px`) th.style.minWidth = `${width}px`;
    });
    const widthOf = (slot: string) => widths.get(heads.find((th) => th.dataset.colSlot === slot)?.dataset.colKey ?? "") ?? 0;
    const rank = widthOf("rank");
    const nation = rank + widthOf("rank_change");
    for (const [name, px] of [[RANK_VAR, rank], [NATION_VAR, nation], [LEAD_VAR, nation + widthOf("nation")]] as const) {
      if (table.style.getPropertyValue(name) !== `${px}px`) table.style.setProperty(name, `${px}px`);
    }
  });
}
