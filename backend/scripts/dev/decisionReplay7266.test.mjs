import test from "node:test";
import assert from "node:assert/strict";
import { findPairs, tracePair, firstDifference, changedEventFields } from "./decisionReplay7266.mjs";
import { CURRENT_RACE_RULES_REVISION } from "../../lib/raceEngineRulesRevision.ts";

const helper = "fixture-helper";
const captain = "fixture-leader";
const profiles = [{ stage_number: 1, profile_type: "itt", distance_km: 31 },
  { stage_number: 2, profile_type: "mountain", distance_km: 174 }];
const data = {
  race: { id: "fixture" }, profiles,
  entries: [{ team_id: "one", rider_id: helper, race_role: "helper" },
    { team_id: "one", rider_id: captain, race_role: "captain" }],
  abilities: [helper, captain].map(rider_id => ({ rider_id, recovery: 50 })),
  orders: [], teams: [{ id: "one", is_ai: false }],
};
const options = { helperId: helper, revision: CURRENT_RACE_RULES_REVISION, seed: "repeat" };

test("only complete consecutive opening ITT and mountain stages with a human helper qualify", () => {
  const cases = [data, { ...data, entries: [] }, { ...data, abilities: data.abilities.slice(1) },
    { ...data, teams: [{ id: "one", is_ai: true }] },
    { ...data, profiles: [profiles[0], { ...profiles[1], stage_number: 3 }] },
    { ...data, profiles: [{ ...profiles[0], profile_type: "ttt" }, profiles[1]] }];
  assert.deepEqual(findPairs(cases), [{ data, helperId: helper }]);
});

test("compare chronological evidence without reading a later result into an earlier event", () => {
  const one = [{ km: 4, type: "a" }, { km: 7, type: "b" }];
  assert.equal(firstDifference(one, structuredClone(one)), null);
  assert.deepEqual(firstDifference(one, one.slice(0, 1)), { index: 1, left: one[1], right: null });
});

test("changing only the time trial leaves the next day's order and seeds alone, never the state", () => {
  const calls = [];
  const v4 = { simulateStage(input) {
    calls.push(structuredClone(input));
    const ranked = input.entrants.map((e, i) => ({ rider_id: e.rider_id, rank: i + 1, stageGap: i }));
    return { ranked, efforts: new Map(input.entrants.map(e => [e.rider_id, e.effort])),
      v4Output: { timeline: { events: [] }, groupSnapshots: [], results: [] } };
  } };
  const report = tracePair(v4, data, { ...options, openingFatigue: 45 });
  assert.equal(calls.length, 8);
  const a = calls.filter(c => c.stageNumber === 1);
  const b = calls.filter(c => c.stageNumber === 2);
  assert.equal(new Set(a.map(c => c.seedString)).size, 1);
  assert.equal(new Set(b.map(c => c.seedString)).size, 1);
  assert.deepEqual(a[0], a[1]);
  assert.deepEqual(a[0], a[2]);
  assert.deepEqual(b[0], b[2]);
  assert.deepEqual(b[0].teamOrderRows, b[3].teamOrderRows);
  assert.deepEqual(a[0].entrants.map(e => e.rider_id), a[3].entrants.map(e => e.rider_id));
  assert.equal(a[0].entrants[0].effort, "normal");
  assert.equal(a[3].entrants[0].effort, "save");
  assert.deepEqual(b[0].gcStandings, b[3].gcStandings);
  assert.equal(b[3].entrants[0].fatigue, report.priorDay.mountain.openingFatigue);
  assert.equal(report.baseline.mountain.openingFatigue, report.baseline.itt.nextFatigue);
  assert.notEqual(b[0].entrants[0].fatigue, b[3].entrants[0].fatigue);
  assert.equal(report.baseline.mountain.finish.rank, report.mountainOrder.mountain.finish.rank);
  assert.equal(report.repeatable, true);
});

test("an unknown revision or missing helper cannot silently produce a comparison", () => {
  assert.throws(() => tracePair({}, data, { ...options, revision: "unbound" }), /revision/i);
  assert.throws(() => tracePair({}, data, { ...options, helperId: "absent" }), /helper/i);
});

test("same place and event type reveal the changed field but no private identifiers", () => {
  const a = { type: "finish", km: 88, params: { rider_id: "one", rank: 1 } };
  const b = { ...a, params: { rider_id: "two", rank: 1 } };
  assert.deepEqual(changedEventFields(a, b), ["params.rider_id"]);
  assert.deepEqual(changedEventFields({ one: 3 }, { two: 4 }), ["other payload"]);
  assert.deepEqual(changedEventFields(null, b), ["event"]);
});
