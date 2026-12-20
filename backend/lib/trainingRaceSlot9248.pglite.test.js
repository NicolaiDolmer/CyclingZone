// #9248 M1: én loebsdag, én brug, i raekkefoelge. Motor, RPC'er og triggere sammen paa den aegte
// databasekaede (PGlite = PostgreSQL 17). Samtidighed og laase: trainingRaceSlot9248.pg17.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { loadInstantConditions } from "./trainNowInstantCondition7737.js";
import { applyStageStartFatigue } from "./riderFatigueNow.js";
import { isTrainingReservationHeldError } from "./dailyTrainingEngine.js";
import { startListRejectedRiderId } from "./raceEntryAutoFillSource.js";
import { assessFinalTrainingDateSettlement } from "./seasonTransitionReadiness.js";
import { GUARD_FLAG, GUARD_MIGRATION, frozen, openPglite, source } from "./__fixtures__/trainingRaceSlot9248Schema.js";
import { BUYER, FREE, RACER, S6, S7, TEAM, createWorld, dateOf, id } from "./__fixtures__/trainingRaceSlot9248World.js";

const NOW = "2026-12-27T22:00:00Z"; // triggernes "i dag" er frosset til efter alle proevens datoer
const DAY = dateOf("2026-12-05");
const NORMAL = { 41: "normal", 42: "normal", 43: "normal", 44: "normal", 45: "normal" };
const raced = (...days) => ({ ...NORMAL, ...Object.fromEntries(days.map((day) => [day, "race"])) });
const only = (full, ...days) => Object.fromEntries(days.map((day) => [day, full[day]]));
const world = async (t, options) => createWorld(await openPglite(t, { now: NOW }), options);
const reserved = /training_race_slot_reserved/;
const settled = /selection_rider_date_settled: rider [0-9a-f-]{36} already trained/;

// ── Hele dagen gennem motoren ────────────────────────────────────────────────

test("the press trains the slots before the stage, the evening the rest; same result as no press", async (t) => {
  const run = async (press) => {
    const w = await world(t);
    const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
    await w.enter(race);
    assert.equal((await w.open(DAY)).chronological_slots_9248, true);
    if (press) {
      const result = await w.press(DAY, DAY.at("09:00"));
      assert.equal(result.status, 200);
      assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41, 42), "only the slots before the stage");
      assert.deepEqual(await w.ticks(FREE), NORMAL, "a rider without a race trains his whole date");
    }
    await w.recover(DAY, race, 1, DAY.at("13:00"));
    await w.runStage(race, 1, [RACER]);
    await w.session(DAY, 43, [RACER], DAY.at("13:05"));
    assert.deepEqual(await w.ticks(RACER), press ? only(raced(43), 41, 42, 43) : {}, "the session never jumps over an earlier slot");
    await w.evening(DAY, DAY.at("19:00"));
    assert.deepEqual(await w.ticks(RACER), raced(43));
    assert.equal(await w.status(DAY), "complete");
    const outcome = await w.outcome();
    await w.evening(DAY, DAY.at("19:05"));
    assert.deepEqual(await w.outcome(), outcome, "a second sweep changes nothing");
    return outcome;
  };
  assert.deepEqual(await run(true), await run(false));
});

test("the stage starts with the training done before it, and the press shows it at once", async (t) => {
  const w = await world(t, { fatigue: 30 });
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  const shown = await w.condition(RACER);
  assert.notEqual(shown.fatigue, 30, "the press counts the two sessions");
  const instant = await loadInstantConditions({ supabase: w.supabase, riderIds: [RACER], tickDate: DAY.tickDate });
  assert.equal(instant.incompleteRiderIds.size, 0, "the slots after the stage wait; the day is not interrupted");
  assert.equal(instant.get(RACER).fatigue, shown.fatigue);
  const entrants = [{ rider_id: RACER, form: 50, fatigue: 30 }];
  await applyStageStartFatigue({ supabase: w.supabase, raceId: race, stageNumber: 1, entrants });
  assert.equal(entrants[0].fatigue, shown.fatigue, "the race reads the same number");
});

