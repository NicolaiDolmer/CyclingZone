// #9329 · Kolonnernes bredde: efter indhold, men stabil. En kolonne bliver aldrig
// smallere, mens man søger, sorterer eller ruller, så tallene ikke hopper under øjnene.
// Den må gerne blive bredere, når der kommer bredere indhold. `resetKey` (kolonner,
// sprog, form) starter forfra. Er tabellen tom et øjeblik (en søgning henter), holdes
// bredderne uden at blive målt.
//
// I en tabel, der må krympe (`shrink`), kan bredderne fra tidligere rækker holde den bredere end
// rammen, selv om de nye rækker kan være der. Så måles der forfra, i stedet for at den ruller
// uden grund. Er det kun rækkernes antal, der er ændret (en søgning), eller tegnes kun de synlige
// rækker (`virtual`), sker det kun, når tabellen derved passer: ellers ville kolonnerne hoppe.
//
// Skal tabellen rulle, vises kun hele kolonner fra start (ejer 23/12): den kolonne, kanten eller
// en fast kolonne ville skære over, skubbes helt ud, og dens plads bliver luft mellem de andre.
//
// Samtidig måles placeringen, ændringen og flaget, så navnet kan låses lige til højre for dem.
import { useLayoutEffect, useRef, type RefObject } from "react";

/** Navnets afstand til venstre kant (placering + ændring + flag). */
export const LEAD_VAR = "--table-lead";
/** Flagets afstand til venstre kant (placering + ændring). */
export const NATION_VAR = "--table-nation";
/** Ændringens afstand til venstre kant (placeringen). */
export const RANK_VAR = "--table-rank";

/** En kolonne, der altid kan ses: dens afstand til hver side, når den bliver stående. */
export const keepVar = (key: string, side: "left" | "right"): string => `--table-keep-${side}-${key}`;

/** Fordeler pladsen fra den kolonne, der ellers ville blive skåret over, på kolonnerne før den. */
function airFor(heads: HTMLElement[], widths: Map<string, number>, room: number): Map<string, number> {
  const air = new Map<string, number>();
  const keys = heads.map((th) => th.dataset.colKey ?? "");
  const width = (i: number) => widths.get(keys[i]) ?? 0;
  if (keys.reduce((total, _, i) => total + width(i), 0) <= room + 0.5) return air;
  const last = heads.length - 1;
  const fixedEnd = heads[last].dataset.colPin === "end";
  // Kolonner, der altid kan ses, står i højre side, indtil deres egen plads er rullet frem.
  let edge = room - (fixedEnd ? width(last) : 0) - heads.reduce((total, th, i) => total + (th.dataset.colKeep != null ? width(i) : 0), 0);
  let left = 0;
  let cut = 0;
  for (; cut < heads.length; cut += 1) {
    if (heads[cut].dataset.colKeep != null) edge += width(cut);
    if (left + width(cut) > edge + 0.5) break;
    left += width(cut);
  }
  // De faste kolonner forrest beholder deres bredde, så navnet ikke flytter sig.
  const loose = keys.filter((_, i) => i < cut && !heads[i].dataset.colSlot?.match(/^(rank|rank_change|nation|name)$/));
  const spare = Math.floor(edge - left);
  if (spare < 1 || !loose.length) return air;
  loose.forEach((key, i) => air.set(key, Math.floor(spare / loose.length) + (i < spare % loose.length ? 1 : 0)));
  return air;
}

