// #9302: et sæsonskifte, der dræbes før, midt i eller efter aldringen og genoptages, skal ende som et helt skift:
// ét punkt i historikken pr. rytter og én pensionsbesked pr. rytter, der stopper. Den ægte databasekæde i PGlite.
import test from "node:test";
import assert from "node:assert/strict";
import { developRidersForSeason } from "./riderProgressionEngine.js";
import { notifyTeamOwner } from "./notificationService.js";
import { findFailedCutoverPhase } from "./seasonTransition.js";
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
    CREATE TABLE test_clock AS SELECT '${CHANGE.toISOString()}'::timestamptz AS at;
    CREATE OR REPLACE FUNCTION public.log_clock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN SELECT at INTO NEW.created_at FROM test_clock; RETURN NEW; END $$;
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

const AFTER_MIDNIGHT = new Date("2026-12-26T23:10:00Z");
const midnightPasses = (db) => db.query("UPDATE test_clock SET at=$1", [AFTER_MIDNIGHT.toISOString()]);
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
      await midnightPasses(db);
      await change(client(db), AFTER_MIDNIGHT);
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

    await t.test("not stopped, but midnight passes during the aging: still one and the same date", async (t) => {
      const db = await world(t, aging);
      const supabase = client(db);
      let saved = 0;
      let line = Promise.resolve(); // one rider at a time, so midnight falls between the fourth and the fifth
      const rpc = (...args) => {
        const mine = line.then(async () => { if ((saved += 1) === 5) await midnightPasses(db); return supabase.rpc(...args); });
        line = mine;
        return mine;
      };
      await change({ ...supabase, rpc });
      assert.equal((await db.query("SELECT count(DISTINCT created_at)::int AS n FROM rider_development_log")).rows[0].n, 2);
      assert.deepEqual(await outcome(db), expected);
    });

    for (const table of ["rider_development_log", "riders"]) {
      await t.test(`${table} cannot be read afterwards: the change stops before the release, and the next run tells everyone once`, async (t) => {
        const db = await world(t, aging);
        const supabase = client(db);
        let aged = false;
        const summary = await change({
          rpc: (...args) => { aged = true; return supabase.rpc(...args); },
          from: (name) => { if (aged && name === table) throw new Error("read failed"); return supabase.from(name); },
        });
        assert.match(summary.error, /read failed/);
        assert.equal(findFailedCutoverPhase([{ phase: "rider_progression", ...summary }])?.phase, "rider_progression");
        assert.deepEqual((await outcome(db)).notices, []);
        assert.equal((await change(supabase)).error, undefined);
        assert.deepEqual(await outcome(db), expected);
      });
    }

    await t.test("one notice fails: the others are sent, it is reported, and the next run sends it", async (t) => {
      const db = await world(t, aging);
      const reported = t.mock.method(console, "error", () => {});
      const notifyTeamOwnerFn = async (args) => { if (args.relatedId === TOLD[1]) throw new Error("inbox down"); return notifyTeamOwner(args); };
      await change(client(db), CHANGE, { notifyTeamOwnerFn });
      assert.deepEqual((await outcome(db)).notices.map((row) => row.related_id), [TOLD[0], TOLD[2]]);
      assert.match(reported.mock.calls.flatMap((call) => call.arguments).join(" "), /inbox down/);
      await change(client(db));
      assert.deepEqual(await outcome(db), expected);
    });

    await t.test("the history fails: the notices are sent, and the next run writes it", async (t) => {
      const db = await world(t, aging);
      const supabase = client(db);
      await change({ ...supabase, from: (table) => { if (table === "rider_derived_ability_history") throw new Error("history down"); return supabase.from(table); } });
      assert.deepEqual((await outcome(db)).notices, expected.notices);
      await change(supabase);
      assert.deepEqual(await outcome(db), expected);
    });

    await t.test("stopped after the retired riders have left their teams", async () => {
      await release(whole);
      await change(client(whole), AFTER_MIDNIGHT);
      assert.deepEqual(await outcome(whole), expected);
    });
  });
}

test("#9302 a log of more than one page: everyone gets the point and the notice", async (t) => {
  const db = await world(t, "off");
  await change(client(db));
  await db.exec(`CREATE TEMP TABLE many AS SELECT gen_random_uuid() AS id FROM generate_series(1,2300);
    INSERT INTO riders(id,team_id,firstname,lastname,birthdate,primary_type,potentiale,is_retired) SELECT id,'${TEAM}','Test','Many','1985-05-05','climber',4,true FROM many;
    INSERT INTO rider_development_log(rider_id,season_id,season_number,age,abilities,retired_this_season) SELECT id,'${S7.id}',7,41,'{"climbing":50}',true FROM many;`);
  for (const _ of ["first", "again"]) {
    await change(client(db));
    const { rows: [n] } = await db.query("SELECT (SELECT count(*)::int FROM rider_derived_ability_history) AS history, (SELECT count(*)::int FROM notifications) AS notices");
    assert.deepEqual(n, { history: RIDERS.length + 2300, notices: TOLD.length + 2300 });
  }
});
