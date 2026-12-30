// #8875: prod's tables, rules and triggers with season 6 raced to the end and season 7 ready, so a test can
// run the real season change. PGlite, or PostgreSQL 17 with CZ_TEST_PG_BIN. Names and money are made up.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PROD_TRIGGERS, SCHEMA } from "./auctionNoFall9390Db.js";
import { openTestDb } from "../testdb/openTestDb.ts";
import { pgSupabase } from "../testdb/pgSupabase.ts";
import { addProdShape } from "../testdb/prodShape.ts";
import { LAUNCH_REFERENCE_YEAR } from "../riderSeasonAge.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
globalThis.fetch = async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } }); // no network: Discord has no address
const { computeSeasonUuid } = await import("../seasonTransition.js");

export const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
export const S6 = computeSeasonUuid(6), S7 = computeSeasonUuid(7); // the ids prod gives them
// Far ahead of any real clock. 26/12 2099 is a Saturday, 17:00 in Copenhagen.
export const CHANGE = "2099-12-26T16:00:00Z";
const file = (name) => readFile(new URL(`../../../database/${name}`, import.meta.url), "utf8");
export const born = (ageInSeason7) => `${LAUNCH_REFERENCE_YEAR + 6 - ageInSeason7}-05-05`;
const NO_ROLES = SCHEMA.replace(/CREATE ROLE \w+;/g, "");

// Unique keys prod has on tables without an id, and the ones the code upserts on.
const KEYS = { seasons: "number", season_end_claims: "season_id", training_plans: "team_id,rider_id,season_id", rider_condition: "rider_id",
  rider_derived_abilities: "rider_id", season_standings: "season_id,team_id", training_date_work: "team_id,tick_date",
  season_form_reset_runs: "season_id", academy_season_intake_runs: "season_id,team_id", global_rank_season_start_snapshot: "season_id,team_id",
  board_profiles: "team_id,plan_type", academy_graduation: "rider_id,season_id", training_rider_ticks: "rider_id,tick_date,game_day" };
const MIGRATIONS = [
  "2026-11-24-7323-season-squad-promotion.sql", "2026-12-08-9302-season-parking.sql",
  "2026-12-08-9302-season-cutover.sql", "2026-12-08-9302-season-resume.sql", "2026-12-08-9302-season-transition-delivery.sql", "2026-12-08-9302-season-transition-indexes.sql",
  "2026-12-08-9302-youth-promotion.sql", "2026-12-08-9302-youth-season-intake.sql", "2026-12-08-9302-board-season-end.sql",
  "2026-11-15-8153-pending-rider-releases.sql", "2026-12-16-9258-atomic-system-release.sql", "2026-12-18-9435-training-midnight-from.sql", "2026-12-18-9561-debt-breach-season.sql",
  "2026-12-22-9704-cutover-training-apart.sql", "2026-07-10-emergency-loan-idempotency.sql", "2026-12-20-9390-auction-no-fall.sql", "2026-12-23-8875-auctions-across-season-change.sql",
];

const SPONSOR_MIGRATIONS = ["2026-06-21-sponsor-contracts.sql", "2026-08-04-3316-midseason-sponsor-activation.sql"];

// #8531, for the tests with both switches on. The curves are made up.
const AGING_KEYS = { rider_development_log: "rider_id,season_id", rider_derived_ability_history: "rider_id,snapshot_date,source" };
const AGING_MIGRATIONS = ["2026-10-30-7390-private-config.sql", "2026-11-20-6110-rider-wear.sql", "2026-12-22-8531-gradual-aging.sql",
  "2026-12-29-8531-aging-empty-groups.sql"];
const XP = {
  price: { base: 10, growth: 0.05 }, potentialXp: [{ at: 1, value: 10 }, { at: 3, value: 30 }, { at: 6, value: 90 }],
  ageShare: { physical: [{ at: 28, value: 1 }, { at: 32, value: 0.5 }, { at: 36, value: 0.1 }], mental: [{ at: 32, value: 1 }, { at: 36, value: 0.5 }, { at: 40, value: 0.2 }] },
  offFocusShare: 0.1, raceOffFocusShare: 0.2, typeShare: { signatur: 1, sekundaer: 0.8, haandvaerk: 0.5, andenRolle: 0.3, svaghed: 0.1 },
  aging: { physical: [{ at: 30, value: 0 }, { at: 31, value: 0.1 }, { at: 40, value: 0.2 }], mental: [{ at: 30, value: 0 }, { at: 40, value: 0.1 }] },
};