test("an interrupted press resumes before the stage, and only up to it", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  const interrupt = new Error("connection lost");
  const timing = { note() {}, step(name, fn) { if (name === "run_day_2") throw interrupt; return fn(); } };
  await assert.rejects(w.press(DAY, DAY.at("09:00"), { timing }), interrupt);
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41));
  await w.recover(DAY, race, 1, DAY.at("13:00"));
  await w.recover(DAY, race, 1, DAY.at("13:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41, 42));
  await w.runStage(race, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(43));
  assert.deepEqual(await w.ticks(FREE), NORMAL);
  assert.equal(await w.status(DAY), "complete");
});

test("two stages on one date: the slot between them trains after the first and before the second", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 42, at: "10:00" }, { day: 44, at: "15:00" }], { type: "stage_race" });
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("08:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41));
  await w.recover(DAY, race, 1, DAY.at("10:00"));
  await w.runStage(race, 1, [RACER], { status: "active" });
  await w.session(DAY, 42, [RACER], DAY.at("10:05"));
  assert.deepEqual(await w.ticks(RACER), only(raced(42), 41, 42));
  await w.recover(DAY, race, 2, DAY.at("15:00"));
  assert.deepEqual(await w.ticks(RACER), only(raced(42), 41, 42, 43));
  const before = await loadInstantConditions({ supabase: w.supabase, riderIds: [RACER], tickDate: DAY.tickDate, beforeGameDay: 44 });
  assert.equal(before.incompleteRiderIds.size, 0);
  await w.runStage(race, 2, [RACER]);
  await w.session(DAY, 44, [RACER], DAY.at("15:05"));
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(42, 44));
  assert.equal(await w.status(DAY), "complete");
});

test("two stages, the first one's own receipt is late: the slot between still trains before the second", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 42, at: "10:00" }, { day: 44, at: "15:00" }], { type: "stage_race" });
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("08:00"));
  await w.runStage(race, 1, [RACER], { status: "active" });
  await w.recover(DAY, race, 2, DAY.at("15:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41, 43), "the ridden slot is left to the date's close");
  await w.runStage(race, 2, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(42, 44));
  assert.equal(await w.status(DAY), "complete");
});

