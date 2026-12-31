// #9329/#9466 · Spillerens eget kolonnevalg: hvilke kolonner der vises, og i hvilken
// rækkefølge. ÉN udgave for alle tabeller; hver tabel har to nøgler på kontoen til
// computeren og to til telefonen (lib/tableRegistry.ts, ejer 17/12), så et flyt på telefonen
// ikke ændrer computeren. Lageret er det samme som før (lib/userUiPrefs.ts).
//
// Formatet (kommasepareret tekst, "" = tabellens standard):
//   table_hidden_columns_<id>  skjulte kolonner; "+nøgle" = en kolonne, der er
//                              skjult som standard, er slået til
//   table_column_order_<id>    de flytbare kolonner i spillerens rækkefølge
//
// Robust over for kolonner, der kommer til, forsvinder eller kun findes nogle gange
// (en sæsonkolonne, en kolonne bag en kontakt):
//   - en ukendt nøgle springes over, men skrives med tilbage, så valget overlever
//   - en ny kolonne sættes ind efter sin nærmeste nabo i standardrækkefølgen
//   - et valg, der ikke kan gemmes (for langt), kasseres aldrig til standarden, og
//     spilleren får det at vide
//   - hvert klik gemmes som ÉN ændring oven på kontoens eget valg, aldrig som hele teksten
import { useCallback, useMemo, useState } from "react";
import { retryUiPrefs, updateUiPref, useUiPref, useUiPrefKnown, type UiPrefChange, type UiPrefTextKey, type UiPrefSaveState } from "./userUiPrefs.ts";
import {
  tableHiddenPrefKey,
  tableOrderPrefKey,
  tablePhoneHiddenPrefKey,
  tablePhoneOrderPrefKey,
  type TableId,
} from "./tableRegistry.ts";

/** Det, kolonnevalget skal vide om en kolonne. */
export interface ChoiceColumn {
  key: string;
  /** Kan ikke skjules (navnet og sidens rækkehandling). */
  locked?: boolean;
  /** Står fast og kan ikke flyttes (flag, navn og rækkehandlingen i højre kant). */
  fixed?: boolean;
  /** Skjult, indtil spilleren selv slår den til. */
  defaultHidden?: boolean;
  /**
   * Sættes, når tabellens standard ændres: var kolonnen skjult før ændringen? Et valg, spilleren
   * har gemt før, bliver ved med at betyde det samme (se `standardFor`).
   */
  wasHidden?: boolean;
}

const tokens = (raw: string | null | undefined): string[] => {
  const seen = new Set<string>();
  for (const part of String(raw ?? "").split(",")) {
    const token = part.trim();
    if (token) seen.add(token);
  }
  return [...seen];
};

/**
 * Sætter de nøgler i `reference`, som mangler i `list`, ind lige efter deres nærmeste
 * forgænger i `reference` (eller forrest, hvis de ingen har).
 */
