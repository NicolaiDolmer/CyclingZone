// #9543 · Kontrol 4: hele lønkørslen (processTeamSeasonPayroll) mod en rigtig
// Postgres (PGlite) med migrationernes nødlåns- og saldofunktioner. Dækker
// genkørsler efter et nedbrud: nødlånstælleren, renten på sæsonens eget nødlån og
// fallbacken, før sæsonmarkørens kolonne er lagt på.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processTeamSeasonPayroll } = await import("./economyEngine.js");

const SEASON = "00000000-0000-4000-8000-0000000000a6";
const TEAM = "00000000-0000-4000-8000-0000000000b1";
const SALARY = 200_000;
const sql = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

async function fixture(t, { streakColumn = true } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE service_role;
    CREATE ROLE authenticated;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer);
    CREATE TABLE teams (
      id uuid PRIMARY KEY, user_id uuid, name text, division integer, balance bigint DEFAULT 0,
      transfer_frozen boolean DEFAULT false, debt_breach_streak integer DEFAULT 0
    );
    CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, salary bigint, is_academy boolean DEFAULT false);
    CREATE TABLE loans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams, loan_type text,
      principal bigint, origination_fee bigint, interest_rate numeric, seasons_total integer,
      seasons_remaining integer, amount_remaining bigint, status text, accrued_interest bigint DEFAULT 0,
      last_interest_season_id uuid, updated_at timestamptz, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE loan_config (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, division integer, loan_type text,
      origination_fee_pct numeric, interest_rate_pct numeric, debt_ceiling bigint
    );
    CREATE TABLE finance_transactions (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      team_id uuid, type text, amount bigint, description text, season_id uuid, race_id uuid,
      related_loan_id uuid, actor_type text, actor_id uuid, source_path text, reason_code text,
      before_balance bigint, after_balance bigint, related_entity_type text, related_entity_id uuid,
      metadata jsonb, idempotency_key text UNIQUE
    );
    CREATE TABLE notifications (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id uuid, type text, title text, message text, related_id uuid, metadata jsonb,
      created_at timestamptz DEFAULT now(), read boolean DEFAULT false
    );
    INSERT INTO seasons VALUES ('${SEASON}', 6);
    INSERT INTO teams (id, name, division, balance) VALUES ('${TEAM}', 'Fixture', 2, 50000);
    INSERT INTO riders (id, team_id, salary) VALUES (gen_random_uuid(), '${TEAM}', ${SALARY});
    INSERT INTO loan_config (division, loan_type, origination_fee_pct, interest_rate_pct, debt_ceiling) VALUES
      (2, 'emergency', 0.08, 0.2, 900000);
  `);
  await db.exec(await sql("2026-07-10-emergency-loan-idempotency.sql"));
  await db.exec(await sql("2026-05-26-backend-message-codes.sql"));
  if (streakColumn) await db.exec(await sql("2026-12-18-9543-emergency-loan-streak-season.sql"));
  // Én sæson med nødlån bag sig: endnu ét i træk fryser transfers.
  await db.query("UPDATE teams SET emergency_loan_streak = 1 WHERE id = $1", [TEAM]);

  const rpcQueries = {
    create_emergency_loan_atomic: (p) => [
      `SELECT CASE WHEN l.id IS NULL THEN NULL ELSE to_jsonb(l) END AS result
         FROM create_emergency_loan_atomic($1, $2, $3, $4, $5, $6) l`,
      [p.p_team_id, p.p_amount_needed, p.p_origination_fee_pct, p.p_interest_rate, p.p_debt_ceiling, p.p_season_id],
    ],
    increment_balance_with_audit: ({ p_team_id, p_delta, p_finance_payload }) => [
      "SELECT increment_balance_with_audit($1, $2, $3) AS result",
      [p_team_id, p_delta, p_finance_payload],
    ],
  };
  const client = () => createPgFixtureClient(db, { rpcQueries });
  /** Går ned i løntrækket, efter at nødlånet er udbetalt. */
  const crashBeforeSalary = () => {
    const c = client();
    const realRpc = c.rpc.bind(c);
    c.rpc = async (name, payload) => {
      if (name === "increment_balance_with_audit" && payload?.p_finance_payload?.type === "salary") {
        throw new Error("simuleret nedbrud før løntrækket");
      }
      return realRpc(name, payload);
    };
    return c;
  };
  const loadTeam = async () => {
    const { rows: [team] } = await db.query("SELECT * FROM teams WHERE id = $1", [TEAM]);
    const { rows: riders } = await db.query("SELECT id, salary FROM riders WHERE team_id = $1", [TEAM]);
    return { ...team, riders: riders.map((r) => ({ id: r.id, salary: Number(r.salary) })) };
  };
  const run = async (c = client()) => processTeamSeasonPayroll(await loadTeam(), SEASON, {
    supabase: c,
    readWageDeductionMode: async () => "season_upfront",
    academyDriftEnabled: false,
    noUpkeep: true,
    facilitiesEnabled: false,
  });
  const state = async () => {
    const { rows: [team] } = await db.query("SELECT emergency_loan_streak, transfer_frozen FROM teams WHERE id = $1", [TEAM]);
    const { rows: loans } = await db.query("SELECT amount_remaining, accrued_interest FROM loans WHERE loan_type = 'emergency'");
    return {
      streak: team.emergency_loan_streak,
      frozen: team.transfer_frozen,
      loans: loans.map((l) => ({ remaining: Number(l.amount_remaining), interest: Number(l.accrued_interest) })),
    };
  };
  return { db, run, crashBeforeSalary, state };
}

// Nødlånet: underskud 150.000, gebyr 8 % (12.000), samlet gæld 162.000.
const LOAN = { remaining: 162_000, interest: 0 };

for (const streakColumn of [true, false]) {
  const label = streakColumn ? "med sæsonmarkøren" : "før migrationen (fallback)";

  test(`#9543 nedbrud efter udbetalingen, før løntrækket: genkørslen tæller sæsonens nødlån (${label})`, async (t) => {
    const { run, crashBeforeSalary, state } = await fixture(t, { streakColumn });
    await assert.rejects(run(crashBeforeSalary()), /simuleret nedbrud/);
    assert.deepEqual(await state(), { streak: 1, frozen: false, loans: [LOAN] }, "lånet er udbetalt, tælleren ikke skrevet");

    await run();
    assert.deepEqual(await state(), { streak: 2, frozen: true, loans: [LOAN] }, "to sæsoner i træk fryser");
  });

  test(`#9543 genkørsel efter en fuld kørsel: tælleren står, og sæsonens nødlån får ingen rente (${label})`, async (t) => {
    const { run, state } = await fixture(t, { streakColumn });
    const first = await run();
    assert.equal(first.emergency_loan_amount, 150_000);
    assert.deepEqual(await state(), { streak: 2, frozen: true, loans: [LOAN] });

    const reruns = [await run(), await run()];
    const after = await state();
    assert.deepEqual({ streak: after.streak, frozen: after.frozen }, { streak: 2, frozen: true }, "genkørsler tæller ikke op");
    assert.deepEqual(reruns.map((r) => r.loan_interest), [0, 0], "ingen rente på sæsonens eget nødlån");
    assert.deepEqual(after.loans, [LOAN]);
    assert.deepEqual(reruns.map((r) => r.emergency_loan_amount), [0, 0], "genkørslen udbetaler intet");
  });
}
