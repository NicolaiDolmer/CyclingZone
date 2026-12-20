// #9248 M1 paa en rigtig PostgreSQL 17-server: samtidighed i begge retninger og vejen tilbage under last.
// PGlite har kun én forbindelse og kan ikke vise det. Koeres i CI (ci.yml), hvor serveren er en tom
// engangsserver. Uden RACE_SLOT_PG_PORT springes proeverne over.
import test from "node:test";
import assert from "node:assert/strict";
import { isTrainingReservationHeldError } from "./dailyTrainingEngine.js";
import { openServer, source } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { FREE, RACER, S6, TEAM, createWorld, dateOf, id } from "./__fixtures__/trainingRaceSlot9248World.js";

const port = process.env.RACE_SLOT_PG_PORT;
const skip = port ? false : "RACE_SLOT_PG_PORT is not set";
test("CI runs these tests", { skip: !process.env.RACE_SLOT_REQUIRE_NATIVE }, () => assert.ok(port));

const NOW = "2026-12-05T18:00:00Z";
const DAY = dateOf("2026-12-05");
const ENTRY = "INSERT INTO race_entries(race_id,rider_id,team_id) VALUES ($1,$2,$3)";
const RECEIPT = "INSERT INTO training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) VALUES ($1,$2,$3,$4,$5,'{\"intensity\":\"normal\"}')";
const busy = (error) => error.code === "55P03" && /selection_save_busy/.test(error.message);

async function withClients(db, count, run) {
  const clients = [];
  try {
    for (let i = 0; i < count; i += 1) {
      clients.push(await db.connect());
      await clients[i].query("SET lock_timeout='3s'");
    }
    await run(...clients);
  } finally { for (const client of clients) client.release(true); }
}

test("two connections: whoever comes second is told to try again, and never waits or wins", { skip }, async (t) => {
  const db = await openServer(t, port, { now: NOW });
  const w = await createWorld(db);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  const receipt = [RACER, S6.id, 43, DAY.tickDate, TEAM];
  await withClients(db, 2, async (a, b) => {
    // Training first.
    await a.query("BEGIN");
    await a.query(RECEIPT, receipt);
    await assert.rejects(b.query(ENTRY, [race, RACER, TEAM]), busy);
    await b.query(ENTRY, [race, FREE, TEAM]); // another rider is not held up
    await a.query("COMMIT");
    // #9231's date guard fires first on the same date (trigger order); either refusal names the rider.
    await assert.rejects(b.query(ENTRY, [race, RACER, TEAM]), new RegExp(`selection_rider_date_settled: rider ${RACER} already trained on (race day 43|a stage date)`));
    await w.one("DELETE FROM training_rider_ticks");

    // Start list first.
    await a.query("BEGIN");
    await a.query(ENTRY, [race, RACER, TEAM]);
    await assert.rejects(b.query(RECEIPT, receipt), busy);
    await b.query(RECEIPT, [RACER, S6.id, 42, DAY.tickDate, TEAM]); // another slot is not held up
    await a.query("COMMIT");
    await assert.rejects(b.query(RECEIPT, receipt), /training_race_slot_reserved/);

    // The plan of the race cannot move under an ongoing selection, and two selections do not collide.
    await w.one("DELETE FROM race_entries");
    await a.query("BEGIN");
    await a.query(ENTRY, [race, RACER, TEAM]);
    await assert.rejects(b.query("UPDATE race_stage_schedule SET game_day=44 WHERE race_id=$1", [race]), busy);
    await b.query(ENTRY, [race, FREE, TEAM]);
    await a.query("ROLLBACK");
    await b.query("UPDATE race_stage_schedule SET game_day=44 WHERE race_id=$1", [race]);
  });
});

