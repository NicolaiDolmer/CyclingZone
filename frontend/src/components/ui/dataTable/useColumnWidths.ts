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

const isAbility = (th: HTMLElement) => th.dataset.colSlot === "abilities";

/**
 * Er der plads i rammen til alt undtagen evnerne, når hver celle står på én linje, og summen
 * også gør? Ellers ét trin ad gangen, til det passer:
 * 1. `data-two-lines`: cellerne må bruge to linjer.
 * 2. `data-sums="split"`: summens enhed (år, CZ$) må falde ned under tallet.
 * 3. `data-two-lines="small"`: lidt mindre tekst (lange ord på es og nl).
 */
const FIT_STEPS = [["twoLines", ""], ["sums", "split"], ["twoLines", "small"]] as const;

/** Rammens plads til evnerne, når alt andet har sin fulde bredde. Negativ: alt andet er for bredt. */
function roomLeft(table: HTMLTableElement, heads: HTMLElement[]): number {
  const sums = table.tFoot?.rows[0];
  const fit = sums?.dataset.fit;
  if (sums) sums.dataset.fit = "wide"; // kræv hele summens bredde
  const width = heads.reduce((sum, th) => (isAbility(th) ? sum : sum + th.getBoundingClientRect().width), 0);
  if (sums) {
    if (fit === undefined) delete sums.dataset.fit;
    else sums.dataset.fit = fit;
  }
  return (table.parentElement?.clientWidth ?? 0) - width;
}

/**
 * En evne står aldrig halvt ved siden af den faste kolonne: resten af pladsen går til navnet, så
 * den næste evne begynder helt bag rulningen.
 */
function hideHalfAbility(table: HTMLTableElement, heads: HTMLElement[], widths: Map<string, number>): void {
  if (table.getBoundingClientRect().width <= (table.parentElement?.clientWidth ?? 0) + 0.5) return;
  // Sumlinjens tal kan gøre en kolonne en brøkdel af en px bredere end sin låste bredde, og så
  // skinner en evne igennem ved siden af den faste kolonne. Hele px dækker helt.
  const real = heads.map((th) => th.getBoundingClientRect().width);
  heads.forEach((th, i) => {
    if (real[i] - Math.floor(real[i]) > 0.01) th.style.minWidth = `${Math.ceil(real[i])}px`;
  });
  const abilities = heads.filter(isAbility);
  const name = heads.find((th) => th.dataset.colSlot === "name");
  if (!name || !abilities.length) return;
  const each = abilities[0].getBoundingClientRect().width;
  const room = roomLeft(table, heads);
  const rest = room % each;
  // Er der plads til dem alle, er der intet at skjule. En rest på under 1 px er afrunding.
  if (room < 1 || room >= each * abilities.length || rest < 1 || rest > each - 1) return;
  const key = name.dataset.colKey ?? "";
  const width = (widths.get(key) ?? 0) + rest;
  widths.set(key, width);
  name.style.minWidth = `${width}px`;
}

export function useColumnWidths(tableRef: RefObject<HTMLTableElement | null>, enabled: boolean, hasRows: boolean, resetKey: string, twoLines = false): void {
  const held = useRef<{ resetKey: string; widths: Map<string, number> }>({ resetKey: "", widths: new Map() });
  // Uden afhængigheder med vilje: enhver tegning kan have bragt bredere indhold.
  useLayoutEffect(() => {
    const table = tableRef.current;
    const heads = table ? Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th[data-col-key]")) : [];
    if (!table || !heads.length) return;
    if (!enabled || held.current.resetKey !== resetKey) {
      for (const th of heads) th.style.minWidth = "";
      held.current = { resetKey, widths: new Map() };
      for (const [name] of FIT_STEPS) delete table.dataset[name];
    }
    if (enabled && !hasRows) return;
    // Skifter kun én vej, til kolonner, sprog eller ramme er nye: rækkerne hopper ikke under et filter.
    for (const [name, value] of enabled && twoLines ? FIT_STEPS : []) {
      const now = table.dataset[name];
      if (now === value || now === "small") continue;
      if (roomLeft(table, heads) >= -1) break;
      table.dataset[name] = value;
      for (const th of heads) th.style.minWidth = "";
      held.current.widths.clear();
    }
    const { widths } = held.current;
    // Læs alt først, skriv bagefter: ét layout i stedet for ét pr. kolonne.
    // Hele px, så en fast kolonne dækker helt, når de andre ruller ind under den. Fylder tabellen
    // lige akkurat rammen, bruges den præcise bredde (browseren regner i 1/64 px): rundet op ville
    // 18 kolonner gøre den op til 18 px for bred.
    // Uden sumlinjens tal: de kræver selv deres plads og må ikke låse kolonnen bredere end rækkerne.
    let exact: number[] = [];
    withoutSums(table, () => {
      exact = heads.map((th) => th.getBoundingClientRect().width);
    });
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
    if (enabled && twoLines) hideHalfAbility(table, heads, widths);
    const widthOf = (slot: string) => widths.get(heads.find((th) => th.dataset.colSlot === slot)?.dataset.colKey ?? "") ?? 0;
    const rank = widthOf("rank");
    const nation = rank + widthOf("rank_change");
    for (const [name, px] of [[RANK_VAR, rank], [NATION_VAR, nation], [LEAD_VAR, nation + widthOf("nation")]] as const) {
      if (table.style.getPropertyValue(name) !== `${px}px`) table.style.setProperty(name, `${px}px`);
    }
  });
}
