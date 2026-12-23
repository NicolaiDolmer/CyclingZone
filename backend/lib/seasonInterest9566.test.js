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
  const config = {
    host: "127.0.0.1", database: "postgres", user: "postgres", port, ssl: false,
    types: { getTypeParser: (oid, format) => [20, 1700].includes(oid) ? Number : pg.types.getTypeParser(oid, format) },
  };
  const client = new pg.Client(config);
  t.after(async () => {
    try { await client.end(); } finally { run("pg_ctl", ["-m", "fast", "-w", "stop"]); }
  });
  await client.connect();
  const { rows: [info] } = await client.query("SELECT current_setting('server_version_num') AS version, current_setting('data_directory') AS dir");
  assert.match(info.version, /^17\d{4}$/);
  assert.equal(info.dir.replaceAll("\\", "/"), data.replaceAll("\\", "/"));
  t.diagnostic("Native PostgreSQL " + info.version);
  return { query: client.query.bind(client), exec: client.query.bind(client),
    async connectAnother() {
      const peer = new pg.Client(config);
      await peer.connect();
      return peer;
    },
  };
}

async function setup(db) {
  await db.exec(SCHEMA);
  const extra = BOARD_IDENTITY_RIDER_SELECT.split(", ").filter((name) =>
    !["id", "salary", "is_academy", "market_value", "squad", "birthdate"].includes(name));
  await db.exec(`
    ALTER TABLE teams ADD name text, ADD is_test_account boolean DEFAULT false,
      ADD debt_breach_streak int DEFAULT 0, ADD emergency_loan_streak int DEFAULT 0;
    ALTER TABLE loans ADD season_id uuid, ADD loan_type text DEFAULT 'short', ADD interest_rate numeric,
      ADD seasons_remaining int DEFAULT 4, ADD IF NOT EXISTS principal bigint,
      ADD IF NOT EXISTS origination_fee bigint, ADD IF NOT EXISTS seasons_total int, ADD last_interest_season_id uuid, ADD created_at timestamptz;
    CREATE TABLE races (id uuid, race_type text, status text, stages_completed integer);
    CREATE TABLE race_entries (race_id uuid, rider_id uuid, team_id uuid);
    CREATE TABLE race_withdrawals (race_id uuid, team_id uuid);
    CREATE TABLE transfer_listings (rider_id uuid, status text);
    ALTER TABLE riders ${extra.map((key) => "ADD " + key + " text").join(", ")};
    CREATE TABLE rider_derived_abilities (rider_id uuid, ${U25_ABILITY_KEYS.map((key) => key + " int").join(", ")});
    CREATE TABLE transfer_windows (created_at timestamptz, board_test_mode boolean);
    CREATE TABLE board_consequences (id uuid, team_id uuid, severity int, layer int, status text);
    CREATE TABLE board_profiles (id uuid DEFAULT gen_random_uuid(), team_id uuid, plan_type text);
    CREATE TABLE sponsor_contracts (team_id uuid, status text);
    CREATE TABLE notifications (id serial PRIMARY KEY, user_id uuid, type text, title text, message text,
      related_id uuid, metadata jsonb, created_at timestamptz DEFAULT '${now.toISOString()}',
      season_cutover_key text, UNIQUE (user_id, season_cutover_key));
    CREATE TABLE loan_config (division int, loan_type text, origination_fee_pct numeric, interest_rate_pct numeric, debt_ceiling bigint);
    INSERT INTO loan_config VALUES (${division}, 'short', 0.05, 0.1, ${cap}), (${division}, 'emergency', 0.15, 0.15, ${cap});
    INSERT INTO seasons VALUES ('${previous}', 'completed', 0), ('${season}', 'active', 1);
  `);
  await db.exec(sql("2026-12-18-9561-debt-breach-season.sql"));
  await db.exec(sql("2026-12-21-9566-season-interest.sql"));
  await db.exec(sql("2026-12-21-9566-season-interest.sql"));
  // The balance function and its dependencies, with the original constraints on the journal.
  await db.exec("SET check_function_bodies = off");
  await db.exec(readFileSync(new URL("./__fixtures__/auctionNoFall9390Prod.sql", import.meta.url), "utf8"));
  await db.exec("RESET check_function_bodies");
  await db.exec(sql("2026-12-23-9566-forced-sale-repayment.sql"));
  await db.exec(sql("2026-07-10-emergency-loan-idempotency.sql"));
  const migration = sql("2026-12-20-9390-auction-no-fall.sql");
  for (const part of migration.split(/^(?=CREATE INDEX CONCURRENTLY)/m)) await db.exec(part);
}

