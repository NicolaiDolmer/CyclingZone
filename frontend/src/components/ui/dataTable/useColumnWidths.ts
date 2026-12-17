// #9329 · Kolonnernes bredde: efter indhold, men stabil. En kolonne bliver aldrig
// smallere, mens man søger, sorterer eller ruller, så tallene ikke hopper under øjnene.
// Den må gerne blive bredere, når der kommer bredere indhold. `resetKey` (kolonner,
// sprog, form) starter forfra. Er tabellen tom et øjeblik (en søgning henter), holdes
// bredderne uden at blive målt.
//
// Samtidig måles flaget, så navnet kan låses lige til højre for det (--table-lead).
import { useLayoutEffect, useRef, type RefObject } from "react";

export const LEAD_VAR = "--table-lead";

export function useColumnWidths(tableRef: RefObject<HTMLTableElement | null>, enabled: boolean, hasRows: boolean, resetKey: string): void {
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
    const now = heads.map((th) => Math.ceil(th.getBoundingClientRect().width));
    heads.forEach((th, i) => {
      const key = th.dataset.colKey ?? "";
      const width = Math.max(now[i], widths.get(key) ?? 0);
      widths.set(key, width);
      if (enabled && th.style.minWidth !== `${width}px`) th.style.minWidth = `${width}px`;
    });
    const lead = heads[0].dataset.colSlot === "nation" ? widths.get(heads[0].dataset.colKey ?? "") ?? 0 : 0;
    const value = `${lead}px`;
    if (table.style.getPropertyValue(LEAD_VAR) !== value) table.style.setProperty(LEAD_VAR, value);
  });
}
