// #9329 · Rytterranglistens kolonner: kolonnesættet, det gamle enhedsvalg og
// kolonnearket til tabelstandarden (TASTE P25, docs/design/TABLE_STANDARD.md).
// Ren logik uden React, så reglerne kan testes med `node --test`.
//
// Siden har to former:
// - Kontakten `tanstack_table_9074` slukket, eller telefon: som før. Kun de seks
//   valgfri kolonner kan slås til og fra (loadColumnVisibility).
// - Kontakten tændt på computer: alle kolonner står i kolonnearket i grupper,
//   og navneblokken (placering, navn og nation) er låst.
import type { SheetColumn } from "../components/ui/dataTable/tanstackTableModel.ts";
import { mergeOwnedHiddenColumns, parseHiddenColumns } from "../lib/accountColumnChoice.ts";
import type { UiPrefKey } from "../lib/userUiPrefs.ts";

type ColumnDef = { key: string; labelKey: string };
type OptionalColumnDef = ColumnDef & { defaultVisible: boolean };

// Altid-synlige sejr-kolonner (kategori-sejre), venstre mod højre.
export const WIN_COLS: readonly ColumnDef[] = [
  { key: "stage_wins", labelKey: "rankings.colStageWins" },
  { key: "gc_wins", labelKey: "rankings.colGcWins" },
  { key: "classic_wins", labelKey: "rankings.colClassicWins" },
  { key: "pts_wins", labelKey: "rankings.colPtsWins" },
  { key: "mtn_wins", labelKey: "rankings.colMtnWins" },
  { key: "young_wins", labelKey: "rankings.colYoungWins" },
];

// Valgfri kolonner. Standard: top 3 og top 10 vises, trøjedagene er skjult.
export const OPTIONAL_COLS: readonly OptionalColumnDef[] = [
  { key: "top3", labelKey: "rankings.colTop3", defaultVisible: true },
  { key: "top10", labelKey: "rankings.colTop10", defaultVisible: true },
  { key: "yellow_days", labelKey: "rankings.colYellowDays", defaultVisible: false },
  { key: "green_days", labelKey: "rankings.colGreenDays", defaultVisible: false },
  { key: "polka_days", labelKey: "rankings.colPolkaDays", defaultVisible: false },
  { key: "white_days", labelKey: "rankings.colWhiteDays", defaultVisible: false },
];

export const WIN_VIEW_KEYS: readonly string[] = ["gc_wins", "classic_wins", "total_wins"];

export const COLUMNS_STORAGE_KEY = "cz.riderRankings.columns";

// ── Som før (kontakten slukket, og telefonen) ────────────────────────────────

export function defaultColumnVisibility(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  OPTIONAL_COLS.forEach((c) => {
    out[c.key] = c.defaultVisible;
  });
  return out;
}

function readStoredObject(storage: Pick<Storage, "getItem"> | null | undefined): Record<string, unknown> | null {
  try {
    const raw = storage?.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    // catch-ok: blokeret eller ulæseligt lager = standardvalget.
    return null;
  }
}

/** De seks valgfri kolonners synlighed. Kun kendte nøgler læses; resten er standard. */
export function loadColumnVisibility(storage: Pick<Storage, "getItem"> | null | undefined): Record<string, boolean> {
  const out = defaultColumnVisibility();
  const stored = readStoredObject(storage);
  if (!stored) return out;
  OPTIONAL_COLS.forEach((c) => {
    const value = stored[c.key];
    if (typeof value === "boolean") out[c.key] = value;
  });
  return out;
}

// ── Tabelstandarden (kontakten tændt, computer) ──────────────────────────────

/** Standarden gælder på computeren. Telefonen tegner D-047-tabellen som før. */
export function usesTableStandard(engineOn: boolean, isMobile: boolean): boolean {
  return engineOn && !isMobile;
}

