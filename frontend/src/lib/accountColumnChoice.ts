// #9074 · Kolonnevælgerens valg gemt på kontoen (TASTE P22: "kolonnevælger med
// valget gemt pr. bruger"). Lageret er /api/me/ui-prefs (#7778): serveren er
// sandheden, localStorage kun en hurtig kopi til første frame.
//
// Værdien er de SKJULTE kolonnenøgler, kommasepareret. Skjulte frem for synlige,
// så en ny kolonne der kommer til senere vises som standard.
//
// Første gang (intet gemt på kontoen endnu) bruges det gamle valg på enheden
// (`legacyVisibleKey`, fx useStatsToggle's "cz-riders-visible-stats"), så ingen
// mister det valg, de allerede har truffet. Det skrives til kontoen ved første
// ændring.
import { useCallback, useMemo, useState } from "react";
import { UI_PREF_STRING_MAX, useUiPref, useUiPrefKnown } from "./userUiPrefs.ts";
import type { UiPrefKey } from "./userUiPrefs.ts";

type StringPrefKey = Extract<UiPrefKey, "table_hidden_columns_rider_database" | "table_hidden_columns_auctions">;

/** Gemt tekst → skjulte nøgler, kun dem der findes i kolonnesættet. */
export function parseHiddenColumns(raw: string | null | undefined, allKeys: readonly string[]): Set<string> {
  const known = new Set(allKeys);
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((key) => key.trim())
      .filter((key) => known.has(key)),
  );
}

/** Skjulte nøgler → gemt tekst, i kolonnesættets orden (stabil, så samme valg giver samme tekst). */
export function serializeHiddenColumns(hidden: Set<string>, allKeys: readonly string[]): string {
  const text = allKeys.filter((key) => hidden.has(key)).join(",");
  return text.length <= UI_PREF_STRING_MAX ? text : "";
}

/**
 * Det gamle enheds-valg (liste over SYNLIGE nøgler) som skjulte nøgler, eller null hvis intet er gemt.
 * `allKeys` er de nøgler det gamle valg dækkede: en kolonne uden for dem kan det gamle valg ikke skjule.
 */
export function legacyHiddenColumns(
  storage: Pick<Storage, "getItem"> | null | undefined,
  legacyVisibleKey: string | null | undefined,
  allKeys: readonly string[],
): Set<string> | null {
  if (!storage || !legacyVisibleKey) return null;
  try {
    const raw = storage.getItem(legacyVisibleKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const visible = new Set(parsed.filter((key): key is string => typeof key === "string"));
    return new Set(allKeys.filter((key) => !visible.has(key)));
  } catch {
    return null;
  }
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export interface AccountColumnChoice {
  hidden: Set<string>;
  visible: Set<string>;
  toggle: (key: string) => void;
  /** #9329: sæt hele det skjulte sæt (kolonnearkets «Vis alle» / «Skjul alle» pr. gruppe). */
  setHidden: (next: Set<string>) => void;
  showAll: () => void;
  hideAll: () => void;
}

export function useAccountColumnChoice(
  prefKey: StringPrefKey,
  allKeys: readonly string[],
  legacyVisibleKey: string | null = null,
  enabled = true,
  /**
   * #9329: de nøgler det gamle enheds-valg dækkede, når det er færre end `allKeys`
   * (Auktioners gamle valg kendte kun de 15 evner; arket har alle kolonner).
   * Udeladt = `allKeys`, som før.
   */
  legacyKeys: readonly string[] | null = null,
): AccountColumnChoice {
  // enabled = false: ingen GET /api/me/ui-prefs (flaget slukket = som main, også på netværket).
  const [stored, setStored] = useUiPref(prefKey, "", enabled);
  const known = useUiPrefKnown(prefKey);
  const keysSignature = allKeys.join(",");
  // Læses én gang: det gamle valg er kun et startpunkt.
  const [legacy] = useState(() => legacyHiddenColumns(defaultStorage(), legacyVisibleKey, legacyKeys ?? allKeys));
  const hidden = useMemo(
    () => (known ? parseHiddenColumns(stored, keysSignature.split(",")) : new Set(legacy ?? [])),
    [known, stored, legacy, keysSignature],
  );
  const visible = useMemo(() => new Set(keysSignature.split(",").filter((key) => key && !hidden.has(key))), [hidden, keysSignature]);

  const write = useCallback(
    (next: Set<string>) => setStored(serializeHiddenColumns(next, keysSignature.split(","))),
    [setStored, keysSignature],
  );
  const toggle = useCallback(
    (key: string) => {
      const next = new Set(hidden);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      write(next);
    },
    [hidden, write],
  );
  const showAll = useCallback(() => write(new Set()), [write]);
  const hideAll = useCallback(() => write(new Set(keysSignature.split(","))), [write, keysSignature]);

  return { hidden, visible, toggle, setHidden: write, showAll, hideAll };
}
