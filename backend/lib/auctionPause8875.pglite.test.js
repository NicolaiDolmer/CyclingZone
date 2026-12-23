// #8875: the auction pause during a season change, on the real migrations (PGlite). The change's
// own claim and opening functions (#9302) are the real ones; teams, riders and money are made up.
// Waiting between two connections is tested on PostgreSQL 17, PGlite has only one.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openTestDb } from "./testdb/openTestDb.ts";
import { SCHEMA } from "./__fixtures__/auctionNoFall9390Db.js";

const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const S6 = id(906), S7 = id(907), TOKEN = id(501), OTHER_TOKEN = id(502), TEAM = id(1);
const file = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");
// Far ahead of any real clock, so the wall clock never decides a result. 26/12 2099 is a Saturday.
const START = "2099-12-26T16:00:00Z", OPENED = "2099-12-26T16:20:00Z";
const PAUSED = /auctions_paused_season_change/;

async function setup(t, { on = true } = {}) {
  const { db } = await openTestDb(t);
  await db.exec(SCHEMA);
  await db.exec(`ALTER TABLE seasons ADD COLUMN start_date date, ADD COLUMN end_date date;
    CREATE TABLE season_end_claims(season_id uuid PRIMARY KEY, claimed_at timestamptz NOT NULL);
    CREATE TABLE training_date_work(season_id uuid); CREATE TABLE training_train_now_locks(season_id uuid);
    CREATE TABLE training_rider_ticks(season_id uuid); CREATE TABLE rider_condition(rider_id uuid);
    CREATE TABLE training_plans(team_id uuid, rider_id uuid, season_id uuid, focus text, intensity text, PRIMARY KEY(team_id,rider_id,season_id));
    CREATE TABLE races(id uuid, season_id uuid, league_division_id integer);
    CREATE TABLE race_stage_schedule(race_id uuid, scheduled_at timestamptz);
    CREATE TABLE sale_escrows(status text);
    ALTER TABLE teams ADD COLUMN is_test_account boolean DEFAULT false, ADD COLUMN league_division_id integer;
    CREATE FUNCTION apply_global_rank_season_rollover(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'applied' $$;`);
  // Reads the config table the way prod has it.
  await db.exec((await file("2026-05-02-auction-timing-config.sql")).replace(/^(ALTER TABLE .* ENABLE ROW|CREATE POLICY)[^;]*;/gm, ""));
  await db.exec("UPDATE auction_timing_config SET weekday_open_hour=8, weekday_close_hour=24, weekend_open_hour=8, weekend_close_hour=24");
  await db.exec(await file("2026-12-08-9302-season-cutover.sql"));
  await db.exec(await file("2026-12-08-9302-season-resume.sql"));
  const migration = await file("2026-12-23-8875-auctions-across-season-change.sql");
  await db.exec("ALTER TABLE app_config ADD COLUMN description text");
  await db.exec(migration);
  assert.equal(await one(db, "SELECT value FROM app_config WHERE key='auctions_cross_season_8875'"), "off", "the migration creates the switch, off");
  if (on) await db.exec(`UPDATE app_config SET value='"on"' WHERE key='auctions_cross_season_8875'`);
  await db.exec(migration); // idempotent
  assert.equal(await one(db, "SELECT public.auctions_cross_season_8875_on()"), on, "a second run leaves the switch as it is");
  await db.exec(`INSERT INTO seasons(id,number,status,start_date) VALUES('${S6}',6,'active','2099-11-29'),('${S7}',7,'upcoming','2099-12-27');
    INSERT INTO teams(id,balance) VALUES('${TEAM}',1000000);`);
  return db;
}

