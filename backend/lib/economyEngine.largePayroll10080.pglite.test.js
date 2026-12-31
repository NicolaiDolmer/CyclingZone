import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { defaultRunSeasonPayroll } from "./economyEngine.js";
import { closePgliteAfterTest } from "./testdb/closePgliteAfterTest.ts";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

const SEASON = "00000000-0000-4000-8000-000000000007";
const NOW = new Date("2026-12-27T12:00:00Z");
const MANAGER_COUNT = 520;
const INITIAL_BALANCE = 1_000_000;
const INTERRUPTED_TEAM = 260;
const teamId = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const controls = [
  { n: 521, name: "Parked", payable: true },
  { n: 522, name: "AI", payable: false },
  { n: 523, name: "Bank", payable: false },
  { n: 524, name: "Frozen", payable: false },
];
const teams = [
  ...Array.from({ length: MANAGER_COUNT }, (_, index) => ({
    n: index + 1, name: `Manager ${index + 1}`, payable: true,
  })),
  ...controls,
];
const payableTeams = teams.filter(({ payable }) => payable);

const migration = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

async function loadBalanceRpc(db) {
  // Load the current RPC and the SQL it uses with the auction deferral switch off.
  const source = await migration("2026-12-20-9390-auction-no-fall.sql");
  for (const [name, terminator] of [
    ["auction_no_fall_9390_on", "$$;"],
    ["is_deferrable_charge_9390", "$$;"],
    ["increment_balance_with_audit", "$function$;"],
  ]) {
    const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    const end = source.indexOf(terminator, start);
    assert.ok(start >= 0 && end > start, `Missing migration definition for ${name}`);
    await db.exec(source.slice(start, end + terminator.length));
  }
}

async function fixture() {
  const db = closePgliteAfterTest(new PGlite());
  await db.exec(`
    CREATE TABLE seasons (id uuid PRIMARY KEY);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb);
    CREATE TABLE teams (
      id uuid PRIMARY KEY, user_id uuid, name text NOT NULL, balance bigint NOT NULL, division integer,
      is_ai boolean NOT NULL, is_bank boolean NOT NULL, is_frozen boolean NOT NULL, parked_at timestamptz,
      debt_breach_streak integer DEFAULT 0, transfer_frozen boolean DEFAULT false,
      debt_breach_season_id uuid REFERENCES seasons, debt_breach_was_frozen boolean
    );
    CREATE TABLE riders (
      id uuid PRIMARY KEY, team_id uuid REFERENCES teams, firstname text, lastname text, is_u25 boolean,
      birthdate date, squad text, is_academy boolean DEFAULT false, salary integer NOT NULL,
      market_value integer, uci_points integer, nationality_code text, popularity integer, reputation integer,
      stat_fl integer, stat_bj integer, stat_kb integer, stat_bk integer, stat_tt integer,
      stat_bro integer, stat_sp integer, stat_acc integer, stat_udh integer, stat_mod integer,
      stat_res integer, stat_ftr integer
    );
    CREATE INDEX ON riders (team_id);
    CREATE TABLE rider_derived_abilities (
      rider_id uuid PRIMARY KEY REFERENCES riders, climbing integer, time_trial integer, flat integer,
      tempo integer, sprint integer, acceleration integer, punch integer, endurance integer,
      recovery integer, durability integer, descending integer, cobblestone integer,
      positioning integer, aggression integer
    );
    CREATE TABLE board_profiles (id integer PRIMARY KEY, team_id uuid REFERENCES teams);
    CREATE TABLE loans (
      id uuid PRIMARY KEY, team_id uuid REFERENCES teams, status text, amount_remaining bigint,
      last_interest_season_id uuid REFERENCES seasons
    );
    CREATE TABLE finance_transactions (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      team_id uuid NOT NULL REFERENCES teams, type text NOT NULL, amount bigint NOT NULL,
      description text, season_id uuid REFERENCES seasons, race_id uuid,
      metadata jsonb, created_at timestamptz DEFAULT '${NOW.toISOString()}'
    );
    CREATE TABLE admin_log (admin_user_id uuid, target_team_id uuid, action_type text, created_at timestamptz);
  `);
  await db.exec(await migration("2026-05-07-economy-idempotency.sql"));
  await db.exec(await migration("2026-05-09-audit-log-foundation.sql"));
  await loadBalanceRpc(db);
  await db.query("INSERT INTO seasons VALUES ($1)", [SEASON]);
  await db.exec(`
    INSERT INTO app_config VALUES
      ('wage_deduction_mode', '"season_upfront"'),
      ('board_profile_abilities_9545', '"off"'),
      ('facilities_enabled', '"off"'),
      ('economy_no_upkeep_v1', '"on"'),
      ('auction_no_fall_9390', '"off"');
  `);
  await db.query(`
    INSERT INTO teams (id, user_id, name, balance, division, is_ai, is_bank, is_frozen, parked_at)
    SELECT ('a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           CASE WHEN name NOT IN ('AI', 'Bank')
             THEN ('b0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid END,
           name, $2, 4, name = 'AI', name = 'Bank', name = 'Frozen',
           CASE WHEN name = 'Parked' THEN $3::timestamptz END
    FROM jsonb_to_recordset($1::jsonb) AS fixture_teams(n integer, name text)
  `, [JSON.stringify(teams), INITIAL_BALANCE, NOW.toISOString()]);
  // Interleave the three riders of each team in ID order across the two pages.
  await db.query(`
    INSERT INTO riders (id, team_id, squad, salary)
    SELECT ('c0000000-0000-4000-8000-' || lpad((n + slot * $1::int)::text, 12, '0'))::uuid,
           ('a0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           'senior', 1000 + (n - 1) * 3 + slot
    FROM generate_series(1, $1::int) AS n CROSS JOIN generate_series(0, 2) AS slot
  `, [teams.length]);

  const rpcQueries = {
    increment_balance_with_audit: ({ p_team_id, p_delta, p_finance_payload }) => [
      "SELECT public.increment_balance_with_audit($1, $2, $3) AS result",
      [p_team_id, p_delta, p_finance_payload],
    ],
  };
  const run = (connection = db) => defaultRunSeasonPayroll(createPgFixtureClient(connection, { rpcQueries }), SEASON, {
    now: NOW,
    seasonNumber: 7,
  });
  return { db, run };
}