/** Navneblokken: placering, navn og nation. Står fast og kan ikke slås fra. */
export const RIDER_COLUMN_KEY = "rider";

export const COLUMN_GROUPS = { rider: "rider", results: "results", wins: "wins", jerseys: "jerseys" } as const;

type CatalogColumn = { key: string; labelKey: string; group: string; locked?: boolean };

/** Alle tabellens kolonner i tabellens rækkefølge. */
export const STANDARD_COLUMNS: readonly CatalogColumn[] = [
  { key: RIDER_COLUMN_KEY, labelKey: "rankings.thRider", group: COLUMN_GROUPS.rider, locked: true },
  { key: "nation", labelKey: "rankings.thNation", group: COLUMN_GROUPS.rider, locked: true },
  { key: "badges", labelKey: "rankings.thBadges", group: COLUMN_GROUPS.rider },
  { key: "team", labelKey: "rankings.thTeam", group: COLUMN_GROUPS.rider },
  { key: "points", labelKey: "rankings.colPoints", group: COLUMN_GROUPS.results },
  ...WIN_COLS.map((c) => ({ ...c, group: COLUMN_GROUPS.wins })),
  { key: "total_wins", labelKey: "rankings.colTotalWins", group: COLUMN_GROUPS.wins },
  { key: "prize_earned", labelKey: "rankings.colPrize", group: COLUMN_GROUPS.results },
  { key: "top3", labelKey: "rankings.colTop3", group: COLUMN_GROUPS.results },
  { key: "top10", labelKey: "rankings.colTop10", group: COLUMN_GROUPS.results },
  { key: "yellow_days", labelKey: "rankings.colYellowDays", group: COLUMN_GROUPS.jerseys },
  { key: "green_days", labelKey: "rankings.colGreenDays", group: COLUMN_GROUPS.jerseys },
  { key: "polka_days", labelKey: "rankings.colPolkaDays", group: COLUMN_GROUPS.jerseys },
  { key: "white_days", labelKey: "rankings.colWhiteDays", group: COLUMN_GROUPS.jerseys },
];

/** Gruppens navn i kolonnearket. */
export const COLUMN_GROUP_LABEL_KEYS: Record<string, string> = {
  [COLUMN_GROUPS.rider]: "rankings.thRider",
  [COLUMN_GROUPS.results]: "rankings.columnGroupResults",
  [COLUMN_GROUPS.wins]: "rankings.viewWins",
  [COLUMN_GROUPS.jerseys]: "rankings.columnGroupJerseyDays",
};

/** Kolonner der kan slås fra (alt undtagen navneblokken). */
export const HIDEABLE_KEYS: readonly string[] = STANDARD_COLUMNS.filter((c) => !c.locked).map((c) => c.key);

const OPTIONAL_DEFAULTS = new Map(OPTIONAL_COLS.map((c) => [c.key, c.defaultVisible]));

/** Standardvalget: trøjedagene er skjult, alt andet vises (samme som før). */
export function defaultHiddenColumns(): Set<string> {
  return new Set(HIDEABLE_KEYS.filter((key) => OPTIONAL_DEFAULTS.get(key) === false));
}

/**
 * Det gamle valg på enheden som skjulte nøgler. Den gamle nøgle
 * (`cz.riderRankings.columns`, {kolonne: vist}) er startpunktet for kontovalget,
 * så ingen mister et valg, de allerede har truffet. Nøglen skrives ikke længere
 * af kolonnearket; den slukkede side læser og skriver den som før.
 * En kolonne uden gemt valg følger standarden.
 */
export function readHiddenColumns(storage: Pick<Storage, "getItem"> | null | undefined): Set<string> {
  const stored = readStoredObject(storage);
  const hidden = defaultHiddenColumns();
  if (!stored) return hidden;
  for (const key of HIDEABLE_KEYS) {
    const value = stored[key];
    if (value === true) hidden.delete(key);
    else if (value === false) hidden.add(key);
  }
  return hidden;
}

