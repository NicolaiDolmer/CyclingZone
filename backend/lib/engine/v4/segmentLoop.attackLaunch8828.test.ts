import { test } from "node:test";
import assert from "node:assert/strict";
import { simulateStageV4 } from "./index.ts";
import { DEFAULT_MECHANIC_HOOKS, runSegmentLoop } from "./segmentLoop.ts";
import { digestOf, frozenField } from "./testUtils/oldRevisionDigests6199.ts";
import { RACE_V4_TUNING } from "./tuning.ts";
import type { RngForFn, StageInput, TimelineEvent } from "./types.ts";
import { incidentHook } from "./mechanics/incidents.ts";
import { applyHits8828 } from "./mechanics/descentFinale8828.ts";
import { teamPlayHook } from "./mechanics/teamPlay.ts";
import { breakawayHook } from "./mechanics/breakaway.ts";
import { passagesHook } from "./mechanics/bonusSeconds.ts";
import { stageLoadV2 } from "../../conditionModelV2.js";
import { splitGroup } from "./groups.ts";
import { descentHook } from "./mechanics/descent.ts";
import { finishDescentChaseCapSeconds } from "./mechanics/timeModel.ts";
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
  assert.equal(digest({ ...stage(), attack_launch_8828: "true" as unknown as true }), frozen.stamped);
  assert.equal(digest({ ...stage(), attack_launch_8828: false, follow_wheel_8828: wheel }), frozen.stamped);
  assert.equal(digest({ ...local(), long_attack_7884: null, follow_wheel_8828: wheel }), frozen.unstamped);
  assert.equal(digest(stage([0, 1], [0])), frozen.multiple);
  assert.equal(digest(solo([0])), frozen.solo);
  assert.equal(digest({ ...stage(), rules_revision: "legacy" }), digest({ ...local(), rules_revision: "legacy", follow_wheel_8828: wheel }));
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

// Kort første stigning og en fiktiv følger, der skal trække på reserven for at blive på hjulet.
function closePair() {
  const input = local();
  input.route.segments[0].to_km = input.route.segments[1].from_km = 36;
  const rider = input.startlist.find(r => r.rider_id === b)!;
  rider.abilities = { ...rider.abilities, climbing: 50, tempo: 50, endurance: 50 };
  return input;
}

test("5-6: et betalt hjul ved første afsæt og egen ordre ved næste stigning", () => {
  function run(follow: boolean) {
    const input = closePair();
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
          assert.equal(ctx.stagePlanTasks?.[b], follow ? "follow_moves" : "stay_sheltered");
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
  assert.ok(withWheel.reserve < without.reserve, "følgeren betalte af sin egen reserve");
  const [first, second] = starts(withWheel.loop.timeline);
  assert.deepEqual(starts(withWheel.loop.timeline).map(e => [e.km, e.params.rider_id]), [[36, a], [40, b]]);
  assert.equal(second.params.reference_group_id, first.params.group_id);
  assert.deepEqual(withWheel.loop.groupSnapshots[1].groups.find(g => g.group_id === first.params.group_id)?.rider_ids, [a, b]);
  assert.equal(withWheel.loop.state.stage_plan_load_efforts?.[b], "all_out");
  assert.deepEqual(withWheel.loop, run(true).loop);
});

test("en hel etape er deterministisk, med kun forsøgets fakta ved afsæt", () => {
  const input = { ...closePair(), follow_wheel_8828: wheel };
  const output = simulateStageV4(input);
  assert.deepEqual(output, simulateStageV4(input));
  const events = starts(output.timeline.events);
  assert.deepEqual(events.map(e => [e.km, e.params.rider_id]), [[36, a], [40, b]]);
  assert.equal(events[1].params.reference_group_id, events[0].params.group_id);
  const together = output.groupSnapshots[1].groups.find(g => g.group_id === events[0].params.group_id);
  assert.deepEqual(together?.rider_ids, [a, b]);
  const control = simulateStageV4(closePair());
  assert.notEqual(starts(control.timeline.events)[1].params.reference_group_id, events[0].params.group_id);
  for (const e of events) {
    assert.equal(e.params.phase, "started");
    assert.equal(e.params.exact_km, e.km);
    assert.ok(Number.isFinite(e.params.exact_time));
    assert.deepEqual(Object.keys(e.params).sort(), ["exact_km", "exact_time", "group_id", "phase", "reference_group_id", "rider_id"]);
  }
});

test("5 og 7: en splittet gruppe giver betalt følge, men intet angreb fra den nu alene rytter", () => {
  const output = simulateStageV4({ ...local(), follow_wheel_8828: wheel });
  const first = starts(output.timeline.events);
  assert.deepEqual(first.map(e => e.params.rider_id), [a]);
  const alone = output.groupSnapshots[1].groups.find(g => g.rider_ids.includes(b));
  assert.deepEqual(alone?.rider_ids, [b]);
  assert.equal(alone?.group_id, first[0].params.group_id);
  assert.equal(output.stage_plan_load_efforts?.[b], "protect");
  assert.ok(!output.timeline.events.some(e => e.params.rider_id === b && (e.type === "long_attack_7884_caught" || e.type === "stage_plan_leg")));
});

test("en indhentning efter det tomme forsøg giver hverken pris, bonus eller gentagelse", () => {
  function run(attack: boolean) {
    const input = local();
    const first = { task: "stay_sheltered" };
    const last = { task: "ride_for_result", from: { at: "final_km" } };
    const place = { task: "attack", from: { at: "climb_start", kom_index: 0 } };
    input.orders = [stagePlanOrderFromRow("team-0", { riders: [{
      rider_id: a, plan: attack ? [first, place, last] : [first, last], plan_no_long_attack: [first, last],
    }] }, input.rules_revision, () => true)!];
    return runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        if (ctx.segmentIndex === 0) {
          const groups = splitGroup(state.groups, state.groups[0].id, [a], { id: "solo", kind: "solo", gapSecondsDelta: 0 });
          state = { ...state, groups: groups.map(g => g.id === "solo" ? g : { ...g, gap_seconds: 60 }) };
        }
        if (ctx.segmentIndex === 1) state = { ...state, groups: state.groups.map(g => ({ ...g, gap_seconds: 0 })) };
        return { state, events: [] };
      },
    });
  }
  const attempt = run(true);
  const control = run(false);
  assert.equal(attempt.groupSnapshots[1].groups.length, 1);
  assert.deepEqual(attempt.state, control.state);
  assert.deepEqual(attempt.groupSnapshots, control.groupSnapshots);
  assert.deepEqual(starts(attempt.timeline), []);
  assert.ok(!attempt.timeline.some(e => e.type === "long_attack_7884_caught"));
  assert.deepEqual(attempt.timeline.filter(e => e.type === "stage_plan_leg").map(e => e.params.task), ["ride_for_result"]);
  assert.equal(attempt.state.stage_plan_load_efforts?.[a], "normal");
});

