import { test } from "node:test";
import assert from "node:assert/strict";
import { simulateStageV4 } from "./index.ts";
import { DEFAULT_MECHANIC_HOOKS, runSegmentLoop } from "./segmentLoop.ts";
import { digestOf, frozenField } from "./testUtils/oldRevisionDigests6199.ts";
import { RACE_V4_TUNING } from "./tuning.ts";
import type { StageInput, TimelineEvent } from "./types.ts";
import { stageLoadV2 } from "../../conditionModelV2.js";
import { splitGroup } from "./groups.ts";
import { round2 } from "./timeline.ts";
import { stagePlanOrderFromRow } from "../../stagePlanEngine.ts";

const a = "t0r0";
const b = "t1r0";
const wheel = { rider_id: b, target_id: a };

function stage(first: number[] = [0], second: number[] = [1]): StageInput {
  const startlist = frozenField().slice(0, 18);
  const orders = [first, second].map((places, i) => {
    const legs = [{ task: "stay_sheltered" }];
    const plan = [...legs, ...places.map(kom_index => ({ task: "attack", from: { at: "climb_start", kom_index } }))];
    return stagePlanOrderFromRow("team-" + i, { riders: [{ rider_id: i ? b : a, plan, plan_no_long_attack: legs }] }, "s5_profiles_v3", () => true)!;
  });
  return {
    startlist, orders, seed: "8828-passage", tuning: RACE_V4_TUNING, rules_revision: "s5_profiles_v3",
    long_attack_7884: true,
    route: {
      distance_km: 80, profile_type: "mountain", finale_type: null, weather: { kind: "sun", wind_exposure: 0 },
      segments: [
        { kind: "flat", from_km: 0, to_km: 30 },
        { kind: "climb", from_km: 30, to_km: 40, category: "2", avg_gradient: 5, top_elevation_m: 500 },
        { kind: "climb", from_km: 40, to_km: 55, category: "1", avg_gradient: 7, top_elevation_m: 1550 },
        { kind: "flat", from_km: 55, to_km: 80 },
      ],
      waypoints: [
        { kind: "kom", index: 0, name: "A", km: 40, category: "2" },
        { kind: "kom", index: 1, name: "B", km: 55, category: "1" },
        { kind: "finish", index: 0, name: "C", km: 80 },
      ],
    },
  };
}

function digest(input: StageInput) {
  return digestOf([runSegmentLoop(input), simulateStageV4(input)]);
}

// Kørt med samme stage() og digest() i den frosne 1db190d8f63676228dd0d744fb982e34a78599aa.
const frozen = {
  stamped: "12ac3b0af70fa05f27b515d904d22bd34a712521c2ad32a861c97c9118104880",
  unstamped: "2c6f6da897c1bb551a00fca76371d60b4fbb3c7f580d19b7f151ce11ba0fb1bd",
  multiple: "31ee1665e0230594d7de3b34084791a353535a06c81abf5a4891ece935854c4c",
  solo: "22aa71eb3dcdbe9908e1fb8bb4f6e3be44917c80e0bd7ee2a92ac48b11129be4",
};

const starts = (events: TimelineEvent[]) => events.filter(e => e.type === "attack_story");
const local = (first?: number[], second?: number[]): StageInput => ({ ...stage(first, second), attack_launch_8828: true });

function solo(places: number[]) {
  const input = stage(places, []);
  input.startlist = input.startlist.slice(0, 1);
  return input;
}

test("9: begge tilvalg kræves, også med en stemplet ordre og et ønske om at følge", () => {
  assert.equal(digest(stage()), frozen.stamped);
  assert.equal(digest({ ...stage(), attack_launch_8828: false, follow_wheel_8828: wheel }), frozen.stamped);
  assert.equal(digest({ ...local(), long_attack_7884: null, follow_wheel_8828: wheel }), frozen.unstamped);
  assert.equal(digest(stage([0, 1], [0])), frozen.multiple);
  assert.equal(digest(solo([0])), frozen.solo);
});

test("7: alene koster nøjagtig det samme som samme soloridt uden angrebsled", () => {
  const input = { ...solo([0]), attack_launch_8828: true };
  const without = { ...solo([]), attack_launch_8828: true };
  assert.deepEqual(runSegmentLoop(input), runSegmentLoop(without));
  const output = simulateStageV4(input);
  assert.deepEqual(output, simulateStageV4(without));
  assert.equal(output.stage_plan_load_efforts?.[a], "save");
  assert.deepEqual(starts(output.timeline.events), []);
  const loadV2 = stageLoadV2 as unknown as (args: Record<string, unknown>) => number;
  const load = (effort: string) => loadV2({
    profileType: input.route.profile_type, distanceKm: input.route.distance_km,
    stageNumber: 1, effort, rulesRevision: input.rules_revision,
  });
  assert.ok(load(output.stage_plan_load_efforts[a]) < load("all_out"));
});

test("10: gruppen bag fronten sætter af ved sin egen ankomst uden gratis afstand", () => {
  const input = local([0], []);
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    teamPlay(state, ctx) {
      if (ctx.segmentIndex === 0) {
        const groups = splitGroup(state.groups, state.groups[0].id, [a, b], { id: "rear", kind: "chase", gapSecondsDelta: 60 });
        return { state: { ...state, groups }, events: [] };
      }
      if (ctx.segmentIndex === 1) {
        const entry = ctx.sharedGroupTime?.entryGroups;
        const launched = entry?.find(g => g.rider_ids.includes(a));
        assert.deepEqual(launched?.rider_ids, [a]);
        assert.equal(launched?.gap_seconds, entry?.find(g => g.id === "rear")?.gap_seconds);
      }
      return { state, events: [] };
    },
  });
  const rear = loop.groupSnapshots[0].groups.find(g => g.rider_ids.includes(a))!;
  assert.ok(rear.gap_seconds > 0);
  assert.deepEqual(starts(loop.timeline), [{
    type: "attack_story", km: 30,
    params: { phase: "started", rider_id: a, reference_group_id: rear.group_id, group_id: "long-attack-7884-1-" + a,
      exact_km: 30, exact_time: round2(loop.snapshotFrontSeconds[0] + rear.gap_seconds) },
  }]);
});

