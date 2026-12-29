// #8875: a whole season change with every kind of auction open, on prod's tables, rules and triggers,
// through the real code: the change itself, the wages and the settlement. Names and money are made up.
// Runs on PGlite, and on PostgreSQL 17 with CZ_TEST_PG_BIN.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PROD_TRIGGERS, SCHEMA } from "./__fixtures__/auctionNoFall9390Db.js";
import { NATIVE, openTestDb } from "./testdb/openTestDb.ts";
import { pgSupabase } from "./testdb/pgSupabase.ts";
import { addProdShape } from "./testdb/prodShape.ts";
import { LAUNCH_REFERENCE_YEAR } from "./riderSeasonAge.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
globalThis.fetch = async () => new Response("null", { status: 200, headers: { "content-type": "application/json" } }); // no network: Discord has no address
const { advanceSeasonCutover, computeSeasonUuid } = await import("./seasonTransition.js");
const { applyLeaderShiftExtension, DEFAULT_AUCTION_CONFIG } = await import("./auctionEngine.js");
const { finalizeExpiredAuctions } = await import("./auctionFinalization.js");
const { expiredOnAuction, seasonChangeLimit } = await import("./auctionSeasonChange8875.ts");
const { quoteBatchExtension } = await import("./contractBatchExtension.js");
const { auctionSeasonState, riderAuctionMustEndBefore } = await import("./auctionSeasonState8875.ts");
const { AGING_ABILITIES, runGradualAgingTick } = await import("./gradualAging8531.ts");

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const S6 = computeSeasonUuid(6), S7 = computeSeasonUuid(7); // the ids prod gives them
// Far ahead of any real clock. 26/12 2099 is a Saturday, 17:00 in Copenhagen.
const CHANGE = "2099-12-26T16:00:00Z";
const file = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");
const born = (ageInSeason7) => `${LAUNCH_REFERENCE_YEAR + 6 - ageInSeason7}-05-05`;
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