test("flere rigtige angreb bevarer det første arbejde, men ingen dobbelt gevinst", () => {
  const input = local([0, 1], []);
  function run(second: boolean) {
    return runSegmentLoop(second ? input : local([0], []), {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        if (ctx.segmentIndex === 1) state = { ...state, groups: state.groups.map(g => ({ ...g, gap_seconds: 0 })) };
        return { state, events: [] };
      },
    });
  }
  const twice = run(true);
  assert.deepEqual(starts(twice.timeline).map(e => e.km), [30, 40]);
  assert.equal(twice.timeline.filter(e => e.type === "long_attack_7884_caught" && e.km === 40).length, 1);
  assert.ok(!twice.timeline.some(e => e.type === "all_out_gain" && e.params.rider_id === a));
  assert.equal(twice.state.stage_plan_load_efforts?.[a], "all_out");
  assert.notDeepEqual(twice.groupSnapshots[2], run(false).groupSnapshots[2]);
});

test("et stykke brosten er et sted som en stigning: afsæt præcis hvor det begynder, og hjulet gælder til egen ordre", () => {
  function run(follow: boolean) {
    const input = closePair();
    const [flat, climb, ...rest] = input.route.segments;
    // Begyndelsen ligger ikke på to decimaler.
    input.route.segments = [
      { ...flat, to_km: 20.336 }, { kind: "cobbles", from_km: 20.336, to_km: 22, sector_name: "Haaghoek", stars: 3 },
      { ...flat, from_km: 22, to_km: 30 }, { kind: "cobbles", from_km: 30, to_km: 32.5, sector_name: "Leberg", stars: 2 },
      { ...flat, from_km: 32.5, to_km: 36 }, climb, ...rest,
    ];
    input.orders = [0, 1].map((sector_index) => {
      const legs = [{ task: "stay_sheltered" }];
      const plan = [...legs, { task: "attack", from: { at: "sector_start", sector_index } }];
      return stagePlanOrderFromRow("team-" + sector_index, { riders: [{ rider_id: sector_index ? b : a, plan, plan_no_long_attack: legs }] }, "s5_profiles_v3", () => true)!;
    });
    if (follow) input.follow_wheel_8828 = wheel;
    let task: string | undefined;
    const loop = runSegmentLoop(input, { ...DEFAULT_MECHANIC_HOOKS, teamPlay(state, ctx) { if (ctx.segmentIndex === 1) task = ctx.stagePlanTasks?.[b]; return { state, events: [] }; } });
    return { task, starts: starts(loop.timeline).map(e => [e.km, e.params.rider_id]) };
  }
  assert.deepEqual(run(false), { task: "stay_sheltered", starts: [[20.34, a], [30, b]] });
  assert.deepEqual(run(true), { task: "follow_moves", starts: [[20.34, a], [30, b]] });
});

test("et hjul uden fælles gruppe eller en senere egen stigning er uden virkning", () => {
  function apart(follow: boolean) {
    const input = closePair();
    if (follow) input.follow_wheel_8828 = wheel;
    return runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        if (ctx.segmentIndex === 0) {
          const groups = splitGroup(state.groups, state.groups[0].id, [b], { id: "rear", kind: "solo", gapSecondsDelta: 60 });
          state = { ...state, groups };
        }
        return { state, events: [] };
      },
    });
  }
  assert.deepEqual(apart(true), apart(false));
  const noClimb = local([0], []);
  assert.deepEqual(runSegmentLoop({ ...noClimb, follow_wheel_8828: wheel }), runSegmentLoop(noClimb));
  const simultaneous = local([0], [0]);
  assert.deepEqual(runSegmentLoop({ ...simultaneous, follow_wheel_8828: wheel }), runSegmentLoop(simultaneous));
});

test("5, 6 og 8: betalt hjul kan tømme reserven før egen ordre i den fulde motor", () => {
  const input = closePair();
  input.route.segments[0].to_km = input.route.segments[1].from_km = 39;
  const rider = input.startlist.find(r => r.rider_id === b)!;
  // En fiktiv rytter med lille reserve. Ingen indgreb i tilstanden undervejs.
  rider.abilities = { ...rider.abilities, acceleration: 1, punch: 1, sprint: 1 };
  const save: StageInput = { ...input, heavy_legs_8828: { [b]: "save" } };
  const withoutWheel = simulateStageV4(save);
  const withWheel = simulateStageV4({ ...save, follow_wheel_8828: wheel });
  const despite = simulateStageV4({ ...input, heavy_legs_8828: { [b]: "attempt" }, follow_wheel_8828: wheel });

  const ids = (out: typeof withWheel) => starts(out.timeline.events).map(e => e.params.rider_id);
  assert.deepEqual(ids(withoutWheel), [a, b]);
  assert.deepEqual(ids(withWheel), [a]);
  assert.deepEqual(ids(despite), [a, b]);
  assert.deepEqual(withWheel.groupSnapshots.slice(0, 2), despite.groupSnapshots.slice(0, 2));
  const pair = withWheel.groupSnapshots[1].groups.find(g => g.rider_ids.includes(b))!;
  assert.deepEqual(pair.rider_ids, [a, b]);
  assert.equal(starts(despite.timeline.events)[1].params.reference_group_id, pair.group_id);
  assert.equal(withWheel.stage_plan_load_efforts?.[b], "protect");
  assert.equal(despite.stage_plan_load_efforts?.[b], "all_out");
});

function descentFinale(from: number, to = 80, attack = true): StageInput {
  const input = local([], []);
  const first = { task: "stay_sheltered" };
  const last = { task: "attack", from: { at: "finale" } };
  input.orders = [stagePlanOrderFromRow("team-0", { riders: [{
    rider_id: a, plan: attack ? [first, last] : [first], plan_no_long_attack: [first],
  }] }, input.rules_revision, () => true)!];
  input.route.finale_type = "descent";
  input.route.segments = [
    { kind: "flat", from_km: 0, to_km: from },
    { kind: "descent", from_km: from, to_km: to, technicality: 1 },
  ];
  if (to < input.route.distance_km) input.route.segments.push({ kind: "flat", from_km: to, to_km: input.route.distance_km });
  input.route.waypoints = input.route.waypoints.filter(w => w.kind === "finish");
  return input;
}