test("7: udgåede tæller ikke, senere samling giver intet forsinket forsøg, næste sted består", () => {
  const input = local([0, 1], []);
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    teamPlay(state, ctx) {
      if (ctx.segmentIndex === 0) {
        const groups = splitGroup(state.groups, state.groups[0].id, [a, b], { id: "alone", kind: "chase", gapSecondsDelta: 60 });
        state = { ...state, groups, riders: { ...state.riders, [b]: { ...state.riders[b], status: "abandoned" } } };
      }
      if (ctx.segmentIndex === 1) {
        assert.equal(ctx.stagePlanTasks?.[a], "stay_sheltered");
        const groups = state.groups.map(g => ({ ...g, gap_seconds: 0 }));
        state = { ...state, groups };
      }
      return { state, events: [] };
    },
  });
  assert.deepEqual(starts(loop.timeline).map(e => e.km), [40]);
  assert.deepEqual(loop.timeline.filter(e => e.type === "stage_plan_leg").map(e => e.params.leg), [2]);
  assert.equal(loop.state.stage_plan_load_efforts?.[a], "all_out");
});

test("samtidige forsøg fra en tomandsgruppe får begge et reelt afsæt fra samme gruppe", () => {
  const input = local([0], [0]);
  input.startlist = input.startlist.filter(r => [a, b].includes(r.rider_id));
  const output = runSegmentLoop(input);
  const events = starts(output.timeline);
  assert.deepEqual(events.map(e => e.params.rider_id), [a, b]);
  assert.equal(new Set(events.map(e => e.params.reference_group_id)).size, 1);
  assert.equal(new Set(events.map(e => e.params.group_id)).size, 2);
  assert.deepEqual(starts(runSegmentLoop({ ...input, orders: input.orders.slice().reverse() }).timeline), events);
  assert.deepEqual(output.state.stage_plan_load_efforts, { [a]: "all_out", [b]: "all_out" });
});

test("8: valget kopieres før start og sparer kun ved tom reserve", () => {
  function run(choice: "attempt" | "save", empty: boolean) {
    const choices = { [a]: choice };
    return runSegmentLoop({ ...local([0], []), heavy_legs_8828: choices }, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        choices[a] = choice === "save" ? "attempt" : "save";
        if (empty && ctx.segmentIndex === 0) {
          state = { ...state, riders: { ...state.riders, [a]: { ...state.riders[a], wprime: 0 } } };
        }
        return { state, events: [] };
      },
    });
  }
  const save = run("save", true);
  assert.equal(starts(save.timeline).length, 0);
  assert.equal(save.state.stage_plan_load_efforts?.[a], "save");
  assert.equal(starts(run("attempt", true).timeline).length, 1);
  assert.equal(starts(run("save", false).timeline).length, 1);
});

test("5-6: et betalt hjul ved første afsæt og egen ordre ved næste stigning", () => {
  function run(follow: boolean) {
    const input = local();
    if (follow) input.follow_wheel_8828 = wheel;
    let work = 0;
    let reserve = 0;
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        if (ctx.segmentIndex === 1) {
          const entry = ctx.sharedGroupTime!.entryGroups;
          const launch = entry.find(g => g.rider_ids.includes(a))!;
          assert.deepEqual(launch.rider_ids, follow ? [a, b] : [a]);
          assert.equal(launch.gap_seconds, entry.find(g => g.kind === "peloton")!.gap_seconds);
          assert.equal(ctx.entrants[b].effort, follow ? "protect" : "save");
          assert.notEqual(ctx.stagePlanTasks?.[b], "attack");
          work = state.riders[b].work_norm;
          reserve = state.riders[b].wprime;
        }
        return { state, events: [] };
      },
    });
    return { loop, work, reserve };
  }
  const withWheel = run(true);
  const without = run(false);
  assert.ok(withWheel.work > without.work, "faktisk ekstra arbejde ved hjulet");
  assert.ok(withWheel.reserve <= without.reserve);
  const [first, second] = starts(withWheel.loop.timeline);
  assert.deepEqual(starts(withWheel.loop.timeline).map(e => [e.km, e.params.rider_id]), [[30, a], [40, b]]);
  assert.equal(second.params.reference_group_id, first.params.group_id);
  assert.deepEqual(withWheel.loop.groupSnapshots[1].groups.find(g => g.group_id === first.params.group_id)?.rider_ids, [a, b]);
  assert.equal(withWheel.loop.state.stage_plan_load_efforts?.[b], "all_out");
  assert.deepEqual(withWheel.loop, run(true).loop);
});

test("en hel etape er deterministisk, med kun forsøgets fakta ved afsæt", () => {
  const input = { ...local(), follow_wheel_8828: wheel };
  const output = simulateStageV4(input);
  assert.deepEqual(output, simulateStageV4(input));
  const events = starts(output.timeline.events);
  assert.deepEqual(events.map(e => [e.km, e.params.rider_id]), [[30, a], [40, b]]);
  for (const e of events) {
    assert.equal(e.params.phase, "started");
    assert.equal(e.params.exact_km, e.km);
    assert.ok(Number.isFinite(e.params.exact_time));
    assert.deepEqual(Object.keys(e.params).sort(), ["exact_km", "exact_time", "group_id", "phase", "reference_group_id", "rider_id"]);
  }
});