export function useColumnWidths(tableRef: RefObject<HTMLTableElement | null>, enabled: boolean, hasRows: boolean, resetKey: string, { shrink = false, virtual = false, rows = 0 } = {}): void {
  const held = useRef<{ resetKey: string; widths: Map<string, number>; air: Map<string, number>; total: number; rows: number; order: string; room: number }>({ resetKey: "", widths: new Map(), air: new Map(), total: 0, rows: 0, order: "", room: 0 });
  // Uden afhængigheder med vilje: enhver tegning kan have bragt bredere indhold.
  useLayoutEffect(() => {
    const table = tableRef.current;
    const heads = table ? Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th[data-col-key]")) : [];
    if (!table || !heads.length) return;
    if (!enabled || held.current.resetKey !== resetKey) {
      for (const th of heads) th.style.minWidth = "";
      held.current = { resetKey, widths: new Map(), air: new Map(), total: 0, rows, order: "", room: 0 };
    }
    if (enabled && !hasRows) return;
    // Læs alt først, skriv bagefter: ét layout i stedet for ét pr. kolonne.
    // Hele px, så en fast kolonne dækker helt, når de andre ruller ind under den. Fylder tabellen
    // lige akkurat rammen, bruges den præcise bredde (browseren regner i 1/64 px): rundet op ville
    // 18 kolonner gøre den op til 18 px for bred.
    const keyOf = (th: HTMLElement) => th.dataset.colKey ?? "";
    const measure = () => heads.map((th) => th.getBoundingClientRect().width);
    const sum = (list: number[]) => list.reduce((total, width) => total + width, 0);
    const frame = table.parentElement;
    const room = frame?.clientWidth ?? 0;
    // En smallere tabel under målingen må ikke flytte det sted, spilleren har rullet hen til.
    const at = frame?.scrollLeft ?? 0;
    const order = heads.map(keyOf).join();
    let exact = measure();
    if (held.current.air.size) {
      const { widths, air } = held.current;
      const same = (th: HTMLElement, i: number) => Math.abs(exact[i] - (widths.get(keyOf(th)) ?? 0) - (air.get(keyOf(th)) ?? 0)) <= 0.5;
      // Står alt som sidst, er der intet at gøre (en auktions ur tegner hvert sekund).
      if (rows === held.current.rows && order === held.current.order && room === held.current.room && heads.every(same)) return;
      // Luften fra sidst er ikke indhold: tag den af, før der måles igen.
      for (const th of heads) th.style.minWidth = `${widths.get(keyOf(th)) ?? 0}px`;
      exact = measure();
    }
    // Kun når indholdet er ændret siden sidst, så en tabel, der skal rulle, ikke måles hver gang.
    const grown = Math.abs(sum(exact) - held.current.total) > 1;
    if (enabled && shrink && held.current.widths.size && sum(exact) > room + 0.5 && (grown || rows !== held.current.rows)) {
      for (const th of heads) th.style.minWidth = "";
      const natural = measure();
      if ((grown && !virtual) || sum(natural) <= room + 0.5) {
        held.current.widths = new Map();
        held.current.air = new Map();
        exact = natural;
      }
    }
    const { widths } = held.current;
    const whole = exact.map(Math.ceil);
    const fitsExactly = sum(exact) <= room + 0.5 && sum(whole) > room;
    const now = fitsExactly ? exact.map((width) => Math.floor(width * 64) / 64) : whole;
    heads.forEach((th, i) => widths.set(keyOf(th), Math.max(now[i], widths.get(keyOf(th)) ?? 0)));
    held.current.air = enabled ? airFor(heads, widths, room) : new Map();
    heads.forEach((th) => {
      const width = (widths.get(keyOf(th)) ?? 0) + (held.current.air.get(keyOf(th)) ?? 0);
      if (enabled && th.style.minWidth !== `${width}px`) th.style.minWidth = `${width}px`;
    });
    held.current.total = sum([...widths.values()]);
    held.current.rows = rows;
    held.current.order = order;
    held.current.room = room;
    if (at && frame && frame.scrollLeft !== at) frame.scrollLeft = at;
    const widthOf = (slot: string) => widths.get(heads.find((th) => th.dataset.colSlot === slot)?.dataset.colKey ?? "") ?? 0;
    const rank = widthOf("rank");
    const nation = rank + widthOf("rank_change");
    for (const [name, px] of [[RANK_VAR, rank], [NATION_VAR, nation], [LEAD_VAR, nation + widthOf("nation")]] as const) {
      if (table.style.getPropertyValue(name) !== `${px}px`) table.style.setProperty(name, `${px}px`);
    }
    // Kolonner, der altid kan ses, står ved siden af det faste navn eller den faste kolonne til højre.
    const full = (th: HTMLElement) => (widths.get(keyOf(th)) ?? 0) + (held.current.air.get(keyOf(th)) ?? 0);
    const place = (list: HTMLElement[], side: "left" | "right", from: number) => {
      let px = from;
      for (const th of list) {
        if (th.dataset.colKeep == null) continue;
        const name = keepVar(keyOf(th), side);
        if (table.style.getPropertyValue(name) !== `${px}px`) table.style.setProperty(name, `${px}px`);
        px += full(th);
      }
    };
    place(heads, "left", nation + widthOf("nation") + widthOf("name"));
    place([...heads].reverse(), "right", heads.at(-1)?.dataset.colPin === "end" ? full(heads[heads.length - 1]) : 0);
    table.toggleAttribute("data-table-scrolls", enabled && held.current.total > room + 0.5);
  });
}