// Begge halvdele af en nedkørsel, med og uden vej efter. Hashes fra samme frosne base som ovenfor.
const descents = [
  [65, 80, "bed1b572a1ea7a663369b3f0c638e2631a64bfffe5efaaaa1da5ffd442776a63"],
  [55, 80, "8feeda3366ab396a839fae26e5e2c8d59bde4f689abd97bc9e51e7a22ad64174"],
  [62, 75, "e8551037e3176f901789829bd5574d7b7cd03c580649fad864e2e39abd243b04"],
  [66, 76, "f32b498769a44a95ba85516a562b29a93e45f96bdb3cf58c93b30285d39daa9c"],
] as const;

test("finale inde i en nedkørsel: gammel regel er frosset, reelt afsæt sker kun ved den fælles passage", () => {
  for (const [from, to, hash] of descents) {
    const input = descentFinale(from, to);
    assert.equal(digest({ ...input, attack_launch_8828: false }), hash);
    const output = simulateStageV4(input);
    const passage = output.groupSnapshots.find(s => s.km === 70);
    assert.ok(passage);
    assert.deepEqual(passage.groups.flatMap(g => g.rider_ids).sort(), input.startlist.map(r => r.rider_id).sort());
    const source = passage.groups.find(g => g.rider_ids.includes(a))!;
    assert.ok(source.rider_ids.includes(b));
    const events = starts(output.timeline.events);
    assert.equal(events.length, 1);
    const [event] = events;
    assert.equal(event.km, 70);
    assert.equal(event.params.exact_km, 70);
    assert.equal(event.params.reference_group_id, source.group_id);
    assert.notEqual(event.params.group_id, source.group_id);
    assert.deepEqual(output.timeline.events.filter(e => e.type === "stage_plan_leg").map(e => e.km), [70]);
    assert.equal(output.stage_plan_load_efforts?.[a], "all_out");
    assert.deepEqual(output, simulateStageV4(input));
  }
});

test("finale på nedkørsel: en baggruppe betaler fra egen passage, og nedkørslen afgøres én gang", () => {
  function run(attack: boolean) {
    const input = descentFinale(55, 80, attack);
    let descentsSeen = 0;
    let reserve = 0;
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        if (ctx.segmentIndex === 0) {
          const groups = splitGroup(state.groups, state.groups[0].id, [a, b], { id: "rear", kind: "chase", gapSecondsDelta: 60 });
          return { state: { ...state, groups }, events: [] };
        }
        return { state, events: [] };
      },
      descent(state, ctx) {
        descentsSeen++;
        assert.deepEqual(ctx.segment, input.route.segments[1]);
        assert.equal(ctx.route.segments.length, 2);
        reserve = state.riders[a].wprime;
        return { state, events: [] };
      },
    });
    assert.equal(descentsSeen, 1);
    return { loop, reserve };
  }
  const { loop, reserve } = run(true);
  const index = loop.groupSnapshots.findIndex(s => s.km === 70);
  assert.ok(index > 0);
  const rear = loop.groupSnapshots[index].groups.find(g => g.group_id === "rear")!;
  assert.deepEqual(rear.rider_ids, [a, b]);
  assert.ok(rear.gap_seconds > 0);
  const [event] = starts(loop.timeline);
  assert.equal(event.params.exact_time, round2(loop.snapshotFrontSeconds[index] + rear.gap_seconds));
  assert.equal(event.params.reference_group_id, rear.group_id);
  assert.deepEqual(loop.state.groups.find(g => g.id === event.params.group_id)?.rider_ids, [a]);
  assert.ok(reserve < run(false).reserve);
});

test("finale på nedkørsel: et soloridt er uændret uden en aktiv rival", () => {
  function run(attack: boolean) {
    const input = descentFinale(65, 80, attack);
    input.startlist = input.startlist.slice(0, 1);
    return simulateStageV4(input);
  }
  assert.deepEqual(run(true), run(false));
});

test("finale på nedkørsel: et nyt gruppe-id nulstiller ikke loftet fra toppen", () => {
  const input = descentFinale(55);
  const gap = 20;
  input.startlist = input.startlist.filter(r => [a, b, "t0r1", "t1r1"].includes(r.rider_id));
  for (const rider of input.startlist) {
    const level = [a, b].includes(rider.rider_id) ? 95 : 25;
    for (const key of Object.keys(rider.abilities) as (keyof typeof rider.abilities)[]) rider.abilities[key] = level;
  }
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    descent: descentHook,
    teamPlay(state, ctx) {
      if (ctx.segmentIndex !== 0) return { state, events: [] };
      const groups = splitGroup(state.groups, state.groups[0].id, [a, b], { id: "rear", kind: "chase", gapSecondsDelta: gap });
      return { state: { ...state, groups }, events: [] };
    },
  });
  const [event] = starts(loop.timeline);
  const cap = finishDescentChaseCapSeconds(gap, input.route.distance_km - input.route.segments[1].from_km);
  const book = loop.state.finish_descent_regroup!;
  assert.deepEqual(book[String(event.params.group_id)], { topGapSeconds: gap, closedSeconds: cap });
  assert.deepEqual(book.rear, book[String(event.params.group_id)]);
  assert.equal(loop.state.groups.find(g => g.rider_ids.includes(a))?.gap_seconds, gap - cap);
});

function forcedDescent(id: string, km: number, kind: "crash" | "mechanical" | "descent", attack = true, from = 55) {
  const input = descentFinale(from, 80, attack);
  input.startlist = input.startlist.filter(r => [a, b].includes(r.rider_id));
  if (kind === "descent") {
    input.route.segments[1] = { kind: "descent", from_km: from, to_km: 80, technicality: 3 };
    for (const rider of input.startlist) rider.abilities.descending = rider.rider_id === id ? 98 : 20;
  }
  const stream = kind === "descent" ? "descent_incident" : "incident";
  const draws: string[] = [];
  const rngFor: RngForFn = (name, rider) => {
    const values = name === stream && rider === id ? [0, (km - from) / (80 - from)] : [];
    return () => {
      draws.push(name + "/" + rider);
      const low = (name === "incident_kind" && kind === "mechanical") || name === stream + "_severity";
      return values.shift() ?? (low ? 0 : 0.999);
    };
  };
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    incidents(state, ctx) {
      return ctx.segment.kind === "descent" ? incidentHook(state, { ...ctx, rngFor }) : { state, events: [] };
    },
    descent(state, ctx) {
      return descentHook(state, { ...ctx, rngFor });
    },
  });
  assert.equal(draws.filter(d => d === stream + "/" + id).length, 2);
  assert.deepEqual(loop.state.stage_incidents?.map(i => [i.rider_id, i.km, i.outcome]),
    [[id, km, kind === "mechanical" ? "time_loss" : "abandoned"]]);
  return loop;
}