async function verifyPayroll(db, paidCount) {
  const { rows: balances } = await db.query("SELECT id, name, balance FROM teams ORDER BY id");
  const { rows: entries } = await db.query(`
    SELECT team_id, season_id, type, amount, before_balance, after_balance, idempotency_key, metadata
    FROM finance_transactions ORDER BY team_id, id
  `);
  const expectedDebits = new Map(payableTeams.slice(0, paidCount)
    .map(({ n }) => [teamId(n), 3003 + 9 * (n - 1)]));

  assert.equal(entries.length, paidCount, "Expected exactly one ledger entry per paid team");
  assert.equal(balances.length, teams.length, "Expected every team to remain in the database");
  for (const [index, { n, name }] of teams.entries()) {
    const id = teamId(n);
    assert.deepEqual(balances[index], {
      id, name, balance: INITIAL_BALANCE - (expectedDebits.get(id) ?? 0),
    }, `Incorrect balance for ${name}`);
  }
  for (const [index, [id, wage]] of [...expectedDebits].entries()) {
    assert.deepEqual(entries[index], {
      team_id: id,
      season_id: SEASON,
      type: "salary",
      amount: -wage,
      before_balance: INITIAL_BALANCE,
      after_balance: INITIAL_BALANCE - wage,
      idempotency_key: `salary:${id}:${SEASON}`,
      metadata: { code: "tx.salary", params: { count: 3 } },
    }, `Incorrect salary ledger entry for team ${id}`);
  }
  const { rows: [total] } = await db.query("SELECT COALESCE(SUM(amount), 0)::bigint AS amount FROM finance_transactions");
  const expectedTotal = [...expectedDebits.values()].reduce((sum, wage) => sum + wage, 0);
  assert.equal(total.amount, 0 - expectedTotal, "Incorrect total posted payroll");
  return { balances, entries };
}

test("løn: 520 managerhold og kontrolhold får samme saldi og posteringer efter genoptagelse", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});

  const uninterrupted = await fixture();
  await uninterrupted.run();
  const baseline = await verifyPayroll(uninterrupted.db, payableTeams.length);
  await uninterrupted.db.close();

  const { db, run } = await fixture();
  // The RPC has already updated the balance when this ledger insert fails.
  await db.exec(`
    CREATE FUNCTION interrupt_payroll() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture interrupts salary posting'; END $$;
    CREATE TRIGGER interrupt_payroll BEFORE INSERT ON finance_transactions
      FOR EACH ROW WHEN (NEW.team_id = '${teamId(INTERRUPTED_TEAM)}' AND NEW.type = 'salary')
      EXECUTE FUNCTION interrupt_payroll();
  `);
  await assert.rejects(() => run(), /fixture interrupts salary posting/);
  await verifyPayroll(db, INTERRUPTED_TEAM - 1);
  await db.exec("DROP TRIGGER interrupt_payroll ON finance_transactions");

  // The report currently counts rejected duplicates. The persisted balances and ledger are authoritative.
  await run();
  const resumed = await verifyPayroll(db, payableTeams.length);
  assert.deepEqual(resumed, baseline, "Resumed payroll differs from uninterrupted payroll");
});

test("løn: en databasefejl på sidste rytterside efterlader alle saldi og posteringer urørte", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { db, run } = await fixture();
  let firstPage = [];
  let finalPageCursor;
  const connection = {
    async query(sql, params) {
      if (!sql.includes('FROM "riders" AS t')) return db.query(sql, params);
      if (sql.includes('t."id" >')) {
        [finalPageCursor] = params;
        // Make the actual continuation SELECT fail in PostgreSQL.
        await db.exec("ALTER TABLE riders RENAME TO unavailable_riders");
        return db.query(sql, params);
      }
      const result = await db.query(sql, params);
      firstPage = result.rows;
      return result;
    },
  };
  await assert.rejects(() => run(connection), /Could not load riders for season end: relation "riders" does not exist/);
  assert.equal(firstPage.length, 1000, "Expected a full rider page before the outage");
  assert.equal(finalPageCursor, firstPage.at(-1).id, "Expected the outage on the final rider page");
  await verifyPayroll(db, 0);
});
