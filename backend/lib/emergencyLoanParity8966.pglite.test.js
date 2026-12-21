// #8966 · "Balancen efter skiftet" regner nødlånet selv (previewEmergencyLoan), mens
// selve lånet udstedes af databasens create_emergency_loan_atomic. Her kører den
// rigtige SQL-funktion fra migrationen i en rigtig Postgres (PGlite), så afrundingen
// sammenlignes tal for tal, og en genoptaget sæsonstart prøves mod den samme database.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { createEmergencyLoan, previewEmergencyLoan } = await import("./loanEngine.js");

const SEASON = "00000000-0000-4000-8000-0000000000a1";
const TEAM = "00000000-0000-4000-8000-0000000000b1";

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE service_role;
    CREATE ROLE authenticated;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer);
    CREATE TABLE teams (id uuid PRIMARY KEY, user_id uuid, name text, division integer, balance bigint DEFAULT 0);
    CREATE TABLE loans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams, loan_type text,
      principal bigint, origination_fee bigint, interest_rate numeric, seasons_total integer,
      seasons_remaining integer, amount_remaining bigint, status text,
      created_at timestamptz DEFAULT now()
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
      user_id uuid, type text, title text, message text, related_id uuid, metadata jsonb
    );
    INSERT INTO seasons VALUES ('${SEASON}', 6);
  `);
  // Funktionen præcis som den står i migrationen (med sæsonnøglen og det unikke indeks).
  await db.exec(await readFile(new URL("../../database/2026-07-10-emergency-loan-idempotency.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../../database/2026-05-26-backend-message-codes.sql", import.meta.url), "utf8"));
  const rpcQueries = {
    // RETURNS loans: NULL (ingen plads) giver en række af NULL'er, så den filtreres fra.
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
  return { db, client: () => createPgFixtureClient(db, { rpcQueries }) };
}

test("#8966 visningens nødlån har samme hovedstol og gebyr som databasens nødlån", async (t) => {
  const { db } = await fixture(t);
  await db.query("INSERT INTO teams (id, name, division) VALUES ($1, 'Fixture', 2)", [TEAM]);
  let compared = 0;
  // Gebyrsatserne fra loan_config-migrationerne og nogle skæve, der rammer afrundingen.
  for (const feePct of [0, 0.03, 0.05, 0.08, 0.1, 0.12, 0.2, 0.075, 0.0333])
    for (const ceiling of [0, 1, 999, 400_000, 600_000, 1_200_000, 1_234_567])
      for (const currentDebt of [0, 1, 123_457, 399_999, 600_000, 1_300_000])
        for (const amountNeeded of [1, 37, 250_000, 999_999, 5_000_000]) {
          await db.query("DELETE FROM loans");
          if (currentDebt > 0) {
            await db.query(
              `INSERT INTO loans (team_id, loan_type, principal, origination_fee, interest_rate, seasons_total,
                 seasons_remaining, amount_remaining, status) VALUES ($1, 'short', $2, 0, 0, 1, 1, $2, 'active')`,
              [TEAM, currentDebt]);
          }
          const { rows: [row] } = await db.query(
            `SELECT l.principal, l.origination_fee FROM create_emergency_loan_atomic($1, $2, $3, 0.05, $4, NULL) l`,
            [TEAM, amountNeeded, feePct, ceiling]);
          const preview = previewEmergencyLoan({
            configs: [{ loan_type: "emergency", debt_ceiling: ceiling, origination_fee_pct: feePct }],
            currentDebt,
            amountNeeded,
          });
          const label = JSON.stringify({ feePct, ceiling, currentDebt, amountNeeded });
          if (row.principal == null) {
            assert.equal(preview, null, label);
          } else {
            assert.deepEqual(preview, { principal: Number(row.principal), fee: Number(row.origination_fee) }, label);
          }
          compared += 1;
        }
  assert.equal(compared, 9 * 7 * 6 * 5);
});

test("#8966 en genoptaget sæsonstart udsteder ikke et nyt nødlån og krediterer ikke igen", async (t) => {
  const { db, client } = await fixture(t);
  await db.exec(`
    INSERT INTO teams (id, name, division, balance) VALUES ('${TEAM}', 'Fixture', 2, -100);
    INSERT INTO loan_config (division, loan_type, origination_fee_pct, interest_rate_pct, debt_ceiling) VALUES
      (2, 'short', 0.05, 0.1, 400000), (2, 'emergency', 0.08, 0.2, 400000);
  `);
  const first = await createEmergencyLoan(TEAM, 123_457, client(), SEASON);
  // Genkørsel af samme sæsonstart (cron-retry efter et nedbrud midt i lønnen).
  const again = await createEmergencyLoan(TEAM, 123_457, client(), SEASON);
  assert.equal(again.id, first.id);

  const { rows: loans } = await db.query("SELECT principal, origination_fee FROM loans WHERE loan_type = 'emergency'");
  assert.equal(loans.length, 1);
  const preview = previewEmergencyLoan({
    configs: [{ loan_type: "short", debt_ceiling: 400_000 }, { loan_type: "emergency", debt_ceiling: 400_000, origination_fee_pct: 0.08 }],
    currentDebt: 0,
    amountNeeded: 123_457,
  });
  assert.deepEqual(preview, { principal: Number(loans[0].principal), fee: Number(loans[0].origination_fee) });

  const { rows: credits } = await db.query("SELECT amount FROM finance_transactions WHERE type = 'emergency_loan'");
  assert.equal(credits.length, 1, "lånet krediteres én gang");
  const { rows: [team] } = await db.query("SELECT balance FROM teams WHERE id = $1", [TEAM]);
  assert.equal(Number(team.balance), -100 + preview.principal);
});