for (const [id, kind] of [[a, "crash"], [b, "crash"], [a, "mechanical"], [b, "descent"]] as const) {
  test("uheld ved nedkørslens start før en samtidig finaleordre for " + id + " (" + kind + ")", () => {
    const loop = forcedDescent(id, 70, kind, true, 70);
    assert.deepEqual(starts(loop.timeline), []);
    assert.deepEqual(loop, forcedDescent(id, 70, kind, false, 70));
    assert.deepEqual(starts(forcedDescent(id, 75, kind, true, 70).timeline).map(e => e.km), [70]);
  });
  test("uheld før eller ved passagen for " + id + " (" + kind + ") fjerner afsættet", () => {
    for (const km of [55, 70]) {
      const loop = forcedDescent(id, km, kind);
      assert.deepEqual(starts(loop.timeline), []);
      assert.equal(loop.state.stage_plan_load_efforts?.[a], "save");
      assert.deepEqual(loop, forcedDescent(id, km, kind, false));
    }
  });
  test("uheld efter afsættet for " + id + " (" + kind + ") bevarer forsøget", () => {
    const loop = forcedDescent(id, 75, kind);
    assert.deepEqual(starts(loop.timeline).map(e => e.km), [70]);
    assert.equal(loop.state.stage_plan_load_efforts?.[a], "all_out");
    assert.ok(loop.timeline.findIndex(e => e.type === "incident") > loop.timeline.findIndex(e => e.type === "attack_story"));
  });
}

test("indlagte spurter før og ved afsættet afhænger ikke af den senere ordre", () => {
  function run(attack: boolean) {
    const input = descentFinale(55, 80, attack);
    input.startlist = input.startlist.filter(r => [a, b].includes(r.rider_id));
    for (const rider of input.startlist) {
      rider.abilities.descending = rider.rider_id === a ? 98 : 20;
      rider.abilities.sprint = rider.rider_id === a ? 1 : 99;
    }
    input.route.waypoints.push(...[60, 70, 75].map((km, index) => ({ kind: "sprint" as const, km, index, name: "S" })));
    return runSegmentLoop(input, { ...DEFAULT_MECHANIC_HOOKS, passages: passagesHook }).state.stage_passages!;
  }
  const control = run(false);
  const withAttack = run(true);
  assert.deepEqual(withAttack.map(p => p.km), [60, 70, 75]);
  assert.deepEqual(withAttack.slice(0, 2), control.slice(0, 2));
  assert.equal(withAttack[2].results[0].rider_id, a);
  assert.equal(control[2].results[0].rider_id, b);
});

test("hjælperen betaler og kaptajnen får læ indtil de skilles", () => {
  const helper = "t0r2";
  function run(attack: boolean) {
    const input = descentFinale(55, 80, attack);
    input.startlist = input.startlist.filter(r => [a, helper].includes(r.rider_id));
    let before = 0;
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        const result = teamPlayHook(state, ctx);
        if (ctx.segment.kind === "flat") before = result.state.riders[a].team_cp_factor!;
        return result;
      },
    });
    return { before, captain: loop.state.riders[a].team_cp_factor!, worker: loop.state.riders[helper].team_cp_factor! };
  }
  const { before, captain, worker } = run(true);
  const control = run(false);
  assert.ok(captain > before && captain < control.captain);
  assert.ok(Math.abs(worker - control.worker) < Number.EPSILON * 2);
});

test("to ulige angribere fra samme sted beholder deres tider ved ombytning af id", () => {
  function run(strong: string, from: number) {
    const input = descentFinale(from);
    // Isolér id fra de særskilte dagsformstræk pr. rytter.
    input.tuning = { ...input.tuning, dayform: { ...input.tuning.dayform, sd: 0, jourSansPBase: 0 } };
    input.startlist = input.startlist.filter(r => [a, b].includes(r.rider_id));
    input.orders.push(stagePlanOrderFromRow("team-1", { riders: [{
      rider_id: b, plan: [{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }],
      plan_no_long_attack: [{ task: "stay_sheltered" }],
    }] }, input.rules_revision, () => true)!);
    for (const rider of input.startlist) {
      for (const key of Object.keys(rider.abilities) as (keyof typeof rider.abilities)[]) {
        rider.abilities[key] = rider.rider_id === strong ? 90 : 30;
      }
    }
    const loop = runSegmentLoop(input);
    assert.equal(starts(loop.timeline).length, 2);
    return [strong, strong === a ? b : a].map(id =>
      loop.snapshotFrontSeconds.at(-1)! + loop.state.groups.find(g => g.rider_ids.includes(id))!.gap_seconds);
  }
  for (const from of [55, 70]) {
    const times = run(a, from);
    assert.deepEqual(run(b, from), times);
    assert.ok(times[0] < times[1]);
  }
});

test("en anden rytter kan sætte af efter uheldet, men offeret deltager ikke", () => {
  const input = descentFinale(55);
  const victim = "t0r2";
  input.startlist = input.startlist.filter(r => [a, b, victim].includes(r.rider_id));
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    incidents(state, ctx) {
      if (ctx.segment.kind !== "descent") return { state, events: [] };
      return incidentHook(state, { ...ctx, rngFor: (stream, id) => () =>
        id === victim && stream !== "incident_kind" ? 0 : 0.999 });
    },
  });
  assert.equal(loop.state.riders[victim].status, "abandoned");
  assert.deepEqual(loop.timeline.filter(e => ["incident", "attack_story"].includes(e.type)).map(e => e.type),
    ["incident", "attack_story"]);
  const source = starts(loop.timeline)[0].params.reference_group_id;
  assert.deepEqual(loop.groupSnapshots.find(s => s.km === 70)?.groups.find(g => g.group_id === source)?.rider_ids, [a, b]);
});

