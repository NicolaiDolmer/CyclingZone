// #9543 · Kontrol 4 og 5: hele lønkørslen (processTeamSeasonPayroll) mod en rigtig
// Postgres (PGlite) med migrationernes nødlåns- og saldofunktioner. Dækker
// genkørsler efter et nedbrud: nødlånstælleren (afledt af de bogførte nødlån) og
// renten på sæsonens eget nødlån.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processTeamSeasonPayroll } = await import("./economyEngine.js");

const PREVIOUS = "00000000-0000-4000-8000-0000000000a5";
const SEASON = "00000000-0000-4000-8000-0000000000a6";
const TEAM = "00000000-0000-4000-8000-0000000000b1";
const SALARY = 200_000;
const sql = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

/**
 * previousLoan: holdet havde et nødlån i sæsonen før (tæller 1 bag sig).
 * previousUncovered: i sæsonen før blokerede loftet lånet, og løntrækket endte i minus.
 * atCeiling: holdets gæld står allerede på divisionens loft (900.000), så loftet
 * blokerer hele sæsonens nødlån.
 * balance: saldoen før lønkørslen (standard 50.000, under lønnen).
 */
async function fixture(t, { previousLoan = true, previousUncovered = false, atCeiling = false, balance = 50_000 } = {}) {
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
    INSERT INTO seasons VALUES ('${PREVIOUS}', 5), ('${SEASON}', 6);
    INSERT INTO teams (id, name, division, balance) VALUES ('${TEAM}', 'Fixture', 2, ${balance});
    INSERT INTO riders (id, team_id, salary) VALUES (gen_random_uuid(), '${TEAM}', ${SALARY});
    INSERT INTO loan_config (division, loan_type, origination_fee_pct, interest_rate_pct, debt_ceiling) VALUES
      (2, 'emergency', 0.08, 0.2, 900000);
  `);
  await db.exec(await sql("2026-07-10-emergency-loan-idempotency.sql"));
  await db.exec(await sql("2026-05-26-backend-message-codes.sql"));
  if (previousLoan) {
    // Ét nødlån i sæsonen før (betalt tilbage): endnu ét i træk fryser transfers.
    await db.query(`INSERT INTO loans (team_id, loan_type, principal, origination_fee, interest_rate,
      seasons_total, seasons_remaining, amount_remaining, status, season_id)
      VALUES ($1, 'emergency', 1000, 80, 0.2, 1, 0, 0, 'paid', $2)`, [TEAM, PREVIOUS]);
    await db.query("UPDATE teams SET emergency_loan_streak = 1 WHERE id = $1", [TEAM]);
  }
  if (previousUncovered) {
    await db.query(`INSERT INTO finance_transactions (team_id, type, amount, season_id, before_balance, after_balance, idempotency_key)
      VALUES ($1, 'salary', $2, $3, 0, $4, $5)`, [TEAM, -SALARY, PREVIOUS, -SALARY, `salary:${TEAM}:${PREVIOUS}`]);
    await db.query("UPDATE teams SET emergency_loan_streak = 1 WHERE id = $1", [TEAM]);
  }
  if (atCeiling) {
    // Rentefrit for denne sæson (renten er allerede kørt), så kun loftet virker.
    await db.query(`INSERT INTO loans (team_id, loan_type, principal, origination_fee, interest_rate,
      seasons_total, seasons_remaining, amount_remaining, status, last_interest_season_id)
      VALUES ($1, 'short', 900000, 0, 0, 3, 2, 900000, 'active', $2)`, [TEAM, SEASON]);
  }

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
  /** Går ned, når tælleren skal skrives: lån og løntræk er bogført. */
  const crashAtStreak = () => {
    const c = client();
    const realFrom = c.from.bind(c);
    c.from = (table) => {
      const query = realFrom(table);
      const realUpdate = query.update.bind(query);
      query.update = (values) => {
        if (table === "teams" && "emergency_loan_streak" in values) throw new Error("simuleret nedbrud før tælleren");
        return realUpdate(values);
      };
      return query;
    };
    return c;
  };
  const loadTeam = async () => {
    const { rows: [team] } = await db.query("SELECT * FROM teams WHERE id = $1", [TEAM]);
    const { rows: riders } = await db.query("SELECT id, salary FROM riders WHERE team_id = $1", [TEAM]);
    return { ...team, riders: riders.map((r) => ({ id: r.id, salary: Number(r.salary) })) };
  };
  const run = async (c = client(), extraDeps = {}) => processTeamSeasonPayroll(await loadTeam(), SEASON, {
    ...extraDeps,
    supabase: c,
    readWageDeductionMode: async () => "season_upfront",
    academyDriftEnabled: false,
    noUpkeep: true,
    facilitiesEnabled: false,
  });
  const fullState = async () => {
    const { rows: [team] } = await db.query("SELECT emergency_loan_streak, transfer_frozen FROM teams WHERE id = $1", [TEAM]);
    const { rows: loans } = await db.query("SELECT amount_remaining, accrued_interest FROM loans WHERE season_id = $1", [SEASON]);
    const { rows: [salary] } = await db.query(
      "SELECT after_balance FROM finance_transactions WHERE idempotency_key = $1", [`salary:${TEAM}:${SEASON}`]);
    return {
      salaryAfter: salary ? Number(salary.after_balance) : null,
      streak: team.emergency_loan_streak,
      frozen: team.transfer_frozen,
      loans: loans.map((l) => ({ remaining: Number(l.amount_remaining), interest: Number(l.accrued_interest) })),
    };
  };
  /** Tæller, frysning og sæsonens nødlån (uden løntrækket). */
  const state = async () => {
    const { salaryAfter: _salaryAfter, ...rest } = await fullState();
    return rest;
  };
  return { db, client, run, crashBeforeSalary, crashAtStreak, state, fullState };
}

// Nødlånet: underskud 150.000, gebyr 8 % (12.000), samlet gæld 162.000.
const LOAN = { remaining: 162_000, interest: 0 };

test("#9543 nedbrud efter udbetalingen, før løntrækket: genkørslen tæller sæsonens nødlån", async (t) => {
  const { run, crashBeforeSalary, state } = await fixture(t);
  await assert.rejects(run(crashBeforeSalary()), /simuleret nedbrud/);
  assert.deepEqual(await state(), { streak: 1, frozen: false, loans: [LOAN] }, "lånet er udbetalt, tælleren ikke skrevet");

  await run();
  assert.deepEqual(await state(), { streak: 2, frozen: true, loans: [LOAN] }, "to sæsoner i træk fryser");
});

test("#9543 nedbrud efter løntrækket, før tælleren: genkørslen tæller stadig sæsonens nødlån", async (t) => {
  const { run, crashAtStreak, state } = await fixture(t);
  await assert.rejects(run(crashAtStreak()), /simuleret nedbrud før tælleren/);
  assert.deepEqual(await state(), { streak: 1, frozen: false, loans: [LOAN] }, "lån og løn bogført, tælleren ikke skrevet");

  await run();
  assert.deepEqual(await state(), { streak: 2, frozen: true, loans: [LOAN] }, "to sæsoner i træk fryser");
});

test("#9543 genkørsel efter en fuld kørsel: tælleren står, og sæsonens nødlån får ingen rente", async (t) => {
  const { run, state } = await fixture(t);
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

test("#9543 ét nødlån fryser aldrig, heller ikke når en færdig kørsel genkøres", async (t) => {
  const { db, run, state } = await fixture(t, { previousLoan: false });
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: false, loans: [LOAN] });
  // Kontrol 5: en tidligere udgave af rettelsen havde en sæsonmarkør-kolonne. Blev
  // den lagt på mellem kørslerne, talte genkørslen sæsonen igen. Tælleren afledes
  // nu af de bogførte lån, så en kolonne, der kommer til, ændrer intet.
  await db.exec("ALTER TABLE teams ADD COLUMN IF NOT EXISTS emergency_loan_streak_season_id uuid");
  await run();
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: false, loans: [LOAN] }, "genkørslen tæller ikke sæsonen to gange");
});

// Punkt 2 (ejerens valg): en sæson med lønmangel, hvor gældsloftet blokerede hele
// nødlånet. Lønnen trækkes uden lån, og saldoen ender i minus (50.000 - 200.000).
// Udfald A: sæsonen tæller ikke (der er intet nødlån), tælleren nulstilles.
// Udfald B: sæsonen tæller (som før rettelsen, hvor lønmanglen alene talte).
const BLOCKED = { salaryAfter: 50_000 - SALARY, loans: [] };

for (const rerun of [false, true]) {
  const label = rerun ? " (også efter en genkørsel)" : "";

  test(`#9543 punkt 2, udfald A: en sæson, hvor loftet blokerede lånet, tæller ikke${label}`, async (t) => {
    const { run, fullState } = await fixture(t, { atCeiling: true });
    await run(undefined, { countUncoveredSalarySeasons: false });
    if (rerun) await run(undefined, { countUncoveredSalarySeasons: false });
    assert.deepEqual(await fullState(), { ...BLOCKED, streak: 0, frozen: false });
  });

  test(`#9543 punkt 2, udfald B: en sæson, hvor loftet blokerede lånet, tæller med${label}`, async (t) => {
    const { run, fullState } = await fixture(t, { atCeiling: true });
    await run(undefined, { countUncoveredSalarySeasons: true });
    if (rerun) await run(undefined, { countUncoveredSalarySeasons: true });
    assert.deepEqual(await fullState(), { ...BLOCKED, streak: 2, frozen: true });
  });

  test(`#9543 punkt 2, to blokerede sæsoner i træk: A tæller 0, B tæller 2${label}`, async (t) => {
    for (const [countUncoveredSalarySeasons, expected] of [[false, { streak: 0, frozen: false }], [true, { streak: 2, frozen: true }]]) {
      const { run, fullState } = await fixture(t, { previousLoan: false, previousUncovered: true, atCeiling: true });
      await run(undefined, { countUncoveredSalarySeasons });
      if (rerun) await run(undefined, { countUncoveredSalarySeasons });
      assert.deepEqual(await fullState(), { ...BLOCKED, ...expected }, `countUncoveredSalarySeasons=${countUncoveredSalarySeasons}`);
    }
  });
}

