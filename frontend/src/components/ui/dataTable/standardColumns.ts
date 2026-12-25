// #9329 · Standardrækkefølgen for spillets tabeller (ejer 17/12). Rene funktioner.
//
// En kolonne siger, HVAD den er (`slot`), ikke hvor den står. Derfor kan en side udelade
// kolonner, men ikke bytte om på standarden, og spillerens egen rækkefølge (kontoen)
// lægges oven på.
import type { ChoiceColumn } from "../../../lib/tableColumnChoice.ts";

/**
 * Den låste rækkefølge. Flaget hører til navnet og står lige foran det. `type` er den
 * naturlige rolle. Ranglister har placeringen i sin egen smalle kolonne allerførst
 * (`rank`) og ændringen lige efter den (`rank_change`, ejer 23/12). Ønskestjernen og Sammenlign
 * er smalle ikonkolonner lige efter navnet, og Hold står efter Alder, så de kan ses uden rul.
 */
export const STANDARD_COLUMN_ORDER = [
  "rank", "rank_change", "nation", "name", "watch", "compare", "rating", "best_role", "potential", "type", "age", "team",
  "value", "salary",
  "contract", "form", "fatigue", "status", "abilities",
] as const;

export type StandardSlot = (typeof STANDARD_COLUMN_ORDER)[number];

/** Så mange kolonner viser telefonen ved siden af navnet (D-047). */
export const PHONE_COLUMNS = 3;
/**
 * Så meget plads skal rammen have til computerens form: flag, navn, Rating og rollen ved
 * siden af (målt 17/12 på alle fem sprog). Sat til 460, så et vindue på 768 px
 * med synlig rullebjælke stadig er med. Resten rulles frem bag det faste navn. Smallere rammer og telefoner (op til 640 px skærm, D-047) får telefonens form.
 */
export const TABLE_FRAME_MIN = 460;
/** Rækkens højde: 33 px med mus; 45 px med finger (en knap på 44 px + stregen), så knapper ikke overlapper naborækker. */
export const ROW_PX = 33;
export const TOUCH_ROW_PX = 45;
/** Telefonens rækker (navn + tre kolonner), stregen med (ejer 17/12). */
export const PHONE_ROW_PX = 44;
/**
 * Over så mange rækker tegnes kun de synlige. Så højt, at markedets opslag alle er på siden og kan
 * findes med browserens egen søgning som i den gamle tabel; Rytterranglisten har flere tusinde.
 */
export const VIRTUAL_ROWS_OVER = 400;

export interface StandardColumnShape {
  key: string;
  slot?: StandardSlot;
  /** Pladsen i rækken, når ejeren har valgt en anden for netop den side end `slot` giver. */
  place?: StandardSlot;
  stickyEnd?: boolean;
  locked?: boolean;
  defaultHidden?: boolean;
  /** Var skjult fra start, før standarden blev ændret (lib/tableColumnChoice.ts). */
  wasHidden?: boolean;
}

const rank = (slot: StandardSlot | undefined): number =>
  // En kolonne uden for standarden (fx Omdømme) står efter Status og før Evner.
  slot ? STANDARD_COLUMN_ORDER.indexOf(slot) : STANDARD_COLUMN_ORDER.indexOf("abilities") - 0.5;

/** Sidens kolonner i standardrækkefølgen. Samme slot (evnerne) beholder sidens orden. */
export function inStandardOrder<C extends StandardColumnShape>(columns: readonly C[]): C[] {
  return [...columns].sort((a, b) => rank(a.place ?? a.slot) - rank(b.place ?? b.slot));
}

/** Placering, ændring, flag og navn: altid først og i den orden. */
export const isLead = (column: StandardColumnShape): boolean =>
  column.slot === "rank" || column.slot === "rank_change" || column.slot === "nation" || column.slot === "name";

/** De første kolonner og rækkehandlingen i højre kant står fast. */
export const isFixed = (column: StandardColumnShape): boolean => isLead(column) || Boolean(column.stickyEnd);

/** Navnet kan aldrig skjules; en side kan låse flere (fx rækkehandlingen). */
export const isLocked = (column: StandardColumnShape): boolean => column.slot === "name" || Boolean(column.locked);

export function choiceColumns(columns: readonly StandardColumnShape[]): ChoiceColumn[] {
  return columns.map((c) => ({ key: c.key, locked: isLocked(c), fixed: isFixed(c), defaultHidden: Boolean(c.defaultHidden), wasHidden: c.wasHidden }));
}

