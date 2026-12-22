// #6912: migrationen koert oven paa den rigtige gemme-funktion (#7864): additiv, kan koeres igen,
// kontakten seedes slukket og overskrives aldrig, og managerens eget valg gemmes med ordren.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { prepareTacticsDatabase7864, tacticsId7864 as id } from "./__fixtures__/tacticsStage7864Db.ts";

const [team, race, rider] = [id(1), id(2), id(3)];

test("#6912 migration: slukket kontakt, startstempel og managerens valg gennem save_race_tactics_7864", async () => {
  const db = new PGlite();
  try {
    await prepareTacticsDatabase7864({ exec: (source) => db.exec(source) });
    await db.exec(`CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);
      INSERT INTO race_team_orders(team_id,race_id,stage_number,breakaway_stance) VALUES('${team}','${race}',3,'neutral');`);
    const migration = await readFile(new URL("../../database/2026-12-22-6912-breakaway-hold.sql", import.meta.url), "utf8");
    await db.exec(migration);
    assert.equal((await db.query<{ value: string }>("SELECT value FROM app_config WHERE key='breakaway_hold_6912'")).rows[0].value, "off");
    await db.exec("UPDATE app_config SET value='\"on\"'::jsonb WHERE key='breakaway_hold_6912'");
    await db.exec(migration);
    assert.equal((await db.query<{ value: string }>("SELECT value FROM app_config WHERE key='breakaway_hold_6912'")).rows[0].value, "on", "en ny koersel roerer ikke ejerens valg");
    assert.equal((await db.query<{ stamp: boolean | null }>("SELECT breakaway_hold_6912 AS stamp FROM races")).rows[0].stamp, null, "ingen loeb er stemplet");

    const save = async (stage: number, mode: string, stance: string, extra: object) => {
      const order = { breakaway_stance: stance, riders: [{ rider_id: rider, effort: "normal", try_break: false, leadout: false }], ...extra };
      const saved = await db.query<{ stage_number: number; race_role: string }>("SELECT stage_number, race_role FROM race_stage_roles WHERE stage_number=$1", [stage]);
      const plan = { stage_number: stage, roles: [{ rider_id: rider, race_role: "captain", effort: "normal" }], order, expected_roles: saved.rows, expected_entries: [{ rider_id: rider, race_role: "captain" }], expected_profile: { distance_km: 160, profile_type: "flat", climbs: [], sprints: [] } };
      await db.query("SELECT public.save_race_tactics_7864($1,$2,$3,$4::jsonb,$5::timestamptz)", [team, race, mode, JSON.stringify([plan]), "2026-11-11T10:00:00Z"]);
      return (await db.query("SELECT breakaway_stance, stance_chosen_by_manager AS own FROM race_team_orders WHERE stage_number=$1", [stage])).rows[0];
    };
    assert.deepEqual(await save(1, "orders", "chase", { stance_chosen_by_manager: true }), { breakaway_stance: "chase", own: true });
    assert.deepEqual(await save(1, "orders", "neutral", { stance_chosen_by_manager: false }), { breakaway_stance: "neutral", own: false });
    assert.deepEqual(await save(1, "orders", "let_go", {}), { breakaway_stance: "let_go", own: null }, "et gammelt svar haenger aldrig ved en ny ordre");
    assert.deepEqual(await save(1, "orders", "chase", { stance_chosen_by_manager: "true" }), { breakaway_stance: "chase", own: null }, "kun et rigtigt ja/nej");
    assert.deepEqual(await save(2, "fill", "chase", { stance_chosen_by_manager: true }), { breakaway_stance: "chase", own: true });
    assert.deepEqual((await db.query("SELECT stance_chosen_by_manager AS own FROM race_team_orders WHERE stage_number=3")).rows[0], { own: null }, "gamle ordrer er ukendte");
  } finally {
    await db.close();
  }
});