async function world(t, { on = true, noFall = false, aging = null } = {}) {
  const { db, connect } = await openTestDb(t);
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  await db.exec(NO_ROLES);
  await db.exec((await file("2026-05-02-auction-timing-config.sql")).replace(/^(ALTER TABLE .* ENABLE ROW|CREATE POLICY)[^;]*;/gm, ""));
  await db.exec("UPDATE auction_timing_config SET weekday_open_hour=8, weekday_close_hour=24, weekend_open_hour=8, weekend_close_hour=24");
  await addProdShape(db);
  await db.exec(`SET check_function_bodies = off; ${await readFile(new URL("./__fixtures__/auctionNoFall9390Prod.sql", import.meta.url), "utf8")}; RESET check_function_bodies;`);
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

const quietly = async (work) => {
  const { log, warn } = console; console.log = () => {}; console.warn = () => {};
  try { return await work(); } finally { Object.assign(console, { log, warn }); }
};
const BID_AT = "2099-12-26T09:00:00Z", SOON = "2099-12-26T16:05:00Z", LATER = "2099-12-27T12:00:00Z";
const instant = (value) => new Date(value).toISOString();
const PAUSED = /auctions_paused_season_change/;

/** Five teams, one auction of every kind, and enough plain ones to make 20 that stay open. */
async function everyKind(w) {
  const { supabase, team, rider, auction } = w;
  const teams = { seller: await team("Seller"), buyer: await team("Buyer"), poor: await team("Poor", { balance: 100_000 }), full: await team("Full U23"), promo: await team("Promo") };
  const bid = async (auctionId, teamId, amount, at = BID_AT) => (await supabase.rpc("place_auction_bid_6181", {
    p_auction_id: auctionId, p_team_id: teamId, p_amount: amount, p_bid_time: at })).error;
  const sale = async (row, end, winner, price, more = {}) => {
    const riderId = await rider(row), auctionId = await auction(riderId, end, { seller_team_id: row.team_id ?? null, ...more });
    if (winner) {
      const error = await bid(auctionId, winner, price); assert.equal(error, null, error?.message);
      await supabase.from("auctions").update({ current_bidder_id: winner, current_price: price }).eq("id", auctionId);
    }
    return { riderId, auctionId };
  };
  const youth = (age) => ({ team_id: null, birthdate: born(age), squad: null, salary: null, contract_end_season: null, contract_length: null });
  const junior = { is_youth: true, reservation_squad: "junior" };
  await rider({ team_id: teams.poor, salary: 500_000 }); // more than the team has, sponsor money included
  for (let i = 0; i < 30; i++) await rider({ team_id: teams.full, squad: "u23", is_academy: true, birthdate: born(20) });
  for (let i = 0; i < 29; i++) await rider({ team_id: teams.promo });
  for (let i = 0; i < 2; i++) await rider({ team_id: teams.promo, squad: "u23", is_academy: true, birthdate: born(23) });
  const { seller, buyer, poor, full, promo } = teams;
  const cast = {
    free: await sale({ team_id: null }, SOON, buyer, 50_000, { seller_team_id: buyer, current_bidder_id: buyer }),
    own: await sale({ team_id: seller }, LATER, buyer, 60_000),
    youth: await sale(youth(18), LATER, buyer, 30_000, junior),
    expiredSold: await sale({ team_id: seller, contract_end_season: 6 }, LATER, buyer, 40_000),
    expiredUnsold: await sale({ team_id: seller, contract_end_season: 6 }, LATER),
    poor: await sale({ team_id: seller }, LATER, poor, 70_000),
    turns19: await sale(youth(19), LATER, full, 30_000, junior),
    promo: await sale({ team_id: seller }, LATER, promo, 45_000),
  };
  for (let i = 0; i < 12; i++) await sale({ team_id: seller }, "2099-12-28T12:00:00Z");
  return { teams, cast, bid, sale };
}

const runs = (w) => {
  let clock = Date.parse(CHANGE);
  return {
    advance: (supabase = w.supabase) => quietly(() => advanceSeasonCutover({ supabase, fromSeasonId: S6, now: new Date(CHANGE), clock: () => new Date(clock += 1000) })),
    settle: (at, supabase = w.supabase) => quietly(() => finalizeExpiredAuctions({ supabase, now: new Date(at), notifyTeamOwner: async () => {} })),
  };
};
const codes = (results) => Object.fromEntries(results.map((result) => [result.auction_id, result.error ?? result.code]));

let endBalance;
for (const noFall of [false, true]) {
  test(`#8875 (1-10, 13-16${noFall ? ", 18: with auction_no_fall_9390 on" : ""}): a whole change with 20 auctions open`, async (t) => {
    const w = await world(t, { noFall });
    const { supabase, db, get, auction, rider } = w;
    const { teams, cast, bid, sale } = await everyKind(w);
    const { advance, settle } = runs(w);
    const money = async (teamId) => (await db.query("SELECT type, amount::float8 AS amount, related_entity_id FROM finance_transactions WHERE team_id=$1 ORDER BY amount", [teamId])).rows;
    const paid = async (teamId) => (await money(teamId)).filter((row) => Object.values(cast).some((one) => one.auctionId === row.related_entity_id)).map((row) => row.amount);

    // Not on auction: a computer team's young rider whose contract has run out. He moves up to the senior squad and stays, as today.
    const computer = await w.team("Computer", { is_ai: true, user_id: null });
    const movesUp = await rider({ team_id: computer, squad: "u23", is_academy: true, birthdate: born(24), contract_end_season: 6 });

    // (1, 2) Everyone may cross the change, except the rider who retires at it.
    const retiree = await sale({ team_id: teams.seller, birthdate: born(41) }, LATER, teams.buyer, 10_000);
    for (const kind of ["free", "own", "youth"]) assert.equal(await seasonChangeLimit(supabase, cast[kind].riderId), null, kind);
    assert.equal(await seasonChangeLimit(supabase, retiree.riderId), "rider_retires");
    const noticed = await rider({ birthdate: born(37), retirement_notice_season: 6, retirement_notice_after_season: 6, retirement_notice_given_at: "2099-12-10T12:00:00Z" });
    assert.equal(await seasonChangeLimit(supabase, noticed), "rider_retires");
    assert.equal(await seasonChangeLimit(supabase, await rider({ birthdate: born(37) })), null);
    // The pages are told the same: a last time for the retiree only, and no pause yet.
    const friday = new Date("2099-12-25T12:00:00Z");
    assert.equal(await riderAuctionMustEndBefore(supabase, retiree.riderId, friday), instant(CHANGE));
    assert.equal(await riderAuctionMustEndBefore(supabase, cast.own.riderId, friday), null);
    assert.deepEqual(await auctionSeasonState(supabase, friday), { paused: false, change_at: instant(CHANGE), season: null });

    // Until the change the seller can extend, also a contract that ends now.
    const refused = async () => {
      const riders = await Promise.all([cast.own, cast.expiredSold, cast.expiredUnsold].map((one) => get("riders", one.riderId)));
      const season = (await db.query("SELECT number FROM seasons WHERE status='active'")).rows[0].number;
      const batch = await quoteBatchExtension({ supabase, teamId: teams.seller, body: { items: riders.map((one) => ({ riderId: one.id, seasons: 1 })) },
        deps: { assertSalaryIncreaseAllowed: async () => null, getActiveConsequencesForTeam: async () => [] } });
      const inBatch = batch.body.errors.filter((one) => one.errorCode === "rider_on_auction_contract_expired").map((one) => one.riderId);
      assert.deepEqual([...await expiredOnAuction(supabase, riders, season)].sort(), inBatch.sort());
      return inBatch;
    };
    assert.deepEqual(await refused(), []);

    // (3) A bid two minutes before the change extends the auction past it, but never the retiree's.
    const lateBid = async (one) => {
      await supabase.from("auctions").update({ calculated_end: "2099-12-26T15:58:00Z" }).eq("id", one.auctionId);
      await quietly(() => applyLeaderShiftExtension({ supabase, auctionId: one.auctionId, previousLeader: teams.seller,
        bidTime: new Date("2099-12-26T15:57:00Z"), bidCfg: { ...DEFAULT_AUCTION_CONFIG, weekend_open_hour: 8, weekend_close_hour: 24 } }));
      return Date.parse((await get("auctions", one.auctionId)).calculated_end);
    };
    assert.ok(await lateBid(cast.promo) > Date.parse(CHANGE));
    assert.ok(await lateBid(retiree) < Date.parse(CHANGE));
    await supabase.from("auctions").update({ calculated_end: LATER, extension_count: 0 }).eq("id", cast.promo.auctionId);

    // (4) His auction holds the change back. The other 20 do not.
    const waiting = await advance();
    assert.deepEqual([waiting.status, waiting.blockers], ["waiting", ["auctions"]]);
    await supabase.from("auctions").update({ status: "cancelled" }).eq("id", retiree.auctionId);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM auctions WHERE status IN ('active','extended')")).rows[0].n, 20);

    // (15) The server dies half-way: the wages are booked, the season is not open.
    const dies = Object.assign(Object.create(supabase), { rpc: (name, args) => name === "commit_season_cutover_reset"
      ? Promise.resolve({ data: null, error: { message: "server died" } }) : supabase.rpc(name, args) });
    await assert.rejects(advance(dies), /server died/);
    const open = async () => (await db.query("SELECT id, status, calculated_end, current_price, current_bidder_id FROM auctions ORDER BY id")).rows;
    const before = await open();
    // The pages say so,
    const { paused, season } = await auctionSeasonState(supabase, new Date("2099-12-26T16:06:00Z"));
    assert.deepEqual([paused, season], [true, 7]);
    // (13) and until it opens, nobody can bid, set an autobid or start an auction,
    assert.match((await bid(cast.own.auctionId, teams.full, 90_000, "2099-12-26T16:06:00Z")).message, PAUSED);
    assert.match((await supabase.from("auction_proxy_bids").insert({ auction_id: cast.own.auctionId, team_id: teams.buyer, max_amount: 90_000 })).error.message, PAUSED);
    const spare = await rider({ team_id: teams.seller });
    await assert.rejects(auction(spare, LATER, { seller_team_id: teams.seller }), PAUSED);
    // (16) and nothing is settled, though one auction has run out.
    assert.deepEqual(codes(await settle("2099-12-26T16:07:00Z")), { [cast.free.auctionId]: "auctions_paused_season_change" });
    assert.deepEqual(await open(), before);

    // The change goes on where it stopped, and opens the season. Meanwhile a run has read its list in the
    // pause, and reaches the auction when the season is open: it has got its extra time and is left open.
    let opening = null;
    const slow = Object.assign(Object.create(supabase), { rpc: async (name, args) => {
      if (name === "begin_auction_settlement_8875") opening ??= await advance();
      return supabase.rpc(name, args);
    } });
    assert.deepEqual(codes(await settle("2099-12-26T16:07:00Z", slow)), { [cast.free.auctionId]: "auction_end_moved" });
    assert.equal(opening.status, "published");
    assert.deepEqual([(await get("auctions", cast.free.auctionId)).status, (await get("riders", cast.free.riderId)).team_id, await paid(teams.buyer)], ["active", null, []]);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM auction_settlement_marks_8875")).rows[0].n, 0, "the marker is gone");
    assert.equal((await get("seasons", S7)).status, "active");
    assert.equal((await advance()).status, "already_published");
    assert.equal((await auctionSeasonState(supabase, new Date("2099-12-26T16:30:00Z"))).paused, false);

    // A contract that ran out on auction cannot be extended. The rider with a contract left can.
    assert.deepEqual(await refused(), [cast.expiredSold.riderId, cast.expiredUnsold.riderId].sort());

    // (6, 7) The wages: once, not for the rider whose contract ran out, and no emergency loan.
    const wages = async (teamId) => (await money(teamId)).filter((row) => row.type === "salary").map((row) => row.amount);
    assert.deepEqual(await wages(teams.seller), [-16_000]); // 19 riders, two with a contract that ran out, one retired
    // With #9390 on, wages the team cannot pay wait until its auction has closed.
    assert.deepEqual(await wages(teams.poor), noFall ? [] : [-500_000]);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM loans")).rows[0].n, 0);

    // (14) Only the auction that ran out in the pause is moved: 10 minutes after the season opened, once.
    const openedAt = (await db.query("SELECT opened_at FROM season_cutover_readiness")).rows[0].opened_at;
    const newEnd = new Date(openedAt).getTime() + 600_000;
    assert.equal(Date.parse((await get("auctions", cast.free.auctionId)).calculated_end), newEnd);
    assert.equal(instant((await get("auctions", cast.own.auctionId)).calculated_end), instant(LATER));
    assert.deepEqual(await settle(newEnd - 1000), []);
    assert.deepEqual(codes(await settle(newEnd + 1000)), { [cast.free.auctionId]: "completed" });
    assert.deepEqual(await settle(newEnd + 2000), []);

    // A team short of money cannot place a new bid.
    if (!noFall) assert.ok((await get("teams", teams.poor)).balance < 0);
    assert.match((await bid(cast.promo.auctionId, teams.poor, 46_000, "2099-12-26T17:00:00Z")).message, /market_gate_6181/);

    // A change that runs through leaves the computer team's rider with his old contract; the one that stopped here gave him a new one.
    await supabase.from("riders").update({ contract_end_season: 6 }).eq("id", movesUp);
    // Traded before the change and delivered after it, with the contract he had (#9258): he stays with his buyer.
    const delivered = await rider({ team_id: teams.buyer, contract_end_season: 6 });

    // Sunday: every auction closes as it was led when the change started.
    const settled = codes(await settle("2099-12-27T12:01:00Z"));
    assert.deepEqual(Object.fromEntries(Object.entries(cast).filter(([name]) => name !== "free").map(([name, one]) => [name, settled[one.auctionId]])),
      { own: "completed", youth: "youth_completed_senior", expiredSold: "completed", expiredUnsold: "no_bids", poor: "completed", turns19: "youth_completed_senior", promo: "completed" });
    const owner = Object.fromEntries(await Promise.all(Object.entries(cast).map(async ([name, one]) => [name, (await get("riders", one.riderId)).team_id])));
    assert.deepEqual(owner, { free: teams.buyer, own: teams.buyer, youth: teams.buyer, expiredSold: teams.buyer, expiredUnsold: null, poor: teams.poor, turns19: teams.full, promo: teams.promo });
    // Only the unsold rider is let go when the auctions have closed.
    assert.deepEqual([(await get("riders", movesUp)).squad, (await get("riders", movesUp)).team_id], ["senior", computer]);
    assert.equal((await get("riders", delivered)).team_id, teams.buyer);
    // (5) The buyer of the expired contract has a new one that covers season 7. The others keep theirs.
    assert.ok((await get("riders", cast.expiredSold.riderId)).contract_end_season >= 7);
    assert.equal((await get("riders", cast.own.riderId)).contract_end_season, 8);
    // Every buyer pays once and every seller is paid once, also when the clock runs again.
    assert.deepEqual(await settle("2099-12-27T12:02:00Z"), []);
    assert.deepEqual(Object.fromEntries(await Promise.all(Object.entries(teams).map(async ([name, teamId]) => [name, await paid(teamId)]))), {
      seller: [40_000, 45_000, 60_000, 70_000], buyer: [-60_000, -50_000, -40_000, -30_000], poor: [-70_000], full: [-30_000], promo: [-45_000] });
    // (7) The team that could not pay both is below zero, and cannot bid until it is above again.
    const after = (await get("teams", teams.poor)).balance;
    assert.equal(after, 100_000 + (await money(teams.poor)).reduce((sum, row) => sum + row.amount, 0));
    // The same balance with and without #9390, but for the interest: wages that wait do not put the team below zero at the change.
    const interest = (await money(teams.poor)).filter((row) => row.type === "interest").reduce((sum, row) => sum + row.amount, 0);
    assert.equal(interest < 0, !noFall);
    endBalance ??= after - interest;
    assert.equal(after - interest, endBalance);
    assert.deepEqual(await wages(teams.poor), [-500_000]);
    assert.ok(after < 0);
    const plain = (await db.query("SELECT id FROM auctions WHERE status='active' LIMIT 1")).rows[0].id;
    assert.match((await bid(plain, teams.poor, 1000, "2099-12-27T13:00:00Z")).message, /market_gate_6181/);
  });
}

test("#8875 (19): switch off, one open auction holds the whole change back, as today", async (t) => {
  const w = await world(t, { on: false });
  const { teams, cast, bid } = await everyKind(w);
  assert.equal(await seasonChangeLimit(w.supabase, cast.own.riderId), "season_change");
  assert.equal(await auctionSeasonState(w.supabase, new Date("2099-12-25T12:00:00Z")), null);
  assert.equal(await riderAuctionMustEndBefore(w.supabase, await w.rider({ birthdate: born(41) }), new Date("2099-12-25T12:00:00Z")), null);
  const result = await runs(w).advance();
  assert.deepEqual([result.status, result.blockers], ["waiting", ["auctions"]]);
  assert.equal((await w.get("seasons", S6)).status, "active");
  assert.equal(await bid(cast.own.auctionId, teams.full, 90_000, "2099-12-26T16:06:00Z"), null);
  assert.equal(codes(await runs(w).settle("2099-12-26T16:07:00Z"))[cast.free.auctionId], "completed");
});

// Two connections at once need a real server; CI runs this file on PostgreSQL 17 too.
const twoConnections = { skip: NATIVE ? false : "needs CZ_TEST_PG_BIN" };
/** Starts the work and proves that it waits for the other connection. */
async function waits(work) {
  let done = false;
  const result = work.then((value) => ({ value }), (error) => ({ error })).finally(() => { done = true; });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(done, false, "it should wait");
  return { result };
}
/** The riders this is about: three sold over the change (30 is still too young to decline, 31 is not), one who becomes a free agent at it, one who stays, one who retires. */
async function agingCast(w) {
  const kinds = await everyKind(w);
  const { cast, teams } = kinds;
  const stays = await w.rider({ team_id: teams.seller });
  const retires = await w.rider({ team_id: teams.seller });
  const ages = { turns30: [cast.promo.riderId, 30], turns31: [cast.own.riderId, 31], sold33: [cast.poor.riderId, 33], free34: [cast.expiredUnsold.riderId, 34], stays: [stays, 32], retires: [retires, 41] };
  for (const [riderId, age] of Object.values(ages)) {
    await w.db.query("UPDATE riders SET birthdate=$2 WHERE id=$1", [riderId, born(age)]);
    await w.insert("rider_derived_abilities", { rider_id: riderId, ability_caps: {}, ability_progress: {}, teamwork: 60, leadership: 60, ...Object.fromEntries(AGING_ABILITIES.map((key) => [key, 60])) });
  }
  return { ...kinds, riders: Object.fromEntries(Object.entries(ages).map(([name, [riderId]]) => [name, riderId])) };
}
const levels = async ({ db }, riders) => Object.fromEntries(await Promise.all(Object.entries(riders).map(async ([name, riderId]) => {
  const { rows: [row] } = await db.query("SELECT * FROM rider_derived_abilities WHERE rider_id=$1", [riderId]);
  return [name, Object.fromEntries(AGING_ABILITIES.map((key) => [key, Number(row[key])]))];
})));
const everyLine = async ({ db }) => (await db.query(`SELECT t.name, f.type, f.amount::float8 AS amount, f.related_entity_id FROM finance_transactions f
  JOIN teams t ON t.id=f.team_id ORDER BY t.name, f.type, f.amount, f.related_entity_id`)).rows;
const NIGHT = 86_400_000;

test("#8875 + #8531 (20): auctions and gradual aging in the same season change, stopped twice on the way", async (t) => {
  const outcome = {};
  // The same world twice. Gradual aging may only move WHEN a rider declines: never the money, the sales or how much he loses.
  for (const aging of ["off", "on"]) await t.test(`gradual aging ${aging}`, async (part) => {
    const w = await world(part, { aging });
    const { supabase, db, get } = w;
    const { cast, teams, riders } = await agingCast(w);
    const { advance, settle } = runs(w);
    const start = await levels(w, riders);
    const lines = async (type) => (await everyLine(w)).filter((row) => row.type === type);

    // First the server dies in the middle of the aging, after two riders; then just before the season opens.
    let saved = 0;
    const inAging = Object.assign(Object.create(supabase), { rpc: (name, args) => /^apply_rider_development/.test(name) && ++saved > 2
      ? Promise.resolve({ data: null, error: { message: "server died" } }) : supabase.rpc(name, args) });
    await assert.rejects(advance(inAging), /server died|progression/i);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM rider_development_log")).rows[0].n, 2, "two riders were saved before it died");
    assert.equal((await get("seasons", S6)).status, "active");
    assert.match((await w.supabase.from("auction_proxy_bids").insert({ auction_id: cast.own.auctionId, team_id: teams.buyer, max_amount: 90_000 })).error.message, PAUSED);
    const beforeOpening = Object.assign(Object.create(supabase), { rpc: (name, args) => name === "commit_season_cutover_reset"
      ? Promise.resolve({ data: null, error: { message: "server died" } }) : supabase.rpc(name, args) });
    await assert.rejects(advance(beforeOpening), /server died/);
    assert.equal((await advance()).status, "published");
    assert.equal((await advance()).status, "already_published");

    // Wages and sponsor once per team, however often the change was started.
    const names = ["Buyer", "Full U23", "Poor", "Promo", "Seller"];
    assert.deepEqual((await lines("salary")).map((row) => row.name), names.slice(1), "the buyer had no riders at the change");
    assert.deepEqual((await lines("sponsor")).map((row) => row.name), names);
    assert.ok((await lines("sponsor")).every((row) => row.amount > 0));

    // The change itself: with gradual aging nobody who rides on has lost anything yet, and each has one plan.
    const changed = await levels(w, riders);
    const { rows: plan } = await db.query("SELECT rider_id, season_number, ability, point_no, applied_at FROM rider_aging_plan ORDER BY 1,3,4");
    const planned = (name) => plan.filter((row) => row.rider_id === riders[name]).length;
    const riding = ["turns31", "sold33", "free34", "stays"];
    assert.deepEqual(riding.map((name) => planned(name) > 0), riding.map(() => aging === "on"));
    assert.deepEqual([planned("retires"), planned("turns30")], [0, 0]);
    assert.deepEqual(changed.turns30, start.turns30);
    assert.equal((await get("riders", riders.retires)).is_retired, true);
    for (const name of riding) assert.equal(JSON.stringify(changed[name]) === JSON.stringify(start[name]), aging === "on", name);
    assert.ok(plan.every((row) => row.season_number === 7 && row.applied_at === null));

    // Sunday: the auctions close, and the riders move with the rest of their decline.
    await settle("2099-12-27T12:01:00Z");
    assert.deepEqual(await settle("2099-12-27T12:02:00Z"), []);
    const owner = async (name) => (await get("riders", riders[name])).team_id;
    assert.deepEqual(await Promise.all(riding.map(owner)), [teams.buyer, teams.poor, null, teams.seller]);

    // Every night of the season at six. An unfinished stage holds the first one back.
    const race = (row) => supabase.from("races").update(row).eq("id", id(802));
    let last = null, points = 0;
    for (let night = 0; night < 45; night += 1) {
      const now = new Date(Date.parse("2099-12-29T05:05:00Z") + night * NIGHT);
      if (night === 0 && aging === "on") assert.equal((await runGradualAgingTick({ supabase, now })).blocked, "stages");
      if (night === 0) await race({ status: "completed", stages_completed: 1 });
      last = await runGradualAgingTick({ supabase, now });
      points += last.points;
      assert.equal((await runGradualAgingTick({ supabase, now })).points, 0, "a second run takes nothing");
    }
    assert.equal(last.blocked, aging === "on" ? null : "off");
    assert.equal(points, plan.length);
    outcome[aging] = {
      levels: await levels(w, riders), lines: await everyLine(w),
      // Without gradual aging, wear is also noted on teamwork and leadership, which never decline (#9681).
      wear: (await db.query("SELECT rider_id, wear - 'teamwork' - 'leadership' AS wear FROM rider_wear ORDER BY rider_id")).rows,
      teams: (await db.query("SELECT name, balance::float8 AS balance FROM teams ORDER BY name")).rows,
      riders: (await db.query("SELECT id, team_id, squad, salary, contract_end_season, is_retired FROM riders ORDER BY id")).rows,
      auctions: (await db.query("SELECT id, status, current_price, current_bidder_id FROM auctions ORDER BY id")).rows,
      loans: (await db.query("SELECT count(*)::int AS n FROM loans")).rows[0].n,
    };
  });
  assert.deepEqual(outcome.on, outcome.off);
  assert.equal(outcome.on.loans, 0);
});

test("#8875 + #8531 (21): an auction settles while its rider declines, in both orders", twoConnections, async (t) => {
  const w = await world(t, { aging: "on" });
  const { db } = w, other = await w.connect();
  const { cast, teams, riders } = await agingCast(w);
  const { advance, settle } = runs(w);
  assert.equal((await advance()).status, "published");
  await db.exec(`UPDATE races SET status='completed', stages_completed=1; UPDATE rider_aging_plan SET due_date='2099-12-28'`);
  await db.query("UPDATE auctions SET calculated_end='2099-12-29T05:00:00Z' WHERE id=ANY($1)", [[cast.own.auctionId, cast.poor.auctionId]]);
  const NOW = "2099-12-29T05:05:00Z", fall = (one) => one.query("SELECT apply_due_rider_aging('2099-12-28',$1) AS result", [NOW]);
  const { rows: plan } = await db.query("SELECT rider_id, count(*)::int AS n FROM rider_aging_plan GROUP BY rider_id");
  const before = await levels(w, riders);

  // The decline came first: the settlement waits for the rider, and then sells him.
  await other.exec("BEGIN");
  await fall(other);
  const sale = await waits(settle(NOW));
  await other.exec("COMMIT");
  assert.equal((await sale.result).error, undefined);
  assert.deepEqual([(await w.get("riders", riders.turns31)).team_id, (await w.get("riders", riders.sold33)).team_id], [teams.buyer, teams.poor]);
  // Both at once, again and again: nothing is left, sold twice or taken twice.
  const otherSide = runs({ ...w, supabase: pgSupabase(other) });
  const both = await Promise.all([settle(NOW), otherSide.settle(NOW), runGradualAgingTick({ supabase: pgSupabase(other), now: new Date(NOW) })]);
  assert.deepEqual([both[0], both[1], both[2].points], [[], [], 0]);
  const after = await levels(w, riders);
  const lost = (name) => AGING_ABILITIES.reduce((sum, key) => sum + before[name][key] - after[name][key], 0);
  for (const name of ["turns31", "sold33", "free34", "stays"]) assert.equal(lost(name), plan.find((row) => row.rider_id === riders[name]).n, name);
  for (const one of [cast.own, cast.poor]) assert.equal((await everyLine(w)).filter((row) => row.related_entity_id === one.auctionId).length, 2);

  // The sale came first: the decline waits for the rider, and then takes its point from the buyer's rider.
  await db.query(`INSERT INTO rider_aging_plan(rider_id,season_id,season_number,ability,point_no,due_date,adds_wear) VALUES ($1,$2,7,'climbing',99,'2099-12-28',true)`, [riders.turns31, S7]);
  await other.exec("BEGIN");
  await other.query("UPDATE riders SET team_id=$2 WHERE id=$1", [riders.turns31, teams.full]);
  const decline = await waits(fall(db));
  await other.exec("COMMIT");
  assert.deepEqual((await decline.result).value.rows[0].result, { riders: 1, points: 1 });
  assert.equal((await levels(w, riders)).turns31.climbing, after.turns31.climbing - 1);
  assert.equal((await w.get("riders", riders.turns31)).team_id, teams.full);
});

test("#8875: a rider is set free or put up for auction again, never both, in both orders", twoConnections, async (t) => {
  const w = await world(t);
  const { db, supabase } = w, other = await w.connect();
  const { cast, teams } = await everyKind(w);
  const { advance, settle } = runs(w);
  const { riderId } = cast.expiredUnsold;
  const relist = (seller, bidder = null, rider = riderId) => other.query(`INSERT INTO auctions(id, rider_id, seller_team_id, current_bidder_id, status, starting_price, current_price, min_increment, calculated_end)
    VALUES (gen_random_uuid(), $1, $2, $3, 'active', 1000, 1000, 1, '2099-12-29T12:00:00Z') RETURNING id`, [rider, seller, bidder]);
  const openOn = async (rider = riderId) => (await db.query("SELECT count(*)::int AS n FROM auctions WHERE rider_id=$1 AND status IN ('active','extended')", [rider])).rows[0].n;
  assert.equal((await advance()).status, "published");
  assert.equal((await w.get("riders", riderId)).team_id, teams.seller, "on auction at the change, so he stayed");

  // The new auction came first and is not finished yet: the release waits for it, and then leaves him alone.
  await db.query("UPDATE auctions SET status='completed' WHERE id=$1", [cast.expiredUnsold.auctionId]);
  await other.exec("BEGIN");
  const { rows: [auction] } = await relist(teams.seller);
  const release = await waits(settle(LATER));
  await other.exec("COMMIT");
  assert.equal((await release.result).error, undefined);
  assert.deepEqual([(await w.get("riders", riderId)).team_id, await openOn()], [teams.seller, 1]);

  // Unsold again. The release came first: the new auction waits for it, and is refused because he has left.
  await db.query("UPDATE auctions SET status='completed' WHERE id=$1", [auction.id]);
  await db.exec("BEGIN");
  await db.query("SELECT release_expired_rider_8875($1,$2,6)", [riderId, teams.seller]);
  const late = await waits(relist(teams.seller));
  await db.exec("COMMIT");
  assert.match((await late.result).error.message, /rider_left_team_8875/);
  const free = await w.get("riders", riderId);
  assert.deepEqual([free.team_id, await openOn()], [null, 0]);
  // Anyone may still put the free agent up, with the first bid, as always.
  await relist(teams.buyer, teams.buyer);
  assert.equal(await openOn(), 1);

  // The release writes what the change's own release writes, and nothing when the rider is no longer as it was read.
  const { buildContractReleasePatch } = await import("./contractExpiryRelease.js");
  const status = async (rider, team) => (await supabase.rpc("release_expired_rider_8875", { p_rider_id: rider, p_team_id: team, p_season_number: 6 })).data;
  for (const more of [{}, { squad: "u23", is_academy: true, birthdate: born(20) }]) {
    const rider = await w.rider({ team_id: teams.seller, contract_end_season: 6, ...more });
    const before = await w.get("riders", rider);
    assert.equal(await status(rider, teams.buyer), "changed", "another team's rider");
    for (const change of [{ contract_end_season: 8 }, { pending_team_id: teams.buyer }]) {
      await supabase.from("riders").update(change).eq("id", rider);
      assert.equal(await status(rider, teams.seller), "changed", JSON.stringify(change));
      await supabase.from("riders").update({ contract_end_season: 6, pending_team_id: null }).eq("id", rider);
    }
    assert.deepEqual(await w.get("riders", rider), before);
    assert.equal(await status(rider, teams.seller), "released");
    assert.deepEqual(await w.get("riders", rider), { ...before, ...buildContractReleasePatch(before) });
  }

  // Switch off: a new auction is written exactly as today.
  await db.exec("UPDATE app_config SET value='\"off\"' WHERE key='auctions_cross_season_8875'");
  const loose = await w.rider({ team_id: null });
  await relist(teams.seller, null, loose);
  assert.equal(await openOn(loose), 1);
});

// The rehearsal of the season change (G12) opens its own auctions. A rule added here must not stop it (#9302).
test("#9302: the rehearsal can open every kind of auction with the switch on, and each leader has one bid", async (t) => {
  const { openAuction } = await import("../../scripts/season-rehearsal/inner/auctions.mjs");
  const w = await world(t);
  const seller = await w.team("Seller"), buyer = await w.team("Buyer");
  const loose = { team_id: null, salary: null, contract_end_season: null, contract_length: null };
  const kinds = { free: [loose, buyer], intake: [loose, buyer, { seller_team_id: null, is_youth: true, expired_intake_team_id: seller }],
    own: [{ team_id: seller }, buyer], unsold: [{ team_id: seller }, null] };
  for (const [kind, [row, winner, more]] of Object.entries(kinds)) {
    const rider = { id: await w.rider(row), team_id: row.team_id };
    const auctionId = await openAuction(w.supabase, rider, buyer, LATER, winner, more, BID_AT).catch((error) => assert.fail(`${kind}: ${error.message}`));
    const { current_bidder_id, current_price, requested_start } = await w.get("auctions", auctionId);
    assert.deepEqual([current_bidder_id, Number(current_price), new Date(requested_start)], [winner, 10_000, new Date(BID_AT)], kind);
    const { rows: bids } = await w.db.query("SELECT team_id, amount::int AS amount, bid_time FROM auction_bids WHERE auction_id=$1", [auctionId]);
    assert.deepEqual(bids, winner ? [{ team_id: winner, amount: 10_000, bid_time: new Date(BID_AT) }] : [], kind);
  }
});

const TOKEN = id(501);
const claimSql = `SELECT claim_season_cutover('${S6}','${S7}','${TOKEN}','${CHANGE}')`;
const placeBid = (db, auctionId, teamId, amount) => db.query("SELECT place_auction_bid_6181($1,$2,$3,$4)", [auctionId, teamId, amount, "2099-12-26T15:59:59Z"]);
const bidsOn = async (db, auctionId) => (await db.query("SELECT count(*)::int AS n FROM auction_bids WHERE auction_id=$1", [auctionId])).rows[0].n;

test("#8875 (11): a bid at the moment the change starts is whole or refused", twoConnections, async (t) => {
  const w = await world(t);
  const { db } = w, other = await w.connect();
  const { teams, cast } = await everyKind(w);
  const { auctionId } = cast.own;

  // The bid came first: the change waits, and then finds the whole bid.
  await other.exec("BEGIN");
  await placeBid(other, auctionId, teams.full, 90_000);
  await db.exec("BEGIN");
  const change = await waits(db.query(claimSql));
  await other.exec("COMMIT");
  assert.equal((await change.result).error, undefined);
  assert.equal(await bidsOn(db, auctionId), 2);

  // The change came first: the next bid waits for it. The change gives up, and the bid counts.
  let bid = await waits(placeBid(other, auctionId, teams.full, 95_000));
  await db.exec("ROLLBACK");
  assert.equal((await bid.result).error, undefined);
  assert.equal(await bidsOn(db, auctionId), 3);

  // The change starts: the bid is refused, and nothing of it is left.
  await db.exec("BEGIN");
  await db.query(claimSql);
  bid = await waits(placeBid(other, auctionId, teams.full, 99_000));
  const request = await w.connect();
  const marker = await waits(request.query("SELECT begin_auction_write_8875($1) AS state", [id(601)]));
  await db.exec("COMMIT");
  assert.match((await bid.result).error.message, PAUSED);
  assert.equal((await marker.result).value.rows[0].state, "paused");
  assert.equal(await bidsOn(db, auctionId), 3);
});

test("#8875: the two switches turned on at the same moment: the second one is refused", twoConnections, async (t) => {
  const w = await world(t, { on: false });
  const other = await w.connect();
  const turnOn = (db, key) => db.query(`INSERT INTO app_config(key,value) VALUES($1,'"on"') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [key]);
  await other.exec("BEGIN");
  await turnOn(other, "auction_no_fall_9390");
  const second = await waits(turnOn(w.db, "auctions_cross_season_8875"));
  await other.exec("COMMIT");
  assert.match((await second.result).error.message, /cannot be on together/);
});

test("#8875 (12): the change waits for a settlement that has begun, and nothing is paid twice", twoConnections, async (t) => {
  const w = await world(t);
  const { db } = w, other = await w.connect();
  const { cast } = await everyKind(w);
  // One auction runs out just before the change; its settlement and the change run at the same time.
  await db.query("UPDATE auctions SET calculated_end='2099-12-26T15:59:50Z' WHERE id=$1", [cast.free.auctionId]);
  await other.exec("BEGIN");
  await other.query("SELECT begin_auction_settlement_8875($1,$2)", [cast.free.auctionId, TOKEN]);
  const change = await waits(db.query(claimSql));
  await other.exec("COMMIT");
  assert.match((await change.result).error.message, /waiting for auction settlement/);
  await other.query("SELECT end_auction_settlement_8875($1,$2,false)", [cast.free.auctionId, TOKEN]);

  const { advance } = runs(w), otherSide = runs({ ...w, supabase: pgSupabase(other) });
  let [status, settled] = await Promise.all([advance().then((r) => r.status, () => "failed"), otherSide.settle("2099-12-26T16:00:01Z")]);
  for (let i = 0; i < 3 && status !== "published"; i++) { await otherSide.settle("2099-12-26T16:00:02Z"); status = (await advance()).status; }
  assert.equal(status, "published");
  assert.ok(settled.length <= 1);
  assert.equal((await w.get("auctions", cast.free.auctionId)).status, "completed");
  const { rows } = await db.query("SELECT amount::float8 AS amount FROM finance_transactions WHERE related_entity_id=$1", [cast.free.auctionId]);
  assert.deepEqual(rows.map((row) => row.amount), [-50_000]);
});
