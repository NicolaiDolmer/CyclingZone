// #9561 · Gældsbrud-tælleren (teams.debt_breach_streak) må kun tælle en sæson én gang.
// Hele lønkørslen (processTeamSeasonPayroll) mod en rigtig Postgres (PGlite).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processTeamSeasonPayroll } = await import("./economyEngine.js");

const PREVIOUS = "00000000-0000-4000-8000-0000000000c5";
const SEASON = "00000000-0000-4000-8000-0000000000c6";
const TEAM = "00000000-0000-4000-8000-0000000000d1";
const sql = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

/**
 * Et hold i division 2 (loft 900.000) med 1.000.000 i gæld og ingen ryttere, så
 * kun gældsgrenen virker (ingen løn, intet tvangssalg at gennemføre).
 * migrated: om sæsonmarkør-kolonnen er lagt på.
 */
async function fixture(t, { migrated = true, streak = 0, markerSeason = null } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer, status text);
    CREATE TABLE teams (
      id uuid PRIMARY KEY, user_id uuid, name text, division integer, balance bigint DEFAULT 0,
      transfer_frozen boolean DEFAULT false, debt_breach_streak integer DEFAULT 0,
      emergency_loan_streak integer DEFAULT 0
    );
    CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid, salary bigint, is_academy boolean DEFAULT false);
    CREATE TABLE finance_transactions (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, team_id uuid, type text, amount bigint, season_id uuid, idempotency_key text UNIQUE, created_at timestamptz DEFAULT now(), before_balance bigint, after_balance bigint, description text, reason_code text, source_path text, actor_type text, actor_id uuid, related_loan_id uuid, related_entity_type text, related_entity_id uuid, metadata jsonb, race_id uuid);
    CREATE TABLE loans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, loan_type text, principal bigint,
      amount_remaining bigint, status text, season_id uuid
    );
    CREATE TABLE notifications (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id uuid, type text, title text, message text, related_id uuid, metadata jsonb,
      created_at timestamptz DEFAULT now(), read boolean DEFAULT false
    );
    INSERT INTO seasons VALUES ('${PREVIOUS}', 5, 'completed'), ('${SEASON}', 6, 'active');
    INSERT INTO teams (id, name, division, balance, debt_breach_streak, transfer_frozen)
      VALUES ('${TEAM}', 'Fixture', 2, 0, ${streak}, ${streak > 0});
    INSERT INTO loans (team_id, loan_type, principal, amount_remaining, status)
      VALUES ('${TEAM}', 'short', 1000000, 1000000, 'active');
  `);
  if (migrated) {
    await db.exec(await sql("2026-12-18-9561-debt-breach-season.sql"));
    if (markerSeason) await db.query("UPDATE teams SET debt_breach_season_id = $1 WHERE id = $2", [markerSeason, TEAM]);
  }

  const client = () => createPgFixtureClient(db);
  const run = async () => {
    const { rows: [team] } = await db.query("SELECT * FROM teams WHERE id = $1", [TEAM]);
    return processTeamSeasonPayroll({ ...team, riders: [] }, SEASON, {
      supabase: client(),
      processLoanInterest: async () => ({ charged: [] }),
      readWageDeductionMode: async () => "season_upfront",
      academyDriftEnabled: false,
      noUpkeep: true,
      facilitiesEnabled: false,
    });
  };
  const state = async () => {
    const { rows: [team] } = await db.query("SELECT * FROM teams WHERE id = $1", [TEAM]);
    return { streak: team.debt_breach_streak, frozen: team.transfer_frozen, marker: team.debt_breach_season_id ?? null };
  };
  return { db, run, state };
}

test("#9561 genkørsel i samme sæson tæller gældsbruddet én gang", async (t) => {
  const { run, state } = await fixture(t);
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: true, marker: SEASON });
  await run();
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: true, marker: SEASON }, "genkørslen tæller ikke op til tvangssalg");
});

test("#9561 brud i sæsonen før og i denne sæson tæller 2, også ved genkørsel", async (t) => {
  const { run, state } = await fixture(t, { streak: 1, markerSeason: PREVIOUS });
  await run();
  await run();
  assert.deepEqual(await state(), { streak: 2, frozen: true, marker: SEASON });
});

test("#9561 hold fra før kolonnen (markør tom) tæller sæsonen op som før", async (t) => {
  const { run, state } = await fixture(t, { streak: 1 });
  await run();
  assert.deepEqual(await state(), { streak: 2, frozen: true, marker: SEASON });
});

test("#9561 før migrationen er lagt på, kører kørslen som før uden markør", async (t) => {
  const { run, state } = await fixture(t, { migrated: false });
  await run();
  const { streak, frozen } = await state();
  assert.deepEqual({ streak, frozen }, { streak: 1, frozen: true });
});

test("#9561 nulstillet tæller rydder markøren: et nyt brud i samme sæson tæller igen", async (t) => {
  const { db, run, state } = await fixture(t);
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: true, marker: SEASON });
  // Holdet afdrager under loftet, og sæsonstarten køres igen: tælleren nulstilles.
  await db.query("UPDATE loans SET amount_remaining = 500000 WHERE team_id = $1", [TEAM]);
  await run();
  assert.deepEqual(await state(), { streak: 0, frozen: false, marker: null }, "markøren følger tælleren");
  // Gælden stiger igen over loftet i samme sæson: bruddet tælles, så tælleren og frysningen passer sammen.
  await db.query("UPDATE loans SET amount_remaining = 1000000 WHERE team_id = $1", [TEAM]);
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: true, marker: SEASON });
});

test("#9561 brud talt før migrationen tælles ikke igen ved genkørsel efter den (Codex-P1)", async (t) => {
  const { db, run, state } = await fixture(t, { migrated: false });
  await run();
  assert.equal((await state()).streak, 1, "før kolonnen: bruddet tælles som i dag");
  // Holdet har løn i sæsonen; lønposten bogføres i samme kørsel som bruddet.
  await db.query("INSERT INTO finance_transactions (team_id, type, amount, season_id) VALUES ($1, 'salary', -1, $2)", [TEAM, SEASON]);
  await db.exec(await sql("2026-12-18-9561-debt-breach-season.sql"));
  assert.deepEqual(await state(), { streak: 1, frozen: true, marker: SEASON }, "migrationen sætter markøren for det allerede talte brud");
  await run();
  assert.deepEqual(await state(), { streak: 1, frozen: true, marker: SEASON }, "genkørslen i samme sæson tæller ikke op til tvangssalg");
});

test("#9561 markørens sæson følger holdets seneste lønpost", async (t) => {
  const { db, state } = await fixture(t, { migrated: false, streak: 1 });
  await db.query("INSERT INTO finance_transactions (team_id, type, amount, season_id, created_at) VALUES ($1, 'salary', -1, $2, now() - interval '1 day')", [TEAM, PREVIOUS]);
  await db.exec(await sql("2026-12-18-9561-debt-breach-season.sql"));
  assert.equal((await state()).marker, PREVIOUS);
  await db.exec(await sql("2026-12-18-9561-debt-breach-season.sql"));
  assert.equal((await state()).marker, PREVIOUS, "idempotent");
});

test("#9561 uden lønpost sætter migrationen ingen markør (intet gæt)", async (t) => {
  const { db, state } = await fixture(t, { migrated: false, streak: 1 });
  await db.exec(await sql("2026-12-18-9561-debt-breach-season.sql"));
  assert.equal((await state()).marker, null);
});