test("first stage on the date's first slot: the press still stamps him, the slots between train before the second (Codex P1)", async (t) => {
  const w = await world(t);
  const first = await w.addRace(21, DAY, [{ day: 41, at: "10:00" }]);
  const second = await w.addRace(22, DAY, [{ day: 44, at: "15:00" }]);
  await w.enter(first);
  await w.enter(second);
  await w.open(DAY);
  await w.press(DAY, DAY.at("08:00"));
  assert.deepEqual(await w.ticks(RACER), {}, "nothing is free before his first stage");
  await w.recover(DAY, first, 1, DAY.at("10:00"));
  await w.runStage(first, 1, [RACER]);
  await w.recover(DAY, second, 1, DAY.at("15:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 42, 43), "the slots between his stages train before the second");
  await w.runStage(second, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(41, 44));
  assert.equal(await w.status(DAY), "complete");
});

test("the first race is cancelled after the press: its slot and the one after train before the second (Codex P2)", async (t) => {
  const w = await world(t);
  const first = await w.addRace(21, DAY, [{ day: 42, at: "10:00" }]);
  const second = await w.addRace(22, DAY, [{ day: 44, at: "15:00" }]);
  await w.enter(first);
  await w.enter(second);
  await w.open(DAY);
  await w.press(DAY, DAY.at("08:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41));
  await w.one("UPDATE races SET cancelled_at=$2,cancel_reason='no_field',status='completed' WHERE id=$1", [first, DAY.at("09:00").toISOString()]);
  await w.recover(DAY, second, 1, DAY.at("15:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41, 42, 43));
  await w.runStage(second, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(44));
  assert.equal(await w.status(DAY), "complete");
});

test("the first stage is delayed past the second: the slot between them waits for it", async (t) => {
  const w = await world(t);
  const first = await w.addRace(21, DAY, [{ day: 42, at: "10:00" }]);
  const second = await w.addRace(22, DAY, [{ day: 44, at: "15:00" }]);
  await w.enter(first);
  await w.enter(second);
  await w.open(DAY);
  await w.press(DAY, DAY.at("08:00"));
  await w.recover(DAY, second, 1, DAY.at("15:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41));
  await w.runStage(second, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41), "his whole date waits for the delayed stage");
  await w.runStage(first, 1, [RACER]);
  await w.evening(DAY, DAY.at("20:00"));
  assert.deepEqual(await w.ticks(RACER), raced(42, 44));
  assert.equal(await w.status(DAY), "complete");
});

test("a youth stage on the date's first slot: nothing trains before it, and the rider still has a number", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 41, at: "10:00" }]);
  await w.enter(race);
  await w.open(DAY);
  const result = await w.press(DAY, DAY.at("08:00"));
  // Codex P1: the press stamps him even though he has no free slot yet (as the bonus press always did).
  assert.deepEqual(result.body.instantRiderIds, [RACER]);
  assert.deepEqual(await w.ticks(RACER), {});
  assert.deepEqual(await w.one("SELECT (instant_at IS NOT NULL) AS stamped FROM training_train_now_locks WHERE rider_id=$1", [RACER]), [{ stamped: true }]);
  const instant = await loadInstantConditions({ supabase: w.supabase, riderIds: [RACER], tickDate: DAY.tickDate });
  assert.equal(instant.get(RACER).fatigue, 20);
  assert.equal(instant.incompleteRiderIds.size, 0);
  await w.recover(DAY, race, 1, DAY.at("10:00"));
  await w.runStage(race, 1, [RACER]);
  await w.session(DAY, 41, [RACER], DAY.at("10:05"));
  assert.deepEqual(await w.ticks(RACER), { 41: "race" });
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(41));
  assert.equal(await w.status(DAY), "complete");
});

test("a delayed stage: the evening waits for him, and the pass after the stage closes the date", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), only(NORMAL, 41, 42));
  assert.equal(await w.status(DAY), "partial");
  await w.recover(DAY, race, 1, DAY.at("20:30"));
  await w.runStage(race, 1, [RACER]);
  await w.evening(DAY, DAY.at("20:35"));
  assert.deepEqual(await w.ticks(RACER), raced(43));
  assert.equal(await w.status(DAY), "complete");
});

test("a stage that never ran by the deadline: the slot is unknown, never training, and the date closes", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  await w.evening(DAY, new Date("2026-12-06T02:30:00Z"));
  assert.deepEqual(await w.ticks(RACER), { ...NORMAL, 43: "unknown_pending" });
  assert.equal(await w.status(DAY), "needs_reconciliation");
});

test("a rider sold during the date: the date finishes in order and his stage slot never trains", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  await w.one("UPDATE riders SET team_id=$2 WHERE id=$1", [RACER, BUYER]);
  await w.recover(DAY, race, 1, DAY.at("13:00"));
  await w.runStage(race, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(43));
  assert.equal(await w.status(DAY), "complete");
});

test("entered but did not start: after the stage his slot is a training slot", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.enter(race, FREE);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  await w.runStage(race, 1, [FREE]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), NORMAL);
  assert.deepEqual(await w.ticks(FREE), raced(43));
  assert.equal(await w.status(DAY), "complete");
});

test("an injury on the stage: his later slots are rest, the stage slot stays a race", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  await w.runStage(race, 1, [RACER]);
  // The two rows a race writes for a crash (raceRunner.js).
  await w.one("INSERT INTO race_incidents(race_id,stage_number,rider_id,kind,outcome,time_loss_seconds,injury_days) VALUES ($1,1,$2,'crash','time_loss',30,1)", [race, RACER]);
  await w.one("UPDATE rider_condition SET injured_until=$1,injury_cause='race_crash',injury_end_game_day=45,injury_season_id=$2,injury_race_days_left=2,updated_at=$4 WHERE rider_id=$3", [DAY.tickDate, S6.id, RACER, DAY.at("13:05").toISOString()]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), { 41: "normal", 42: "normal", 43: "race", 44: "rest", 45: "rest" });
  assert.equal(await w.status(DAY), "complete");
});