async function seed(db) {
  await db.exec("TRUNCATE loans, riders, board_profiles, finance_transactions, notifications, transfer_listings, teams CASCADE");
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
  create_emergency_loan_atomic: (p) => [`SELECT CASE WHEN l.id IS NULL THEN NULL ELSE to_jsonb(l) END AS result
    FROM create_emergency_loan_atomic($1,$2,$3,$4,$5,$6) l`,
  [p.p_team_id, p.p_amount_needed, p.p_origination_fee_pct, p.p_interest_rate, p.p_debt_ceiling, p.p_season_id]],
  repay_loan_atomic: (p) => ["SELECT repay_loan_atomic($1,$2,$3,$4) AS result",
    [p.p_loan_id, p.p_team_id, p.p_amount, p.p_finance_payload]],
  increment_balance_with_audit: (p) => ["SELECT increment_balance_with_audit($1,$2,$3) AS result",
    [p.p_team_id, p.p_delta, p.p_finance_payload]],
};

async function run(db, stopAfter = Infinity) {
  let commits = 0;
  let interrupted = false;
  // Lose the response *after* a successful write. All data and RPCs are real, in autocommit.
  const client = createPgFixtureClient({
    async query(statement, params) {
      if (stopAfter === 0 || interrupted) throw new Error("interrupted after commit " + commits);
      const result = await db.query(statement, params);
      if (statement.startsWith('INSERT INTO "notifications"') && statement.includes("season_cutover_key") && result.rows.length) {
        if (++commits === stopAfter) {
          interrupted = true;
          throw new Error("interrupted after commit " + commits);
        }
      }
      if (/^(UPDATE |SELECT increment_balance_with_audit|SELECT repay_loan_atomic)/.test(statement) && result.rows.length) {
        if (++commits === stopAfter) throw new Error("interrupted after commit " + commits);
      }
      return result;
    },
  }, { rpcQueries });
  const result = await processSeasonStart(season, { supabase: client, now, noUpkeep: true, facilitiesEnabled: false,
    academyDriftEnabled: false, upkeepPerRaceDay: false });
  if (interrupted) throw new Error("interrupted after commit " + commits);
  return { commits, summary: result.payroll.summary };
}

async function snapshot(db) {
  const rows = async (q) => (await db.query(q)).rows;
  return {
    teams: await rows("SELECT id, balance, emergency_loan_streak, debt_breach_streak, debt_breach_season_id, debt_breach_was_frozen, transfer_frozen FROM teams ORDER BY id"),
    listings: await rows("SELECT * FROM transfer_listings ORDER BY rider_id"),
    riders: await rows("SELECT id, team_id FROM riders ORDER BY id"),
    loans: await rows("SELECT id, status, amount_remaining, accrued_interest, last_interest_season_id, last_interest_amount, seasons_remaining FROM loans ORDER BY id"),
    journal: await rows("SELECT team_id, type, amount, idempotency_key, before_balance, after_balance FROM finance_transactions ORDER BY team_id, type, before_balance, amount, idempotency_key"),
    messages: await rows("SELECT user_id, type, title, message, metadata, season_cutover_key FROM notifications WHERE type = 'board_critical' ORDER BY user_id, type, season_cutover_key"),
  };
}