test("den mekaniske hjælp afgøres i gruppen på uheldsstedet", () => {
  const helper = "t0r2";
  function run(km: number) {
    const input = descentFinale(55);
    input.startlist = input.startlist.filter(r => [a, b, helper].includes(r.rider_id));
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      incidents(state, ctx) {
        if (ctx.segment.kind !== "descent") return { state, events: [] };
        const values = [0, (km - 55) / 25];
        return incidentHook(state, { ...ctx, rngFor: (stream, id) => () =>
          id !== a ? 0.999 : stream === "incident" ? values.shift()! : 0 });
      },
    });
    return loop.state.stage_incidents?.[0].helper_assist;
  }
  assert.equal(run(65), true);
  assert.equal(run(75), false);
});

test("jagten henter en enlig rytter inden ordren, og hver strækning tæller én gang", () => {
  const input = descentFinale(55, 74);
  input.startlist = input.startlist.filter(r => [a, b, "t1r2", "t1r3"].includes(r.rider_id));
  for (const rider of input.startlist) {
    for (const key of Object.keys(rider.abilities) as (keyof typeof rider.abilities)[]) {
      rider.abilities[key] = rider.rider_id === a ? 15 : 95;
    }
  }
  const spans: number[][] = [];
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    breakaway(state, ctx) {
      if (ctx.segmentIndex === 0) {
        const groups = splitGroup(state.groups, state.groups[0].id, [a], {
          id: "escape", kind: "breakaway", origin: "breakaway", gapSecondsDelta: 0,
        });
        return { state: { ...state, groups: groups.map(g => g.id === "escape" ? g : { ...g, gap_seconds: 90 }) }, events: [] };
      }
      if (ctx.segment.kind === "descent") spans.push([ctx.segment.from_km, ctx.segment.to_km]);
      return breakawayHook(state, ctx);
    },
  });
  assert.deepEqual(spans, [[55, 70], [70, 74]]);
  const catchEvent = loop.timeline.find(e => e.type === "breakaway_caught");
  assert.ok(catchEvent && Number(catchEvent.params.exact_km) < 70);
  assert.deepEqual(starts(loop.timeline).map(e => e.km), [70]);
});

test("morgenudbruddet deler kun arbejdet med en rytter, mens han stadig er med", () => {
  function run(km: number, attack: boolean) {
    const input = descentFinale(55, 80, attack);
    const helper = "t2r0";
    return runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      breakaway(state, ctx) {
        if (ctx.segmentIndex !== 0) return breakawayHook(state, ctx);
        const groups = splitGroup(state.groups, state.groups[0].id, [a, b, helper], {
          id: "morning", kind: "breakaway", origin: "breakaway", gapSecondsDelta: 0,
        });
        return { state: { ...state, groups: groups.map(g => g.id === "morning" ? g : { ...g, gap_seconds: 400 }) }, events: [] };
      },
      incidents(state, ctx) {
        if (ctx.segment.kind !== "descent") return { state, events: [] };
        return incidentHook(state, { ...ctx, rngFor: (stream, id) => {
          const values = [0, (km - 55) / 25];
          return () => id !== helper || stream === "incident_kind" ? 0.999 : values.shift() ?? 0;
        } });
      },
    });
  }
  for (const attack of [false, true]) {
    const rows = [55, 56, 70, 79].map(km => run(km, attack));
    for (const loop of rows) {
      assert.equal(loop.state.riders.t2r0.status, "abandoned");
      assert.equal(starts(loop.timeline).length, attack ? 1 : 0);
      assert.ok(loop.timeline.every(e => e.type !== "breakaway_survived" || e.km === 80));
    }
    const before = rows.map(r => r.state.riders.t2r0.team_cp_factor ?? 1);
    const stayed = rows.map(r => r.state.riders[b].team_cp_factor ?? 1);
    assert.ok(before[0] > before[1] && before[1] > before[2] && before[2] > before[3]);
    assert.ok(stayed[1] < stayed[3]);
  }
});

test("en allerede indhentet udbryder kan ikke vinde den tidligere spurt som solorytter", () => {
  const input = descentFinale(55, 74);
  input.startlist = input.startlist.filter(r => [a, b, "t1r2", "t1r3"].includes(r.rider_id));
  for (const rider of input.startlist) {
    for (const key of Object.keys(rider.abilities) as (keyof typeof rider.abilities)[]) {
      rider.abilities[key] = rider.rider_id === a ? 15 : 95;
    }
  }
  input.route.waypoints.push(...[56, 69.9].map((km, index) => ({ kind: "sprint" as const, km, index, name: "S" })));
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS, passages: passagesHook,
    breakaway(state, ctx) {
      if (ctx.segmentIndex === 0) {
        const groups = splitGroup(state.groups, state.groups[0].id, [a], {
          id: "escape", kind: "breakaway", origin: "breakaway", gapSecondsDelta: 0,
        });
        return { state: { ...state, groups: groups.map(g => g.id === "escape" ? g : { ...g, gap_seconds: 90 }) }, events: [] };
      }
      return breakawayHook(state, ctx);
    },
  });
  const catchEvent = loop.timeline.find(e => e.type === "breakaway_caught");
  assert.ok(catchEvent && Number(catchEvent.params.exact_km) > 56 && Number(catchEvent.params.exact_km) < 69.9);
  assert.deepEqual(loop.state.stage_passages?.map(p => p.km), [56, 69.9]);
  assert.equal(loop.state.stage_passages![0].results[0].rider_id, a);
  assert.notEqual(loop.state.stage_passages![1].results[0].rider_id, a);
  assert.equal(loop.timeline.filter(e => e.type === "breakaway_caught").length, 1);
  assert.deepEqual(starts(loop.timeline).map(e => e.km), [70]);
});

test("en angriber i morgenudbruddet betaler for arbejdet før afsættet på målnedkørslen", () => {
  const input = descentFinale(55);
  const work: { from: number; to: number; captain: boolean; other: boolean }[] = [];
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    breakaway(state, ctx) {
      if (ctx.segmentIndex === 0) {
        const groups = splitGroup(state.groups, state.groups[0].id, [a, b, "t2r0"], {
          id: "morning", kind: "breakaway", origin: "breakaway", gapSecondsDelta: 0,
        });
        return { state: { ...state, groups: groups.map(g => g.id === "morning" ? g : { ...g, gap_seconds: 400 }) }, events: [] };
      }
      const result = breakawayHook(state, ctx);
      const paid = (id: string) => (result.state.riders[id].team_cp_factor ?? 1) < (state.riders[id].team_cp_factor ?? 1);
      work.push({ from: ctx.segment.from_km, to: ctx.segment.to_km, captain: paid(a), other: paid(b) });
      return result;
    },
  });
  assert.deepEqual(starts(loop.timeline).map(e => e.params.rider_id), [a]);
  assert.deepEqual(loop.timeline.filter(e => e.type === "breakaway_survived").map(e => e.km), [80]);
  assert.deepEqual(work, [
    { from: 55, to: 70, captain: true, other: true },
    { from: 70, to: 80, captain: false, other: true },
  ]);
});

