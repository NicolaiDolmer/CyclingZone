// #7880/#6182: save_team_lineup_7880 mod en rigtig Postgres, med migrationen som fil og gennem serverens
// egen saveLineup7880. Kører på PGlite; med CZ_TEST_PG_BIN også på PostgreSQL 17, hvor to faner gemmer samtidig.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NATIVE, openTestDb, type TestDb } from "./testdb/openTestDb.ts";
import { saveLineup7880, setNeverPick3374, type LineupSlot7880 } from "./savedLineup7880.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TEAM = id(1), OTHER = id(2);
const rider = (n: number) => id(100 + n);
const SIGNATURE = "public.save_team_lineup_7880($1::uuid,$2::text,$3::integer,$4::jsonb)";
const slot = (role: string, riderId: string | null = null): LineupSlot7880 => ({ role, riderId });
const lineup = [slot("captain", rider(1)), slot("sprint_captain", rider(2)), slot("helper", rider(3)), slot("helper")];

const BASE = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
-- Som Supabase: nye tabeller og funktioner er åbne, til filen selv lukker dem.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
CREATE TABLE app_config (key text PRIMARY KEY, value jsonb, description text);
CREATE TABLE teams (id uuid PRIMARY KEY);
CREATE TABLE riders (id uuid PRIMARY KEY, team_id uuid REFERENCES teams(id), pending_team_id uuid,
  is_retired boolean, is_academy boolean NOT NULL DEFAULT false, squad text NOT NULL DEFAULT 'senior');
