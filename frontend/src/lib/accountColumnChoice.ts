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
import { UI_PREF_STRING_MAX, updateUiPref, useUiPref, useUiPrefKnown } from "./userUiPrefs.ts";
import type { UiPrefKey } from "./userUiPrefs.ts";

type StringPrefKey = Extract<UiPrefKey, "table_hidden_columns_rider_database" | "table_hidden_columns_watchlist" | "table_hidden_columns_team_profile">;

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

/**
 * #9516: den nye tekst for de nøgler, denne tabel ejer (i kolonnesættets orden, så samme
 * valg giver samme tekst), med alt andet i den gemte tekst
 * urørt. Nøglen deles med den færdige tabel (#9329), som også gemmer kolonner, den gamle
 * tabel ikke kender (fx "salary" og "+jersey_days"); dem må et klik her aldrig fjerne.
 * Kan resultatet ikke gemmes (for langt), beholdes den gemte tekst.
 */
export function mergeOwnedHiddenColumns(stored: string | undefined, hidden: Set<string>, allKeys: readonly string[]): string {
  const own = new Set(allKeys);
  const others = String(stored ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token && !own.has(token));
  const text = [...allKeys.filter((key) => hidden.has(key)), ...new Set(others)].join(",");
  return text.length <= UI_PREF_STRING_MAX ? text : (stored ?? "");
}

/** Det gamle enheds-valg (liste over SYNLIGE nøgler) som skjulte nøgler, eller null hvis intet er gemt. */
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
  /** #9329: flet kolonnearkets ændringer ind i kontoens seneste valg. */
  setHidden: (next: Set<string>) => void;
  showAll: () => void;
  hideAll: () => void;
}

export function useAccountColumnChoice(
  prefKey: StringPrefKey,
  allKeys: readonly string[],
  legacyVisibleKey: string | null = null,
  enabled = true,
  defaultHidden?: ReadonlySet<string>,
): AccountColumnChoice {
  // enabled = false: ingen GET /api/me/ui-prefs (flaget slukket = som main, også på netværket).
  const [stored] = useUiPref(prefKey, "", enabled);
  const known = useUiPrefKnown(prefKey);
  const keysSignature = allKeys.join(",");
  // Læses én gang: det gamle valg er kun et startpunkt.
  const [legacy] = useState(() => legacyHiddenColumns(defaultStorage(), legacyVisibleKey, allKeys) ?? defaultHidden);
  const hidden = useMemo(
    () => (known ? parseHiddenColumns(stored, keysSignature.split(",")) : new Set(legacy ?? [])),
    [known, stored, legacy, keysSignature],
  );
  const visible = useMemo(() => new Set(keysSignature.split(",").filter((key) => key && !hidden.has(key))), [hidden, keysSignature]);

  // #9329: skrives først, når kontoens valg er læst, og kun den ene ændring flettes ind.
  // #9516: kun denne tabels egne nøgler ændres; resten af teksten bliver stående.
  const change = useCallback(
    (next: (hidden: Set<string>) => Set<string>) => {
      const all = keysSignature.split(",");
      void updateUiPref(prefKey, (text) =>
        mergeOwnedHiddenColumns(text, next(text === undefined ? new Set(legacy ?? []) : parseHiddenColumns(text, all)), all));
    },
    [prefKey, keysSignature, legacy],
  );
  // En forsinket GET eller 409 kan give et andet udgangspunkt end det viste.
  // Genafspil kun forskellen fra arket, så andre enheders valg overlever.
  const setHidden = useCallback((next: Set<string>) => {
    const changed = keysSignature.split(",").filter(key => hidden.has(key) !== next.has(key));
    change(now => {
      for (const key of changed) {
        if (next.has(key)) now.add(key);
        else now.delete(key);
      }
      return now;
    });
  }, [change, hidden, keysSignature]);
  const toggle = useCallback(
    (key: string) => {
      const hide = !hidden.has(key);
      change((now) => {
        const next = new Set(now);
        if (hide) next.add(key);
        else next.delete(key);
        return next;
      });
    },
    [hidden, change],
  );
  const showAll = useCallback(() => change(() => new Set()), [change]);
  const hideAll = useCallback(() => change(() => new Set(keysSignature.split(","))), [change, keysSignature]);

  return { hidden, visible, toggle, setHidden, showAll, hideAll };
}
