import test from "node:test";
import assert from "node:assert/strict";
import { findPairs, tracePair, firstDifference, changedEventFields } from "./decisionReplay7266.mjs";
import { CURRENT_RACE_RULES_REVISION } from "../../lib/raceEngineRulesRevision.ts";
import { loadRaceEngineV4 } from "../../lib/raceEngineV4Bridge.js";
import { TASK_EFFORT } from "../../lib/stagePlan.ts";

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

function simulateStage(input) {
  const ranked = input.entrants.map((e, i) => ({ rider_id: e.rider_id, rank: i + 1, stageGap: i }));
  const plan = input.teamOrderRows[0].riders[0].plan;
  return { ranked, efforts: new Map(input.entrants.map(e => [e.rider_id, e.effort])),
    v4Output: { timeline: { events: [] }, groupSnapshots: [], results: [],
      stage_plan_load_efforts: plan && { [helper]: TASK_EFFORT[plan[0].task] } } };
}

test("save and all_out change only ITT effort and carry their own settled state into the same mountain order", () => {
  const calls = [];
  const v4 = { simulateStage: input => {
    calls.push(structuredClone(input));
    return simulateStage(input);
  } };
  const start = { ...options, openingFatigue: 45 };
  const { allOut, allOutOnly, ...original } = tracePair(v4, data, { ...start, includeAllOut: true });
  assert.deepEqual(original, tracePair({ simulateStage }, data, start));
  assert.equal(original.repeatable, true);
  assert.equal(calls.length, 16);
  const runs = Array.from({ length: calls.length / 2 }, (_, i) => calls.slice(2 * i, 2 * i + 2));
  function pair(effort, task) {
    const matches = runs.filter(([itt, mountain]) => itt.entrants[0].effort === effort
      && mountain.teamOrderRows[0].riders[0].plan[0].task === task);
    assert.equal(matches.length, 2);
    assert.deepEqual(matches[0], matches[1]);
    return matches[0];
  }
  const [itt, mountain] = pair("normal", "shelter_leader");
  assert.deepEqual(pair("normal", "tempo")[0], itt);
  assert.equal(original.baseline.mountain.finish.rank, original.mountainOrder.mountain.finish.rank);
  assert.equal(original.baseline.mountain.openingFatigue, original.baseline.itt.nextFatigue);
  for (const [effort, run] of [["save", original.priorDay], ["all_out", allOut]]) {
    const [day, next] = pair(effort, "shelter_leader");
    const expected = structuredClone(itt);
    expected.entrants[0].effort = effort;
    expected.teamOrderRows[0].riders[0].effort = effort;
    assert.deepEqual(day, expected);
    assert.equal(run.itt.effort, effort);
    assert.equal(run.itt.openingFatigue, start.openingFatigue);
    assert.deepEqual(next.teamOrderRows, mountain.teamOrderRows);
    assert.equal(next.seedString, mountain.seedString);
    assert.deepEqual(next.gcStandings, mountain.gcStandings);
    assert.equal(next.entrants[0].fatigue, run.itt.nextFatigue);
    assert.equal(run.mountain.openingFatigue, run.itt.nextFatigue);
    assert.notEqual(next.entrants[0].fatigue, mountain.entrants[0].fatigue);
  }
  assert.equal(allOutOnly.itt.helperLoadChanged, true);
  assert.equal(allOutOnly.mountain.standingsChanged, false);
});

test("a divergent repeat in the optional arm invalidates the comparison", () => {
  let count = 0;
  const v4 = { simulateStage: input => {
    const result = simulateStage(input);
    if (input.stageNumber === 1 && input.entrants[0].effort === "all_out" && ++count === 2) {
      result.v4Output.timeline.events.push({ type: "different" });
    }
    return result;
  } };
  assert.throws(() => tracePair(v4, data, { ...options, includeAllOut: true }), /replay diverged: all_out/);
});

test("the v4 bridge must record the mountain plan even when the legacy effort is present", async () => {
  const v4 = await loadRaceEngineV4();
  const report = tracePair(v4, data, { ...options, includeAllOut: true });
  assert.equal(report.allOut.itt.effort, "all_out");
  assert.equal(report.allOut.mountain.openingFatigue, report.allOut.itt.nextFatigue);
  const withoutPlan = { simulateStage(input) {
    if (input.stageNumber === 2) delete input.teamOrderRows[0].riders[0].plan;
    return v4.simulateStage(input);
  } };
  assert.throws(() => tracePair(withoutPlan, data, options), /mountain plan effort/);
});

test("a captain on another team cannot replace the helper's eliminated captain", () => {
  const rival = "fixture-rival";
  const field = { ...data,
    entries: [...data.entries, { team_id: "other", rider_id: rival, race_role: "captain" }],
    abilities: [...data.abilities, { rider_id: rival, recovery: 50 }],
  };
  const v4 = { simulateStage(input) {
    assert.equal(input.stageNumber, 1);
    const result = simulateStage(input);
    result.ranked = result.ranked.filter(r => r.rider_id !== captain);
    return result;
  } };
  assert.throws(() => tracePair(v4, field, options), /captain did not finish/);
});

test("an unknown revision or missing helper cannot silently produce a comparison", () => {
  assert.throws(() => tracePair({}, data, { ...options, revision: "unbound" }), /revision/i);
  assert.throws(() => tracePair({}, data, { ...options, helperId: "absent" }), /helper/i);
});

test("same place and event type reveal the changed field but no private identifiers", () => {
  const a = { type: "finish", km: 88, params: { rider_id: "one", rank: 1 } };
  const b = { ...a, params: { rider_id: "two", rank: 1 } };
  assert.deepEqual(changedEventFields(a, b), ["params.rider_id"]);
  const finish = { type: "finish", params: { top: [{ rider_id: "one", rank: 1, gap: 0 }], win_type: "solo_win" } };
  const changed = { type: "finish", params: { top: [{ rider_id: "two", rank: 1, gap: 0 }], win_type: "close_win" } };
  assert.deepEqual(changedEventFields(finish, changed), ["params.top", "params.win_type"]);
  assert.deepEqual(changedEventFields({ one: 3 }, { two: 4 }), ["other payload"]);
  assert.deepEqual(changedEventFields(null, b), ["event"]);
});
