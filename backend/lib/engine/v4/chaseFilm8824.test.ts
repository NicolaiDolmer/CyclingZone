import test from "node:test";
import assert from "node:assert/strict";
import { routeFromStageProfileRow } from "./adapters/routeAdapter.ts";
import { simulateStageV4 } from "./index.ts";
import { frozenField, frozenStages } from "./testUtils/oldRevisionDigests6199.ts";
import { RACE_V4_TUNING } from "./tuning.ts";
import { chaseFilmEvents8824 } from "./mechanics/chaseFilm8824.ts";
import type { ChaseEvidence8824, SegmentGroupSnapshot, StageInput, TimelineEvent } from "./types.ts";

function input(): StageInput {
  const row = frozenStages().find(r => r.profile_type === "hilly")!;
  return {
    route: routeFromStageProfileRow(row as Parameters<typeof routeFromStageProfileRow>[0]),
    startlist: frozenField(), orders: [], seed: "8824-0", tuning: RACE_V4_TUNING,
    rules_revision: "s5_profiles_v3", hilly_selection_8799: true, chase_evidence_8824: true,
  };
}

test("den lokale film kræver begge tilvalg og ændrer kun loggen", () => {
  const base = input();
  const off = simulateStageV4(base);
  const on = { ...base, chase_film_8824: true } as const;
  assert.deepEqual(simulateStageV4({ ...on, chase_evidence_8824: null }), off);
  const after = simulateStageV4(on);
  const events = after.timeline.events;
  const lines = events.filter(e => e.type === "valley_chase_8824");
  assert.ok(lines.length);
  assert.deepEqual({ ...after, timeline: { ...after.timeline, events: events.filter(e => e.type !== "valley_chase_8824") } }, off);
  assert.deepEqual(simulateStageV4(on), after);
  for (const e of lines) {
    assert.equal(e.params.exact_km, e.km);
    assert.ok(after.groupSnapshots.some(s => s.km === e.km));
    assert.ok(!("exact_time" in e.params));
    assert.ok(Array.isArray(e.params.rider_ids) && e.params.rider_ids.length > 0);
    assert.doesNotMatch(JSON.stringify(e), /tactic|order|effort|entry_time|reserve|energy|wprime|intensity|load|budget/);
  }
});

test("kun dokumenteret klassementstrussel på etapeløb, aldrig neutral hjælp eller endagsløb", () => {
  const start: TimelineEvent = { type: "gc_reaction", km: 22, params: {
    status: "started", reason: "leader_at_risk", protected_rider_id: "captain", rider_ids: ["rival"],
  } };
  const neutral = { ...start, params: { ...start.params, reason: "winner_ahead" } };
  const stop = { ...start, params: { ...start.params, status: "stopped" } };
  const events = [start, neutral, stop];
  assert.deepEqual(chaseFilmEvents8824(events, [], [], false), events);
  const marked = chaseFilmEvents8824(events, [], [], true);
  assert.equal(marked[0].params.chase_report, true);
  assert.equal(start.params.chase_report, undefined);
  assert.deepEqual(marked.slice(1), [neutral, stop]);
});

test("en gruppe mellem jæger og mål ved én af passagerne afbryder udviklingen", () => {
  const observation: ChaseEvidence8824 = {
    from_km: 40, to_km: 50, segment_index: 1,
    turns: [{ role: "chase", rider_id: "a", team_id: "t", group_id: "chase", entry_time_seconds: 300, ahead_group_id: "target" }],
    gaps: [{ group_id: "chase", ahead_group_id: "target", from_gap_seconds: 12, to_gap_seconds: 8, trend: "narrowing" }],
  };
  const point = (km: number, between: boolean): SegmentGroupSnapshot => {
    const groups: SegmentGroupSnapshot["groups"] = [
      { group_id: "target", gap_seconds: 3, rider_ids: ["b"], kind: "solo" },
      { group_id: "chase", gap_seconds: km === 40 ? 15 : 11, rider_ids: ["a"], kind: "chase" },
      { group_id: "break", gap_seconds: between ? 7 : 0, rider_ids: ["c"], kind: "breakaway" },
    ];
    return { km, groups };
  };
  for (const [first, last] of [[false,false],[true,false],[false,true]]) {
    const [line] = chaseFilmEvents8824([], [observation], [point(40, first), point(50, last)], false);
    assert.deepEqual(line.params.rider_ids, ["a"]);
    assert.equal(line.params.to_gap_seconds, first || last ? undefined : 8);
    assert.equal(line.params.front_gap_seconds, first || last ? undefined : 11);
  }
});

test("arbejdet er først kendt, når den sidste førende rytter har passeret målepunktet", () => {
  const observation: ChaseEvidence8824 = {
    from_km: 40, to_km: 50, segment_index: 1, gaps: [],
    turns: ["a", "b"].map(rider_id => ({ role: "chase" as const, rider_id, team_id: "t", group_id: "chase", entry_time_seconds: 300, ahead_group_id: "target" })),
  };
  const end: SegmentGroupSnapshot = { km: 50, groups: [
    { group_id: "chase", rider_ids: ["a"], gap_seconds: 10, kind: "chase" },
    { group_id: "behind", rider_ids: ["b"], gap_seconds: 21.5, kind: "solo" },
  ] };
  const project = (front: number[], groups = end.groups) =>
    chaseFilmEvents8824([], [observation], [{ km: 40, groups: [] }, { ...end, groups }], false, front)[0].params;
  const clocks = [300, 450.25];
  assert.equal(project(clocks).known_time, 471.75);
  assert.equal(project(clocks).exact_time, undefined);
  assert.equal(project(clocks, [...end.groups].reverse()).known_time, 471.75);
  assert.equal(project(clocks, [end.groups[0]]).known_time, undefined);
  assert.equal(project(clocks, [...end.groups, end.groups[1]]).known_time, undefined);
  assert.equal(project(clocks, [end.groups[0], { ...end.groups[1], gap_seconds: -1 }]).known_time, undefined);
  for (const front of [[], [300, NaN], [300, -1]]) assert.equal(project(front).known_time, undefined);
});

test("et ekstra målepunkt midt på en nedkørsel flytter ikke jagtens målepunkter", () => {
  const observation: ChaseEvidence8824 = {
    from_km: 73, to_km: 80, segment_index: 1,
    turns: [{ role: "chase", rider_id: "a", team_id: "t", group_id: "chase", entry_time_seconds: 300, ahead_group_id: "target" }],
    gaps: [{ group_id: "chase", ahead_group_id: "target", from_gap_seconds: 12, to_gap_seconds: 8, trend: "narrowing" }],
  };
  const point = (km: number, gap: number): SegmentGroupSnapshot => ({ km, groups: [
    { group_id: "target", gap_seconds: 0, rider_ids: ["b"], kind: "solo" },
    { group_id: "chase", gap_seconds: gap, rider_ids: ["a"], kind: "chase" },
  ] });
  const plain = chaseFilmEvents8824([], [observation], [point(73, 12), point(80, 8)], false, [300, 450]);
  const split = chaseFilmEvents8824([], [observation], [point(70, 14), point(73, 12), point(80, 8)], false, [200, 300, 450]);
  assert.equal(plain[0].params.known_time, 458);
  assert.equal(plain[0].params.to_gap_seconds, 8);
  assert.deepEqual(split, plain);
  // Et afsæt helt øverst på næste nedkørsel kan have samme afrundede kilometer som stykkets slutning.
  assert.deepEqual(chaseFilmEvents8824([], [observation], [point(73, 12), point(80, 8), point(80, 5)], false, [300, 450, 451]), plain);
});
