// #8531 paa en rigtig PostgreSQL 17-server: to forbindelser, der vil det samme paa samme tid. PGlite har
// kun én forbindelse og kan ikke vise det. Koeres i CI (ci.yml) paa en tom engangsserver. Uden
// GRADUAL_AGING_PG_PORT springes proeverne over.
import test from "node:test";
import assert from "node:assert/strict";
import { runGradualAgingTick } from "./gradualAging8531.ts";
import {
  abilitiesOf, addAgingRider, agingTransport, changeSeason, openAgingServer, setAging, trainDay,
} from "./__fixtures__/gradualAging8531World.js";
import { RACER, S6, S7, TEAM, createWorld, dateOf, id } from "./__fixtures__/trainingRaceSlot9248World.js";

const port = process.env.GRADUAL_AGING_PG_PORT;
const options = { skip: port ? false : "GRADUAL_AGING_PG_PORT is not set", timeout: 60_000 };
test("CI runs these tests", { skip: !process.env.GRADUAL_AGING_REQUIRE_NATIVE }, () => assert.ok(port));

const DAY = dateOf("2026-12-28", S7, 1);
const NIGHT = new Date("2026-12-29T05:05:00Z"); // 06:05 in Copenhagen: training no longer holds the decline back
const FALL = "SELECT apply_due_rider_aging('2026-12-28',$1) AS result";

async function world(t) {
  const db = await openAgingServer(t, port, { now: "2026-12-28T18:00:00Z" });
  const w = await createWorld(db, { riders: [RACER] });
  await db.query("UPDATE seasons SET status='active' WHERE id=$1", [S7.id]);
  await setAging(db, "on");
  await db.query("INSERT INTO rider_aging_plan(rider_id,season_id,season_number,ability,point_no,due_date,adds_wear) VALUES ($1,$2,7,'climbing',1,'2026-12-28',true)", [RACER, S7.id]);
  await db.query(`UPDATE rider_derived_abilities SET ability_progress='{"climbing":0.9999}', ability_caps='{"climbing":99}' WHERE rider_id=$1`, [RACER]);
  await w.open(DAY);
  return { db, w };
}
/** Venter, til en anden forbindelse staar i koe paa en laas. */
async function untilBlocked(db) {
  for (let i = 0; i < 400; i += 1) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
    if (rows[0].n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail("no connection ever waited for a lock");
}
const field = (db, gameDay, beforeSave) => trainDay({ db, date: DAY, gameDay, now: NIGHT, teamId: TEAM, riders: [RACER], beforeSave });

test("#8531 the decline is under way when training saves: the save waits, is refused and computed again", options, async (t) => {
  const { db, w } = await world(t);
  const other = await db.connect();
  try {
    let started = false;
    await field(db, 1, async () => {
      if (started) return;
      started = true;
      await other.query("BEGIN");
      await other.query(FALL, [NIGHT.toISOString()]);
      // Commit only once the training really waits behind the decline.
      untilBlocked(db).then(() => other.query("COMMIT"));
    });
    const row = await abilitiesOf(db, RACER);
    assert.equal(row.climbing, 50, "one lost and one gained");
    assert.deepEqual(Object.keys(await w.ticks(RACER, S7)), ["1"]);
  } finally { other.release(true); }
});

test("#8531 training is under way when the decline comes: the decline waits and takes its point afterwards", options, async (t) => {
  const { db } = await world(t);
  const trainer = await db.connect();
  const decline = await db.connect();
  try {
    await decline.query("BEGIN");
    await decline.query("SELECT now()");
    await trainer.query("BEGIN");
    await field(trainer, 1);
    const fall = decline.query(FALL, [NIGHT.toISOString()]);
    await untilBlocked(db);
    await trainer.query("COMMIT");
    assert.deepEqual((await fall).rows[0].result, { riders: 1, points: 1 });
    await decline.query("COMMIT");
    const row = await abilitiesOf(db, RACER);
    assert.equal(row.climbing, 50, "one gained and one lost");
    const [receipt] = (await db.query("SELECT changes FROM rider_aging_falls")).rows;
    // The decline started first but got its point last; the rider page must see it as the latest.
    const [order] = (await db.query("SELECT (SELECT created_at FROM rider_aging_falls) > (SELECT max(created_at) FROM rider_ability_race_day_history) AS fall_is_latest")).rows;
    assert.equal(order.fall_is_latest, true);
    assert.deepEqual(receipt.changes, [{ ability: "climbing", from: 51, to: 50 }]);
  } finally { trainer.release(true); decline.release(true); }
});

test("#8531 two runs of the same night: every point falls once, with one receipt", options, async (t) => {
  const { db } = await world(t);
  for (let n = 0; n < 250; n += 1) {
    await addAgingRider(db, { id: id(2000 + n), teamId: n % 2 ? TEAM : null, age: 33, season: 7 });
    await db.query("INSERT INTO rider_aging_plan(rider_id,season_id,season_number,ability,point_no,due_date,adds_wear) SELECT $1,$2,7,a,1,'2026-12-28',true FROM unnest(ARRAY['climbing','flat']) a", [id(2000 + n), S7.id]);
  }
  const runs = await Promise.all(Array.from({ length: 4 }, () => runGradualAgingTick({ supabase: agingTransport(db), now: NIGHT })));
  assert.equal(runs.reduce((sum, run) => sum + run.points, 0), 501);
  const { rows: [sum] } = await db.query(`SELECT count(*)::int AS riders,min(climbing) AS low,max(climbing) AS high,min(flat) AS flat_low,max(flat) AS flat_high
    FROM rider_derived_abilities WHERE rider_id<>$1`, [RACER]);
  assert.deepEqual(sum, { riders: 250, low: 59, high: 59, flat_low: 59, flat_high: 59 });
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rider_aging_falls")).rows[0].n, 251);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rider_wear WHERE wear->>'climbing'='1'")).rows[0].n, 251);
});