let next = 100;
async function auction(db, end, status = "active") {
  const auctionId = id(next++);
  await db.query("INSERT INTO auctions(id,rider_id,status,calculated_end) VALUES($1,$2,$3,$4)", [auctionId, id(next++), status, end]);
  return auctionId;
}
const one = async (db, sql, args) => Object.values((await db.query(sql, args)).rows[0])[0];
const claim = (db, token = TOKEN, at = START) => one(db, "SELECT claim_season_cutover($1,$2,$3,$4)", [S6, S7, token, at]);
const begin = (db, auctionId, token = TOKEN) => one(db, "SELECT begin_auction_settlement_8875($1,$2)", [auctionId, token]);
const end = (db, auctionId, failed, token = TOKEN) => db.query("SELECT end_auction_settlement_8875($1,$2,$3)", [auctionId, token, failed]);
const endOf = async (db, auctionId) => (await one(db, "SELECT calculated_end FROM auctions WHERE id=$1", [auctionId])).toISOString();
const bid = (db, auctionId) => db.query("INSERT INTO auction_bids(auction_id,team_id,amount) VALUES($1,$2,10)", [auctionId, TEAM]);
const autobid = (db, auctionId, max = 20) => db.query(`INSERT INTO auction_proxy_bids(auction_id,team_id,max_amount) VALUES($1,$2,$3)
  ON CONFLICT (auction_id,team_id) DO UPDATE SET max_amount=EXCLUDED.max_amount`, [auctionId, TEAM, max]);
async function open(db, at = OPENED) {
  await db.query(`UPDATE season_cutover_readiness SET season_end_completed_at=$1, fatigue_reset_at=$1, injury_reset_at=$1,
    form_reset_at=$1, start_completed_at=$1`, [START]);
  return one(db, "SELECT publish_ready_season_cutover($1,$2,$3)", [S6, S7, at]);
}

test("#8875: bid, autobid and new auction are refused from the claim until the season is open", async (t) => {
  const db = await setup(t);
  const running = await auction(db, "2099-12-27T12:00:00Z");
  await bid(db, running);
  await autobid(db, running);
  assert.equal((await claim(db)).status, "claimed");
  assert.equal(await one(db, "SELECT auctions_paused_8875()"), true);
  await assert.rejects(bid(db, running), PAUSED);
  await assert.rejects(autobid(db, running, 30), PAUSED);
  await assert.rejects(auction(db, "2099-12-27T12:00:00Z"), PAUSED);
  assert.equal(await one(db, "SELECT max_amount::int FROM auction_proxy_bids"), 20, "the old autobid still counts");
  assert.equal((await open(db)).status, "published");
  await bid(db, running);
  await autobid(db, running, 30);
  await auction(db, "2099-12-27T12:00:00Z");
});

test("#8875: only auctions that ended in the pause, or right after it, get 10 minutes, once", async (t) => {
  const db = await setup(t);
  const inPause = await auction(db, "2099-12-26T16:05:00Z", "extended");
  const justAfter = await auction(db, "2099-12-26T16:24:00Z");
  const later = await auction(db, "2099-12-26T19:00:00Z");
  const closed = await auction(db, "2099-12-26T15:00:00Z", "completed");
  await claim(db);
  assert.equal(await endOf(db, inPause), "2099-12-26T16:05:00.000Z", "nothing moves before the opening");
  await open(db);
  assert.equal(await endOf(db, inPause), "2099-12-26T16:30:00.000Z");
  assert.equal(await endOf(db, justAfter), "2099-12-26T16:30:00.000Z");
  assert.equal(await endOf(db, later), "2099-12-26T19:00:00.000Z");
  assert.equal(await endOf(db, closed), "2099-12-26T15:00:00.000Z");
  assert.equal(await one(db, "SELECT moved_auctions FROM season_auction_pauses_8875"), 2);
  assert.equal((await open(db, "2099-12-26T18:00:00Z")).status, "already_published");
  assert.equal(await endOf(db, inPause), "2099-12-26T16:30:00.000Z", "a repeated opening moves nothing");
});

test("#8875: a crashed worker leaves the pause standing, and the change resumes in the same pause", async (t) => {
  const db = await setup(t);
  const running = await auction(db, "2099-12-26T16:05:00Z");
  await claim(db);
  // The switch is turned off while the change is down: the pause belongs to the change, not the switch.
  await db.exec("DELETE FROM app_config WHERE key='auctions_cross_season_8875'");
  await assert.rejects(bid(db, running), PAUSED);
  assert.equal(await begin(db, running), "paused");
  assert.equal((await claim(db, OTHER_TOKEN, "2099-12-26T17:00:00Z")).status, "claimed");
  assert.equal(await one(db, "SELECT count(*)::int FROM season_auction_pauses_8875"), 1);
  await open(db, "2099-12-26T17:10:00Z");
  assert.equal(await endOf(db, running), "2099-12-26T17:20:00.000Z");
});