test("#9543 punkt 2: standarden er udfald A, indtil ejeren vælger", async (t) => {
  const { EMERGENCY_STREAK_COUNTS_UNCOVERED_SALARY } = await import("./economyEngine.js");
  assert.equal(EMERGENCY_STREAK_COUNTS_UNCOVERED_SALARY, false);
  const { run, state } = await fixture(t, { atCeiling: true });
  await run();
  assert.deepEqual(await state(), { streak: 0, frozen: false, loans: [] });
});

test("#9543 punkt 2, udfald B: et dækket nødlån tæller stadig én gang, også ved genkørsel", async (t) => {
  const { run, state } = await fixture(t);
  await run(undefined, { countUncoveredSalarySeasons: true });
  await run(undefined, { countUncoveredSalarySeasons: true });
  assert.deepEqual(await state(), { streak: 2, frozen: true, loans: [LOAN] });
});

// Kontrol 6 (P1, fandtes også på main): lønnen blev betalt uden lån i første kørsel.
// Saldoen er derefter lavere end lønnen, så en genkørsel så en lønmangel og tog et
// nødlån til løn, der allerede var betalt (ny gæld, tæller op og frysning), før
// løntrækket blev sprunget over. Er sæsonens løn bogført, tages intet nødlån.
for (const countUncoveredSalarySeasons of [false, true]) {
  test(`#9543 genkørsel efter betalt løn tager intet nødlån (udfald ${countUncoveredSalarySeasons ? "B" : "A"})`, async (t) => {
    const { run, fullState } = await fixture(t, { balance: 250_000 });
    const first = await run(undefined, { countUncoveredSalarySeasons });
    assert.equal(first.emergency_loan_amount, 0);
    const paid = { salaryAfter: 50_000, loans: [], streak: 0, frozen: false };
    assert.deepEqual(await fullState(), paid, "lønnen er betalt af saldoen");

    const reruns = [await run(undefined, { countUncoveredSalarySeasons }), await run(undefined, { countUncoveredSalarySeasons })];
    assert.deepEqual(reruns.map((r) => r.emergency_loan_amount), [0, 0], "genkørslen udbetaler intet nødlån");
    assert.deepEqual(await fullState(), paid, "ingen ny gæld, tæller og frysning står");
  });
}
