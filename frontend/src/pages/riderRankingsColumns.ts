// #9329 · Rytterranglistens kolonner: kolonnesættet, det gamle enhedsvalg og
// kolonnearket til tabelstandarden (TASTE P25, docs/design/TABLE_STANDARD.md).
// Ren logik uden React, så reglerne kan testes med `node --test`.
//
// Siden har to former:
// - Kontakten `table_rider_rankings_9329` slukket, eller telefon: som før. Kun de seks
//   valgfri kolonner kan slås til og fra (loadColumnVisibility).
// - Kontakten tændt på computer: alle kolonner står i kolonnearket i grupper,
//   og navneblokken (placering, flag og navn) er låst.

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
export function usesTableStandard(standard: boolean, isMobile: boolean): boolean {
  return standard && !isMobile;
}

/** Navneblokken: placering, flag og navn (ejer 23/12). Står fast og kan ikke slås fra. */
export const RIDER_COLUMN_KEY = "rider";
export const RANK_COLUMN_KEY = "rank";

const LEAD_SLOTS: Record<string, "rank" | "nation" | "name"> = {
  [RANK_COLUMN_KEY]: "rank",
  nation: "nation",
  [RIDER_COLUMN_KEY]: "name",
};

export const COLUMN_GROUPS = { rider: "rider", results: "results", wins: "wins", jerseys: "jerseys" } as const;

type CatalogColumn = { key: string; labelKey: string; group: string; locked?: boolean };

/** Alle tabellens kolonner i tabellens rækkefølge. */
export const STANDARD_COLUMNS: readonly CatalogColumn[] = [
  { key: RANK_COLUMN_KEY, labelKey: "rankings.thRank", group: COLUMN_GROUPS.rider, locked: true },
  { key: "nation", labelKey: "rankings.thNation", group: COLUMN_GROUPS.rider, locked: true },
  { key: RIDER_COLUMN_KEY, labelKey: "rankings.thRider", group: COLUMN_GROUPS.rider, locked: true },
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

const OPTIONAL_DEFAULTS = new Map(OPTIONAL_COLS.map((c) => [c.key, c.defaultVisible]));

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
export function rankingStandardColumns(showWins: boolean, label: (labelKey: string) => string) {
  const keys = new Set(standardColumnKeys(showWins));
  return STANDARD_COLUMNS.filter((c) => keys.has(c.key)).map((c) => ({
    // Sejre har tre obligatoriske tal. Brug egne nøgler, så en ændring i
    // arket ikke sletter Overbliks valg for de samme tal på kontoen.
    key: showWins && WIN_VIEW_KEYS.includes(c.key) ? `wins.${c.key}` : c.key,
    sourceKey: c.key,
    slot: LEAD_SLOTS[c.key],
    sheetLabel: label(c.labelKey),
    group: c.group,
    locked: Boolean(c.locked) || (showWins && WIN_VIEW_KEYS.includes(c.key)),
    defaultHidden: OPTIONAL_DEFAULTS.get(c.key) === false,
  }));
}