test("finale på flad vej: eksisterende grænser på begge sider tæller én gang, ellers deles ved punktet", () => {
  for (const [boundary, passage] of [[149.98, 150], [149.995, 150], [150, 150], [150.005, 150.01], [150.02, 150]]) {
    const input = descentFinale(55);
    input.route.distance_km = 160;
    input.route.finale_type = null;
    input.route.segments = [
      { kind: "flat", from_km: 0, to_km: boundary },
      { kind: "flat", from_km: boundary, to_km: 160 },
    ];
    input.route.waypoints[0].km = 160;
    const attempts = starts(runSegmentLoop(input).timeline);
    assert.deepEqual(attempts.map(e => [e.params.rider_id, e.params.exact_km]), [[a, passage]], "grænse " + boundary);
  }
});

test("en allerede valgt rutegrænse lige efter finalepunktet kan bruges", () => {
  const input = descentFinale(55);
  input.route.distance_km = 160;
  input.route.segments = [
    { kind: "flat", from_km: 0, to_km: 150.01 },
    { kind: "descent", from_km: 150.01, to_km: 160, technicality: 1 },
  ];
  input.route.waypoints[0].km = 160;
  assert.deepEqual(starts(runSegmentLoop(input).timeline).map(e => e.km), [150.01]);
});

for (const [close, km] of [[false, 55], [true, 55], [false, 70], [true, 70]] as const) {
  test("et stop ved " + km + " kan hentes mod nærmeste gruppe efter andres afsæt, tæt løb: " + close, () => {
    const input = descentFinale(55);
    const victim = "t0r2";
    if (close) {
      for (const rider of input.startlist) {
        for (const key of Object.keys(rider.abilities) as (keyof typeof rider.abilities)[]) {
          rider.abilities[key] = rider.rider_id === a ? 96 : 40;
        }
      }
    }
    let checked = false;
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      incidents(state, ctx) {
        if (ctx.segment.kind !== "descent") return { state, events: [] };
        return incidentHook(state, { ...ctx, rngFor: (stream, id) => {
          const values = [0, (km - 55) / 25];
          return () => id !== victim ? 0.999 : stream === "incident" ? values.shift()! : 0;
        } });
      },
      finale(state, ctx) {
        checked = true;
        assert.equal(ctx.sharedGroupTime?.incidentCursor, 0);
        assert.equal(state.stage_incidents?.length, 1);
        return { state, events: [] };
      },
    });
    assert.ok(checked);
    const hit = loop.state.stage_incidents![0];
    assert.ok(hit.helper_assist && hit.time_loss_seconds);
    assert.equal(hit.km, km);
    assert.equal(starts(loop.timeline).length, 1);
    const group = loop.state.groups.find(g => g.rider_ids.includes(victim))!;
    if (km === 55) {
      // Med jagt allerede før afsættet når offeret helt op til angriberen.
      const atLine = loop.groupSnapshots.find(s => s.km === 70)!.groups.find(g => g.rider_ids.includes(victim))!;
      assert.ok(atLine.gap_seconds > 0 && atLine.gap_seconds < hit.time_loss_seconds);
      assert.deepEqual(group.rider_ids.slice().sort(), [a, victim].sort());
      assert.equal(loop.state.riders[victim].time_seconds, loop.state.riders[a].time_seconds);
      assert.equal(loop.state.incident_chasers?.[victim], undefined);
      return;
    }
    const nearest = Math.max(...loop.state.groups.filter(g => g !== group).map(g => g.gap_seconds));
    assert.ok(group.gap_seconds > nearest);
    assert.ok(group.gap_seconds - nearest < hit.time_loss_seconds);
    if (close) assert.ok(group.gap_seconds < hit.time_loss_seconds);
  });
}

test("et afvist forsøg bevarer hjælpen og rækkefølgen ved flere uheld", () => {
  function run(attack: boolean) {
    const input = descentFinale(55, 80, attack);
    input.startlist = frozenField().map(r => ({ ...r, role: r.rider_id === "t0r2" ? "helper" as const : "free_role" as const }));
    input.startlist = input.startlist.filter(r => r.rider_id === b || !r.rider_id.startsWith("t1r"));
    return runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      teamPlay(state, ctx) {
        if (ctx.segmentIndex !== 0) return { state, events: [] };
        const groups = splitGroup(state.groups, state.groups[0].id, [a], { id: "rear", kind: "solo", gapSecondsDelta: 100 });
        return { state: { ...state, groups }, events: [] };
      },
      incidents(state, ctx) {
        if (ctx.segment.kind !== "descent") return { state, events: [] };
        return incidentHook(state, { ...ctx, rngFor: (stream, id) => {
          const values = id === "t0r2" || id === b ? [0, id === b ? 0.2 : 0.8] : [];
          return () => stream === "incident" ? values.shift() ?? 0.999 : 0;
        } });
      },
    });
  }
  const control = run(false);
  assert.equal(control.state.stage_incidents?.length, 2);
  assert.ok(control.state.stage_incidents?.find(i => i.rider_id === b)?.helper_assist);
  assert.deepEqual(run(true), control);
});

test("en spurt før et styrt beholdes også når en anden angriber senere", () => {
  function run(attack: boolean) {
    const input = descentFinale(55, 80, attack);
    const victim = "t0r2";
    input.startlist = input.startlist.filter(r => [a, b, victim].includes(r.rider_id));
    input.route.waypoints.push(...[60, 70].map((km, index) => ({ kind: "sprint" as const, km, index, name: "S" })));
    return runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      passages: passagesHook,
      incidents(state, ctx) {
        if (ctx.segment.kind !== "descent") return { state, events: [] };
        return incidentHook(state, { ...ctx, rngFor: (stream, id) => {
          const values = [0, (65 - 55) / 25];
          return () => id !== victim || stream === "incident_kind" ? 0.999 : values.shift() ?? 0;
        } });
      },
    });
  }
  const control = run(false);
  const launch = run(true);
  assert.equal(starts(launch.timeline).length, 1);
  assert.deepEqual(launch.state.stage_passages, control.state.stage_passages);
  const [before, after] = launch.state.stage_passages!;
  assert.ok(before.results.some(r => r.rider_id === "t0r2"));
  assert.ok(!after.results.some(r => r.rider_id === "t0r2"));
});

