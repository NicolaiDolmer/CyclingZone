// #7884: migrationen koert mod de rigtige loebstabeller (#7864): additiv, kan koeres igen, seedet
// slukket, og et loeb i gang skifter aldrig regel.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { ownLateAttack7884Rule as rule } from "./ownLateAttack7884Flag.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";
import { prepareTacticsDatabase7864, tacticsId7864 as id } from "./__fixtures__/tacticsStage7864Db.ts";

const KEY = "own_late_attack_7884";
const race = id(2);

test("#7884 migration og startstempel i en rigtig database", async () => {
  const db = new PGlite();
  try {
    await prepareTacticsDatabase7864({ exec: (source) => db.exec(source) });
    await db.exec("CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);");
    const migration = await readFile(new URL("../../database/2026-12-31-7884-own-late-attack.sql", import.meta.url), "utf8");
    const supabase = transport(db);
    const engine = { simulateStage: () => ({}) };
    let flag = "on";
    const bind = async (on: boolean, stagesCompleted: number, extra: object = {}) => {
      const bound = await rule.bind({ supabase, race: { id: race, race_type: "stage_race", stages_completed: stagesCompleted }, v4Engine: on ? { ...engine, ownLateAttack7884: true } : engine, rulesRevision: "s5_profiles_v3", firstStageClaim: stagesCompleted === 0, readStage: async () => flag, ...extra });
      return (bound as { ownLateAttack7884?: boolean }).ownLateAttack7884 === true;
    };
    const stamp = async () => (await db.query<{ stamp: boolean | null }>(`SELECT ${KEY} AS stamp FROM races WHERE id=$1`, [race])).rows[0].stamp;
    const config = async () => (await db.query<{ value: string }>(`SELECT value FROM app_config WHERE key='${KEY}'`)).rows[0].value;
    const completed = (n: number) => db.query("UPDATE races SET stages_completed=$2 WHERE id=$1", [race, n]);

    assert.equal(await bind(true, 0), false, "foer migrationen: ingen kolonne, intet stempel");
    await db.exec(migration);
    assert.equal(await config(), "off");
    assert.equal(await stamp(), null);
    await db.exec(`UPDATE app_config SET value='"on"'::jsonb WHERE key='${KEY}'`);
    await db.exec(migration);
    assert.equal(await config(), "on", "en ny koersel roerer ikke ejerens valg");

    await completed(1);
    assert.equal(await bind(true, 0), false, "databasens egne tal afgoer, om loebet er startet");
    await completed(0);
    assert.equal(await bind(true, 0, { dryRun: true }), true);
    assert.equal(await stamp(), null, "en proevekoersel skriver ikke");
    assert.equal(await bind(true, 0), true);
    assert.equal(await stamp(), true);
    await completed(1);
    flag = "off";
    assert.equal(await bind(false, 1), true, "slukket undervejs: loebet koerer faerdigt med reglen");
    flag = "stop";
    assert.equal(await bind(false, 1), false, "ejerens noedstop");

    await db.query(`UPDATE races SET stages_completed=0, ${KEY}=NULL WHERE id=$1`, [race]);
    flag = "on";
    assert.equal(await bind(true, 0, { race: { id: race, race_type: "single", stages_completed: 0 } }), false, "et endagsloeb faar aldrig reglen");
    assert.equal(await stamp(), null);
  } finally {
    await db.close();
  }
});