export async function world(t, { on = true, noFall = false, aging = null, sponsors = false } = {}) {
  const { db, connect } = await openTestDb(t);
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  await db.exec(NO_ROLES);
  await db.exec((await file("2026-05-02-auction-timing-config.sql")).replace(/^(ALTER TABLE .* ENABLE ROW|CREATE POLICY)[^;]*;/gm, ""));
  await db.exec("UPDATE auction_timing_config SET weekday_open_hour=8, weekday_close_hour=24, weekend_open_hour=8, weekend_close_hour=24");
  // The sponsor contracts' own keys and checks: at most one active and one pending per team.
  if (sponsors) {
    await db.exec("CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$");
    for (const name of SPONSOR_MIGRATIONS) await db.exec(await file(name));
  }
  await addProdShape(db);
  await db.exec(`SET check_function_bodies = off; ${await readFile(new URL("./auctionNoFall9390Prod.sql", import.meta.url), "utf8")}; RESET check_function_bodies;`);
  await db.exec(PROD_TRIGGERS);
  await db.exec(Object.entries(KEYS).map(([table, key]) => `CREATE UNIQUE INDEX ON ${table}(${key});`).join(""));
  await db.exec("ALTER TABLE training_train_now_locks ADD COLUMN IF NOT EXISTS instant_at timestamptz; ALTER TABLE riders ADD COLUMN IF NOT EXISTS promotion_pending_to text, ADD COLUMN IF NOT EXISTS promotion_pending_since timestamptz; CREATE TABLE IF NOT EXISTS sale_escrows(id uuid PRIMARY KEY, status text, deal_type text, deal_id uuid)"); // newer than the types
  // The ranking has its own tests (#9302); here its two steps only have to exist.
  await db.exec("CREATE FUNCTION apply_global_rank_season_rollover(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'applied' $$");
  if (aging) await db.exec(`CREATE SCHEMA IF NOT EXISTS auth; CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
    ${Object.entries(AGING_KEYS).map(([table, key]) => `CREATE UNIQUE INDEX ON ${table}(${key});`).join("")}`);
  for (const name of [...MIGRATIONS, ...(aging ? AGING_MIGRATIONS : [])]) {
    const sql = (await file(name)).replaceAll("INDEX CONCURRENTLY", "INDEX"); // several statements at once run in a transaction
    await assert.doesNotReject(async () => db.exec(sql), name);
  }
  // The two switches are refused together until #9390 is solved. What they do together is still tested here.
  if (on && noFall) await db.exec("ALTER TABLE app_config DISABLE TRIGGER refuse_both_auction_switches_8875");
  await db.exec(`INSERT INTO app_config(key,value) VALUES ('market_commitment_6181','"on"'), ('academy_enabled','true'), ('season_transition_planned_at','"${CHANGE}"')
      ${on ? `, ('auctions_cross_season_8875','"on"')` : ""}${noFall ? `, ('auction_no_fall_9390','"on"')` : ""}
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
    INSERT INTO seasons(id,number,status,start_date) VALUES ('${S6}',6,'active','2099-11-29'), ('${S7}',7,'upcoming','2099-12-27');`);
  if (aging) {
    await db.query("UPDATE app_config SET value=$1::jsonb WHERE key='gradual_aging_8531'", [JSON.stringify(aging)]);
    await db.exec(`INSERT INTO app_config(key,value) VALUES ('development_xp_model','"on"'), ('development_xp_from_date','"2099-12-01"')`);
    await db.query("INSERT INTO private_config(key,value) VALUES ('development_xp_params',$1::jsonb)", [JSON.stringify(XP)]);
  }
  const supabase = pgSupabase(db);
  const insert = async (table, row) => { const { error } = await supabase.from(table).insert(row); assert.equal(error, null, `${table}: ${error?.message}`); };
  let next = 1000;
  // The old season is raced to the end, and the new one has a calendar.
  await insert("league_divisions", [{ id: 1, tier: 3, pool_index: 1, squad: "senior", label: "D3" }, { id: 2, tier: 3, pool_index: 1, squad: "junior", label: "J3" }]);
  await insert("races", [{ id: id(801), season_id: S6, name: "Last", status: "completed", race_type: "single", stages: 1, stages_completed: 1, league_division_id: 1, squad: "senior" },
    { id: id(802), season_id: S7, name: "First", status: "scheduled", race_type: "single", stages: 1, stages_completed: 0, league_division_id: 2, squad: "junior" }]);
  await insert("race_stage_schedule", [{ race_id: id(801), stage_number: 1, scheduled_at: "2099-12-26T13:00:00Z", game_day: 27 },
    { race_id: id(802), stage_number: 1, scheduled_at: "2099-12-28T13:00:00Z", game_day: 2 }]);
  const team = async (name, row = {}) => { const teamId = id(next++); await insert("users", { id: teamId }); await insert("teams", { id: teamId, user_id: teamId, name, division: 3, junior_league_division_id: 2, balance: 1_000_000, ...row }); return teamId; };
  const rider = async (row = {}) => { const riderId = id(next++); await insert("riders", { id: riderId, firstname: "Test", lastname: `R${next}`, birthdate: born(27), squad: "senior",
    salary: 1000, contract_length: 2, contract_end_season: 8, market_value: 50_000, base_value: 50_000, current_production_value: 4000, potentiale: 4, primary_type: "climber", ...row }); return riderId; };
  // The change compares created_at with its own start, which is the database's clock.
  const auction = async (riderId, end, row = {}) => { const auctionId = id(next++); const { now } = (await db.query("SELECT clock_timestamp() AS now")).rows[0]; await insert("auctions", { id: auctionId, rider_id: riderId, status: "active", starting_price: 100, current_price: 100,
    calculated_end: end, requested_start: "2099-12-25T10:00:00Z", created_at: now.toISOString(), ...row }); return auctionId; };
  const get = async (table, rowId) => (await supabase.from(table).select("*").eq("id", rowId).single()).data;
  return { db, connect, supabase, insert, team, rider, auction, get };
}

export const quietly = async (work) => {
  const { log, warn } = console; console.log = () => {}; console.warn = () => {};
  try { return await work(); } finally { Object.assign(console, { log, warn }); }
};