test("a rider ill before the date: rest on every slot", async (t) => {
  const w = await world(t);
  await w.one("UPDATE rider_condition SET injured_until='2026-12-10',injury_cause='illness',injury_end_game_day=60,injury_season_id=$1,injury_race_days_left=9 WHERE rider_id=$2", [S6.id, RACER]);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  assert.deepEqual(await w.ticks(RACER), { 41: "rest", 42: "rest", 43: "rest", 44: "rest", 45: "rest" });
  assert.equal(await w.status(DAY), "complete");
});

test("season change: the last date of S6 and the first of S7 use the same slot numbers without touching each other", async (t) => {
  const w = await world(t);
  const last = dateOf("2026-12-26", S6, 1), first = dateOf("2026-12-27", S7, 1);
  const raceS6 = await w.addRace(21, last, [{ day: 3, at: "14:00" }]);
  const raceS7 = await w.addRace(22, first, [{ day: 1, at: "10:00" }]);
  await w.enter(raceS6);
  await w.open(last);
  await w.press(last, last.at("09:00"));
  await w.recover(last, raceS6, 1, last.at("14:00"));
  await w.runStage(raceS6, 1, [RACER]);
  // The season cannot end while slots after the last stage still wait, and can as soon as the evening has run.
  const gate = () => assessFinalTrainingDateSettlement({ supabase: w.supabase, season: S6, now: last.at("19:05") });
  assert.equal((await gate()).blocked, true);
  await w.evening(last, last.at("19:00"));
  assert.equal((await gate()).blocked, false, JSON.stringify(await gate()));
  assert.deepEqual(await w.ticks(RACER, S6), { 1: "normal", 2: "normal", 3: "race", 4: "normal", 5: "normal" });
  assert.equal(await w.status(last), "complete");
  // Trained on slot 1 in S6, and still free to start on slot 1 in S7.
  await w.enter(raceS7);
  await w.one("UPDATE seasons SET status='completed' WHERE number=6");
  await w.one("UPDATE seasons SET status='active' WHERE number=7");
  assert.equal((await w.open(first)).chronological_slots_9248, true);
  await w.press(first, first.at("08:00"));
  assert.deepEqual(await w.ticks(RACER, S7), {}, "his S6 receipts mean nothing in S7");
  await w.runStage(raceS7, 1, [RACER]);
  await w.session(first, 1, [RACER], first.at("10:05"));
  await w.evening(first, first.at("19:00"));
  assert.equal((await w.ticks(RACER, S7))[1], "race");
  assert.deepEqual(Object.keys(await w.ticks(RACER, S7)), ["1", "2", "3", "4", "5"]);
  assert.ok(!Object.entries(await w.ticks(RACER, S7)).slice(1).some(([, intensity]) => ["race", "unknown_pending"].includes(intensity)));
  assert.equal(await w.status(first), "complete");
});

// ── Kontakten ────────────────────────────────────────────────────────────────

const fullDay = async (w) => {
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  const afterPress = { ticks: await w.ticks(RACER), condition: await w.condition(RACER) };
  await w.recover(DAY, race, 1, DAY.at("13:00"));
  await w.runStage(race, 1, [RACER]);
  await w.session(DAY, 43, [RACER], DAY.at("13:05"));
  await w.evening(DAY, DAY.at("19:00"));
  return { afterPress, outcome: await w.outcome(), status: await w.status(DAY) };
};

test("switched off: the same writes as a database that never got the migration", async (t) => {
  const expected = await fullDay(await createWorld(await openPglite(t, { now: NOW, guard: false })));
  assert.deepEqual(expected.afterPress.ticks, only(NORMAL, 41, 42, 44, 45), "today's rule: every free slot at the press");
  assert.equal(expected.status, "complete");
  for (const guard of ["off", "beta", true, "ON"]) assert.deepEqual(await fullDay(await world(t, { guard })), expected, String(guard));
});