test("#8875: the change waits for a settlement that has begun, also one that failed half-way", async (t) => {
  const db = await setup(t);
  const running = await auction(db, "2099-12-26T15:59:00Z");
  const waits = /Season cutover is waiting for auction settlement/;
  assert.equal(await begin(db, running), "claimed");
  assert.equal(await begin(db, running, OTHER_TOKEN), "busy");
  await assert.rejects(claim(db), waits);
  assert.equal(await one(db, "SELECT count(*)::int FROM season_end_claims"), 0, "a refused claim leaves nothing behind");
  await bid(db, running); // and no pause
  await end(db, running, true);
  await assert.rejects(claim(db), waits);
  assert.equal(await begin(db, running, OTHER_TOKEN), "claimed", "the next run takes it over at once");
  await end(db, running, false); // the dead run's token releases nothing
  assert.equal(await one(db, "SELECT count_open_auction_settlements_8875()"), 1);
  await db.query("UPDATE auctions SET status='completed' WHERE id=$1", [running]);
  await end(db, running, false, OTHER_TOKEN);
  assert.equal(await begin(db, running), "closed");
  assert.equal((await claim(db)).status, "claimed");
  assert.equal(await begin(db, running), "paused");
});

test("#8875: after closing time the new end is 10 minutes into the next opening", async (t) => {
  const db = await setup(t);
  const at = async (opened) => (await one(db, "SELECT auction_end_after_pause_8875($1)", [opened])).toISOString();
  assert.equal(await at("2099-12-26T22:45:00Z"), "2099-12-26T22:55:00.000Z");
  assert.equal(await at("2099-12-26T22:50:00Z"), "2099-12-27T07:10:00.000Z", "an end exactly at closing time is outside");
  assert.equal(await at("2099-12-27T01:00:00Z"), "2099-12-27T07:10:00.000Z", "02:00 at night");
  await db.exec("DELETE FROM auction_timing_config");
  assert.equal(await at("2099-12-26T22:30:00Z"), "2099-12-27T07:10:00.000Z", "default hours: weekend closes 23");
  assert.equal(await at("2099-12-28T08:00:00Z"), "2099-12-28T15:10:00.000Z", "default hours: Monday opens 16");
});

test("#8875: the emergency way out in the runbook opens the market and gives ended auctions time", async (t) => {
  const db = await setup(t);
  const ended = await auction(db, "2020-01-01T12:00:00Z");
  const later = await auction(db, "2099-12-27T12:00:00Z");
  await claim(db);
  await assert.rejects(bid(db, later), PAUSED);
  const runbook = await readFile(new URL("../../docs/SEASON_CUTOVER_RUNBOOK.md", import.meta.url), "utf8");
  const sql = /```sql\s+(BEGIN;(?:(?!```)[\s\S])*season_auction_pauses_8875[\s\S]*?COMMIT;)/.exec(runbook)?.[1];
  assert.ok(sql, "the runbook has the emergency SQL");
  const flag = (value) => db.query("INSERT INTO app_config(key,value) VALUES('season_cutover_enabled',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [value]);
  const refused = async (why) => { await assert.rejects(db.exec(sql), why); await db.exec("ROLLBACK"); };
  await flag('"on"');
  await refused(/Sluk season_cutover_enabled/);
  await flag('"off"');
  await refused(/saesonskifte er i gang/);
  assert.equal(await one(db, "SELECT auctions_paused_8875()"), true, "a refusal changes nothing");
  await db.query("UPDATE season_cutover_readiness SET worker_token=NULL, worker_expires_at=NULL");
  await db.exec(sql);
  await bid(db, later);
  assert.equal(await one(db, "SELECT calculated_end > clock_timestamp() FROM auctions WHERE id=$1", [ended]), true, "an auction that ran out does not close at once");
  assert.equal(await endOf(db, later), "2099-12-27T12:00:00.000Z");
});

