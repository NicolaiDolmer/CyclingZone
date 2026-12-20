// #9329 · Transferlistens kolonnevalg på tabelstandarden (TASTE P25 punkt 5).
//
// Arket viser alle markedstabellens kolonner i grupper. Nation, navn og
// rækkehandlingen er låst. Valget gemmes på kontoen som de SKJULTE
// kolonnenøgler (samme form som rytterdatabasens `table_hidden_columns_*`).
//
// Det gamle valg på enheden (`cz-market-visible-stats`, de SYNLIGE evner fra
// useStatsToggle) læses én gang og er startpunktet, indtil kontoen har et valg.
// Det gamle valg kendte kun evnerne. Auto-prisen er som udgangspunkt skjult.
import { useCallback, useMemo, useState } from "react";
import { ABILITY_KEYS } from "../../lib/abilities.js";
import { legacyHiddenColumns, mergeOwnedHiddenColumns, parseHiddenColumns } from "../../lib/accountColumnChoice.ts";
import { updateUiPref, useUiPref, useUiPrefKnown } from "../../lib/userUiPrefs.ts";
import type { SheetColumn } from "../ui/dataTable/tanstackTableModel.ts";

export const MARKET_COLUMN_PREF = "table_hidden_columns_transfers";
export const MARKET_LEGACY_VISIBLE_KEY = "cz-market-visible-stats";

/** Arkets grupper, i den rækkefølge de står i tabellen. */
export const MARKET_COLUMN_GROUPS = ["rider", "level", "economy", "abilities", "action"] as const;
export type MarketColumnGroup = (typeof MARKET_COLUMN_GROUPS)[number];

const ABILITIES: readonly string[] = ABILITY_KEYS;
const DEFAULT_ABILITIES = new Set(["climbing", "tempo", "punch", "sprint", "acceleration", "flat"]);
const DEFAULT_HIDDEN_ABILITIES = ABILITIES.filter((key) => !DEFAULT_ABILITIES.has(key));

/** Kolonnerne uden for evnerne: nøgle, gruppe og om kolonnen er låst. */
const FIXED_COLUMNS: readonly { key: string; group: MarketColumnGroup; locked?: boolean }[] = [
  { key: "nation", group: "rider", locked: true },
  { key: "name", group: "rider", locked: true },
  { key: "seller", group: "rider" },
  { key: "age", group: "rider" },
  { key: "listed", group: "rider" },
  { key: "rating", group: "level" },
  { key: "potential", group: "level" },
  { key: "value", group: "economy" },
  { key: "salary", group: "economy" },
  { key: "price", group: "economy" },
  { key: "autoPrice", group: "economy" },
];

/**
 * Alle nøgler der kan skjules (det kontoen gemmer imod). `autoPrice` står altid
 * med, så et valg overlever, at auto-accept slukkes og tændes igen.
 */
export const MARKET_HIDEABLE_KEYS: readonly string[] = [
  ...FIXED_COLUMNS.filter((c) => !c.locked).map((c) => c.key),
  ...ABILITIES,
];

/**
 * Arkets kolonner. `label` slår kolonnens tekst op (siden ejer oversættelserne).
 * `autoPrice` findes kun, når auto-accept er tændt (#9162).
 */
export function marketSheetColumns(label: (key: string) => string, { autoPrice }: { autoPrice: boolean }): SheetColumn[] {
  return [
    ...FIXED_COLUMNS.filter((c) => autoPrice || c.key !== "autoPrice").map((c) => ({
      key: c.key,
      label: label(c.key),
      group: c.group,
      locked: Boolean(c.locked),
    })),
    ...ABILITIES.map((key) => ({ key, label: label(key), group: "abilities" })),
    { key: "action", label: label("action"), group: "action", locked: true },
  ];
}

/** Det gamle enheds-valg som skjulte nøgler (kun evner), eller null hvis intet er gemt. */
export function legacyMarketHidden(storage: Pick<Storage, "getItem"> | null | undefined): Set<string> | null {
  return legacyHiddenColumns(storage, MARKET_LEGACY_VISIBLE_KEY, ABILITIES);
}

/** useStatsToggle gemmer alle evner ved første besøg, også uden et aktivt valg. */
export function resolveMarketHidden(known: boolean, stored: string | null | undefined, legacy: ReadonlySet<string> | null): Set<string> {
  if (known) return parseHiddenColumns(stored, MARKET_HIDEABLE_KEYS);
  return new Set(["autoPrice", ...(legacy?.size ? legacy : DEFAULT_HIDDEN_ABILITIES)]);
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export interface MarketColumnChoice {
  hidden: Set<string>;
  setHidden: (next: Set<string>) => void;
}

/** Flet kun ændringerne fra arket ind i kontoens seneste valg, også ved en genindlæsning. */
export function mergeMarketHidden(stored: string | undefined, previous: Set<string>, next: Set<string>): string {
  const merged = stored === undefined ? new Set(previous) : parseHiddenColumns(stored, MARKET_HIDEABLE_KEYS);
  for (const key of MARKET_HIDEABLE_KEYS) {
    if (previous.has(key) === next.has(key)) continue;
    if (next.has(key)) merged.add(key);
    else merged.delete(key);
  }
  return mergeOwnedHiddenColumns(stored, merged, MARKET_HIDEABLE_KEYS);
}

/** `enabled = false` (kontakten slukket): intet kald til kontoens valg, siden er som før. */
export function useMarketColumnChoice(enabled: boolean): MarketColumnChoice {
  const [stored] = useUiPref(MARKET_COLUMN_PREF, "", enabled);
  const known = useUiPrefKnown(MARKET_COLUMN_PREF);
  // Læses én gang: det gamle valg er kun et startpunkt.
  const [legacy] = useState(() => legacyMarketHidden(defaultStorage()));
  const hidden = useMemo(() => resolveMarketHidden(known, stored, legacy), [known, stored, legacy]);
  const setHidden = useCallback(
    (next: Set<string>) => {
      void updateUiPref(MARKET_COLUMN_PREF, (text) => mergeMarketHidden(text, hidden, next));
    },
    [hidden],
  );
  return { hidden, setHidden };
}