test("a date without a race is the same on and off", async (t) => {
  const run = async (guard) => {
    const w = await world(t, { guard });
    await w.open(DAY);
    await w.press(DAY, DAY.at("09:00"));
    return w.outcome();
  };
  assert.deepEqual(await run("on"), await run("off"));
});

test("flipping the switch mid-date: the date ends in the order it began", async (t) => {
  for (const [from, to, expected] of [["on", "off", [41, 42]], ["off", "on", [41, 42, 44, 45]]]) {
    const w = await world(t, { guard: from });
    const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
    await w.enter(race);
    await w.open(DAY);
    await w.setGuard(to);
    await w.press(DAY, DAY.at("09:00"));
    assert.deepEqual(await w.ticks(RACER), only(NORMAL, ...expected), `${from} to ${to}`);
    await w.recover(DAY, race, 1, DAY.at("13:00"));
    await w.runStage(race, 1, [RACER]);
    await w.session(DAY, 43, [RACER], DAY.at("13:05"));
    await w.evening(DAY, DAY.at("19:00"));
    assert.deepEqual(await w.ticks(RACER), raced(43));
    assert.equal(await w.status(DAY), "complete");
  }
});

test("the way back: the down script mid-date removes the guard, moves no data, and the date still closes", async (t) => {
  const db = await openPglite(t, { now: NOW });
  const w = await createWorld(db);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.enter(race);
  await w.open(DAY);
  await w.press(DAY, DAY.at("09:00"));
  const before = await w.outcome();
  const down = await source("rollback/9248-race-slot-guard.down.sql");
  await db.exec(down);
  await db.exec(down);
  assert.deepEqual(await w.outcome(), before, "no receipt, ability or condition moves");
  const left = await w.one("SELECT (SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE '%9248') triggers, (SELECT count(*)::int FROM pg_proc WHERE proname LIKE '%9248' OR proname='training_race_slot_guard_enabled') functions");
  assert.deepEqual(left, [{ triggers: 0, functions: 0 }]);
  assert.equal((await w.open(dateOf("2026-12-07", S6, 51))).chronological_slots_9248, null);
  await w.runStage(race, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(43));
  assert.equal(await w.status(DAY), "complete");
  await db.exec(frozen(await source(GUARD_MIGRATION), NOW));
  assert.deepEqual(await w.one("SELECT value FROM app_config WHERE key=$1", [GUARD_FLAG]), [{ value: "off" }]);
});

test("the migration is repeatable, keeps the owner's switch and leaves open dates and old conflicts alone", async (t) => {
  const db = await openPglite(t, { now: NOW, guard: false });
  const w = await createWorld(db);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.one("INSERT INTO training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) VALUES ($1,$2,43,$3,$4,'{\"intensity\":\"normal\"}')", [RACER, S6.id, DAY.tickDate, TEAM]);
  await w.runStage(race, 1, [RACER]);
  await w.open(DAY);
  const ddl = frozen(await source(GUARD_MIGRATION), NOW);
  await db.exec(ddl);
  await w.setGuard("on");
  await db.exec(ddl);
  assert.deepEqual(await w.one("SELECT value FROM app_config WHERE key=$1", [GUARD_FLAG]), [{ value: "on" }]);
  assert.equal((await w.open(DAY)).chronological_slots_9248, null, "a date already open keeps the old order");
  assert.deepEqual(await w.ticks(RACER), { 43: "normal" }, "an old conflict is never rewritten");
  await w.one("SELECT public.admit_race_participant($1,1,$2)", [race, RACER]); // a replay of the stage still passes
});

// ── Databasens vaern, retning for retning ────────────────────────────────────

const receipt = (w, day, intensity = "normal", { season = S6, extra = {} } = {}) =>
  w.one("INSERT INTO training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) VALUES ($1,$2,$3,$4,$5,$6)",
    [RACER, season.id, day, DAY.tickDate, TEAM, JSON.stringify({ intensity, ...extra })]);