/**
 * Kontonøglen for kolonnearkets valg (fælles regel på #9329: `table_hidden_columns_<side>`).
 * Værdien er de SKJULTE nøgler, kommasepareret, som på Rytterdatabasen.
 */
export const RANKINGS_COLUMN_PREF = "table_hidden_columns_rider_rankings" satisfies UiPrefKey;

/**
 * Det skjulte sæt: kontoens valg, når det kendes (også "" = alle vises);
 * ellers det gamle valg på enheden, læst én gang som startpunkt.
 */
export function resolveHiddenColumns(
  known: boolean,
  stored: string | null | undefined,
  legacy: ReadonlySet<string>,
): Set<string> {
  return known ? parseHiddenColumns(stored, HIDEABLE_KEYS) : new Set(legacy);
}

/** Flet kun arkets ændringer ind, hvis kontoens valg ankommer efter klikket. */
export function serializeRankingsHidden(
  hidden: ReadonlySet<string>,
  previous: ReadonlySet<string> = new Set(),
  stored?: string,
): string {
  const merged = resolveHiddenColumns(stored !== undefined, stored, previous);
  for (const key of HIDEABLE_KEYS) {
    if (previous.has(key) === hidden.has(key)) continue;
    if (hidden.has(key)) merged.add(key);
    else merged.delete(key);
  }
  return mergeOwnedHiddenColumns(stored, merged, HIDEABLE_KEYS);
}

/** Kolonnerne i den valgte visning. «Sejre» viser kun navneblokken, status, hold og de tre sejrstal. */
export function standardColumnKeys(showWins: boolean): string[] {
  return STANDARD_COLUMNS.filter(
    (c) => !showWins || c.group === COLUMN_GROUPS.rider || WIN_VIEW_KEYS.includes(c.key),
  ).map((c) => c.key);
}

/**
 * Kolonnearkets liste for visningen. I «Sejre» er de tre sejrstal låst, for
 * visningen findes kun for at sammenligne dem.
 */
export function sheetColumns(showWins: boolean, label: (labelKey: string) => string): SheetColumn[] {
  const keys = new Set(standardColumnKeys(showWins));
  return STANDARD_COLUMNS.filter((c) => keys.has(c.key)).map((c) => ({
    key: c.key,
    label: label(c.labelKey),
    group: c.group,
    locked: Boolean(c.locked) || (showWins && WIN_VIEW_KEYS.includes(c.key)),
  }));
}

/**
 * De skjulte kolonner, tabellen får (TanStacks columnVisibility). Tabellen får
 * altid alle kolonner; visningen «Sejre» skjuler resten her, og visningens
 * låste kolonner skjules aldrig.
 */
export function hiddenInView(hidden: ReadonlySet<string>, showWins: boolean): Set<string> {
  const sheet = sheetColumns(showWins, (key) => key);
  const inView = new Set(sheet.map((c) => c.key));
  const locked = new Set(sheet.filter((c) => c.locked).map((c) => c.key));
  const out = new Set(STANDARD_COLUMNS.filter((c) => !inView.has(c.key)).map((c) => c.key));
  for (const key of hidden) if (inView.has(key) && !locked.has(key)) out.add(key);
  return out;
}

/**
 * Nyt samlet valg efter en ændring i arket. Arket kender kun visningens
 * kolonner; kolonner uden for visningen beholder deres valg, og visningens
 * låste kolonner beholder det valg, de har i «Overblik».
 */
export function mergeHiddenFromSheet(
  current: ReadonlySet<string>,
  next: ReadonlySet<string>,
  showWins: boolean,
): Set<string> {
  const editable = new Set(
    sheetColumns(showWins, (key) => key)
      .filter((c) => !c.locked)
      .map((c) => c.key),
  );
  const merged = new Set([...current].filter((key) => !editable.has(key)));
  for (const key of next) if (editable.has(key)) merged.add(key);
  return merged;
}
