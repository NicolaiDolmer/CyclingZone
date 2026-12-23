// #9566 · Stoppes sæsonskiftet midt i sæsonstarten, køres den igen. Gældsloftet måles uden
// sæsonens rente, men genkørslen kendte ikke renten, så hold under loftet blev frosset
// (generalprøvens G6, 23/12). Resultatet skal være det samme som uden stop.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processTeamSeasonPayroll } = await import("./economyEngine.js");
const { processLoanInterest } = await import("./loanEngine.js");

const PREVIOUS = "00000000-0000-4000-8000-0000000000e6";
const SEASON = "00000000-0000-4000-8000-0000000000e7";
const TEAM = "00000000-0000-4000-8000-0000000000f1";
const MIGRATION = new URL("../../database/2026-12-23-9566-loan-season-interest.sql", import.meta.url);

/** Et hold i division 2 (loft 900.000) uden ryttere: kun renten og gældsloftet virker. */
async function debtFixture(t, loans, { migrated = true } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer, status text);
    CREATE TABLE teams (
      id uuid PRIMARY KEY, user_id uuid, name text, division integer, balance bigint DEFAULT 0,
      transfer_frozen boolean DEFAULT false, debt_breach_streak integer DEFAULT 0,
      emergency_loan_streak integer DEFAULT 0, debt_breach_season_id uuid
    );
    CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, salary bigint, is_academy boolean DEFAULT false);
    CREATE TABLE finance_transactions (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, team_id uuid, type text, amount bigint, season_id uuid, after_balance bigint, idempotency_key text UNIQUE);
    CREATE TABLE loans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, loan_type text, principal bigint, interest_rate numeric,
      seasons_remaining integer DEFAULT 3, amount_remaining bigint, accrued_interest bigint DEFAULT 0,
      last_interest_season_id uuid, status text DEFAULT 'active', season_id uuid, updated_at timestamptz
    );
    CREATE TABLE notifications (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid, type text, title text, message text,
      related_id uuid, metadata jsonb, created_at timestamptz DEFAULT now(), read boolean DEFAULT false,
      season_cutover_key text, UNIQUE (user_id, season_cutover_key)
    );
    INSERT INTO seasons VALUES ('${PREVIOUS}', 6, 'completed'), ('${SEASON}', 7, 'upcoming');
    INSERT INTO teams (id, user_id, name, division) VALUES ('${TEAM}', gen_random_uuid(), 'Fixture', 2);
  `);
  if (migrated) await db.exec(await readFile(MIGRATION, "utf8"));
  for (const [amount, rate] of loans) {
    await db.query("INSERT INTO loans (team_id, loan_type, principal, amount_remaining, interest_rate, last_interest_season_id) VALUES ($1, 'long', $2, $2, $3, $4)", [TEAM, amount, rate, PREVIOUS]);
  }
  const client = createPgFixtureClient(db);
  // stopAtFreeze: serveren dør, netop når frysningen skal gemmes.
  const dying = new Proxy(client, {
    get(target, key) {
      if (key !== "from") return Reflect.get(target, key);
      return (/** @type {string} */ table) => {
        const query = target.from(table);
        if (table !== "teams") return query;
        const update = query.update.bind(query);
        query.update = (/** @type {Record<string, unknown>} */ values) => {
          if ("debt_breach_streak" in values) throw new Error("stoppet");
          return update(values);
        };
        return query;
      };
    },
  });
  const run = async ({ stopAtFreeze = false } = {}) => {
    const { rows: [team] } = await db.query("SELECT * FROM teams WHERE id = $1", [TEAM]);
    return processTeamSeasonPayroll({ ...team, riders: [] }, SEASON, {
      supabase: stopAtFreeze ? dying : client, readWageDeductionMode: async () => "season_upfront",
      academyDriftEnabled: false, noUpkeep: true, facilitiesEnabled: false,
    });
  };
  const outcome = async () => {
    const { rows: [team] } = await db.query("SELECT transfer_frozen, debt_breach_streak, debt_breach_season_id FROM teams WHERE id = $1", [TEAM]);
    const { rows: [{ debt }] } = await db.query("SELECT sum(amount_remaining)::int AS debt FROM loans");
    const { rows: [{ notices }] } = await db.query("SELECT count(*)::int AS notices FROM notifications");
    return { ...team, debt, notices };
  };
  return { db, client, run, outcome };
}

test("#9566 hold under loftet uden sæsonens rente fryses ikke, når sæsonstarten køres igen", async (t) => {
  const { run, outcome } = await debtFixture(t, [[500_000, 0.1], [350_000, 0.15]]);
  await run();
  const whole = await outcome();
  assert.deepEqual(whole, { transfer_frozen: false, debt_breach_streak: 0, debt_breach_season_id: null, debt: 952_500, notices: 0 });
  await run();
  await run();
  assert.deepEqual(await outcome(), whole);
});

test("#9566 hold over loftet også uden renten er frosset efter begge kørsler", async (t) => {
  const { run, outcome } = await debtFixture(t, [[950_000, 0.1]]);
  await run();
  const whole = await outcome();
  assert.equal(whole.transfer_frozen, true);
  assert.equal(whole.debt_breach_streak, 1);
  await run();
  assert.deepEqual(await outcome(), whole);
});

test("#9566 sæsonens rente er den samme ved genkørsel, også når et lån er betalt ud imens", async (t) => {
  const { db, client } = await debtFixture(t, [[500_000, 0.1], [350_000, 0.15]]);
  assert.equal((await processLoanInterest(TEAM, SEASON, client)).seasonInterest, 102_500);
  await db.query("UPDATE loans SET amount_remaining = 0, status = 'paid' WHERE principal = 350000");
  const again = await processLoanInterest(TEAM, SEASON, client);
  assert.equal(again.seasonInterest, 102_500);
  assert.ok(again.charged.every(({ skipped }) => skipped), "renten lægges ikke på igen");
});

test("#9566 stop mellem to låns rente: begge tæller med, når kørslen går færdig", async (t) => {
  const { db, client } = await debtFixture(t, [[500_000, 0.1], [350_000, 0.15]]);
  await db.query("UPDATE loans SET amount_remaining = 550000, accrued_interest = 50000, last_interest_season_id = $1, last_interest_amount = 50000 WHERE principal = 500000", [SEASON]);
  assert.equal((await processLoanInterest(TEAM, SEASON, client)).seasonInterest, 102_500);
});

test("#9566 før kolonnen er lagt på, lægges renten på som før", async (t) => {
  const { run, outcome } = await debtFixture(t, [[850_000, 0.1]], { migrated: false });
  await run();
  assert.deepEqual(await outcome(), { transfer_frozen: false, debt_breach_streak: 0, debt_breach_season_id: null, debt: 935_000, notices: 0 });
});

test("#9566 migrationen kan køres flere gange", async (t) => {
  const { db } = await debtFixture(t, []);
  await db.exec(await readFile(MIGRATION, "utf8"));
});

test("#9566 stop mellem besked og frysning: genkørslen fryser holdet, og beskeden er der én gang", async (t) => {
  const whole = await debtFixture(t, [[950_000, 0.1]]);
  await whole.run();
  assert.equal((await whole.outcome()).transfer_frozen, true);
  const stopped = await debtFixture(t, [[950_000, 0.1]]);
  await assert.rejects(stopped.run({ stopAtFreeze: true }), /stoppet/);
  assert.equal((await stopped.outcome()).transfer_frozen, false);
  assert.equal((await stopped.outcome()).notices, 1, "beskeden skal være sendt, før frysningen gemmes");
  await stopped.run();
  assert.deepEqual(await stopped.outcome(), await whole.outcome());
});

for (const [what, frozen] of [["frysning", false], ["sidste varsel til et frosset hold", true]]) {
  test(`#9566 stop efter besked om ${what}, og spilleren betaler af imens: stadig kun én besked`, async (t) => {
    const { db, run, outcome } = await debtFixture(t, [[950_000, 0.1]]);
    await db.query("UPDATE teams SET transfer_frozen = $1", [frozen]);
    await assert.rejects(run({ stopAtFreeze: true }), /stoppet/);
    await db.exec("UPDATE loans SET amount_remaining = amount_remaining - 10000");
    await run();
    await run();
    assert.deepEqual(await outcome(), { transfer_frozen: true, debt_breach_streak: 1, debt_breach_season_id: SEASON, debt: 1_035_000, notices: 1 });
  });
}
