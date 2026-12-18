// #9543 · Går sæsonstarten ned mellem låneindsættelsen og krediteringen, skal
// genkørslen kreditere det eksisterende nødlån, aldrig efterlade gæld uden
// udbetaling og aldrig kreditere to gange. Migrationens egen
// create_emergency_loan_atomic kører i en rigtig Postgres (PGlite).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { createEmergencyLoan } = await import("./loanEngine.js");

const SEASON = "00000000-0000-4000-8000-0000000000a1";
const TEAM = "00000000-0000-4000-8000-0000000000b1";
const NEEDED = 123_457;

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
    INSERT INTO teams (id, name, division, balance) VALUES ('${TEAM}', 'Fixture', 2, -100);
    INSERT INTO loan_config (division, loan_type, origination_fee_pct, interest_rate_pct, debt_ceiling) VALUES
      (2, 'short', 0.05, 0.1, 400000), (2, 'emergency', 0.08, 0.2, 400000);
  `);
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
  const client = () => createPgFixtureClient(db, { rpcQueries });
  /** En klient, hvor krediteringen går ned efter låneindsættelsen. */
  const crashingClient = () => {
    const c = client();
    const realRpc = c.rpc.bind(c);
    c.rpc = async (name, payload) => {
      if (name === "increment_balance_with_audit") throw new Error("simuleret nedbrud");
      return realRpc(name, payload);
    };
    return c;
  };
  const ledger = async () => {
    const { rows: loans } = await db.query("SELECT principal FROM loans WHERE loan_type = 'emergency'");
    const { rows: credits } = await db.query("SELECT amount FROM finance_transactions WHERE type = 'emergency_loan'");
    const { rows: [team] } = await db.query("SELECT balance FROM teams WHERE id = $1", [TEAM]);
    return { loans: loans.map((l) => Number(l.principal)), credits: credits.map((c) => Number(c.amount)), balance: Number(team.balance) };
  };
  return { client, crashingClient, ledger };
}

test("#9543 nedbrud mellem lån og kreditering: genkørslen krediterer det eksisterende lån", async (t) => {
  const { client, crashingClient, ledger } = await fixture(t);
  await assert.rejects(createEmergencyLoan(TEAM, NEEDED, crashingClient(), SEASON), /simuleret nedbrud/);
  assert.deepEqual(await ledger(), { loans: [NEEDED], credits: [], balance: -100 }, "lånet står, pengene mangler");

  const resumed = await createEmergencyLoan(TEAM, NEEDED, client(), SEASON);
  assert.equal(resumed.principal, NEEDED);
  assert.deepEqual(await ledger(), { loans: [NEEDED], credits: [NEEDED], balance: -100 + NEEDED });
});

test("#9543 genkørsel krediterer aldrig to gange", async (t) => {
  const { client, ledger } = await fixture(t);
  // Fuld kørsel, så to genkørsler.
  await createEmergencyLoan(TEAM, NEEDED, client(), SEASON);
  await createEmergencyLoan(TEAM, NEEDED, client(), SEASON);
  await createEmergencyLoan(TEAM, NEEDED, client(), SEASON);
  assert.deepEqual(await ledger(), { loans: [NEEDED], credits: [NEEDED], balance: -100 + NEEDED });

  // Og efter et nedbrud: én genkørsel krediterer, de næste gør ikke.
  const second = await fixture(t);
  await assert.rejects(createEmergencyLoan(TEAM, NEEDED, second.crashingClient(), SEASON));
  for (let run = 0; run < 3; run += 1) await createEmergencyLoan(TEAM, NEEDED, second.client(), SEASON);
  assert.deepEqual(await second.ledger(), { loans: [NEEDED], credits: [NEEDED], balance: -100 + NEEDED });
});