test("#8875: a beta reset in the middle of a change does not leave the market shut", async (t) => {
  const db = await setup(t);
  await claim(db);
  await db.exec("CREATE TABLE season_cutover_board_replay(season_id uuid); CREATE TABLE IF NOT EXISTS global_rank_rollover_claims(completed_season_id uuid)");
  await db.exec(await file("2026-12-16-9407-beta-reset-cutover-receipts.sql"));
  assert.equal(await one(db, "SELECT auctions_paused_8875()"), true);
  await db.query("SELECT delete_seasons_for_beta_reset()");
  assert.equal(await one(db, "SELECT auctions_paused_8875()"), false);
});

test("#8875: switch off, the change and the auctions behave exactly as today", async (t) => {
  const db = await setup(t, { on: false });
  const running = await auction(db, "2099-12-26T16:05:00Z");
  assert.equal(await begin(db, running), "off");
  await claim(db);
  await bid(db, running);
  await autobid(db, running);
  await auction(db, "2099-12-27T12:00:00Z");
  // Turned on in the middle of a change: no pause starts, and none ends.
  await db.exec(`UPDATE app_config SET value='"on"' WHERE key='auctions_cross_season_8875'`);
  await bid(db, running);
  await open(db);
  assert.equal(await endOf(db, running), "2099-12-26T16:05:00.000Z");
  for (const table of ["season_auction_pauses_8875", "auction_settlement_marks_8875"]) {
    assert.equal(await one(db, `SELECT count(*)::int FROM ${table}`), 0);
  }
});

test("#8875: the change waits for a bid in progress; a dead server holds it back for a minute at most", async (t) => {
  const db = await setup(t);
  const write = (token) => one(db, "SELECT begin_auction_write_8875($1)", [token]);
  const done = (token) => db.query("SELECT end_auction_write_8875($1)", [token]);
  const WAITS = /Season cutover is waiting for auction settlement/;
  assert.equal(await write(id(601)), "open");
  assert.equal(await write(id(602)), "open", "two players may bid at the same time");
  await done(id(601));
  await assert.rejects(claim(db), WAITS);
  assert.equal(await one(db, "SELECT auctions_paused_8875()"), false, "a change that waits does not pause anything");
  await db.exec("UPDATE auction_write_marks_8875 SET expires_at = clock_timestamp()");
  assert.equal((await claim(db)).status, "claimed");
  assert.equal(await write(id(603)), "paused");
  assert.equal(await one(db, "SELECT count(*)::int FROM auction_write_marks_8875"), 0);
  await open(db);
  assert.equal(await write(id(604)), "open");
  await db.exec("DELETE FROM app_config WHERE key='auctions_cross_season_8875'");
  assert.equal(await write(id(605)), "off");
});

test("#8875 (7): a lead held when the change started stands at that price; any other bid needs cover", async (t) => {
  const db = await setup(t);
  const OTHER = id(2);
  await db.query("INSERT INTO teams(id,balance) VALUES($1,1000000)", [OTHER]);
  const led = await auction(db, "2099-12-27T12:00:00Z"), others = await auction(db, "2099-12-27T12:00:00Z"), empty = await auction(db, "2099-12-27T12:00:00Z");
  const lead = (auctionId, team, price) => db.query("UPDATE auctions SET current_bidder_id=$2, current_price=$3 WHERE id=$1", [auctionId, team, price]);
  const held = (auctionId, team = TEAM) => one(db, "SELECT auction_lead_held_8875($1,$2)", [auctionId, team]);
  await lead(led, TEAM, 100);
  await lead(others, OTHER, 100);
  assert.equal(await held(led), false, "nothing is held before the change");
  await claim(db);
  assert.deepEqual([await held(led), await held(others), await held(others, OTHER), await held(empty)], [true, false, true, false]);
  await open(db);
  assert.equal(await held(led), true);
  await lead(led, OTHER, 150);
  assert.deepEqual([await held(led), await held(led, OTHER)], [false, false]);
  await lead(led, TEAM, 200);
  assert.equal(await held(led), false, "a new, higher bid was checked against the balance");
  await lead(empty, TEAM, 10);
  assert.equal(await held(empty), false, "a first bid after the opening too");
});