INSERT INTO teams VALUES ('${TEAM}'), ('${OTHER}');
INSERT INTO riders (id, team_id) SELECT ('00000000-0000-4000-8000-' || lpad((100 + n)::text, 12, '0'))::uuid, '${TEAM}' FROM generate_series(1, 9) n;
INSERT INTO riders (id, team_id, squad, is_academy) VALUES ('${rider(20)}', '${TEAM}', 'u23', true);
INSERT INTO riders (id, team_id) VALUES ('${rider(30)}', '${OTHER}');`;

function client(db: TestDb) {
  return { rpc: async (name: string, args: Record<string, unknown>) => {
    try {
      if (name === "set_never_pick_3374") {
        const { rows } = await db.query("SELECT public.set_never_pick_3374($1::uuid,$2::uuid,$3::boolean) AS never", [args.p_team_id, args.p_rider_id, args.p_never]);
        return { data: rows[0].never, error: null };
      }
      assert.equal(name, "save_team_lineup_7880");
      const { rows } = await db.query(`SELECT ${SIGNATURE} AS receipt`,
        [args.p_team_id, args.p_squad, args.p_expected_version, JSON.stringify(args.p_slots)]);
      return { data: rows[0].receipt, error: null };
    } catch (error) {
      return { data: null, error: { code: (error as { code?: string }).code, message: (error as Error).message } };
    }
  } };
}

async function fixture(t: Parameters<typeof openTestDb>[0]) {
  const { db, connect } = await openTestDb(t);
  await db.exec(BASE);
  for (const file of ["2026-12-31-7880-saved-lineup.sql", "2027-01-01-3374-never-pick.sql"]) {
    const migration = await readFile(new URL(`../../database/${file}`, import.meta.url), "utf8");
    await db.exec(migration);
    await db.exec(migration); // kan køres igen
  }
  const save = (expectedVersion: number, slots: LineupSlot7880[], { on = db, squad = "senior", teamId = TEAM } = {}) =>
    saveLineup7880(client(on), { teamId, squad, expectedVersion, slots });
  const stored = async (squad = "senior") => (await db.query(
    "SELECT slot, race_role AS role, rider_id FROM team_lineup_slots WHERE team_id=$1 AND squad=$2 ORDER BY slot", [TEAM, squad])).rows;
  const never = (n: number, on = true, { via = db, teamId = TEAM } = {}) => setNeverPick3374(client(via), { teamId, riderId: rider(n), never: on });
  const neverList = async () => (await db.query("SELECT rider_id FROM team_never_pick WHERE team_id=$1 ORDER BY rider_id", [TEAM])).rows.map((r) => r.rider_id);
  return { db, connect, save, stored, never, neverList };
}
const code = (expected: string) => (err: { code?: string }) => { assert.equal(err.code, expected); return true; };

test("#7880 PG: gem og ret; faste og åbne pladser står i spillerens rækkefølge", async (t) => {
  const { db, save, stored } = await fixture(t);
  assert.deepEqual(await save(0, lineup), { version: 1 });
  assert.deepEqual(await stored(), [
    { slot: 1, role: "captain", rider_id: rider(1) }, { slot: 2, role: "sprint_captain", rider_id: rider(2) },
    { slot: 3, role: "helper", rider_id: rider(3) }, { slot: 4, role: "helper", rider_id: null }]);
  // Byt kaptajn og sprinter, og gør en plads åben: ingen mellemtilstand må støde sammen.
  assert.deepEqual(await save(1, [slot("captain", rider(2)), slot("sprint_captain", rider(1)), slot("helper")]), { version: 2 });
  assert.deepEqual((await stored()).map((s) => s.rider_id), [rider(2), rider(1), null]);
  assert.equal((await db.query("SELECT value FROM app_config WHERE key='saved_lineup_7880'")).rows[0].value, "off");
});

test("#7880 PG: hver trup har sin egen startopstilling", async (t) => {
  const { save, stored } = await fixture(t);
  await save(0, lineup);
  await save(0, [slot("captain", rider(20))], { squad: "u23" });
  assert.equal((await stored()).length, 4);
  assert.equal((await stored("u23")).length, 1);
  await assert.rejects(save(1, [slot("captain", rider(20))]), code("lineup_rider_unavailable"));
  await assert.rejects(save(1, [slot("captain", rider(1))], { squad: "u23" }), code("lineup_rider_unavailable"));
});

test("#7880 PG: en gammel fane overskriver ikke en nyere; det samme gem to gange er ét gem", async (t) => {
  const { save, stored } = await fixture(t);
  await save(0, lineup);
  const newer = [slot("captain", rider(4))];
  assert.deepEqual(await save(1, newer), { version: 2 });
  assert.deepEqual(await save(1, newer), { version: 2 }, "svaret gik tabt, og fanen prøver igen");
  const before = await stored();
  await assert.rejects(save(1, [slot("captain", rider(5))]), code("lineup_changed"));
  await assert.rejects(save(0, [slot("captain", rider(5))]), code("lineup_changed"));
  assert.deepEqual(await stored(), before);
});

test("#7880 PG: et afvist gem efterlader præcis det gamle", async (t) => {
  const { save, stored, db } = await fixture(t);
  await save(0, lineup);
  const before = await stored();
  const refused: Array<[string, unknown, string]> = [
    ["fremmed rytter", [slot("captain", rider(5)), slot("helper", rider(30))], "lineup_rider_unavailable"],
    ["findes ikke", [slot("captain", id(999))], "lineup_rider_unavailable"],
    ["samme rytter to gange", [slot("captain", rider(1)), slot("helper", rider(1))], "lineup_invalid"],
    ["to kaptajner", [slot("captain", rider(1)), slot("captain")], "lineup_invalid"],
    ["ukendt rolle", [slot("boss", rider(1))], "lineup_invalid"],
    ["ni pladser", Array.from({ length: 9 }, () => slot("helper")), "lineup_invalid"],
    ["ingen pladser", [], "lineup_invalid"],
    ["ikke en liste", { captain: rider(1) }, "lineup_invalid"],
    ["ikke et id", [slot("captain", "x")], "lineup_invalid"],
  ];
  for (const [name, slots, expected] of refused) {
    await assert.rejects(save(1, slots as LineupSlot7880[]), code(expected), name);
    // Også uden om serverens egen kontrol: databasen siger selv nej.
    await assert.rejects(db.query(`SELECT ${SIGNATURE}`, [TEAM, "senior", 1, JSON.stringify(slots)]), new RegExp(expected), name);
    assert.deepEqual(await stored(), before, name);
  }
});

test("#7880 PG: en fejl midt i gemmet efterlader ingen halve pladser", async (t) => {
  const { save, stored, db } = await fixture(t);
  await save(0, lineup);
  const before = await stored();
  await db.exec(`CREATE FUNCTION crash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.slot = 2 THEN RAISE EXCEPTION 'cut off'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER crash BEFORE INSERT ON team_lineup_slots FOR EACH ROW EXECUTE FUNCTION crash()`);
  await assert.rejects(save(1, [slot("captain", rider(4)), slot("helper", rider(5))]), /cut off/);
  assert.deepEqual(await stored(), before);
  assert.equal((await db.query("SELECT version FROM team_lineups")).rows[0].version, 1);
});

test("#7880 PG: en solgt fast rytter bliver stående og kan ikke sættes ind på ny", async (t) => {
  const { save, stored, db } = await fixture(t);
  await save(0, lineup);
  await db.query("UPDATE riders SET team_id=$1 WHERE id=$2", [OTHER, rider(1)]);
  assert.equal((await stored())[0].rider_id, rider(1), "pladsen er ikke skiftet ud i stilhed");
  // En anden plads kan stadig rettes, uden at han forsvinder.
  assert.deepEqual(await save(1, [lineup[0], lineup[1], slot("helper", rider(4))]), { version: 2 });
  assert.equal((await stored())[0].rider_id, rider(1));
  assert.deepEqual(await save(2, [slot("captain", rider(2))]), { version: 3 });
  await assert.rejects(save(3, [slot("captain", rider(1))]), code("lineup_rider_unavailable"));
  for (const change of ["pending_team_id='" + OTHER + "'", "is_retired=true"]) {
    await db.exec(`UPDATE riders SET ${change} WHERE id='${rider(6)}'`);
    await assert.rejects(save(3, [slot("captain", rider(6))]), code("lineup_rider_unavailable"), change);
    await db.exec(`UPDATE riders SET pending_team_id=NULL, is_retired=NULL WHERE id='${rider(6)}'`);
  }
});

test("#3374 PG: sæt og fjern; samme tryk to gange ændrer intet", async (t) => {
  const { never, neverList } = await fixture(t);
  assert.deepEqual([await never(1), await never(1), await never(2)], [{ never: true }, { never: true }, { never: true }]);
  assert.deepEqual(await neverList(), [rider(1), rider(2)]);
  assert.deepEqual([await never(1, false), await never(1, false)], [{ never: false }, { never: false }]);
  assert.deepEqual(await neverList(), [rider(2)]);
  await never(20); // også ungdommen
  await assert.rejects(never(30), code("never_pick_rider_unavailable"), "en andens rytter");
  await assert.rejects(never(99), code("never_pick_rider_unavailable"), "findes ikke");
});

test("#3374 PG: en rytter kan ikke både have fast plads og stå på udtag aldrig", async (t) => {
  const { save, stored, never, neverList } = await fixture(t);
  await save(0, lineup);
  await assert.rejects(never(1), code("never_pick_rider_fixed"));
  await never(5);
  const before = await stored();
  await assert.rejects(save(1, [slot("captain", rider(1)), slot("helper", rider(5))]), code("lineup_rider_never_picked"));
  assert.deepEqual([await stored(), await neverList()], [before, [rider(5)]], "begge er urørt");
  // Åbn pladsen først, så kan han vælges fra. Og omvendt.
  await save(1, [slot("captain"), slot("helper", rider(3))]);
  await never(1);
  await never(5, false);
  await save(2, [slot("captain", rider(5))]);
  assert.deepEqual(await neverList(), [rider(1)]);
});

test("#7880 PG: kun serveren kan læse og gemme", async (t) => {
  const { save, never, db } = await fixture(t);
  await db.exec("GRANT SELECT ON riders, teams TO service_role");
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    try {
      for (const sql of ["SELECT 1 FROM team_lineups", "SELECT 1 FROM team_lineup_slots", "DELETE FROM team_lineups", "SELECT 1 FROM team_never_pick",
        `SELECT public.set_never_pick_3374('${TEAM}','${rider(1)}',true)`,
        `SELECT public.save_team_lineup_7880('${TEAM}','senior',0,'[]')`]) {
        await assert.rejects(db.query(sql), /permission denied/, `${role}: ${sql}`);
      }
    } finally { await db.exec("RESET ROLE"); }
  }
  await db.exec("SET ROLE service_role");
  try {
    assert.deepEqual(await save(0, lineup), { version: 1 });
    assert.deepEqual(await never(9), { never: true });
  } finally { await db.exec("RESET ROLE"); }
});

test("#7880 PG17: to faner gemmer samtidig, og kun den ene vinder", { skip: !NATIVE }, async (t) => {
  const { save, stored, connect } = await fixture(t);
  const tabs = [await connect(), await connect()];
  for (let version = 0; version < 12; version += 1) {
    const plans = [[slot("captain", rider(1 + (version % 2))), slot("helper", rider(3))], [slot("captain", rider(5 + (version % 2))), slot("helper", rider(7)), slot("helper")]];
    const results = await Promise.allSettled(tabs.map((on, i) => save(version, plans[i], { on })));
    const won = results.findIndex((r) => r.status === "fulfilled");
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    assert.equal((results[1 - won] as PromiseRejectedResult).reason.code, "lineup_changed");
    assert.deepEqual((await stored()).map((s) => s.rider_id), plans[won].map((s) => s.riderId), "ingen blanding af de to");
  }
});

test("#7880 PG17: rytteren sælges, mens der gemmes: afvist eller stående, aldrig fastlåst", { skip: !NATIVE }, async (t) => {
  const { save, stored, connect } = await fixture(t);
  const [market, tab] = [await connect(), await connect()];
  // Salget er ikke færdigt: gemmet venter ikke på det, og rytteren står på pladsen bagefter.
  await market.exec("BEGIN");
  await market.query("UPDATE riders SET team_id=$1 WHERE id=$2", [OTHER, rider(1)]);
  assert.deepEqual(await save(0, lineup, { on: tab }), { version: 1 });
  await market.exec("COMMIT");
  assert.equal((await stored())[0].rider_id, rider(1));
  // Salget er færdigt først: gemmet afvises, og intet er skrevet.
  await market.query("UPDATE riders SET team_id=$1 WHERE id=$2", [OTHER, rider(4)]);
  await assert.rejects(save(1, [slot("captain", rider(4))], { on: tab }), code("lineup_rider_unavailable"));
  assert.equal((await stored()).length, 4);
  // Omvendt: et gem, der er i gang, må ikke holde et salg tilbage.
  await tab.exec("BEGIN");
  await tab.query(`SELECT ${SIGNATURE}`, [TEAM, "senior", 1, JSON.stringify([slot("captain", rider(5))])]);
  await market.exec("SET lock_timeout='2s'");
  await market.query("UPDATE riders SET team_id=$1 WHERE id=$2", [OTHER, rider(5)]);
  await tab.exec("COMMIT");
  assert.deepEqual((await stored()).map((s) => s.rider_id), [rider(5)]);
});

test("#3374 PG17: fast plads i én fane og udtag aldrig i en anden på samme tid giver aldrig begge dele", { skip: !NATIVE }, async (t) => {
  const { db, save, never, stored, neverList, connect } = await fixture(t);
  const [a, b] = [await connect(), await connect()];
  let version = 0;
  for (let round = 0; round < 12; round += 1) {
    const [lineupSave, neverSave] = await Promise.allSettled([save(version, [slot("captain", rider(1))], { on: a }), never(1, true, { via: b })]);
    assert.deepEqual([lineupSave.status, neverSave.status].sort(), ["fulfilled", "rejected"], `runde ${round}`);
    assert.equal((await stored()).some((s) => s.rider_id === rider(1)), lineupSave.status === "fulfilled");
    assert.equal((await neverList()).length, neverSave.status === "fulfilled" ? 1 : 0);
    await never(1, false);
    await db.query("DELETE FROM team_lineups");
    version = 0;
  }
  // Den ene er midt i sit gem: den anden venter og får derefter nej.
  await a.exec("BEGIN");
  await save(version, [slot("captain", rider(1))], { on: a });
  // Lyt efter svaret, før låsen slippes: afslaget kan komme, før COMMIT har svaret, og så stopper Node prøven.
  const refused = assert.rejects(never(1, true, { via: b }), code("never_pick_rider_fixed"));
  await a.exec("COMMIT");
  await refused;
});
