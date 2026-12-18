// #9543 · Nødlånstælleren skrives kun af sæsonens første kørsel. Prøven kører
// migrationen 2026-12-18-9543 og recordSeasonEmergencyLoanStreak mod en rigtig
// Postgres (PGlite), også uden migrationen (koden falder tilbage).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { recordSeasonEmergencyLoanStreak } = await import("./economyEngine.js");

const TEAM = "00000000-0000-4000-8000-0000000000b1";
const S6 = "00000000-0000-4000-8000-0000000000a6";
const S7 = "00000000-0000-4000-8000-0000000000a7";

async function fixture(t, { migrate = true } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE teams (id uuid PRIMARY KEY, emergency_loan_streak integer NOT NULL DEFAULT 0);
    INSERT INTO teams (id, emergency_loan_streak) VALUES ('${TEAM}', 1);
  `);
  if (migrate) {
    await db.exec(await readFile(new URL("../../database/2026-12-18-9543-emergency-loan-streak-season.sql", import.meta.url), "utf8"));
  }
  const row = async () => (await db.query("SELECT * FROM teams WHERE id = $1", [TEAM])).rows[0];
  return { db, client: () => createPgFixtureClient(db), row };
}

test("#9543 første kørsel i sæsonen skriver tæller og markør, genkørsler ændrer intet", async (t) => {
  const { client, row } = await fixture(t);
  assert.deepEqual(await recordSeasonEmergencyLoanStreak(client(), TEAM, S6, 2), { status: "recorded", streak: 2 });
  assert.equal((await row()).emergency_loan_streak, 2);
  assert.equal((await row()).emergency_loan_streak_season_id, S6);

  // Genkørsel: saldoen dækker nu lønnen (0), eller der er stadig underskud (3).
  for (const rerun of [0, 3]) {
    assert.deepEqual(await recordSeasonEmergencyLoanStreak(client(), TEAM, S6, rerun), { status: "already_recorded", streak: 2 });
  }
  assert.equal((await row()).emergency_loan_streak, 2, "tælleren står, som den første kørsel skrev den");

  // Næste sæson skriver igen.
  assert.deepEqual(await recordSeasonEmergencyLoanStreak(client(), TEAM, S7, 0), { status: "recorded", streak: 0 });
  assert.equal((await row()).emergency_loan_streak_season_id, S7);
});

test("#9543 to samtidige kørsler: kun den ene skriver tælleren", async (t) => {
  const { client, row } = await fixture(t);
  const results = await Promise.all([
    recordSeasonEmergencyLoanStreak(client(), TEAM, S6, 2),
    recordSeasonEmergencyLoanStreak(client(), TEAM, S6, 2),
  ]);
  assert.equal(results.filter((r) => r.status === "recorded").length, 1);
  assert.ok(results.every((r) => r.streak === 2));
  assert.equal((await row()).emergency_loan_streak, 2);
});

test("#9543 før migrationen: koden falder tilbage og ændrer intet selv", async (t) => {
  const { client, row } = await fixture(t, { migrate: false });
  assert.deepEqual(await recordSeasonEmergencyLoanStreak(client(), TEAM, S6, 2), { status: "no_season_column", streak: 2 });
  assert.equal((await row()).emergency_loan_streak, 1);
});

test("#9543 migrationen kan køres igen", async (t) => {
  const { db } = await fixture(t);
  await db.exec(await readFile(new URL("../../database/2026-12-18-9543-emergency-loan-streak-season.sql", import.meta.url), "utf8"));
  const { rows } = await db.query(`SELECT data_type, is_nullable FROM information_schema.columns
    WHERE table_name = 'teams' AND column_name = 'emergency_loan_streak_season_id'`);
  assert.deepEqual(rows, [{ data_type: "uuid", is_nullable: "YES" }]);
});
