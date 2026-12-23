// #9329 · Kolonnernes bredde: efter indhold, men stabil. En kolonne bliver aldrig
// smallere, mens man søger, sorterer eller ruller, så tallene ikke hopper under øjnene.
// Den må gerne blive bredere, når der kommer bredere indhold. `resetKey` (kolonner,
// sprog, form) starter forfra. Er tabellen tom et øjeblik (en søgning henter), holdes
// bredderne uden at blive målt.
//
// Samtidig måles placeringen, ændringen og flaget, så navnet kan låses lige til højre for dem.
import { useLayoutEffect, useRef, type RefObject } from "react";

/** Navnets afstand til venstre kant (placering + ændring + flag). */
export const LEAD_VAR = "--table-lead";
/** Flagets afstand til venstre kant (placering + ændring). */
export const NATION_VAR = "--table-nation";
/** Ændringens afstand til venstre kant (placeringen). */
export const RANK_VAR = "--table-rank";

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
    // Hele px, så en fast kolonne dækker helt, når de andre ruller ind under den. Fylder tabellen
    // lige akkurat rammen, bruges den præcise bredde (browseren regner i 1/64 px): rundet op ville
    // 18 kolonner gøre den op til 18 px for bred.
    const exact = heads.map((th) => th.getBoundingClientRect().width);
    const whole = exact.map(Math.ceil);
    const room = table.parentElement?.clientWidth ?? 0;
    const sum = (list: number[]) => list.reduce((total, width) => total + width, 0);
    const fitsExactly = sum(exact) <= room + 0.5 && sum(whole) > room;
    const now = fitsExactly ? exact.map((width) => Math.floor(width * 64) / 64) : whole;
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
