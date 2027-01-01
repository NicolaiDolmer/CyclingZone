// #9329/#9466 · Spillets tabeller ét sted: hvilke der har et kolonnevalg på
// kontoen, og hvilke der har deres egen kontakt til den nye fælles tabel.
//
// Spejles af frontend/src/lib/tableRegistry.ts; tableRegistry.test.js fejler,
// hvis de to lister skilles ad. En ny tabel = én linje her, én linje dér, og for
// en kontakt også én række i en migration.
//
// `flag: true` = tabellen er i udrulningen og har sin egen kontakt
// (`table_<id>_9329`, off | beta | on). Manglende række i app_config = off.

/** @type {ReadonlyArray<{ id: string, label: string, flag?: boolean }>} */
export const TABLES = Object.freeze([
  // Udrulningen på #9329, i den aftalte rækkefølge. `label` er admin-tekst (dansk).
  { id: "rider_database", label: "Rytterdatabasen", flag: true },
  { id: "team", label: "Mit hold (Trup)", flag: true },
  { id: "auctions", label: "Auktioner", flag: true },
  { id: "transfers", label: "Transfers", flag: true },
  { id: "rider_rankings", label: "Rytterranglister", flag: true },
  { id: "watchlist", label: "Ønskelisten", flag: true },
  { id: "team_profile", label: "Holdprofilen", flag: true },
  { id: "standings", label: "Stillinger", flag: true },
  { id: "global_rank", label: "Verdensranglisten", flag: true },
  { id: "training_groups", label: "Træning: Grupper", flag: true }, // #9253
  // Senere tabeller: kolonnevalget kan gemmes; kontakten kommer med tabellens egen PR.
  { id: "academy_ledger", label: "Akademiets regnskab" },
  { id: "academy_talents", label: "Akademiets talenter" },
  { id: "calendar", label: "Kalenderen" },
  { id: "contracts", label: "Kontrakter" },
  { id: "finance", label: "Økonomi" },
  { id: "hall_of_fame", label: "Hall of Fame" },
  { id: "race_archive", label: "Løbsarkivet" },
  { id: "race_history", label: "Løbshistorikken" },
  { id: "scout_jobs", label: "Spejderopgaver" },
  { id: "scout_reports", label: "Scoutrapporter" },
  { id: "staff", label: "Stab" },
  { id: "team_development", label: "Holdets udvikling" },
  { id: "team_stats", label: "Holdets statistik" },
  { id: "trade_list", label: "Byttelisten" },
  { id: "training", label: "Træning" },
  { id: "world_catalog", label: "Løbskataloget" },
  { id: "youth_races", label: "Ungdomsløb" },
  { id: "youth_squad", label: "Ungdomstruppen" },
  { id: "youth_standings", label: "Ungdomsstillinger" },
]);

export const TABLE_IDS = Object.freeze(TABLES.map((table) => table.id));
export const TABLE_FLAG_IDS = Object.freeze(TABLES.filter((table) => table.flag).map((table) => table.id));

/** Tabellens egen kontakt i app_config. */
export const tableFlagKey = (id) => `table_${id}_9329`;
/** De SKJULTE kolonner, kommasepareret ("" = standarden). */
export const tableHiddenPrefKey = (id) => `table_hidden_columns_${id}`;
/** Spillerens egen rækkefølge, kommasepareret ("" = standarden). */
export const tableOrderPrefKey = (id) => `table_column_order_${id}`;
/** Telefonen har sit eget valg (ejer 17/12), så et flyt dér ikke ændrer computeren. */
export const tablePhoneHiddenPrefKey = (id) => `table_phone_hidden_columns_${id}`;
export const tablePhoneOrderPrefKey = (id) => `table_phone_column_order_${id}`;

export const TABLE_FLAG_KEYS = Object.freeze(TABLE_FLAG_IDS.map(tableFlagKey));
export const TABLE_PREF_KEYS = Object.freeze(TABLE_IDS.flatMap((id) => [
  tableHiddenPrefKey(id), tableOrderPrefKey(id), tablePhoneHiddenPrefKey(id), tablePhoneOrderPrefKey(id),
]));

/** Admin-tavlens poster (stageFlagCatalog.js). */
export const TABLE_STAGE_FLAGS = Object.freeze(
  TABLES.filter((table) => table.flag).map((table) =>
    Object.freeze({ key: tableFlagKey(table.id), area: "squad", label: `Ny fælles tabel: ${table.label}` }),
  ),
);