test("start list to training: a stale sweep is refused as a whole, and the next pass settles", async (t) => {
  const w = await world(t);
  const race = await w.addRace(21, DAY, [{ day: 43, at: "13:00" }]);
  await w.open(DAY);
  await w.runDay(DAY, 41, DAY.at("12:00"));
  await w.runDay(DAY, 42, DAY.at("12:00"));
  await w.enter(race);
  const before = await w.outcome();
  // The sweep read the start list before he was entered: nothing is unresolved in its eyes.
  await assert.rejects(w.runDay(DAY, 43, DAY.at("12:01")), (error) => reserved.test(error.message) && !isTrainingReservationHeldError(error));
  await assert.rejects(w.runDay(DAY, 43, DAY.at("12:01"), { executedBy: "manager" }), isTrainingReservationHeldError);
  assert.deepEqual(await w.outcome(), before, "neither he nor his teammate got anything");
  await w.runStage(race, 1, [RACER]);
  await w.evening(DAY, DAY.at("19:00"));
  assert.deepEqual(await w.ticks(RACER), raced(43));
  assert.equal(await w.status(DAY), "complete");
});

test("training to start list: refused on the same slot, free on another", async (t) => {
  const w = await world(t);
  const same = await w.addRace(21, DAY, [{ day: 42, at: "12:00" }]);
  const other = await w.addRace(22, DAY, [{ day: 44, at: "15:00" }]);
  await receipt(w, 42);
  // An automatic fill drops only the rider it can read out of the refusal (raceEntryAutoFillSource.js).
  await assert.rejects(w.enter(same), (error) => settled.test(error.message) && startListRejectedRiderId(error) === RACER);
  await w.enter(other);
  // The stage was moved to another date with the same race day: #9231 looks at the date, this guard at the race day.
  await w.one("UPDATE training_rider_ticks SET tick_date='2026-12-04'");
  await assert.rejects(w.enter(same), /already trained on race day 42/);
});

test("the guard covers what the date guard does not: a later stage, an update, a moved stage and the start itself", async (t) => {
  const w = await world(t);
  const tour = await w.addRace(21, DAY, [{ day: 41, at: "10:00" }, { day: 43, at: "15:00" }], { type: "stage_race" });
  await w.enter(tour);
  await w.runStage(tour, 1, [RACER], { status: "active" });
  await assert.rejects(receipt(w, 43), reserved, "stage 2 is still to come");
  await receipt(w, 43, "unknown_pending");
  await assert.rejects(w.one("UPDATE training_rider_ticks SET report='{\"intensity\":\"hard\"}' WHERE game_day=43"), reserved);
  await receipt(w, 42);
  await assert.rejects(w.one("UPDATE race_stage_schedule SET game_day=42 WHERE race_id=$1 AND stage_number=2", [tour]), settled);
  await assert.rejects(w.one("UPDATE race_stage_schedule SET game_day=45 WHERE race_id=$1 AND stage_number=1", [tour]), /cannot_move_recorded_stage_slot/);
  await w.one("UPDATE race_stage_schedule SET game_day=44 WHERE race_id=$1 AND stage_number=2", [tour]);
  await receipt(w, 45);
  const late = await w.addRace(22, DAY, [{ day: 45, at: "18:00" }]);
  await assert.rejects(w.runStage(late, 1, [RACER]), settled, "he cannot start on a slot he trained on");
});