test("#8875 (7): a youth rider led at the change is signed below zero, exactly once; without the lead he is not", async (t) => {
  const db = await setup(t);
  await db.exec(`ALTER TABLE riders ADD COLUMN contract_length integer, ADD COLUMN contract_end_season integer, ADD COLUMN acquired_at timestamptz;
    ALTER TABLE races ADD COLUMN race_type text, ADD COLUMN status text, ADD COLUMN stages_completed integer;
    CREATE TABLE race_entries(race_id uuid, rider_id uuid, team_id uuid);
    CREATE FUNCTION count_team_squad_members(p_team uuid, p_squad text, p_rider uuid) RETURNS integer LANGUAGE sql AS $$
      SELECT count(*)::integer FROM riders WHERE team_id=p_team AND squad=p_squad AND id<>p_rider $$;`);
  const youth = async () => {
    const auctionId = await auction(db, "2099-12-27T12:00:00Z");
    const riderId = await one(db, "SELECT rider_id FROM auctions WHERE id=$1", [auctionId]);
    await db.query("INSERT INTO riders(id) VALUES($1)", [riderId]);
    await db.query("UPDATE auctions SET current_bidder_id=$2, current_price=300, is_youth=true WHERE id=$1", [auctionId, TEAM]);
    const sign = () => one(db, `SELECT finalize_academy_acquisition($1,$2,300,10,2,8,$3,$4::jsonb,'u23',8)`, [TEAM, riderId, OPENED,
      JSON.stringify({ type: "academy_signing", amount: -300, related_entity_type: "auction", related_entity_id: auctionId, idempotency_key: `youth_auction_winner:${auctionId}` })]);
    return { riderId, sign };
  };
  const led = await youth();
  await claim(db);
  await db.query("UPDATE teams SET balance=-50 WHERE id=$1", [TEAM]); // the salary
  await open(db);
  const late = await youth();
  assert.equal((await late.sign()).code, "insufficient_balance");
  assert.deepEqual([(await led.sign()).ok, await one(db, "SELECT balance::int FROM teams WHERE id=$1", [TEAM])], [true, -350]);
  assert.equal((await led.sign()).code, "already_assigned");
  assert.equal(await one(db, "SELECT balance::int FROM teams WHERE id=$1", [TEAM]), -350);
  assert.equal(await one(db, "SELECT team_id FROM riders WHERE id=$1", [late.riderId]), null);
});