test("#8531 a run that dies halfway leaves nothing, and the next one finishes the job", options, async (t) => {
  const { db } = await world(t);
  const dying = await db.connect();
  await dying.query("BEGIN");
  await dying.query(FALL, [NIGHT.toISOString()]);
  dying.release(true); // the connection is lost before COMMIT
  for (let i = 0; i < 100 && (await db.query("SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid=l.relation WHERE c.relname='rider_aging_plan' AND l.pid<>pg_backend_pid()")).rows.length; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal((await abilitiesOf(db, RACER)).climbing, 50);
  assert.equal((await runGradualAgingTick({ supabase: agingTransport(db), now: NIGHT })).points, 1);
  assert.equal((await abilitiesOf(db, RACER)).climbing, 49);
});

// #9704: Saturday's training may be saved before or after the season change. Both must give the same rider.
test("#8531 the season change and Saturday's training: same points in both orders and at the same time", options, async (t) => {
  const SATURDAY = dateOf("2026-12-26", S6, 41);
  const CHANGE = new Date("2026-12-26T16:00:00Z");
  const results = {};
  // The rider is 30 in season 6 and 31 in season 7: he still gains on Saturday and declines from the change.
  for (const order of ["training first", "change first", "change during the save"]) {
    const db = await openAgingServer(t, port, { now: CHANGE.toISOString() });
    const w = await createWorld(db, { riders: [RACER] });
    await setAging(db, "on");
    await db.query(`UPDATE rider_derived_abilities SET ability_progress='{"climbing":0.9999}', ability_caps='{"climbing":99}' WHERE rider_id=$1`, [RACER]);
    await w.open(SATURDAY);
    const change = () => changeSeason(agingTransport(db), S7, { now: CHANGE });
    if (order === "change first") await change();
    let changed = false;
    await trainDay({ db, date: SATURDAY, gameDay: 41, now: CHANGE, teamId: TEAM, riders: [RACER],
      beforeSave: async () => { if (order === "change during the save" && !changed) { changed = true; await change(); } } });
    if (order === "training first") await change();
    const plan = (await db.query("SELECT ability,count(*)::int AS points FROM rider_aging_plan GROUP BY 1 ORDER BY 1")).rows;
    results[order] = { climbing: (await abilitiesOf(db, RACER)).climbing, planned: plan.reduce((sum, row) => sum + row.points, 0) };
  }
  assert.equal(results["training first"].climbing, 51, "Saturday's gain is there");
  assert.ok(results["training first"].planned > 0);
  assert.deepEqual(results["change first"], results["training first"]);
  assert.deepEqual(results["change during the save"], results["training first"]);
});
