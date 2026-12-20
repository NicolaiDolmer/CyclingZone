// #9390 on PostgreSQL 17 with two real connections (PGlite has one): the races
// the migration closes with row and team locks.
//   1. Close vs bid in flight: the close must wait for the bid and see its leader.
//   2. Debit vs bid in flight: a debit must wait for the bid's lock and then be
//      measured against the new commitment.
// Each runs on prod bodies (hole open) and with the migration + switch (closed).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PROD_TRIGGERS, SCHEMA } from "../__fixtures__/auctionNoFall9390Db.js";

const PG_BIN = process.env.CZ9390_PG_BIN;
const REQUIRE = process.env.CZ9390_REQUIRE_NATIVE === "1";
const id = (n) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const BUYER = id(1);
const OTHER = id(2);
const SELLER = id(3);
const AUCTION = id(20);
const RIDER = id(10);
const read = (url) => readFileSync(new URL(url, import.meta.url), "utf8");
const PROD = read("../__fixtures__/auctionNoFall9390Prod.sql");
const MIGRATION = read("../../../database/2026-12-20-9390-auction-no-fall.sql");
const ROLES = "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;";

test("#9390 PG17: the close and a debit wait for a bid in flight", {
  skip: !PG_BIN && !REQUIRE && "CZ9390_PG_BIN is not set", timeout: 300000,
}, async () => {
  assert.ok(PG_BIN, "CZ9390_PG_BIN is required");
  const scratch = mkdtempSync(join(tmpdir(), "cz-9390-"));
  const data = join(scratch, "data");
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const env = { ...process.env, PGCLIENTENCODING: "UTF8" };
  const binary = (name) => join(PG_BIN, process.platform === "win32" ? name + ".exe" : name);
  const args = (db) => ["-X", "-qAt", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1"];
  const run = (name, command, input) => {
    const result = spawnSync(binary(name), command, { input, encoding: "utf8", env, windowsHide: true, timeout: 60000 });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout.trim();
  };
  const psql = (db, input) => run("psql", args(db), input);
  const open = (db, name, input) => {
    const child = spawn(binary("psql"), args(db), { env: { ...env, PGAPPNAME: name }, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    const done = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout: stdout.trim(), stderr }));
    });
    child.stdin.end(input);
    return done;
  };
  const waitsOn = async (db, application, event) => {
    for (let i = 0; i < 60; i += 1) {
      if (psql(db, `SELECT wait_event_type FROM pg_stat_activity WHERE application_name='${application}';`) === event) return true;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    return false;
  };

  const setup = (db, mode) => {
    psql("postgres", `CREATE DATABASE ${db};`);
    psql(db, SCHEMA.replace(ROLES, "") + "SET check_function_bodies = off;\n" + PROD + "\nRESET check_function_bodies;\n" + PROD_TRIGGERS + `
      INSERT INTO app_config VALUES ('market_commitment_6181', '"on"'), ('auto_accept_enabled', '"on"');
      INSERT INTO seasons VALUES ('${id(900)}', 'active', 6);
      INSERT INTO teams(id, user_id, balance) VALUES ('${BUYER}', '${BUYER}', 1000000), ('${OTHER}', '${OTHER}', 1000000), ('${SELLER}', '${SELLER}', 1000000);
      INSERT INTO riders(id, team_id, squad, birthdate) VALUES ('${RIDER}', '${SELLER}', 'senior', '2000-01-01');
      INSERT INTO auctions(id, rider_id, seller_team_id, current_bidder_id, status, current_price, starting_price)
        VALUES ('${AUCTION}', '${RIDER}', '${SELLER}', '${OTHER}', 'active', 100000, 100000);
    `);
    if (mode === "on") {
      psql(db, MIGRATION);
      psql(db, `INSERT INTO app_config VALUES ('auction_no_fall_9390', '"on"');`);
    }
  };

  // The bid holds its locks for a while: BEGIN; bid; sleep; COMMIT.
  const bidInFlight = (db, app) => open(db, app,
    `SET statement_timeout='45s'; BEGIN;
     INSERT INTO auction_bids(auction_id, team_id, amount) VALUES ('${AUCTION}', '${BUYER}', 900000);
     SELECT pg_sleep(1.5); COMMIT;\n`);

  assert.match(run("postgres", ["--version"]), /\b17\./);
  run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C"]);
  const server = spawnSync(binary("pg_ctl"), ["-D", data, "-l", join(scratch, "pg.log"), "-o",
    // No unix socket: CI's runner cannot write /var/run/postgresql (same as #9504).
    `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=`, "-w", "start"],
    { stdio: "ignore", windowsHide: true, timeout: 30000 });
  if (server.status !== 0) {
    let log = "";
    try { log = readFileSync(join(scratch, "pg.log"), "utf8"); } catch { /* no log */ }
    assert.fail(`pg_ctl start failed (${server.status}):\n${log}`);
  }
  try {
    psql("postgres", ROLES);
    for (const mode of ["prod", "on"]) {
      // 1. Close vs bid in flight.
      const db1 = `close_${mode}`;
      setup(db1, mode);
      const bid1 = bidInFlight(db1, "cz9390_bid");
      assert.equal(await waitsOn(db1, "cz9390_bid", "Timeout"), true, "the bid holds its locks");
      const closeSql = mode === "on"
        ? `SELECT public.claim_auction_finalization_9390('${AUCTION}') IS NOT NULL; SELECT current_bidder_id FROM auctions WHERE id='${AUCTION}';`
        : `SELECT true; SELECT current_bidder_id FROM auctions WHERE id='${AUCTION}';`;
      const close = open(db1, "cz9390_close", closeSql + "\n");
      if (mode === "on") assert.equal(await waitsOn(db1, "cz9390_close", "Lock"), true, "the close waits for the bid");
      const [b1, c1] = await Promise.all([bid1, close]);
      assert.equal(b1.status, 0, b1.stderr);
      assert.equal(c1.status, 0, c1.stderr);
      const leaderSeenByClose = c1.stdout.split("\n").pop();
      if (mode === "prod") {
        // The hole: the close read the old leader while the bid was landing.
        assert.equal(leaderSeenByClose, OTHER);
        assert.equal(psql(db1, `SELECT current_bidder_id FROM auctions WHERE id='${AUCTION}';`), BUYER);
      } else {
        assert.equal(leaderSeenByClose, BUYER, "the close sees the final leader");
        const late = spawnSync(binary("psql"), args(db1), { encoding: "utf8", env, windowsHide: true,
          input: `INSERT INTO auction_bids(auction_id, team_id, amount) VALUES ('${AUCTION}', '${OTHER}', 950000);` });
        assert.notEqual(late.status, 0);
        assert.match(late.stderr, /auction_expired_at_insert/);
      }

      // 2. Debit vs bid in flight.
      const db2 = `debit_${mode}`;
      setup(db2, mode);
      const bid2 = bidInFlight(db2, "cz9390_bid");
      assert.equal(await waitsOn(db2, "cz9390_bid", "Timeout"), true);
      const debit = open(db2, "cz9390_debit",
        `SELECT public.increment_balance_with_audit('${BUYER}', -500000, '{"type":"admin_adjustment","amount":-500000,"idempotency_key":"race"}'::jsonb);\n`);
      if (mode === "on") assert.equal(await waitsOn(db2, "cz9390_debit", "Lock"), true, "the debit waits for the bid's team lock");
      const [b2, d2] = await Promise.all([bid2, debit]);
      assert.equal(b2.status, 0, b2.stderr);
      const balance = Number(psql(db2, `SELECT balance FROM teams WHERE id='${BUYER}';`));
      if (mode === "prod") {
        // The hole: the lead needs 900000, the team has 500000 left.
        assert.equal(d2.status, 0, d2.stderr);
        assert.equal(balance, 500000);
      } else {
        assert.notEqual(d2.status, 0);
        assert.match(d2.stderr, /insufficient_available_balance/);
        assert.equal(balance, 1000000);
      }
    }
  } finally {
    spawnSync(binary("pg_ctl"), ["-D", data, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true, timeout: 30000 });
  }
});
