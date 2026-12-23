// #9302: et sæsonskifte, der dræbes før, midt i eller efter aldringen og genoptages, skal ende som et helt skift:
// ét punkt i historikken pr. rytter og én pensionsbesked pr. rytter, der stopper. Den ægte databasekæde i PGlite.
import test from "node:test";
import assert from "node:assert/strict";
import { developRidersForSeason } from "./riderProgressionEngine.js";
import { MADE_UP_PERCENT_AGING, addAgingRider, agingTransport, openAgingPglite, setAging } from "./__fixtures__/gradualAging8531World.js";
import { BUYER, S7, TEAM, createWorld, id } from "./__fixtures__/trainingRaceSlot9248World.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

const CHANGE = new Date("2026-12-26T16:00:00Z");
const AI_TEAM = id(700);
// Alder 41 stopper altid, alder 30 aldrig. Motoren skriver i rækkefølge efter id, så de første er ældet før et stop.
const RIDERS = [
  { n: 1001, teamId: TEAM, age: 41 }, { n: 1002, teamId: TEAM, age: 30 }, { n: 1003, teamId: BUYER, age: 41 }, { n: 1004, teamId: AI_TEAM, age: 41 },
  { n: 1005, teamId: null, age: 41 }, { n: 1006, teamId: BUYER, age: 34 }, { n: 1007, teamId: TEAM, age: 41 }, { n: 1008, teamId: AI_TEAM, age: 34 },
];
const TOLD = [id(1001), id(1003), id(1007)];

async function world(t, aging) {
  const db = await openAgingPglite(t, { now: CHANGE.toISOString() });
  await createWorld(db, { riders: [] });
  await db.exec(`
    INSERT INTO teams(id,name,is_ai) VALUES ('${AI_TEAM}','Computer',true);
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS metadata jsonb;
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS season_cutover_key text;
    CREATE UNIQUE INDEX IF NOT EXISTS notifications_season_cutover_once ON notifications (user_id, season_cutover_key);
    CREATE OR REPLACE FUNCTION public.log_clock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.created_at := '${CHANGE.toISOString()}'; RETURN NEW; END $$;
    CREATE TRIGGER log_clock BEFORE INSERT ON rider_development_log FOR EACH ROW EXECUTE FUNCTION public.log_clock();`);
  for (const { n, teamId, age } of RIDERS) await addAgingRider(db, { id: id(n), teamId, age, season: 7 });
  await setAging(db, aging);
  return db;
}

/** Processen dør efter `writes` skrivninger: derefter når intet mere databasen, heller ikke oprydning. */
function client(db, { writes = Infinity } = {}) {
  let left = writes;
  let killed = false;
  const alive = () => { if (killed) throw new Error("killed"); };
  const write = (run) => {
    alive();
    if (left === 0) { killed = true; alive(); }
    left -= 1;
    return run();
  };
  const engine = agingTransport(db);
  const plain = createPgFixtureClient(db);
  return {
    from(table) {
      alive();
      if (table === "teams") return plain.from(table);
      const query = table === "notifications" ? plain.from(table) : engine.from(table);
      for (const name of ["insert", "upsert"]) {
        const original = query[name]?.bind(query);
        if (original) query[name] = (...args) => write(() => original(...args));
      }
      return query;
    },
    rpc: async (name, args) => write(() => engine.rpc(name, args)),
  };
}

const change = (supabase, now = CHANGE, rest = {}) => developRidersForSeason({
  supabase, seasonId: S7.id, seasonNumber: S7.number, now, loadAgingCfgFn: async () => MADE_UP_PERCENT_AGING, seasonLoadByRider: new Map(),
  ridersInActiveStageRaceFn: async () => new Set(), ...rest,
});
/** Som frigivelsen efter aldringen: en pensioneret rytter har ikke længere et hold. */
const release = (db) => db.query("UPDATE riders SET team_id=NULL WHERE is_retired");

async function outcome(db) {
  const rows = async (sql) => (await db.query(sql)).rows;
  return {
    history: await rows("SELECT rider_id,snapshot_date::text AS date,source,season_number,abilities FROM rider_derived_ability_history ORDER BY rider_id,snapshot_date"),
    notices: await rows("SELECT user_id,type,title,message,related_id,metadata FROM notifications ORDER BY related_id,user_id"),
    log: await rows("SELECT rider_id,age,abilities,retired_this_season FROM rider_development_log ORDER BY rider_id"),
    abilities: await rows("SELECT to_jsonb(a) - 'updated_at' - 'generated_at' AS row FROM rider_derived_abilities a ORDER BY rider_id"),
  };
}

for (const aging of ["off", "on"]) {
  test(`#9302 a change stopped before, during or after the aging ends as a whole one (gradual aging ${aging})`, async (t) => {
    const whole = await world(t, aging);
    await change(client(whole));
    const expected = await outcome(whole);
    assert.deepEqual(expected.history.map((row) => [row.rider_id, row.date, row.source, row.season_number]),
      RIDERS.map(({ n }) => [id(n), "2026-12-26", "season_transition", 7]));
    assert.deepEqual(expected.notices.map((row) => row.related_id), TOLD);
    assert.equal(expected.notices[0].message, "Test 1001 has retired from professional cycling at age 41. His place in your squad is now free.");

    // 8 ryttere, så historikken og de tre beskeder. 0 er før aldringen, 1-7 midt i den, 8 og op efter den.
    for (const writes of [0, 1, 4, 7, 8, 9, 10, 11]) {
      await t.test(`stopped after ${writes} writes`, async (t) => {
        const db = await world(t, aging);
        await change(client(db, { writes })).catch(() => {});
        await change(client(db));
        assert.deepEqual(await outcome(db), expected);
      });
    }

    await t.test("stopped several times, the last time after midnight", async (t) => {
      const db = await world(t, aging);
      for (const writes of [2, 3, 4]) await change(client(db, { writes })).catch(() => {});
      await change(client(db), new Date("2026-12-26T23:10:00Z"));
      assert.deepEqual(await outcome(db), expected);
    });

    await t.test("resumed, but the aging cannot start: those who already retired are still told before they leave", async (t) => {
      const db = await world(t, aging);
      await change(client(db, { writes: 3 })).catch(() => {});
      await assert.rejects(change(client(db), CHANGE, { loadAgingCfgFn: async () => { throw new Error("read failed"); } }), /read failed/);
      await release(db);
      await change(client(db)); // the rest retire now
      assert.deepEqual((await outcome(db)).notices, expected.notices);
      assert.deepEqual((await outcome(db)).history, expected.history);
    });

    await t.test("one step failing does not stop the other", async (t) => {
      const db = await world(t, aging);
      const supabase = client(db);
      await change({ ...supabase, from: (table) => { if (table === "rider_derived_ability_history") throw new Error("history down"); return supabase.from(table); } });
      assert.deepEqual((await outcome(db)).notices, expected.notices);
      await change(supabase);
      assert.deepEqual(await outcome(db), expected);
    });

    await t.test("stopped after the retired riders have left their teams", async () => {
      await release(whole);
      await change(client(whole), new Date("2026-12-26T23:10:00Z"));
      assert.deepEqual(await outcome(whole), expected);
    });
  });
}
