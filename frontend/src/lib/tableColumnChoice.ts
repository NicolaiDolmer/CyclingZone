// #9329/#9466 · Spillerens eget kolonnevalg: hvilke kolonner der vises, og i hvilken
// rækkefølge. ÉN udgave for alle tabeller; hver tabel har to nøgler på kontoen
// (lib/tableRegistry.ts), og lageret er det samme som før (lib/userUiPrefs.ts).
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
//   - et valg, der ikke kan gemmes (for langt), kasseres aldrig til standarden
import { useCallback, useMemo, useState } from "react";
import { UI_PREF_STRING_MAX, useUiPref, useUiPrefKnown } from "./userUiPrefs.ts";
import { tableHiddenPrefKey, tableOrderPrefKey, type TableId } from "./tableRegistry.ts";

/** Det, kolonnevalget skal vide om en kolonne. */
export interface ChoiceColumn {
  key: string;
  /** Kan ikke skjules (navnet og sidens rækkehandling). */
  locked?: boolean;
  /** Står fast og kan ikke flyttes (flag, navn og rækkehandlingen i højre kant). */
  fixed?: boolean;
  /** Skjult, indtil spilleren selv slår den til. */
  defaultHidden?: boolean;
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
  if (order.length === defaultOrder.length && order.every((key, i) => key === defaultOrder[i])) return "";
  return insertMissing(order, tokens(previous)).join(",");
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

// ── Valg fra før kontoen ─────────────────────────────────────────────────────

type ReadStorage = Pick<Storage, "getItem"> | null | undefined;
/** Læser et ældre valg på enheden som skjulte nøgler, eller null når der intet er. */
export type LegacyColumns = (storage: ReadStorage, columns: readonly ChoiceColumn[]) => Set<string> | null;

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
  return (storage) => {
    const value = readJson(storage, storageKey);
    if (!Array.isArray(value)) return null;
    const visible = new Set(value);
    return new Set(scope.filter((key) => !visible.has(key)));
  };
}

/** Et ældre valg gemt som `{ nøgle: vist }`, fx ranglisternes. */
export function legacyShownMap(storageKey: string): LegacyColumns {
  return (storage, columns) => {
    const value = readJson(storage, storageKey);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const shown = value as Record<string, unknown>;
    return new Set(columns.filter((c) => (typeof shown[c.key] === "boolean" ? !shown[c.key] : c.defaultHidden)).map((c) => c.key));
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
  /** Spilleren har selv flyttet en kolonne. */
  reordered: boolean;
  /** Noget afviger fra standarden, så nulstil-knappen har noget at gøre. */
  changed: boolean;
  setHidden: (keys: readonly string[], hide: boolean) => void;
  /**
   * Gemmer en ny rækkefølge. Den viste rækkefølge er `shown` (telefonens standard kan
   * afvige fra computerens); er der intet ændret i forhold til den, gemmes intet.
   */
  setOrder: (next: readonly string[], shown?: readonly string[]) => boolean;
  reset: () => void;
}

export function useTableColumnChoice(
  id: TableId,
  columns: readonly ChoiceColumn[],
  defaultOrder: readonly string[],
  legacy: LegacyColumns | null = null,
): TableColumnChoice {
  const hiddenKey = tableHiddenPrefKey(id);
  const orderKey = tableOrderPrefKey(id);
  const [storedHidden, writeHidden] = useUiPref(hiddenKey, "");
  const [storedOrder, writeOrder] = useUiPref(orderKey, "");
  const known = useUiPrefKnown(hiddenKey);
  // Læses én gang: det gamle valg er kun et startpunkt, til kontoen har et.
  const [fromDevice] = useState(() => legacy?.(deviceStorage(), columns) ?? null);
  const deviceText = fromDevice ? serializeHidden(fromDevice, columns) : "";
  const hiddenText = known ? storedHidden : deviceText;

  const signature = columns.map((c) => `${c.key}${c.locked ? "!" : ""}${c.defaultHidden ? "-" : ""}`).join(",");
  const orderSignature = defaultOrder.join(",");
  const hidden = useMemo(() => parseHidden(hiddenText, columns), [hiddenText, signature]); // signaturen ER kolonnesættet
  const order = useMemo(() => parseOrder(storedOrder, defaultOrder), [storedOrder, orderSignature]);
  const reordered = tokens(storedOrder).some((key) => defaultOrder.includes(key));

  const setHidden = useCallback(
    (keys: readonly string[], hide: boolean) => {
      const next = new Set(hidden);
      for (const key of keys) {
        if (hide) next.add(key);
        else next.delete(key);
      }
      const text = serializeHidden(next, columns, hiddenText);
      if (text.length <= UI_PREF_STRING_MAX && (text !== hiddenText || !known)) writeHidden(text);
    },
    [hidden, hiddenText, known, signature, writeHidden],
  );
  const setOrder = useCallback(
    (next: readonly string[], shown: readonly string[] = order) => {
      if (next.length === shown.length && next.every((key, i) => key === shown[i])) return false;
      // Flyttes der fra telefonens egen standard, skal valget stå på kontoen, også når det
      // ender på computerens standard; ellers sprang telefonen tilbage.
      const sameAsTable = shown.every((key, i) => key === order[i]);
      const text = serializeOrder(next, defaultOrder, storedOrder) || (sameAsTable ? "" : next.join(","));
      if (text.length > UI_PREF_STRING_MAX) return false;
      writeOrder(text);
      return true;
    },
    [order, orderSignature, storedOrder, writeOrder],
  );
  const reset = useCallback(() => {
    writeHidden("");
    if (storedOrder) writeOrder("");
  }, [storedOrder, writeHidden, writeOrder]);

  return { hidden, order, reordered, changed: reordered || serializeHidden(hidden, columns) !== "", setHidden, setOrder, reset };
}