test("en teknisk nedkørsel har ét uheldsloft og ét opgør, også ved sent tidstab", () => {
  const input = descentFinale(55);
  input.route.segments[1] = { kind: "descent", from_km: 55, to_km: 80, technicality: 3 };
  const victim = "t0r2";
  for (const r of input.startlist) r.abilities.descending = r.rider_id === victim ? 99 : 20;
  const rear = [victim, "t0r3", "t0r4"];
  const calls: string[] = [];
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    teamPlay(state, ctx) {
      if (ctx.segmentIndex !== 0) return { state, events: [] };
      const groups = splitGroup(state.groups, state.groups[0].id, rear, { id: "rear", kind: "chase", gapSecondsDelta: 100 });
      return { state: { ...state, groups }, events: [] };
    },
    descent(state, ctx) {
      calls.push("M3");
      const values = [0, (75 - 55) / 25];
      return descentHook(state, { ...ctx, rngFor: (stream, id) => () =>
        stream === "descent_incident" && id === victim ? values.shift()! : 0.999 });
    },
    incidents(state, ctx) {
      if (ctx.segment.kind !== "descent") return { state, events: [] };
      calls.push("M10");
      return incidentHook(state, { ...ctx, rngFor: () => () => assert.fail("uheldsloftet skal allerede være brugt") });
    },
  });
  assert.deepEqual(calls, ["M3", "M10"]);
  assert.equal(starts(loop.timeline).length, 1);
  assert.deepEqual(loop.state.stage_incidents?.map(i => [i.km, i.outcome]), [[75, "time_loss"]]);
  const solo = loop.state.groups.find(g => g.rider_ids.includes(victim))!;
  const book = loop.state.finish_descent_regroup!;
  assert.ok(book.rear.closedSeconds > 0);
  assert.deepEqual(book[solo.id], book.rear);
});

test("samling efter en stigning giver to ens angribere i baggruppen samme tid", () => {
  const input = descentFinale(55);
  input.route.segments[0] = { kind: "climb", from_km: 0, to_km: 55, category: "1", avg_gradient: 5, top_elevation_m: 1500 };
  input.tuning = { ...input.tuning, dayform: { ...input.tuning.dayform, sd: 0, jourSansPBase: 0 } };
  input.orders.push(stagePlanOrderFromRow("team-1", { riders: [{
    rider_id: b, plan: [{ task: "stay_sheltered" }, { task: "attack", from: { at: "finale" } }],
    plan_no_long_attack: [{ task: "stay_sheltered" }],
  }] }, input.rules_revision, () => true)!);
  const captain = input.startlist.find(r => r.rider_id === a)!;
  input.startlist.find(r => r.rider_id === b)!.abilities = { ...captain.abilities };
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    teamPlay(state, ctx) {
      if (ctx.segmentIndex !== 0) return { state, events: [] };
      const groups = splitGroup(state.groups, state.groups[0].id, [a, b], { id: "rear", kind: "chase", gapSecondsDelta: 60 });
      return { state: { ...state, groups }, events: [] };
    },
  });
  assert.equal(starts(loop.timeline).length, 2);
  assert.equal(loop.state.riders[a].time_seconds, loop.state.riders[b].time_seconds);
  assert.ok(loop.state.groups.find(g => g.rider_ids.includes(a))!.gap_seconds > 0);
});

test("#6486 kan samle en solorytter med fronten før afsættet, også ud over #6200", () => {
  const input = descentFinale(55);
  input.route.segments[0] = { kind: "climb", from_km: 0, to_km: 55, category: "1", avg_gradient: 5, top_elevation_m: 1500 };
  input.startlist = input.startlist.filter(r => [a, b].includes(r.rider_id));
  const gap = 4;
  const loop = runSegmentLoop(input, {
    ...DEFAULT_MECHANIC_HOOKS,
    descent: descentHook,
    teamPlay(state, ctx) {
      if (ctx.segmentIndex !== 0) return { state, events: [] };
      const groups = splitGroup(state.groups, state.groups[0].id, [a], { id: "rear", kind: "chase", gapSecondsDelta: gap });
      return { state: { ...state, groups }, events: [] };
    },
  });
  assert.deepEqual(starts(loop.timeline).map(e => e.km), [70]);
  assert.equal(loop.groupSnapshots.find(s => s.km === 70)?.groups.length, 1);
  assert.ok(gap > finishDescentChaseCapSeconds(gap, 25));
  assert.deepEqual(loop.state.finish_descent_regroup?.rear, { topGapSeconds: gap, closedSeconds: gap });
});

for (const variant of ["angreb", "afvist", "ingen"] as const) {
  test("en udgået hjælper giver kun læ og betaler kun frem til uheldet, " + variant, () => {
    const helper = "t0r2";
    function run(km: number) {
      const input = descentFinale(55, 80, variant !== "ingen");
      const participants = variant === "angreb" ? [a, b, helper] : [a, helper];
      input.startlist = input.startlist.filter(r => participants.includes(r.rider_id));
      let before: number[] = [];
      const loop = runSegmentLoop(input, {
        ...DEFAULT_MECHANIC_HOOKS,
        teamPlay(state, ctx) {
          const result = teamPlayHook(state, ctx);
          if (ctx.segmentIndex === 0) before = [a, helper].map(id => result.state.riders[id].team_cp_factor!);
          return result;
        },
        incidents(state, ctx) {
          if (ctx.segment.kind !== "descent") return { state, events: [] };
          return incidentHook(state, { ...ctx, rngFor: (stream, id) => {
            const values = [0, (km - 55) / 25];
            return () => id !== helper || stream === "incident_kind" ? 0.999 : values.shift() ?? 0;
          } });
        },
      });
      assert.equal(loop.state.riders[helper].status, "abandoned");
      assert.equal(starts(loop.timeline).length, variant === "angreb" ? 1 : 0);
      return [a, helper].map((id, i) => loop.state.riders[id].team_cp_factor! - before[i]);
    }
    assert.deepEqual(run(55), [0, 0]);
    const [shelter, work] = run(60);
    const [fullShelter, fullWork] = run(70);
    assert.ok(0 < shelter && shelter < fullShelter);
    assert.ok(fullWork < work && work < 0);
  });
}