test("the engine meets a start list being written: try again, and nothing is saved", { skip }, async (t) => {
  const db = await openServer(t, port, { now: NOW });
  const w = await createWorld(db);
  const race = await w.addRace(21, DAY, [{ day: 41, at: "18:30" }]);
  await w.open(DAY);
  // The save holds the rider's date lock (#9231, try-lock) while it writes. The engine's commit takes
  // the same key blocking (#5928/#7982, unchanged on main), so it waits for the save to end; a real
  // save is one short RPC. Once the entry is committed, the slot guard refuses the training as a whole:
  // the manager's press is told to try again, the evening run gets the named refusal.
  const expected = { manager: isTrainingReservationHeldError, assistant: /training_race_slot_reserved/ };
  await withClients(db, 2, async (a, watch) => {
    for (const executedBy of ["manager", "assistant"]) {
      await a.query("BEGIN");
      await a.query(ENTRY, [race, RACER, TEAM]);
      const run = w.runDay(DAY, 41, DAY.at("17:00"), { executedBy });
      const outcome = run.then(() => "saved", (error) => error);
      let waiting = 0;
      for (let i = 0; i < 100 && !waiting; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        ({ rows: [{ n: waiting }] } = await watch.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%commit_training_date_tick%'"));
      }
      assert.equal(waiting, 1, `${executedBy}: the engine waits for the save, it does not pass it`);
      await a.query("COMMIT");
      const result = await outcome;
      assert.notEqual(result, "saved", `${executedBy}: training on the entered slot was saved`);
      await assert.rejects(Promise.reject(result), expected[executedBy]);
      await w.one("DELETE FROM race_entries");
    }
  });
  assert.deepEqual(await w.ticks(FREE), {});
  await w.evening(DAY, DAY.at("18:00"));
  assert.equal(await w.status(DAY), "complete");
});

test("many writers at once: no deadlock, and never both a stage and training on one slot", { skip }, async (t) => {
  const db = await openServer(t, port, { now: NOW });
  const riders = Array.from({ length: 24 }, (_, i) => id(100 + i));
  const w = await createWorld(db, { riders });
  const races = [];
  for (const [i, day] of DAY.gameDays.entries()) races.push(await w.addRace(21 + i, DAY, [{ day, at: "18:30" }]));
  const errors = [];
  const attempt = async (text, values) => {
    try { await db.query(text, values); } catch (error) { errors.push(error); }
  };
  // Every rider is entered in and trained on every slot at the same time, in opposite orders.
  const enterAll = async () => { for (const rider of riders) for (const race of races) await attempt(ENTRY + " ON CONFLICT DO NOTHING", [race, rider, TEAM]); };
  const trainAll = async () => { for (const rider of [...riders].reverse()) for (const day of [...DAY.gameDays].reverse()) await attempt(RECEIPT + " ON CONFLICT DO NOTHING", [rider, S6.id, day, DAY.tickDate, TEAM]); };
  await Promise.all([enterAll(), trainAll(), enterAll(), trainAll(), enterAll(), trainAll()]);
  assert.deepEqual(errors.filter((error) => error.code === "40P01").map((error) => error.message), [], "no deadlock");
  assert.deepEqual(await w.one(`SELECT count(*)::int AS n FROM training_rider_ticks t JOIN race_entries e ON e.rider_id=t.rider_id
    JOIN race_stage_schedule s ON s.race_id=e.race_id AND s.game_day=t.game_day`), [{ n: 0 }]);
  for (const table of ["training_rider_ticks", "race_entries"]) {
    assert.ok((await w.one(`SELECT count(*)::int n FROM ${table}`))[0].n > 0, `${table} won some slots`);
  }
});

test("the way back under load: down script and migration run while a start list is written", { skip }, async (t) => {
  const db = await openServer(t, port, { now: NOW });
  const riders = Array.from({ length: 12 }, (_, i) => id(100 + i));
  const w = await createWorld(db, { riders });
  const race = await w.addRace(21, DAY, [{ day: 43, at: "18:30" }]);
  let running = true;
  const failures = [];
  const writer = (async () => {
    while (running) for (const rider of riders) {
      try {
        await db.query(ENTRY + " ON CONFLICT DO NOTHING", [race, rider, TEAM]);
        await db.query("DELETE FROM race_entries WHERE race_id=$1 AND rider_id=$2", [race, rider]);
      } catch (error) { failures.push(`${error.code} ${error.message}`); }
    }
  })();
  try {
    await withClients(db, 1, async (client) => {
      for (const file of ["rollback/9248-race-slot-guard.down.sql", "2026-12-17-9248-race-slot-guard.sql", "rollback/9248-race-slot-guard.down.sql"]) {
        await client.query(await source(file));
      }
    });
  } finally { running = false; await writer; }
  assert.deepEqual([...new Set(failures)], []);
  assert.deepEqual(await w.one("SELECT count(*)::int n FROM pg_trigger WHERE tgname LIKE '%9248'"), [{ n: 0 }]);
});