test("what does not hold a slot: cancelled race, outside the start field, exit, another season, injured rest", async (t) => {
  const w = await world(t);
  const cancelled = await w.addRace(21, DAY, [{ day: 41, at: "10:00" }]);
  await w.enter(cancelled);
  await w.one("UPDATE races SET cancelled_at=$2,cancel_reason='no_field',status='completed' WHERE id=$1", [cancelled, DAY.at("08:00").toISOString()]);
  await receipt(w, 41);
  const tour = await w.addRace(22, DAY, [{ day: 42, at: "12:00" }, { day: 43, at: "15:00" }], { type: "stage_race" });
  await w.enter(tour);
  await w.enter(tour, FREE);
  await w.runStage(tour, 1, [FREE], { status: "active" });
  // #9231's date guard is stricter here, so the slot rule is asked on its own.
  const open = async (stage, rider) => (await w.one("SELECT public.race_slot_open_for_rider_9248($1,$2,$3) v", [tour, stage, rider]))[0].v;
  assert.equal(await open(2, RACER), false, "not in the recorded start field");
  assert.equal(await open(2, FREE), true);
  await w.one("INSERT INTO race_incidents(race_id,stage_number,rider_id,kind,outcome) VALUES ($1,1,$2,'crash','abandon')", [tour, FREE]);
  assert.equal(await open(2, FREE), false, "he left the race");
  await receipt(w, 44, "normal", { season: S7 });
  await w.runStage(await w.addRace(23, DAY, [{ day: 44, at: "16:00" }]), 1, [RACER]);
  await receipt(w, 45, "rest", { extra: { injured: true } });
  await w.runStage(await w.addRace(24, DAY, [{ day: 45, at: "18:00" }]), 1, [RACER]);
});

test("the new functions are closed to players and open to the backend", async (t) => {
  const w = await world(t);
  const rows = await w.one(`SELECT p.proname, r.rolname FROM pg_proc p CROSS JOIN (VALUES ('anon'),('authenticated')) r(rolname)
    WHERE (p.proname LIKE '%9248' OR p.proname='training_race_slot_guard_enabled') AND has_function_privilege(r.rolname,p.oid,'EXECUTE')`);
  assert.deepEqual(rows, []);
  await w.db.exec("SET ROLE service_role");
  assert.equal((await w.one("SELECT public.training_race_slot_guard_enabled() v"))[0].v, true);
  await w.db.exec("RESET ROLE");
});

test("locks: a full start field, a future grand tour and a whole evening stay far below the server's limit", async (t) => {
  const riders = Array.from({ length: 192 }, (_, i) => id(1000 + i));
  const w = await createWorld(await openPglite(t, { now: "2026-12-05T18:00:00Z" }), { riders });
  const limit = 64 * 160; // max_locks_per_transaction times max_connections
  const today = await w.addRace(21, DAY, [{ day: 41, at: "18:30" }, { day: 45, at: "20:00" }], { type: "stage_race" });
  const tour = await w.addRace(22, dateOf("2026-12-10"), Array.from({ length: 21 }, (_, i) => ({ day: 60 + i, at: "12:00" })), { type: "stage_race" });
  const held = async (text, values) => {
    await w.one("BEGIN");
    await w.one(text, values);
    const [row] = await w.one("SELECT count(*)::int total, count(*) FILTER (WHERE locktype='advisory')::int advisory FROM pg_locks");
    await w.one("ROLLBACK");
    return row;
  };
  const enterAll = "INSERT INTO race_entries(race_id,rider_id,team_id) SELECT $1,r,$2 FROM unnest($3::uuid[]) r";
  const measure = async () => ({
    today: await held(enterAll, [today, TEAM, riders]),
    future: await held(enterAll, [tour, TEAM, riders]),
    evening: await held("INSERT INTO training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) SELECT r,$1,43,$2,$3,'{\"intensity\":\"normal\"}' FROM unnest($4::uuid[]) r", [S6.id, DAY.tickDate, TEAM, riders]),
  });
  const on = await measure();
  await w.setGuard("off");
  const off = await measure();
  t.diagnostic(JSON.stringify({ on, off, limit }));
  assert.equal(on.today.advisory - off.today.advisory, 192 * 2 + 1, "one lock per rider and open slot today, one for the race");
  assert.equal(on.future.advisory - off.future.advisory, 1, "a future race locks only its own plan");
  assert.equal(on.evening.advisory - off.evening.advisory, 192);
  // Most of it is today's own date locks: 192 riders times 21 stages when one statement writes them all.
  for (const row of Object.values(on)) assert.ok(row.total < limit / 2, JSON.stringify(row));
});