const withoutKey = (state) => ({ ...state, messages: state.messages.map((message) => ({ ...message, season_cutover_key: null })) });

test("#9566 a repayment closing the oldest loan must not cost a second rider on resume", async (t) => {
  const db = await database(t);
  await setup(db);
  async function prepare(multiple = false) {
    await seed(db);
    await db.exec(`
      UPDATE teams SET debt_breach_streak = 1, debt_breach_season_id = '${previous}', transfer_frozen = true WHERE id = '${id(3)}';
      UPDATE loans SET amount_remaining = 1000, interest_rate = 0.1, created_at = '2030-01-01' WHERE id = '${id(3)}';
      UPDATE loans SET amount_remaining = ${cap + 50}, interest_rate = 0.01, created_at = '2030-02-01' WHERE id = '${id(13)}';
      INSERT INTO transfer_listings VALUES ('${id(3)}', 'open');
      UPDATE riders SET firstname = 'A', lastname = 'Fixture', market_value = 1100 WHERE id = '${id(3)}';
      INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname)
        VALUES ('${id(4)}', '${id(3)}', 0, 900, 'B', 'Fixture');
    `);
    if (multiple) await db.exec(`
      UPDATE loans SET amount_remaining = ${cap + 800} WHERE id = '${id(13)}';
      UPDATE riders SET market_value = 1300 WHERE id = '${id(3)}';
      INSERT INTO transfer_listings VALUES ('${id(4)}', 'open');
      INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname)
        VALUES ('${id(5)}', '${id(3)}', 0, 800, 'C', 'Fixture');
    `);
  }
  await prepare();
  const { commits } = await run(db);
  const reference = await snapshot(db);
  assert.equal(reference.journal.filter((r) => r.type === "forced_debt_sale").length, 1);
  assert.equal(reference.loans.find((l) => l.id === id(3)).status, "paid_off");
  assert.deepEqual(reference.listings, [{ rider_id: id(3), status: "sold" }]);
  assert.deepEqual(reference.messages.map((m) => m.metadata.messageCode), ["notif.debtCeilingForcedSale.message"]);
  assert.equal(reference.messages[0].metadata.messageParams.riders, "A Fixture");
  t.diagnostic("Sale and repayment. Durable writes: " + commits);
  for (let stop = 1; stop <= commits; stop++) {
    await prepare();
    await assert.rejects(run(db, stop), /interrupted after commit/);
    await run(db);
    assert.deepEqual(await snapshot(db), reference);
    await run(db);
    assert.deepEqual(await snapshot(db), reference);
  }

  // The first credit pays off the oldest loan and pays down the next.
  // Another sale is necessary, but the third rider must stay with the team.
  await prepare(true);
  const multi = await run(db);
  const expected = await snapshot(db);
  assert.equal(expected.journal.filter((r) => r.type === "forced_debt_sale").length, 2);
  assert.equal(expected.journal.filter((r) => r.type === "loan_repayment").length, 3);
  assert.equal(expected.riders.find((r) => r.id === id(5)).team_id, id(3));
  assert.deepEqual(expected.listings.map((row) => row.status), ["sold", "sold"]);
  assert.deepEqual(expected.messages.map((m) => [m.user_id, m.metadata.messageCode, m.metadata.messageParams.riders]),
    [[id(3), "notif.debtCeilingForcedSale.message", "A Fixture, B Fixture"]]);
  assert.equal(expected.messages[0].metadata.messageParams.proceeds, 2200);
  t.diagnostic("Multiple sales and split repayment. Durable writes: " + multi.commits);
  for (let stop = 1; stop <= multi.commits; stop++) {
    await prepare(true);
    await assert.rejects(run(db, stop), /interrupted after commit/);
    // Persisted order must survive equal timestamps and arbitrary ledger IDs.
    await db.exec(`UPDATE finance_transactions SET created_at = '${now.toISOString()}' WHERE type = 'forced_debt_sale'`);
    await run(db);
    assert.deepEqual(await snapshot(db), expected);
    await run(db);
    assert.deepEqual(await snapshot(db), expected);
  }
});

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
  assert.deepEqual(reference.messages.map((m) => [m.user_id, m.metadata.messageCode]),
    [[id(3), "notif.debtCeilingFreeze.message"]]);
  t.diagnostic("Uninterrupted season completed. Durable writes: " + commits);
  for (let stop = 0; stop <= commits; stop++) {
    await seed(db);
    await assert.rejects(run(db, stop), /interrupted after commit/);
    await run(db);
    assert.deepEqual(await snapshot(db), reference);
  }
  await seed(db);
  await assert.rejects(run(db, 4), /interrupted after commit/);
  await assert.rejects(run(db, 1), /interrupted after commit/);
  await run(db);
  assert.deepEqual(await snapshot(db), reference);
  const replay = await run(db);

  assert.equal(replay.summary.loan_interest_total, 0);
  assert.equal(replay.summary.loan_interest_count, 0);
  assert.deepEqual(await snapshot(db), reference);

  await seed(db);
  await db.exec(`UPDATE teams SET transfer_frozen = true WHERE id = '${id(3)}';
    UPDATE loans SET last_interest_season_id = '${previous}', last_interest_amount = NULL`);
  await assert.rejects(run(db, commits - 1), /interrupted after commit/);
  await run(db);
  await run(db);
  const warned = await snapshot(db);
  assert.deepEqual(warned.messages.map((m) => [m.user_id, m.metadata.messageCode]),
    [[id(3), "notif.debtCeilingFinalWarning.message"]]);

  // A charge booked before the column existed counts as 0 (#9781) and is never written back as a guess.
  await db.exec(`UPDATE loans SET last_interest_amount = NULL WHERE id = '${id(1)}'`);
  const unknown = await snapshot(db);
  await run(db);
  assert.deepEqual((await snapshot(db)).loans, unknown.loans);
});

