// #9329/#9466 · Spillets tabeller ét sted (spejler backend/lib/tableRegistry.js;
// backend/lib/tableRegistry.test.js fejler, hvis de to lister skilles ad).

/** Tabeller med egen kontakt til den nye fælles tabel (`table_<id>_9329`). */
export const TABLE_FLAG_IDS = [
  "rider_database", "team", "auctions", "transfers", "rider_rankings",
  "watchlist", "team_profile", "standings", "global_rank",
  "training_groups",
] as const;

/** Tabeller, hvis kolonnevalg allerede kan gemmes, men som endnu ikke har en kontakt. */
export const LATER_TABLE_IDS = [
  "academy_ledger", "academy_talents", "calendar", "contracts", "finance", "hall_of_fame",
  "race_archive", "race_history", "scout_jobs", "scout_reports", "staff", "team_development",
  "team_stats", "trade_list", "training", "world_catalog", "youth_races", "youth_squad", "youth_standings",
] as const;

export const TABLE_IDS = [...TABLE_FLAG_IDS, ...LATER_TABLE_IDS] as const;

export type TableId = (typeof TABLE_IDS)[number];
export type TableHiddenPrefKey = `table_hidden_columns_${TableId}`;
export type TableOrderPrefKey = `table_column_order_${TableId}`;
/** Telefonens eget valg (ejer 17/12): et flyt på telefonen ændrer aldrig computerens tabel. */
export type TablePhoneHiddenPrefKey = `table_phone_hidden_columns_${TableId}`;
export type TablePhoneOrderPrefKey = `table_phone_column_order_${TableId}`;
export type TablePrefKey = TableHiddenPrefKey | TableOrderPrefKey | TablePhoneHiddenPrefKey | TablePhoneOrderPrefKey;

export const tableFlagKey = (id: TableId): string => `table_${id}_9329`;
export const tableHiddenPrefKey = <T extends TableId>(id: T): `table_hidden_columns_${T}` => `table_hidden_columns_${id}`;
export const tableOrderPrefKey = <T extends TableId>(id: T): `table_column_order_${T}` => `table_column_order_${id}`;

export const tablePhoneHiddenPrefKey = <T extends TableId>(id: T): `table_phone_hidden_columns_${T}` => `table_phone_hidden_columns_${id}`;
export const tablePhoneOrderPrefKey = <T extends TableId>(id: T): `table_phone_column_order_${T}` => `table_phone_column_order_${id}`;

export const TABLE_PREF_KEYS: readonly TablePrefKey[] = TABLE_IDS.flatMap((id) => [
  tableHiddenPrefKey(id), tableOrderPrefKey(id), tablePhoneHiddenPrefKey(id), tablePhoneOrderPrefKey(id),
]);
