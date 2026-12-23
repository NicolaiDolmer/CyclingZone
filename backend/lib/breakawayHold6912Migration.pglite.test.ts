// #6912: migrationen koert mod de rigtige loebstabeller (#7864): additiv, kan koeres igen, og
// kontakten seedes slukket og overskrives aldrig.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { bindBreakawayHold6912 } from "./breakawayHold6912Flag.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";
import { prepareTacticsDatabase7864, tacticsId7864 as id } from "./__fixtures__/tacticsStage7864Db.ts";

const race = id(2);
const readMigration = () => readFile(new URL("../../database/2026-12-22-6912-breakaway-hold.sql", import.meta.url), "utf8");

test("#6912 migration: slukket kontakt og startstempel, og en ny koersel roerer ikke ejerens valg", async () => {
  const db = new PGlite();
  try {
    await prepareTacticsDatabase7864({ exec: (source) => db.exec(source) });
    await db.exec("CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);");
    const migration = await readMigration();
    await db.exec(migration);
    assert.equal((await db.query<{ value: string }>("SELECT value FROM app_config WHERE key='breakaway_hold_6912'")).rows[0].value, "off");
    await db.exec("UPDATE app_config SET value='\"on\"'::jsonb WHERE key='breakaway_hold_6912'");
    await db.exec(migration);
    assert.equal((await db.query<{ value: string }>("SELECT value FROM app_config WHERE key='breakaway_hold_6912'")).rows[0].value, "on", "en ny koersel roerer ikke ejerens valg");
    assert.equal((await db.query<{ stamp: boolean | null }>("SELECT breakaway_hold_6912 AS stamp FROM races")).rows[0].stamp, null, "ingen loeb er stemplet");
  } finally {
    await db.close();
  }
});

test("#6912 i en rigtig database: loebet stemples ved foerste etape, og et loeb i gang skifter aldrig regel", async () => {
  const db = new PGlite();
  try {
    await prepareTacticsDatabase7864({ exec: (source) => db.exec(source) });
    await db.exec("CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);");
    const supabase = transport(db);
    const engine = { simulateStage: () => ({}) };
    const proposed = { ...engine, breakawayHold6912: true };
    let flag = "on";
    const bind = async (v4Engine: object, stagesCompleted: number, extra: object = {}) => {
      const bound = await bindBreakawayHold6912({ supabase, race: { id: race, stages_completed: stagesCompleted }, v4Engine, rulesRevision: "s5_profiles_v3", firstStageClaim: stagesCompleted === 0, readStage: async () => flag, ...extra });
      return (bound as { breakawayHold6912?: boolean }).breakawayHold6912 === true;
    };
    const stamp = async () => (await db.query<{ stamp: boolean | null }>("SELECT breakaway_hold_6912 AS stamp FROM races WHERE id=$1", [race])).rows[0].stamp;

    // Foer migrationen: ingen kolonne og intet stempel.
    assert.equal(await bind(proposed, 0), false);
    await db.exec(await readMigration());

    // Loebet startede med kontakten slukket: taendes den bagefter, sker der intet.
    assert.equal(await bind(engine, 0), false);
    await db.query("UPDATE races SET stages_completed=1 WHERE id=$1", [race]);
    assert.equal(await bind(proposed, 1), false);
    assert.equal(await bind(proposed, 0, { firstStageClaim: true }), false, "databasens egne tal afgoer, om loebet er startet");
    assert.equal(await stamp(), null);

    // Et loeb der starter med kontakten taendt, koerer faerdigt med reglerne; kun "stop" fjerner dem.
    await db.query("UPDATE races SET stages_completed=0 WHERE id=$1", [race]);
    assert.equal(await bind(proposed, 0, { dryRun: true }), true);
    assert.equal(await stamp(), null, "en proevekoersel skriver ikke");
    assert.equal(await bind(proposed, 0), true);
    assert.equal(await stamp(), true);
    await db.query("UPDATE races SET stages_completed=1 WHERE id=$1", [race]);
    flag = "off";
    assert.equal(await bind(engine, 1), true, "slukket undervejs: loebet koerer videre med reglerne");
    flag = "stop";
    assert.equal(await bind(engine, 1), false, "ejerens noedstop");
  } finally {
    await db.close();
  }
});