test("#9566 a debt notice that failed to send arrives once on the next run", async (t) => {
  const db = await database(t);
  await setup(db);
  for (const [frozen, code] of [[false, "Freeze"], [true, "FinalWarning"]]) {
    await seed(db);
    await db.query("UPDATE teams SET transfer_frozen = $1 WHERE id = $2", [frozen, id(3)]);
    await db.exec("ALTER TABLE notifications ADD CONSTRAINT unavailable CHECK (type <> 'board_critical')");
    await run(db);
    assert.deepEqual((await snapshot(db)).messages, []);
    await db.exec("ALTER TABLE notifications DROP CONSTRAINT unavailable");
    await run(db);
    await run(db);
    assert.deepEqual((await snapshot(db)).messages.map((m) => [m.user_id, m.metadata.messageCode]),
      [[id(3), `notif.debtCeiling${code}.message`]]);
  }
});

test("#9566 a resumed run that sells one more rider tells the manager, the same sale does not", async (t) => {
  const db = await database(t);
  await setup(db);
  await seed(db);
  await db.exec(`
    UPDATE teams SET debt_breach_streak = 1, debt_breach_season_id = '${previous}', transfer_frozen = true WHERE id = '${id(3)}';
    UPDATE loans SET amount_remaining = ${cap + 1000}, interest_rate = 0 WHERE id = '${id(13)}';
    UPDATE loans SET amount_remaining = 100, interest_rate = 0 WHERE id = '${id(3)}';
    UPDATE riders SET firstname = 'A', lastname = 'Fixture', market_value = 600 WHERE id = '${id(3)}';
    INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname)
      VALUES ('${id(4)}', '${id(3)}', 0, 900, 'B', 'Fixture');
    INSERT INTO races VALUES ('${id(50)}', 'stage_race', 'scheduled', 1);
    INSERT INTO race_entries VALUES ('${id(50)}', '${id(4)}', '${id(3)}');
  `);
  const sold = async () => (await snapshot(db)).messages.map((m) => m.metadata.messageParams.riders);
  await run(db);
  assert.deepEqual(await sold(), ["A Fixture"], "a rider in a running stage race is not sold");
  // The manager repays a little in between, so the text of a repeated notice would differ.
  await db.exec(`UPDATE loans SET amount_remaining = amount_remaining - 10 WHERE id = '${id(13)}'`);
  await run(db);
  assert.deepEqual(await sold(), ["A Fixture"]);
  await db.exec("UPDATE races SET status = 'completed'");
  await run(db);
  assert.deepEqual((await sold()).sort(), ["A Fixture", "A Fixture, B Fixture"]);
  const after = await snapshot(db);
  await run(db);
  assert.deepEqual(await snapshot(db), after);
});

