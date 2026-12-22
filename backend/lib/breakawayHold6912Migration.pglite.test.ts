// #6912: migrationen koert oven paa den rigtige gemme-funktion (#7864): additiv, kan koeres igen,
// kontakten seedes slukket og overskrives aldrig, og managerens eget valg gemmes med ordren.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { bindBreakawayHold6912, withStanceChoice6912 } from "./breakawayHold6912Flag.js";
import { getTeamOrdersContext } from "./raceTeamOrdersApi.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";
import { prepareTacticsDatabase7864, tacticsId7864 as id } from "./__fixtures__/tacticsStage7864Db.ts";

const [team, race, rider] = [id(1), id(2), id(3)];
const readMigration = () => readFile(new URL("../../database/2026-12-22-6912-breakaway-hold.sql", import.meta.url), "utf8");

test("#6912 migration: slukket kontakt, startstempel og managerens valg gennem save_race_tactics_7864", async () => {
  const db = new PGlite();
  try {
    await prepareTacticsDatabase7864({ exec: (source) => db.exec(source) });
    await db.exec(`CREATE TABLE app_config(key text PRIMARY KEY, value jsonb, description text);
      INSERT INTO race_team_orders(team_id,race_id,stage_number,breakaway_stance) VALUES('${team}','${race}',3,'neutral');`);
    const migration = await readMigration();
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

    // Foer migrationen: ingen kolonne, intet stempel, og ordrerne laeses uden feltet.
    assert.equal(await bind(proposed, 0), false);
    await db.exec(`INSERT INTO race_team_orders(team_id,race_id,stage_number,breakaway_stance) VALUES('${team}','${race}',1,'neutral')`);
    const before = await getTeamOrdersContext({ supabase, race: { id: race, stages: 3, stages_completed: 0, status: "scheduled" }, teamId: team });
    assert.deepEqual(before.orders.map((o: Record<string, unknown>) => [o.breakaway_stance, "stance_chosen_by_manager" in o]), [["neutral", false]]);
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

    // Managerens eget valg naar baade motoren og fladen.
    await db.exec(`UPDATE race_team_orders SET stance_chosen_by_manager=true WHERE race_id='${race}'`);
    const rows = [{ team_id: team, stage_number: 1, breakaway_stance: "neutral", riders: [] }];
    assert.deepEqual(await withStanceChoice6912({ supabase, race: { id: race }, v4Engine: proposed, teamOrderRows: rows }), [{ ...rows[0], stance_chosen_by_manager: true }]);
    const after = await getTeamOrdersContext({ supabase, race: { id: race, stages: 3, stages_completed: 1, status: "active" }, teamId: team });
    assert.equal(after.orders[0].stance_chosen_by_manager, true, "fladen kan sende svaret med tilbage ved naeste gem");
  } finally {
    await db.close();
  }
});
