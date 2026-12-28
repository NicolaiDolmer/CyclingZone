// #9895: migrationen koert mod de rigtige loebstabeller (#7864): additiv, kan koeres igen, seedet
// slukket, og et loeb i gang skifter aldrig regel.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { captainBunchSprint9895Rule as rule } from "./captainBunchSprint9895Flag.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";
import { prepareTacticsDatabase7864, tacticsId7864 as id } from "./__fixtures__/tacticsStage7864Db.ts";

const KEY = "captain_bunch_sprint_9895";
const race = id(2);

test("#9895 migration og startstempel i en rigtig database", async () => {
  const db = new PGlite();
  try {
    await prepareTacticsDatabase7864({ exec: (source) => db.exec(source) });
    await db.exec("CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);");
    const migration = await readFile(new URL("../../database/2026-12-26-9895-captain-bunch-sprint.sql", import.meta.url), "utf8");
    const supabase = transport(db);
    const engine = { simulateStage: () => ({}) };
    let flag = "on";
    const bind = async (on: boolean, stagesCompleted: number, extra: object = {}) => {
      const bound = await rule.bind({ supabase, race: { id: race, race_type: "stage_race", stages_completed: stagesCompleted }, v4Engine: on ? { ...engine, captainBunchSprint9895: true } : engine, rulesRevision: "s5_profiles_v3", firstStageClaim: stagesCompleted === 0, readStage: async () => flag, ...extra });
      return (bound as { captainBunchSprint9895?: boolean }).captainBunchSprint9895 === true;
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
  } finally {
    await db.close();
  }
});