test("#9670 covered purchases settle after uninterrupted and resumed payroll", async (t) => {
  const { setupPurchases, purchase } = await import("./__fixtures__/coveredPurchase9670.js");
  const { loadLoanBlock } = await import("./loanAvailability.ts");
  const db = await database(t);
  await setup(db);
  await setupPurchases(t, db, sql);
  const one = async (q, params = []) => (await db.query(q, params)).rows[0];
  const seller = id(401), buyer = id(3), rider = id(402), deal = id(403);
  const reserve = 100;
  const team = () => one("SELECT * FROM teams WHERE id=$1", [buyer]);
  const start = () => db.query(`INSERT INTO auctions(id,rider_id,seller_team_id,current_bidder_id,status,current_price,starting_price)
    VALUES ($1,$2,$3,$3,'active',$4,$4)`, [id(405), id(404), buyer, reserve]);
  const history = [
    { breach: false, emergencies: 0 }, { breach: false, emergencies: 0, atCap: true },
    { breach: true, emergencies: 0 },
    { breach: false, emergencies: 1 }, { breach: false, emergencies: 2 },
    { breach: true, emergencies: 2 },
  ];
  for (const { breach, emergencies, atCap = false } of history) {
    const prepare = async () => {
      await db.exec("TRUNCATE auctions, auction_proxy_bids, auction_bids");
      await seed(db);
      if (!breach) await db.query("UPDATE loans SET amount_remaining = $2 WHERE id=$1", [buyer, atCap ? cap - 109 : 123]);
      if (emergencies) {
        await db.query("UPDATE loans SET loan_type='emergency' WHERE id=$1", [buyer]);
        if (emergencies === 2) await db.query(`INSERT INTO loans
          (id, team_id, loan_type, principal, amount_remaining, status, season_id, interest_rate)
          VALUES ($1,$2,'emergency',5,5,'active',$3,0)`, [id(407), buyer, season]);
      }
      if (breach || emergencies) await db.query("UPDATE teams SET transfer_frozen=true WHERE id=$1", [buyer]);
    };
    await prepare();
    const { commits } = await run(db);
    const reference = await snapshot(db);
    for (const resume of [false, true]) {
      if (resume) {
        // For a repeated emergency, interrupt on either side of inbox delivery
        // and after the streak write. Also cover the final debt branch.
        const last = commits - Number(breach);
        const stops = emergencies === 2 ? [last - 3, last - 2, last - 1, last] : [commits - 1];
        for (const stop of stops) {
          await prepare();
          await assert.rejects(run(db, stop), /interrupted after commit/);
          await run(db);
          await run(db);
          assert.deepEqual(await snapshot(db), reference);
        }
        if (emergencies === 2) {
          // Without the key, only a rerun within 24 hours is caught (notificationService).
          assert.equal(reference.messages.filter(m => m.season_cutover_key?.includes(":emergency-loan:")).length, 1);
          // Simulate a completed older season run without a key for this notice.
          await db.query("UPDATE notifications SET season_cutover_key=NULL WHERE season_cutover_key LIKE '%:emergency-loan:%'");
          const legacy = await snapshot(db);
          assert.equal(legacy.messages.filter(m => !m.season_cutover_key).length, 1);
          await run(db);
          assert.deepEqual(await snapshot(db), legacy);
        }
      }
      const before = await team();
      assert.equal(before.debt_breach_streak, Number(breach));
      assert.equal(before.emergency_loan_streak, emergencies === 2 ? 2 : 0);
      assert.equal(before.transfer_frozen, breach || emergencies === 2);
      assert.equal(reference.messages.length, Number(breach) + Number(emergencies === 2));
      if (before.transfer_frozen) {
        const block = await loadLoanBlock({ supabase: createPgFixtureClient(db), team: before, now });
        assert.equal(block.code, breach ? "error.loanTeamFrozenDebt" : "error.loanTeamFrozenEmergency");
      }
      await db.query("INSERT INTO teams(id,balance) VALUES ($1,0)", [seller]);
      await db.query(`INSERT INTO riders(id,team_id,squad,birthdate)
        VALUES ($1,$2,'senior','2000-01-01'),($3,NULL,'senior','2000-01-01')`, [rider, seller, id(404)]);
      await db.query("UPDATE teams SET is_frozen=true WHERE id=$1", [buyer]);
      await assert.rejects(start(), /team_transfer_frozen_9390/);
      await db.query("UPDATE teams SET is_frozen=false WHERE id=$1", [buyer]);
      await start();
      const available = before.balance - reserve;
      const buy = amount => purchase(db, { rider, seller, buyer, deal, amount, now });
      const balances = async () => one(`SELECT
        (SELECT team_id FROM riders WHERE id=$1) AS owner,
        (SELECT balance FROM teams WHERE id=$2) AS buyer,
        (SELECT balance FROM teams WHERE id=$3) AS seller,
        (SELECT count(*)::int FROM finance_transactions WHERE related_entity_id=$4) AS entries`,
      [rider, buyer, seller, deal]);
      const untouched = { owner: seller, buyer: before.balance, seller: 0, entries: 0 };
      assert.ok(available > 0);
      assert.equal((await buy(before.balance + 1)).status, "buyer_insufficient_balance");
      assert.equal((await buy(available + 1)).status, "buyer_insufficient_balance");
      assert.deepEqual(await balances(), untouched);
      if (breach && emergencies === 2 && db.connectAnother) {
        // A pair of competing purchases can each afford the last free money.
        // Use two independent sessions against the same native PostgreSQL cluster.
        await db.query("INSERT INTO riders(id,team_id,squad,birthdate) VALUES ($1,$2,'senior','2000-01-01')", [id(412), seller]);
        const peer = await db.connectAnother();
        try {
          const claims = await Promise.all([
            buy(available),
            purchase(peer, { rider: id(412), seller, buyer, deal: id(413), amount: available, now }),
          ]);
          assert.deepEqual(claims.map(result => result.status).sort(), ["buyer_insufficient_balance", "claimed"]);
          const row = await one(`SELECT
            (SELECT count(*)::int FROM riders WHERE id IN ($1,$2) AND team_id=$3) AS acquired,
            (SELECT count(*)::int FROM finance_transactions WHERE related_entity_id IN ($4,$5)) AS entries,
            (SELECT balance FROM teams WHERE id=$3) AS buyer, (SELECT balance FROM teams WHERE id=$6) AS seller`,
          [rider, id(412), buyer, deal, id(413), seller]);
          assert.deepEqual(row, { acquired: 1, entries: 2, buyer: reserve, seller: available });
          t.diagnostic("#9670 competing purchases: one settlement, one refusal (resumed=" + resume + ")");
        } finally {
          await peer.end();
        }
      } else {
        assert.equal((await buy(available)).payment_handled, true);
        assert.deepEqual(await balances(), { owner: buyer, buyer: reserve, seller: available, entries: 2 });
        assert.equal((await buy(available)).status, "rider_state_changed");
        assert.deepEqual(await balances(), { owner: buyer, buyer: reserve, seller: available, entries: 2 });
      }
      assert.deepEqual((await snapshot(db)).loans, reference.loans);
    }
    t.diagnostic(`#9670 breach=${breach}, at cap=${atCap}, emergency history=${emergencies}: both payroll paths settled`);
  }
});

