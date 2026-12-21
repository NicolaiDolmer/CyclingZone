// #9566: run the same season start on PGlite (CI) or a private native PG17 cluster.
// Native: set CZ9566_PG_BIN to PostgreSQL 17's bin directory before running this file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { SCHEMA } from "./__fixtures__/auctionNoFall9390Db.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_KEY = "local-fixture";
const { processSeasonStart } = await import("./economyEngine.js");
const { DEBT_CEILING_BY_DIVISION } = await import("./economyConstants.js");
const { U25_ABILITY_KEYS } = await import("./boardGoals.js");
const { BOARD_IDENTITY_RIDER_SELECT } = await import("./boardConstants.js");

const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const season = id(100);
const previous = id(99);
const division = 2;
const cap = DEBT_CEILING_BY_DIVISION[division];
const now = new Date("2031-02-01T10:00:00Z");
const sql = (name) => readFileSync(new URL("../../database/" + name, import.meta.url), "utf8");

async function database(t) {
  const bin = process.env.CZ9566_PG_BIN;
  if (!bin) {
    const db = new PGlite();
    t.after(() => db.close());
    return db;
  }
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const data = mkdtempSync(join(tmpdir(), "cz9566-"));
  const run = (name, args) => {
    const result = spawnSync(join(bin, name), ["-D", data, ...args], {
      encoding: "utf8", windowsHide: true, timeout: 60000, stdio: args.includes("start") ? "ignore" : "pipe",
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  };
  run("initdb", ["-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-locale"]);
  run("pg_ctl", ["-l", join(data, "pg.log"), "-o",
    `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=`, "-w", "start"]);

  // Match the numeric JSON values PostgREST supplies to the application.
  const client = new pg.Client({
    host: "127.0.0.1", database: "postgres", user: "postgres", port, ssl: false,
    types: { getTypeParser: (oid, format) => [20, 1700].includes(oid) ? Number : pg.types.getTypeParser(oid, format) },
  });
  t.after(async () => {
    try { await client.end(); } finally { run("pg_ctl", ["-m", "fast", "-w", "stop"]); }
  });
  await client.connect();
  const { rows: [info] } = await client.query("SELECT current_setting('server_version_num') AS version, current_setting('data_directory') AS dir");
  assert.match(info.version, /^17\d{4}$/);
  assert.equal(info.dir.replaceAll("\\", "/"), data.replaceAll("\\", "/"));
  t.diagnostic("Native PostgreSQL " + info.version);
  return { query: client.query.bind(client), exec: client.query.bind(client) };
}

async function setup(db) {
  await db.exec(SCHEMA);
  const extra = BOARD_IDENTITY_RIDER_SELECT.split(", ").filter((name) =>
    !["id", "salary", "is_academy", "market_value", "squad", "birthdate"].includes(name));
  await db.exec(`
    ALTER TABLE teams ADD name text, ADD is_test_account boolean DEFAULT false,
      ADD debt_breach_streak int DEFAULT 0, ADD emergency_loan_streak int DEFAULT 0;
    ALTER TABLE loans ADD season_id uuid, ADD loan_type text DEFAULT 'short', ADD interest_rate numeric,
      ADD seasons_remaining int DEFAULT 4, ADD last_interest_season_id uuid;
    ALTER TABLE riders ${extra.map((key) => "ADD " + key + " text").join(", ")};
    CREATE TABLE rider_derived_abilities (rider_id uuid, ${U25_ABILITY_KEYS.map((key) => key + " int").join(", ")});
    CREATE TABLE transfer_windows (created_at timestamptz, board_test_mode boolean);
    CREATE TABLE board_consequences (id uuid, team_id uuid, severity int, layer int, status text);
    CREATE TABLE board_profiles (id uuid DEFAULT gen_random_uuid(), team_id uuid, plan_type text);
    CREATE TABLE sponsor_contracts (team_id uuid, status text);
    CREATE TABLE notifications (id serial PRIMARY KEY, user_id uuid, type text, title text, message text,
      related_id uuid, metadata jsonb, created_at timestamptz DEFAULT '${now.toISOString()}');
    INSERT INTO seasons VALUES ('${previous}', 'completed', 0), ('${season}', 'active', 1);
  `);
  await db.exec(sql("2026-12-18-9561-debt-breach-season.sql"));
  await db.exec(sql("2026-12-21-9566-season-interest.sql"));
  await db.exec(sql("2026-12-21-9566-season-interest.sql"));
  // The balance function and its dependencies, with the original constraints on the journal.
  await db.exec("SET check_function_bodies = off");
  await db.exec(readFileSync(new URL("./__fixtures__/auctionNoFall9390Prod.sql", import.meta.url), "utf8"));
  await db.exec("RESET check_function_bodies");
  const migration = sql("2026-12-20-9390-auction-no-fall.sql");
  for (const part of migration.split(/^(?=CREATE INDEX CONCURRENTLY)/m)) await db.exec(part);
}

async function seed(db) {
  await db.exec("TRUNCATE loans, riders, board_profiles, finance_transactions, notifications, teams CASCADE");
  for (const [index, delta] of [-1, 0, 1].entries()) {
    const team = id(index + 1);
    await db.query("INSERT INTO teams (id, name, division, balance, user_id) VALUES ($1, $2, $3, 100, $1)", [team, "Fixture " + index, division]);
    await db.query("INSERT INTO board_profiles (team_id, plan_type) SELECT $1, unnest(ARRAY['1yr','3yr','5yr'])", [team]);
    await db.query("INSERT INTO riders (id, team_id, salary) VALUES ($1, $1, 7)", [team]);
    // Synthetic older interest is larger than the excess in the real breach.
    await db.query(`INSERT INTO loans (id, team_id, amount_remaining, status, season_id, accrued_interest, interest_rate)
      VALUES ($1, $1, $2, 'active', $3, 41, 0.013), ($4, $1, 109, 'active', $3, 0, 0.07)`,
    [team, cap + delta - 109, previous, id(index + 11)]);
  }
}

const rpcQueries = {
  increment_balance_with_audit: (p) => ["SELECT increment_balance_with_audit($1,$2,$3) AS result",
    [p.p_team_id, p.p_delta, p.p_finance_payload]],
};

async function run(db, stopAfter = Infinity) {
  let commits = 0;
  // Lose the response *after* a successful write. All data and RPCs are real, in autocommit.
  const client = createPgFixtureClient({
    async query(statement, params) {
      const result = await db.query(statement, params);
      if (/^(UPDATE |SELECT increment_balance_with_audit)/.test(statement) && result.rows.length) {
        if (++commits === stopAfter) throw new Error("interrupted after commit " + commits);
      }
      return result;
    },
  }, { rpcQueries });
  const result = await processSeasonStart(season, { supabase: client, now, noUpkeep: true, facilitiesEnabled: false,
    academyDriftEnabled: false, upkeepPerRaceDay: false });
  return { commits, summary: result.payroll.summary };
}

async function snapshot(db) {
  const rows = async (q) => (await db.query(q)).rows;
  return {
    teams: await rows("SELECT id, balance, debt_breach_streak, debt_breach_season_id, transfer_frozen FROM teams ORDER BY id"),
    loans: await rows("SELECT id, amount_remaining, accrued_interest, last_interest_season_id, last_interest_amount, seasons_remaining FROM loans ORDER BY id"),
    journal: await rows("SELECT team_id, type, amount, idempotency_key, before_balance, after_balance FROM finance_transactions ORDER BY team_id, type"),
    messages: await rows("SELECT user_id, type, metadata FROM notifications WHERE type = 'board_critical' ORDER BY user_id, type"),
  };
}

test("#9566 season start resumes with the same debt decisions and journal", async (t) => {
  const db = await database(t);
  await setup(db);
  await seed(db);
  const { commits, summary } = await run(db);
  const reference = await snapshot(db);
  assert.deepEqual(reference.teams.map((row) => [row.transfer_frozen, row.debt_breach_streak, row.debt_breach_season_id]),
    [[false, 0, null], [false, 0, null], [true, 1, season]]);
  assert.equal(reference.journal.length, 6);
  assert.equal(summary.loan_interest_count, 6);
  assert.equal(reference.loans.every((row) => row.last_interest_season_id === season && row.seasons_remaining === 3), true);
  assert.equal(reference.messages.filter((row) => row.type === "board_critical").length, 1);
  t.diagnostic("Uninterrupted season completed. Durable writes: " + commits);
  const failures = [];
  for (let stop = 1; stop <= commits; stop++) {
    await seed(db);
    await assert.rejects(run(db, stop), /interrupted after commit/);
    await run(db);
    const actual = await snapshot(db);
    if (JSON.stringify(actual) !== JSON.stringify(reference)) {
      failures.push([stop, actual.teams.map((row) => row.transfer_frozen), actual.messages.map((m) => m.metadata.messageCode)]);
    }
  }
  assert.deepEqual(failures, []);
  const replay = await run(db);

  assert.equal(replay.summary.loan_interest_total, 0);
  assert.equal(replay.summary.loan_interest_count, 0);
  assert.deepEqual(await snapshot(db), reference);
});