export function insertMissing(list: readonly string[], reference: readonly string[]): string[] {
  const next = [...list];
  const present = new Set(next);
  reference.forEach((key, i) => {
    if (present.has(key)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j -= 1) {
      const found = next.indexOf(reference[j]);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    next.splice(at, 0, key);
    present.add(key);
  });
  return next;
}

// ── Synlighed ────────────────────────────────────────────────────────────────

/** Gemt tekst → de skjulte kolonner lige nu. Låste kolonner er aldrig med. */
export function parseHidden(raw: string | null | undefined, columns: readonly ChoiceColumn[]): Set<string> {
  const stored = new Set(tokens(raw));
  return new Set(
    columns
      .filter((c) => !c.locked && (stored.has(c.key) || (c.defaultHidden && !stored.has(`+${c.key}`))))
      .map((c) => c.key),
  );
}

/** Skjulte kolonner → tekst. Nøgler, tabellen ikke kender nu, føres med fra `previous`. */
export function serializeHidden(
  hidden: ReadonlySet<string>,
  columns: readonly ChoiceColumn[],
  previous: string | null | undefined = "",
): string {
  const known = new Set(columns.map((c) => c.key));
  const own = columns
    .filter((c) => !c.locked && hidden.has(c.key) !== Boolean(c.defaultHidden))
    .map((c) => (c.defaultHidden ? `+${c.key}` : c.key));
  const unknown = tokens(previous).filter((token) => !known.has(token.replace(/^\+/, "")));
  return [...own, ...unknown].join(",");
}

// ── Når tabellens standard ændres ────────────────────────────────────────────
//
// Den gemte tekst er forskellen fra standarden, så en ny standard ville ændre et gammelt valg.
// Et valg fra før læses derfor altid efter den gamle standard, og et nyt valg får mærket "std.2".
// "std.1" = valgt helt tilbage til den gamle standard. Mærkerne er ukendte nøgler for resten af filen
// og skrevet med tegn, som serveren tager imod (backend/lib/userUiPrefs.js).
const OLD_MARK = "std.1";
const NEW_MARK = "std.2";

/** Gælder den gamle standard for det, spilleren har gemt? */
export function usesOldStandard(hiddenText: string, orderText: string, columns: readonly ChoiceColumn[]): boolean {
  if (columns.every((c) => c.wasHidden === undefined)) return false;
  const saved = [hiddenText, orderText].map(tokens).find((list) => list.length > 0);
  return Boolean(saved && !saved.includes(NEW_MARK));
}

/** Kolonnerne med den standard, spillerens valg er gemt efter. */
export function standardFor(old: boolean, columns: readonly ChoiceColumn[]): readonly ChoiceColumn[] {
  return old ? columns.map((c) => (c.wasHidden === undefined ? c : { ...c, defaultHidden: c.wasHidden })) : columns;
}

/** Sætter mærket på en tekst, der skal gemmes. En tabel, hvis standard aldrig er ændret, får intet. */
export function markStandard(text: string, old: boolean, columns: readonly ChoiceColumn[]): string {
  if (columns.every((c) => c.wasHidden === undefined)) return text;
  if (old) return text || OLD_MARK;
  return !text || tokens(text).includes(NEW_MARK) ? text : `${text},${NEW_MARK}`;
}

/**
 * Enhedens gamle valg som gemt tekst. Det kender ikke kolonner, der er kommet til siden, så de
 * tæller som skjulte (deres gamle standard) og ikke som slået til af spilleren. `scope` er de
 * kolonner, valget handlede om: dem viste spilleren selv, når de ikke er i `fromDevice`.
 */
export function deviceHiddenText(fromDevice: ReadonlySet<string>, columns: readonly ChoiceColumn[], scope: readonly string[] = []): string {
  const hidden = new Set([...fromDevice, ...columns.filter((c) => c.wasHidden && !scope.includes(c.key)).map((c) => c.key)]);
  const text = serializeHidden(hidden, standardFor(true, columns), [...fromDevice].join(","));
  // Et valg magen til den gamle standard er stadig et valg, ikke "intet gemt".
  return fromDevice.size ? markStandard(text, true, columns) : text;
}

// ── Rækkefølge ───────────────────────────────────────────────────────────────

/** Gemt tekst + standarden → rækkefølgen af alle flytbare kolonner. */
export function parseOrder(raw: string | null | undefined, defaultOrder: readonly string[]): string[] {
  const known = new Set(defaultOrder);
  return insertMissing(tokens(raw).filter((key) => known.has(key)), defaultOrder);
}

/** Rækkefølgen → tekst. "" når den er standarden. Ukendte nøgler beholder deres plads. */
export function serializeOrder(
  order: readonly string[],
  defaultOrder: readonly string[],
  previous: string | null | undefined = "",
): string {
  const stored = tokens(previous);
  // En anden visning af samme tabel kan have gemt sin egen rækkefølge: den slettes ikke.
  if (stored.every((key) => defaultOrder.includes(key)) && order.length === defaultOrder.length && order.every((key, i) => key === defaultOrder[i])) return "";
  return insertMissing(order, stored).join(",");
}

/**
 * Flyt `key` til lige før `before` (null = sidst). Samme liste tilbage, når intet ændres,
 * så kaldere kan se, at der ikke er noget at gemme.
 */
export function moveBefore(order: readonly string[], key: string, before: string | null): readonly string[] {
  if (key === before || !order.includes(key)) return order;
  const rest = order.filter((k) => k !== key);
  const at = before === null ? rest.length : rest.indexOf(before);
  if (at < 0) return order;
  const next = [...rest.slice(0, at), key, ...rest.slice(at)];
  return next.every((k, i) => k === order[i]) ? order : next;
}

/** Flyt `key` ét trin blandt de SYNLIGE kolonner; skjulte kolonner springes over. */
export function moveStep(
  order: readonly string[],
  key: string,
  step: -1 | 1,
  hidden: ReadonlySet<string> = new Set(),
): readonly string[] {
  const visible = order.filter((k) => k === key || !hidden.has(k));
  const at = visible.indexOf(key);
  const neighbour = visible[at + step];
  if (at < 0 || neighbour === undefined) return order;
  if (step === -1) return moveBefore(order, key, neighbour);
  const after = order.indexOf(neighbour) + 1;
  return moveBefore(order, key, order[after] ?? null);
}

/**
 * `key` på den plads, den har i `shown`, flettet ind i en anden udgave af rækkefølgen: lige
 * før den samme nabo, ellers lige efter den forrige. Resten af `order` er uændret.
 */
export function placeLike(order: readonly string[], key: string, shown: readonly string[]): readonly string[] {
  const at = shown.indexOf(key);
  const follower = shown.slice(at + 1).find((k) => order.includes(k));
  if (at < 0 || !order.includes(key)) return order;
  if (follower !== undefined) return moveBefore(order, key, follower);
  const before = shown.slice(0, at).reverse().find((k) => order.includes(k));
  if (before === undefined) return order;
  const rest = order.filter((k) => k !== key);
  return moveBefore(order, key, rest[rest.indexOf(before) + 1] ?? null);
}

// ── Én ændring ad gangen ─────────────────────────────────────────────────────

/** Skjul eller vis netop de nøgler i den gemte tekst. `start` bruges, når intet er gemt. */
export const changeHidden =
  (keys: readonly string[], hide: boolean, columns: readonly ChoiceColumn[], start = "") =>
  (stored: string | undefined): string => {
    const text = stored ?? start;
    const hidden = parseHidden(text, columns);
    for (const key of keys) {
      if (hide) hidden.add(key);
      else hidden.delete(key);
    }
    return serializeHidden(hidden, columns, text);
  };

/** Flyt netop den ene kolonne i den gemte tekst til pladsen i `shown`. */
export const changeOrder =
  (key: string, shown: readonly string[], defaultOrder: readonly string[], start = "") =>
  (stored: string | undefined): string =>
    serializeOrder(placeLike(parseOrder(stored ?? start, defaultOrder), key, shown), defaultOrder, stored);

// ── Valg fra før kontoen ─────────────────────────────────────────────────────

type ReadStorage = Pick<Storage, "getItem"> | null | undefined;
/** Læser et ældre valg på enheden som skjulte nøgler, eller null når der intet er. */
export interface LegacyColumns {
  (storage: ReadStorage, columns: readonly ChoiceColumn[]): Set<string> | null;
  /** De kolonner, det ældre valg handlede om. */
  scope?: readonly string[];
}

function readJson(storage: ReadStorage, key: string): unknown {
  try {
    return JSON.parse(storage?.getItem(key) ?? "null");
  } catch {
    // catch-ok: et ødelagt eller spærret enheds-valg er det samme som intet valg.
    return null;
  }
}

/**
 * Et ældre valg gemt som listen over SYNLIGE nøgler, fx useStatsToggle. `scope` er de
 * kolonner, det gamle valg handlede om; resten af tabellen røres ikke.
 */
export function legacyVisibleList(storageKey: string, scope: readonly string[]): LegacyColumns {
  const read = (storage: ReadStorage) => {
    const value = readJson(storage, storageKey);
    if (!Array.isArray(value)) return null;
    const visible = new Set(value);
    return new Set(scope.filter((key) => !visible.has(key)));
  };
  return Object.assign(read, { scope });
}

/** Et ældre valg gemt som `{ nøgle: vist }`, fx ranglisternes. */
export function legacyShownMap(storageKey: string): LegacyColumns {
  return (storage, columns) => {
    const value = readJson(storage, storageKey);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const shown = value as Record<string, unknown>;
    const known = new Set(columns.map((c) => c.key));
    // Kolonner, den viste visning ikke har, føres med, så valget i den anden visning ikke går tabt.
    // Det gælder også den anden vej: en kolonne, der er skjult fra start og valgt til her.
    const optional = new Set(columns.filter((c) => c.defaultHidden && shown[c.key] === true).map((c) => c.key));
    const others = Object.keys(shown).filter((key) => (!known.has(key) || optional.has(key)) && typeof shown[key] === "boolean").map((key) => (shown[key] ? `+${key}` : key));
    return new Set([...columns.filter((c) => (typeof shown[c.key] === "boolean" ? !shown[c.key] : c.defaultHidden)).map((c) => c.key), ...others]);
  };
}

function deviceStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    // catch-ok: spærret lager (privat vindue) = intet gammelt valg.
    return null;
  }
}