test("#9566 sales booked by the code before saleOrder resume in the order they were booked", async (t) => {
  const db = await database(t);
  await setup(db);
  const prepare = async () => {
    await seed(db);
    await db.exec(`
      UPDATE teams SET debt_breach_streak = 1, debt_breach_season_id = '${previous}', transfer_frozen = true WHERE id = '${id(3)}';
      UPDATE loans SET amount_remaining = ${cap + 1000}, interest_rate = 0 WHERE id = '${id(13)}';
      UPDATE loans SET amount_remaining = 100, interest_rate = 0 WHERE id = '${id(3)}';
      UPDATE riders SET firstname = 'A', lastname = 'Fixture', market_value = 900 WHERE id = '${id(3)}';
      INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname)
        VALUES ('${id(4)}', '${id(3)}', 0, 600, 'B', 'Fixture'), ('${id(5)}', '${id(3)}', 0, 500, 'C', 'Fixture');
    `);
  };
  await prepare();
  const { commits } = await run(db);
  const reference = await snapshot(db);
  assert.equal(reference.messages[0].metadata.messageParams.riders, "A Fixture, B Fixture");
  for (let stop = 1; stop <= commits; stop++) {
    await prepare();
    await assert.rejects(run(db, stop), /interrupted after commit/);
    // Two bookings are never in the same millisecond over the network, as they can be here.
    await db.exec(`UPDATE finance_transactions SET created_at = created_at + (metadata->>'saleOrder')::int * interval '1 second',
      metadata = metadata - 'saleOrder' WHERE type = 'forced_debt_sale'`);
    // That code sent the notice without a key, too.
    await db.exec("UPDATE notifications SET season_cutover_key = NULL");
    await run(db);
    assert.deepEqual(withoutKey(await snapshot(db)), withoutKey(reference), `stopped after write ${stop}`);
  }
});

