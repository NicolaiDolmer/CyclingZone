// #9248: reglerne alene, uden database. Hele dagen: trainingRaceSlot9248.pglite.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  countsProvisionalNow, firstOpenRaceDay, hasEarlierReceipts, isChronologicalDate, notWaitingRiders, planWholeDayPress, raceSlotRejection, waitsForEarlierStage,
} from "./trainingRaceSlot9248.ts";

const slot = (gameDay) => ({ raceId: "r", stageNumber: 1, gameDay });
const DAYS = [41, 42, 43, 44, 45];

test("the date's stamp decides, and a missing column or any other value is today's order", () => {
  assert.equal(isChronologicalDate({ chronological_slots_9248: true }), true);
  for (const work of [null, undefined, {}, { chronological_slots_9248: null }, { chronological_slots_9248: false }, { chronological_slots_9248: "true" }]) assert.equal(isChronologicalDate(work), false);
});

test("the first open race day: none is never, an unknown day is always", () => {
  assert.equal(firstOpenRaceDay([slot(44), slot("42")]), 42);
  assert.equal(firstOpenRaceDay([]), Infinity);
  for (const day of [null, undefined, "x"]) assert.equal(firstOpenRaceDay([slot(42), slot(day)]), -Infinity);
});

test("before the deadline a stamped rider trains only the slots before his first open stage", () => {
  const riders = ["racer", "unstamped", "free"].map((id) => ({ id }));
  const on = (raceDay, chronological, deadlineReached = false) => notWaitingRiders({ riders, instantRiderIds: new Set(["racer", "free"]),
    unresolvedSlotsByRider: { racer: [slot(43)], unstamped: [slot(43)] }, deadlineReached, raceDay, chronological }).map((rider) => rider.id);
  assert.deepEqual(DAYS.map((day) => on(day, true).includes("racer")), [true, true, false, false, false]);
  assert.deepEqual(DAYS.map((day) => on(day, false).includes("racer")), [true, true, false, true, true], "today's rule");
  assert.deepEqual(on(41, true), ["racer", "free"], "without the stamp he waits for the whole date");
  assert.deepEqual(on(44, true, true), ["racer", "unstamped", "free"], "the deadline releases everyone");
});

test("the press plan: only the slots before the stage in race-day order, every free slot otherwise", () => {
  const plan = (chronological, slots) => planWholeDayPress({ gameDays: DAYS, riderIds: ["racer", "free"], unresolvedSlotsByRider: { racer: slots }, instant: true, chronological });
  assert.deepEqual(plan(true, [slot(43)]).daysByRider, { racer: [41, 42], free: DAYS });
  assert.deepEqual(plan(false, [slot(43)]).daysByRider.racer, [41, 42, 44, 45]);
  assert.deepEqual(plan(true, [slot(42), slot(44)]).daysByRider.racer, [41]);
  assert.deepEqual(plan(true, [slot(null)]).daysByRider.racer, []);
  assert.deepEqual(plan(true, []).daysByRider.racer, DAYS);
  // Codex P1: in race-day order a stage on the first slot leaves nothing to settle now, yet he is stamped
  // so the resume before his next stage takes him; an unknown day still keeps him out, and without the
  // order a rider with no free day stays unstamped as before.
  assert.deepEqual(plan(true, [slot(41), slot(44)]).instantRiderIds, ["racer"]);
  assert.deepEqual(plan(true, [slot(41), slot(44)]).runs.flatMap((run) => run.riderIds).includes("racer"), false);
  assert.deepEqual(plan(true, [slot(null)]).instantRiderIds, []);
  assert.deepEqual(plan(false, DAYS.map(slot)).instantRiderIds, []);
});

test("the stage's own session waits for receipts on every earlier slot of the date", () => {
  const ready = (...days) => hasEarlierReceipts({ riderId: "a", raceDay: 43, dateDays: DAYS, receipts: [{ rider_id: "b", game_day: 42 }, ...days.map((game_day) => ({ rider_id: "a", game_day }))] });
  assert.equal(ready(41, 42), true);
  assert.equal(ready(41), false, "a teammate's receipt does not count");
  assert.equal(hasEarlierReceipts({ riderId: "a", raceDay: 41, dateDays: DAYS, receipts: [] }), true);
});

test("the press counts form and fatigue on the last slot before the stage, and no sooner", () => {
  const counts = (raceDay, receipts, chronological, open = [slot(43)]) => countsProvisionalNow({ instantRider: true, instantPress: true, settlesCondition: false, dateDays: DAYS, raceDay,
    dateReceiptOn: (day) => receipts.includes(day), unresolvedSlots: open, chronological });
  assert.equal(counts(42, [41], true), true);
  assert.equal(counts(41, [], true), false, "42 is still missing");
  assert.equal(counts(42, [41], false), false, "today 44 and 45 are free and come first");
  assert.equal(counts(45, [41, 42, 44], false), true);
  assert.equal(counts(42, [41], true, []), false, "without a stage every slot must be in");
});

test("a later slot waits for the stage; an earlier one without a receipt is a real gap", () => {
  const waits = (day, chronological = true) => waitsForEarlierStage({ day, reserved: new Set([43]), chronological });
  assert.deepEqual(DAYS.map((day) => waits(day)), [false, false, false, true, true]);
  assert.equal(waits(44, false), false);
});

test("the database's answers are told apart from every other error", () => {
  assert.equal(raceSlotRejection({ code: "55P03", message: "selection_save_busy: race day 43 is settling" }), "busy");
  assert.equal(raceSlotRejection({ code: "23514", message: "training_race_slot_reserved: rider a, season b, race day 43" }), "reserved");
  for (const error of [null, undefined, {}, { message: "canceling statement due to lock timeout" }]) assert.equal(raceSlotRejection(error), null);
});