// ── Hooken ───────────────────────────────────────────────────────────────────

export interface TableColumnChoice {
  /** De skjulte kolonner. */
  hidden: ReadonlySet<string>;
  /** Alle flytbare kolonner i den viste rækkefølge (også de skjulte). */
  order: readonly string[];
  /** Noget afviger fra standarden, så nulstil-knappen har noget at gøre. */
  changed: boolean;
  /** Det seneste valg blev ikke gemt: `failed` kan prøves igen, `too_long` er der ikke plads til. */
  problem: "failed" | "too_long" | null;
  /** Svarene kommer, når valget er gemt på kontoen (true) eller opgivet (false). */
  setHidden: (keys: readonly string[], hide: boolean) => Promise<boolean>;
  /** Flyt `key` til dens plads i `shown` (den rækkefølge, spilleren ser). */
  move: (key: string, shown: readonly string[]) => Promise<boolean>;
  reset: () => Promise<boolean>;
  retry: () => void;
}

const isSaved = (state: UiPrefSaveState) => state === "saved";

// Gammel eller ny standard afgøres af kontoens tekster, når ændringen lægges på, ikke ved klikket:
// et klik, før de er hentet, må ikke lave et gammelt valg om.
export const hiddenUpdate =
  (keys: readonly string[], hide: boolean, columns: readonly ChoiceColumn[], orderKey: UiPrefTextKey, deviceText = "", deviceOrder = ""): UiPrefChange =>
  (stored, all) => {
    const old = usesOldStandard(stored ?? deviceText, String(all[orderKey] ?? deviceOrder), columns);
    return markStandard(changeHidden(keys, hide, standardFor(old, columns), deviceText)(stored), old, columns);
  };
