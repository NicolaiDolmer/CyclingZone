import test from "node:test";
import assert from "node:assert/strict";
import { chaseEvidence8824 } from "./chaseEvidence8824.ts";
import type { RaceGroup } from "../types.ts";
import type { ValleyChase7645 } from "./timeModel.ts";

function group(id: string, gap_seconds: number, ...rider_ids: string[]): RaceGroup {
  return { id, gap_seconds, rider_ids, kind: "peloton", cohesion: 1 };
}

const front = group("F", 0, "a", "b");
const behind = group("G", 14, "c", "d", "e");
const third = group("H", 23, "f");
const entrants = {
  a: { team_id: "A" }, b: { team_id: "A" }, c: { team_id: "C" },
  d: { team_id: "D" }, e: { team_id: "D" }, f: { team_id: "E" },
};
const first: ValleyChase7645 = {
  groupId: "G", workerIds: ["c", "d", "e"], teamIds: ["C", "D"],
  closedSeconds: 0, heldSeconds: 0,
  assignment: { aheadGroupId: "F", frontGroupId: "F", holderIds: ["a", "b"] },
};
const input = {
  segmentIndex: 1, segment: { from_km: 5, to_km: 7 }, entrants, chases: [first],
  workedAtFront: new Map([["a", "F"], ["b", "G"], ["c", "G"], ["d", "G"], ["f", "H"]]),
  entry: { groups: [front, behind], frontSeconds: 90 },
  exit: { groups: [front, behind], frontSeconds: 200 },
};

test("#8824: samme faktiske føringer ved faldende, uændret og voksende afstand", () => {
  for (const [gap, trend] of [[10, "narrowing"], [14, "stable"], [21, "widening"]] as const) {
    const exit = { ...input.exit, groups: [{ ...behind, gap_seconds: gap }, front] };
    // Hele det tilladte output: ingen ordrer, kræfter, forudsagte sekunder eller andre deltagere.
    assert.deepEqual(chaseEvidence8824({ ...input, exit }), {
      segment_index: 1, from_km: 5, to_km: 7,
      turns: [
        { role: "defend", entry_time_seconds: 90, rider_id: "a", team_id: "A", group_id: "F", behind_group_ids: ["G"] },
        { role: "chase", entry_time_seconds: 104, rider_id: "c", team_id: "C", group_id: "G", ahead_group_id: "F" },
        { role: "chase", entry_time_seconds: 104, rider_id: "d", team_id: "D", group_id: "G", ahead_group_id: "F" },
      ],
      gaps: [{ group_id: "G", ahead_group_id: "F", from_gap_seconds: 14, to_gap_seconds: gap, trend }],
    });
  }
});

test("#8824: flere mål giver ét forsvar, jagten måles mod nærmeste gruppe", () => {
  const second = { ...first, groupId: "H", workerIds: ["f"], teamIds: ["E"],
    assignment: { aheadGroupId: "G", frontGroupId: "F", holderIds: ["a"] } };
  const evidence = chaseEvidence8824({
    ...input, chases: [first, second],
    entry: { ...input.entry, groups: [front, behind, third] },
    exit: { ...input.exit, groups: [front, { ...behind, gap_seconds: 10 }, { ...third, gap_seconds: 21 }] },
  });
  assert.deepEqual(evidence?.turns.filter(t => t.role === "defend"), [
    { role: "defend", entry_time_seconds: 90, rider_id: "a", team_id: "A", group_id: "F", behind_group_ids: ["G", "H"] },
  ]);
  assert.deepEqual(evidence?.gaps.filter(g => g.group_id === "H"), [
    { group_id: "H", ahead_group_id: "G", from_gap_seconds: 9, to_gap_seconds: 11, trend: "widening" },
    { group_id: "H", ahead_group_id: "F", from_gap_seconds: 23, to_gap_seconds: 21, trend: "narrowing" },
  ]);
});

test("#8824: fusion, split, frontskift, skiftet eller manglende reference afbryder sammenligningen", () => {
  for (const groups of [
    [group("F", 0, "a", "b", "c", "d", "e")],
    [front, group("G", 14, "c", "d"), group("I", 18, "e")],
    [group("F", 0, "a"), behind],
    [group("I", 0, "z"), { ...front, gap_seconds: 5 }, behind],
    [front, group("I", 5, "z"), behind],
    [behind],
  ]) {
    const result = chaseEvidence8824({ ...input, exit: { ...input.exit, groups } });
    assert.ok(result?.turns.length);
    assert.deepEqual(result.gaps, [{ group_id: "G", ahead_group_id: "F", from_gap_seconds: 14, to_gap_seconds: null, trend: null }]);
  }
});

test("#8824: ingen navne på hensigt alene, forsvar uden jagt kan dokumenteres", () => {
  assert.equal(chaseEvidence8824({ ...input, workedAtFront: new Map() }), null);
  assert.equal(chaseEvidence8824({ ...input, chases: [] }), null);
  assert.equal(chaseEvidence8824({ ...input, workedAtFront: new Map([["c", "G"]]), entrants: {} }), null);
  assert.equal(chaseEvidence8824({ ...input, workedAtFront: new Map([["f", "G"]]), chases: [{ ...first, workerIds: ["f"] }] }), null);
  const defense = chaseEvidence8824({ ...input, workedAtFront: new Map([["a", "F"]]) });
  assert.deepEqual(defense?.turns.map(t => t.role), ["defend"]);
  const single = chaseEvidence8824({ ...input, entry: { ...input.entry, frontSeconds: NaN } });
  assert.deepEqual(single?.gaps, [{ group_id: "G", ahead_group_id: "F", from_gap_seconds: null, to_gap_seconds: 14, trend: null }]);
});