test("en defekt kan hentes før afsættet, men ikke hvis den sker på stedet", () => {
  function run(km: number) {
    const input = descentFinale(45);
    input.startlist = input.startlist.filter(r => [a, "t0r2"].includes(r.rider_id));
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      incidents(state, ctx) {
        if (ctx.segment.kind !== "descent") return { state, events: [] };
        return incidentHook(state, { ...ctx, rngFor: (stream, id) => {
          const values = [0, (km - 45) / 35];
          return () => id !== a ? 0.999 : stream === "incident" ? values.shift()! : 0;
        } });
      },
    });
    assert.ok(loop.state.stage_incidents?.[0].helper_assist);
    if (km === 45) assert.equal(loop.state.incident_chasers?.[a], undefined);
    return starts(loop.timeline).map(e => e.km);
  }
  assert.deepEqual(run(45), [70]);
  assert.deepEqual(run(70), []);
});

for (const descentCrash of [false, true]) {
  test("senere uheld fjerner ikke hjælpen ved en tidligere defekt efter afsættet, M3: " + descentCrash, () => {
    const input = descentFinale(55);
    const helper = "t0r2";
    input.startlist = frozenField().filter(r => r.rider_id === b || !r.rider_id.startsWith("t1r"))
      .map(r => ({ ...r, role: r.rider_id === helper ? "helper" as const : "free_role" as const }));
    if (descentCrash) {
      input.route.segments[1] = { kind: "descent", from_km: 55, to_km: 80, technicality: 3 };
      for (const rider of input.startlist) rider.abilities.descending = rider.rider_id === helper ? 99 : 20;
    }
    const rngFor: RngForFn = (name, id) => {
      const selected = id === b && name === "incident" ||
        id === helper && name === (descentCrash ? "descent_incident" : "incident");
      const values = selected ? [0, ((id === b ? 72 : 76) - 55) / 25] : [];
      return () => values.shift() ?? (name === "incident" || name.startsWith("descent_incident") ? 0.999 : 0);
    };
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      descent: (state, ctx) => descentHook(state, { ...ctx, rngFor }),
      incidents: (state, ctx) => ctx.segment.kind === "descent" ? incidentHook(state, { ...ctx, rngFor }) : { state, events: [] },
    });
    assert.equal(starts(loop.timeline).length, 1);
    assert.deepEqual(loop.state.stage_incidents?.map(i => [i.rider_id, i.km, i.kind]),
      [[b, 72, "mechanical"], [helper, 76, descentCrash ? "crash" : "mechanical"]]);
    assert.ok(loop.state.stage_incidents?.[0].helper_assist);
    assert.deepEqual(loop.timeline.filter(e => e.type === "incident").map(e => e.km), [72, 76]);
  });
}

test("i morgenudbruddet betaler en hjulfølger ikke også for en føring", () => {
  function run(follow: boolean, enabled = true, dropped = false) {
    const input = local();
    input.attack_launch_8828 = enabled;
    if (follow) input.follow_wheel_8828 = wheel;
    const turns: { km: number; attacker: boolean; follower: boolean; other: boolean }[] = [];
    const loop = runSegmentLoop(input, {
      ...DEFAULT_MECHANIC_HOOKS,
      climbSelection(state, ctx) {
        if (!dropped || ctx.segmentIndex !== 1) return { state, events: [] };
        const group = state.groups.find(g => g.rider_ids.includes(b))!;
        assert.deepEqual(group.rider_ids, [a, b]);
        const groups = splitGroup(state.groups, group.id, [a], { id: "dropped", kind: "solo", gapSecondsDelta: 30 });
        return { state: { ...state, groups }, events: [] };
      },
      breakaway(state, ctx) {
        if (ctx.segmentIndex === 0) {
          const groups = splitGroup(state.groups, state.groups[0].id, [a, b, "t0r2", "t1r2"], {
            id: "morning", kind: "breakaway", origin: "breakaway", gapSecondsDelta: 0,
          });
          return { state: { ...state, groups: groups.map(g => g.id === "morning" ? g : { ...g, gap_seconds: 400 }) }, events: [] };
        }
        const result = breakawayHook(state, ctx);
        const paid = (id: string) => (result.state.riders[id].team_cp_factor ?? 1) < (state.riders[id].team_cp_factor ?? 1);
        turns.push({ km: ctx.segment.from_km, attacker: paid(a), follower: paid(b), other: paid("t0r2") });
        return result;
      },
    });
    return { loop, turns };
  }
  const { loop, turns } = run(true);
  assert.deepEqual(turns[0], { km: 30, attacker: true, follower: false, other: true });
  assert.ok(turns.some(t => t.km > 40 && t.follower));
  assert.deepEqual(starts(loop.timeline).map(e => [e.km, e.params.rider_id]), [[30, a], [40, b]]);
  assert.ok(!loop.timeline.some(e => e.type === "own_riders_ahead"));
  assert.equal(loop.state.own_rider_ahead_teams, undefined);
  assert.equal(run(true, true, true).turns[0].follower, false);
  assert.ok(run(false).turns[0].follower);
  assert.deepEqual(run(true, false), run(false, false));
});

test("en defekt efter et genåbnet hul bevarer samlingen fra sidste top", () => {
  const input = descentFinale(55);
  const { state } = runSegmentLoop(input);
  const summit = splitGroup(state.groups, state.groups.find(g => g.rider_ids.includes(b))!.id, [b],
    { id: "rear", kind: "solo", gapSecondsDelta: 30 });
  const prior = { topGapSeconds: summit.find(g => g.id === "rear")!.gap_seconds, closedSeconds: 20 };
  const hit = applyHits8828({ ...state, groups: summit, finish_descent_regroup: { rear: prior } }, [{
    riderId: b, soloId: "stopped", km: 75, abandonedGap: 0,
    resolve: () => ({ kind: "mechanical", outcome: "time_loss", severity: null, injuryDays: null, timeLossSeconds: 25, helperAssist: false }),
  }], Object.fromEntries(input.startlist.map(r => [r.rider_id, r])), false, summit);
  assert.deepEqual(hit.state.finish_descent_regroup?.stopped, prior);
});