export const orderUpdate =
  (change: (stored: string | undefined) => string, columns: readonly ChoiceColumn[], hiddenKey: UiPrefTextKey, deviceText = "", deviceOrder = ""): UiPrefChange =>
  (stored, all) => markStandard(change(stored), usesOldStandard(String(all[hiddenKey] ?? deviceText), stored ?? deviceOrder, columns), columns);

export function useTableColumnChoice(
  id: TableId,
  pageColumns: readonly ChoiceColumn[],
  defaultOrder: readonly string[],
  { phone = false, legacy = null, initialOrder }: { phone?: boolean; legacy?: LegacyColumns | null; initialOrder?: readonly string[] } = {},
): TableColumnChoice {
  const hiddenKey = phone ? tablePhoneHiddenPrefKey(id) : tableHiddenPrefKey(id);
  const orderKey = phone ? tablePhoneOrderPrefKey(id) : tableOrderPrefKey(id);
  const [storedHidden, , hiddenState] = useUiPref(hiddenKey, "");
  const [storedOrder, , orderState] = useUiPref(orderKey, "");
  const known = useUiPrefKnown(hiddenKey);
  const orderKnown = useUiPrefKnown(orderKey);
  const deviceOrder = initialOrder ? serializeOrder(initialOrder, defaultOrder) : "";
  const orderText = orderKnown ? storedOrder : deviceOrder;
  // Læses én gang: det gamle valg er kun et startpunkt, til kontoen har et.
  const [fromDevice] = useState(() => legacy?.(deviceStorage(), standardFor(true, pageColumns)) ?? null);
  const deviceText = fromDevice ? deviceHiddenText(fromDevice, pageColumns, legacy?.scope) : "";
  const hiddenText = known ? storedHidden : deviceText;
  const old = usesOldStandard(hiddenText, orderText, pageColumns);
  const columns = standardFor(old, pageColumns);

  const signature = columns.map((c) => `${c.key}${c.locked ? "!" : ""}${c.defaultHidden ? "-" : ""}`).join(",");
  const orderSignature = defaultOrder.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const hidden = useMemo(() => parseHidden(hiddenText, columns), [hiddenText, signature]); // signaturen ER kolonnesættet
  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  const order = useMemo(() => parseOrder(orderText, defaultOrder), [orderText, orderSignature]);

  const setHidden = useCallback(
    (keys: readonly string[], hide: boolean) =>
      updateUiPref(hiddenKey, hiddenUpdate(keys, hide, pageColumns, orderKey, deviceText, deviceOrder)).then(isSaved),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
    [hiddenKey, orderKey, signature, deviceText, deviceOrder],
  );
  const move = useCallback(
    (key: string, shown: readonly string[]) => updateUiPref(orderKey, orderUpdate(changeOrder(key, shown, defaultOrder, deviceOrder), pageColumns, hiddenKey, deviceText, deviceOrder)).then(isSaved),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
    [orderKey, hiddenKey, orderSignature, signature, deviceText, deviceOrder],
  );
  const reset = useCallback(
    () =>
      Promise.all([updateUiPref(hiddenKey, () => ""), orderText ? updateUiPref(orderKey, () => "") : ("saved" as const)]).then(
        (states) => states.every(isSaved),
      ),
    [hiddenKey, orderKey, orderText],
  );
  const retry = useCallback(() => void retryUiPrefs(), []);

  const states = [hiddenState, orderState];
  const problem = states.includes("too_long") ? "too_long" : states.some((s) => s === "failed" || s === "local") ? "failed" : null;
  const changed = old || serializeOrder(order, defaultOrder) !== "" || serializeHidden(hidden, columns) !== "";
  return { hidden, order, changed, problem, setHidden, move, reset, retry };
}