test("#8875: this switch and auction_no_fall_9390 can never be on together, and the refusal says why", async (t) => {
  const db = await setup(t, { on: false });
  const flip = (key, value) => db.query("INSERT INTO app_config(key,value) VALUES($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [key, value]);
  const on = () => one(db, "SELECT count(*)::int FROM app_config WHERE key IN ('auctions_cross_season_8875','auction_no_fall_9390') AND value IN ('true','\"on\"')");
  const refused = (error) => {
    assert.match(error.message, /auctions_cross_season_8875 and auction_no_fall_9390 cannot be on together/);
    assert.match(error.detail, /wages/);
    return true;
  };
  for (const value of ['"on"', "true"]) {
    for (const [first, second] of [["auction_no_fall_9390", "auctions_cross_season_8875"], ["auctions_cross_season_8875", "auction_no_fall_9390"]]) {
      await flip(first, value);
      await assert.rejects(flip(second, value), refused);
      assert.equal(await on(), 1);
      await flip(second, '"off"'); // turning off, and the same switch again, always passes
      await flip(first, value);
      await flip(first, '"off"');
    }
  }
  await db.exec("DELETE FROM app_config WHERE key IN ('auctions_cross_season_8875','auction_no_fall_9390')");
  await assert.rejects(db.exec(`INSERT INTO app_config(key,value) VALUES ('auctions_cross_season_8875','"on"'),('auction_no_fall_9390','"on"')`), refused);
  await db.exec(`INSERT INTO app_config(key,value) VALUES ('another_switch','"on"')`);
});

test("#8875: the wage message is delivered at most once per team and season, and never without the switch", async (t) => {
  const db = await setup(t);
  await db.exec(`ALTER TABLE teams ADD COLUMN IF NOT EXISTS parked_at timestamptz, ADD COLUMN IF NOT EXISTS is_test_account boolean DEFAULT false;
    CREATE TABLE IF NOT EXISTS notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, type text, title text, message text, metadata jsonb);`);
  const season = await one(db, "SELECT id FROM seasons LIMIT 1");
  await db.query("UPDATE teams SET user_id=$1 WHERE id=$1", [TEAM]);
  const deliver = () => one(db, "SELECT deliver_season_wage_warning_8875($1,$2,'t','m','{}'::jsonb)", [season, TEAM]);
  const inbox = () => one(db, "SELECT count(*)::int FROM notifications");
  await db.query("UPDATE teams SET parked_at=now() WHERE id=$1", [TEAM]);
  assert.equal(await deliver(), "ineligible");
  await db.query("UPDATE teams SET parked_at=NULL WHERE id=$1", [TEAM]);
  assert.deepEqual([await deliver(), await deliver(), await inbox()], ["delivered", "duplicate", 1]);
  await db.exec("DELETE FROM notifications");
  assert.deepEqual([await deliver(), await inbox()], ["duplicate", 0], "a deleted message is not sent again");
  await db.exec("DELETE FROM season_wage_warnings_8875; UPDATE app_config SET value='\"off\"' WHERE key='auctions_cross_season_8875'");
  assert.deepEqual([await deliver(), await inbox()], ["switched_off", 0]);
});

test("#8875 (10): promotions during the change do not take the seat of a bid placed before it; a later bid gets no extra seat", async (t) => {
  const db = await setup(t);
  const migration = await readFile(new URL("../../database/2026-11-24-7323-season-squad-promotion.sql", import.meta.url), "utf8");
  const from = migration.indexOf("CREATE OR REPLACE FUNCTION public.auction_promotion_allowance_7323(");
  await db.exec(`CREATE TABLE IF NOT EXISTS academy_graduation(rider_id uuid, team_id uuid, to_squad text, status text, automatic boolean, resolved_at timestamptz);
    ALTER TABLE academy_graduation ADD COLUMN IF NOT EXISTS to_squad text, ADD COLUMN IF NOT EXISTS automatic boolean, ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
    CREATE TABLE IF NOT EXISTS auction_bids(id uuid DEFAULT gen_random_uuid(), auction_id uuid, team_id uuid, amount bigint, bid_time timestamptz);
    ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS bid_time timestamptz;
    ALTER TABLE riders ADD COLUMN IF NOT EXISTS team_id uuid, ADD COLUMN IF NOT EXISTS pending_team_id uuid, ADD COLUMN IF NOT EXISTS squad text, ADD COLUMN IF NOT EXISTS is_retired boolean;`);
  await db.exec(migration.slice(from, migration.indexOf("$$;", from) + 3));
  await db.exec("ALTER TABLE auctions DISABLE TRIGGER USER; ALTER TABLE auction_bids DISABLE TRIGGER USER");
  const auctionId = await auction(db, OPENED);
  await db.query("UPDATE auctions SET current_bidder_id=$2 WHERE id=$1", [auctionId, TEAM]);
  const rider = await one(db, "INSERT INTO riders(id,team_id,squad) VALUES(gen_random_uuid(),$1,'senior') RETURNING id", [TEAM]);
  await db.query("INSERT INTO academy_graduation(id,rider_id,team_id,to_squad,status,automatic,resolved_at) VALUES(gen_random_uuid(),$1,$2,'senior','promoted',true,'2026-12-26T16:10:00Z')", [rider, TEAM]);
  const seats = async (bidAt) => {
    await db.query("DELETE FROM auction_bids WHERE auction_id=$1", [auctionId]);
    await db.query("INSERT INTO auction_bids(auction_id,team_id,amount,bid_time) VALUES($1,$2,1,$3)", [auctionId, TEAM, bidAt]);
    return one(db, "SELECT auction_promotion_allowance_7323($1,$2,'senior')", [auctionId, TEAM]);
  };
  assert.deepEqual([await seats("2026-12-26T15:59:00Z"), await seats("2026-12-26T16:30:00Z")], [1, 0]);
});