/** TanStacks `columnPinning`: placering, ændring, flag og navn i starten, rækkehandlingen til sidst. */
export function pinnedColumns(columns: readonly StandardColumnShape[]): { start: string[]; end: string[] } {
  return {
    start: columns.filter(isLead).map((c) => c.key),
    end: columns.filter((c) => c.stickyEnd).map((c) => c.key),
  };
}

/**
 * Telefonens standardrækkefølge: sidens telefonvalg først (fx Rating, Potentiale, Alder),
 * resten som på computeren. Spillerens eget flyt på telefonen lægges oven på denne.
 */
export function phoneOrder(order: readonly string[], phoneDefaults: readonly string[] | null | undefined): string[] {
  if (!phoneDefaults?.length) return [...order];
  const first = phoneDefaults.filter((key) => order.includes(key));
  return [...first, ...order.filter((key) => !first.includes(key))];
}

/** De kolonner, der står ved siden af navnet på telefonen: de første synlige. */
export function phoneKeys(order: readonly string[], hidden: ReadonlySet<string>, count: number = PHONE_COLUMNS): string[] {
  return order.filter((key) => !hidden.has(key)).slice(0, count);
}

/** Fejl i en sides kolonnesæt, der skal ses under udvikling og i prøver, ikke af spilleren. */
/**
 * #9516: sorteringens valg. Alle sorterbare kolonner, også dem spilleren har skjult, så
 * tabellen aldrig kan mindre end før (i dag kan alle evner vælges i telefonens sortering).
 * Navnet først, så de viste kolonner i spillerens rækkefølge, de faste i højre kant, og til
 * sidst de skjulte i samme rækkefølge.
 */
export function sortChoices<C extends StandardColumnShape & { sortKey?: string | null; sheetLabel?: string }>(
  columns: readonly C[],
  order: readonly string[],
  hidden: ReadonlySet<string>,
): { key: string; label: string }[] {
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const all = [...columns.filter(isLead), ...order.map((key) => byKey.get(key)), ...columns.filter((c) => c.stickyEnd)]
    .filter((c): c is C => Boolean(c?.sortKey));
  const seen = new Set<string>();
  return [...all.filter((c) => !hidden.has(c.key)), ...all.filter((c) => hidden.has(c.key))]
    .filter((c) => !seen.has(c.key) && Boolean(seen.add(c.key)))
    .map((c) => ({ key: c.sortKey as string, label: c.sheetLabel ?? c.key }));
}

/** De kolonner, den valgte visning altid viser, også når spilleren har skjult dem i en anden visning. */
export function viewColumnsShown(
  views: { value: string; computer?: boolean; options: { value: string; shown?: Iterable<string> }[] } | null | undefined,
  narrow: boolean,
): Set<string> {
  if (!views || !(narrow || views.computer)) return new Set();
  return new Set(views.options.find((option) => option.value === views.value)?.shown ?? []);
}

/**
 * De kolonner, den valgte visning ikke bruger. Computeren viser alt, medmindre siden selv
 * har et skift dér (`computer`: Mit holds Overblik | Evner); telefonen følger altid visningen.
 */
export function viewColumnsHidden(
  views: { value: string; computer?: boolean; options: { value: string; hidden?: Iterable<string> }[] } | null | undefined,
  narrow: boolean,
): Set<string> {
  if (!views || !(narrow || views.computer)) return new Set();
  return new Set(views.options.find((option) => option.value === views.value)?.hidden ?? []);
}

export function columnProblems(columns: readonly (StandardColumnShape & { sheetLabel?: string })[]): string[] {
  const problems: string[] = [];
  const keys = columns.map((c) => c.key);
  const doubles = keys.filter((key, i) => keys.indexOf(key) !== i);
  if (doubles.length) problems.push(`samme key flere gange: ${doubles.join(", ")}`);
  if (columns.filter((c) => c.slot === "name").length !== 1) problems.push("der skal være præcis én kolonne med slot \"name\"");
  const odd = keys.filter((key) => !/^[A-Za-z0-9_.:-]{1,60}$/.test(key));
  if (odd.length) problems.push(`nøgler, der ikke kan gemmes på kontoen: ${odd.join(", ")}`);
  const nameless = columns.filter((c) => !c.sheetLabel).map((c) => c.key);
  if (nameless.length) problems.push(`mangler sheetLabel (navnet i kolonnevælgeren): ${nameless.join(", ")}`);
  return problems;
}
