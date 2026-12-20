// #9514 · Kontakten season_digest_9514 i en rigtig Postgres (PGlite): migrationen
// sætter den til off, en genkørsel overskriver aldrig det stadie, ejeren har valgt,
// og push læser stadiet derfra med samme opslag som i drift (readFlagStage).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { readFlagStage } from "./featureStage.js";
import { isUserEligibleForStage } from "./pushService.js";
import { SEASON_DIGEST_FLAG_KEY } from "./seasonDigestText.js";

const MIGRATION = new URL("../../database/2026-12-17-9514-season-digest-flag.sql", import.meta.url);

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE app_config (
      key text PRIMARY KEY, value jsonb, description text,
      updated_at timestamptz DEFAULT now(), updated_by uuid
    );
  `);
  return { db, sql: await readFile(MIGRATION, "utf8") };
}

const stageIn = async (db) => readFlagStage(createPgFixtureClient(db), SEASON_DIGEST_FLAG_KEY, { fresh: true });

test("#9514 migration: kontakten starter off, og ingen spiller får de samlede beskeder", async (t) => {
  const { db, sql } = await fixture(t);
  await db.exec(sql);
  const { rows } = await db.query("SELECT value FROM app_config WHERE key = $1", [SEASON_DIGEST_FLAG_KEY]);
  assert.deepEqual(rows, [{ value: "off" }]);
  const stage = await stageIn(db);
  assert.equal(stage, "off");
  for (const user of [{}, { is_beta_tester: true }]) assert.equal(isUserEligibleForStage(stage, user), false);
});

test("#9514 migration: en genkørsel bevarer det stadie, ejeren har valgt", async (t) => {
  const { db, sql } = await fixture(t);
  await db.exec(sql);
  await db.query("UPDATE app_config SET value = '\"beta\"'::jsonb WHERE key = $1", [SEASON_DIGEST_FLAG_KEY]);
  await db.exec(sql);
  const stage = await stageIn(db);
  assert.equal(stage, "beta");
  assert.equal(isUserEligibleForStage(stage, { is_beta_tester: true }), true);
  assert.equal(isUserEligibleForStage(stage, {}), false);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM app_config WHERE key = $1", [SEASON_DIGEST_FLAG_KEY]);
  assert.equal(rows[0].n, 1);
});