test("#9566 a resumed sale uses the booked amount and the credited rider, also when values have changed", async (t) => {
  const db = await database(t);
  await setup(db);
  const prepare = async () => {
    await seed(db);
    await db.exec(`
      UPDATE teams SET debt_breach_streak = 1, debt_breach_season_id = '${previous}', transfer_frozen = true WHERE id = '${id(3)}';
      UPDATE loans SET amount_remaining = ${cap + 500}, interest_rate = 0 WHERE id = '${id(13)}';
      UPDATE loans SET amount_remaining = 100, interest_rate = 0 WHERE id = '${id(3)}';
      UPDATE riders SET firstname = 'A', lastname = 'Fixture', market_value = 900 WHERE id = '${id(3)}';
      INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname) VALUES ('${id(4)}', '${id(3)}', 0, 800, 'B', 'Fixture');
    `);
  };
  await prepare();
  const { commits } = await run(db);
  const reference = await snapshot(db);
  assert.equal(reference.messages[0].metadata.messageParams.riders, "A Fixture");
  let halfway = 0;
  for (let stop = 1; stop <= commits; stop++) {
    await prepare();
    await assert.rejects(run(db, stop), /interrupted after commit/);
    const { rows } = await db.query(`UPDATE riders SET market_value = market_value + CASE WHEN id = $1 THEN 600 ELSE 1200 END
      WHERE team_id = $2 AND EXISTS (SELECT 1 FROM finance_transactions WHERE type = 'forced_debt_sale') RETURNING id`, [id(3), id(3)]);
    if (rows.length === 2) halfway += 1;
    await run(db);
    await run(db);
    assert.deepEqual(await snapshot(db), reference, `stopped after write ${stop}`);
  }
  assert.ok(halfway > 0, "one stop must fall between the credit and the move");
});

test("#9566 a season counted before the frozen state was stored stays unknown on every rerun", async (t) => {
  const db = await database(t);
  await setup(db);
  await seed(db);
  await run(db);
  await db.exec("UPDATE teams SET debt_breach_was_frozen = NULL");
  const before = await snapshot(db);
  await run(db);
  await run(db);
  assert.deepEqual(await snapshot(db), before);
});

test("#9566 a manager who pays the debt down during a stopped sale is not told he is over the cap", async (t) => {
  const db = await database(t);
  await setup(db);
  let moved = false;
  for (let stop = 1; !moved; stop++) {
    await seed(db);
    await db.exec(`
      UPDATE teams SET debt_breach_streak = 1, debt_breach_season_id = '${previous}', transfer_frozen = true WHERE id = '${id(3)}';
      UPDATE loans SET amount_remaining = ${cap + 50}, interest_rate = 0 WHERE id = '${id(13)}';
      UPDATE loans SET amount_remaining = 100, interest_rate = 0 WHERE id = '${id(3)}';
      UPDATE riders SET firstname = 'A', lastname = 'Fixture', market_value = 600 WHERE id = '${id(3)}';
    `);
    await assert.rejects(run(db, stop), /interrupted after commit/);
    moved = (await snapshot(db)).riders.find((r) => r.id === id(3)).team_id === null;
  }
  await db.exec(`UPDATE loans SET amount_remaining = ${cap - 500} WHERE id = '${id(13)}'`);
  await run(db);
  const after = await snapshot(db);
  assert.equal(after.teams.find((team) => team.id === id(3)).debt_breach_streak, 0);
  assert.deepEqual(after.messages, []);
});

test("#9566 a forced sale pays the loan also when the wages left the team below zero (#2303)", async (t) => {
  const db = await database(t);
  await setup(db);
  const prepare = async () => {
    await seed(db);
    // At the cap there is no room for an emergency loan, so the wages end below zero.
    await db.exec(`
      UPDATE teams SET debt_breach_streak = 1, debt_breach_season_id = '${previous}', transfer_frozen = true WHERE id = '${id(3)}';
      UPDATE loans SET amount_remaining = ${cap + 50000}, interest_rate = 0 WHERE id = '${id(13)}';
      UPDATE loans SET amount_remaining = 100, interest_rate = 0 WHERE id = '${id(3)}';
      UPDATE riders SET firstname = 'A', lastname = 'Fixture', market_value = 100000, salary = 600000 WHERE id = '${id(3)}';
      INSERT INTO riders (id, team_id, salary, market_value, firstname, lastname)
        VALUES ('${id(4)}', '${id(3)}', 0, 90000, 'B', 'Fixture');
    `);
  };
  await prepare();
  const { commits } = await run(db);
  const reference = await snapshot(db);
  const entries = reference.journal.filter((r) => r.team_id === id(3));
  const wages = entries.find((r) => r.type === "salary");
  assert.ok(wages.after_balance < 0);
  assert.equal(entries.filter((r) => r.type === "forced_debt_sale").length, 1);
  assert.equal(entries.filter((r) => r.type === "loan_repayment").reduce((sum, r) => sum + r.amount, 0), -100000);
  assert.equal(entries.filter((r) => r.type === "loan_repayment").at(0).after_balance, wages.after_balance);
  assert.equal(reference.riders.find((r) => r.id === id(4)).team_id, id(3), "one sale is enough");
  assert.equal(reference.messages[0].metadata.messageParams.remainingDebt, cap - 49900);
  for (let stop = 1; stop <= commits; stop++) {
    await prepare();
    await assert.rejects(run(db, stop), /interrupted after commit/);
    await run(db);
    assert.deepEqual(await snapshot(db), reference, `stopped after write ${stop}`);
  }

  // A repayment the manager asks for still needs the money.
  await prepare();
  for (const reason of ["loan_repayment", null]) {
    await assert.rejects(db.query("SELECT repay_loan_atomic($1,$2,$3,$4)", [id(13), id(3), 101, { reason_code: reason }]), /Ikke nok midler/);
  }
});
