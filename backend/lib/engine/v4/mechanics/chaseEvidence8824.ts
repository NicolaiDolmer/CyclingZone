import { compareIds } from "../../../compareIds.ts";
import { round2 } from "../timeline.ts";
import type { ChaseEvidence8824, Entrant, RaceGroup, Segment, ValleyGap8824, ValleyTurn8824 } from "../types.ts";
import { isEscapeGroupV3, type ValleyChase7645 } from "./timeModel.ts";

type Passage = {
  groups: readonly RaceGroup[];
  frontSeconds: number;
};

function orderedGroups(passage: Passage): RaceGroup[] {
  return passage.groups.filter(g => !isEscapeGroupV3(g))
    .sort((a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id));
}

function sameGroup(a: RaceGroup | undefined, b: RaceGroup | undefined): boolean {
  if (!a || !b || a.id !== b.id || a.rider_ids.length !== b.rider_ids.length) return false;
  const members = new Set(a.rider_ids);
  return b.rider_ids.every(id => members.has(id));
}

// Brug de to passagetider ved samme sted. Tempoets forslag er ikke en måling.
function separation(frontSeconds: number, group?: RaceGroup, ahead?: RaceGroup): number | null {
  if (!group || !ahead) return null;
  const gap = (frontSeconds + group.gap_seconds) - (frontSeconds + ahead.gap_seconds);
  return Number.isFinite(gap) && gap >= 0 ? round2(gap) : null;
}

export function chaseEvidence8824(input: {
  segment: Pick<Segment, "from_km" | "to_km">;
  segmentIndex: number;
  chases: readonly ValleyChase7645[];
  entrants: Readonly<Record<string, Pick<Entrant, "team_id">>>;
  workedAtFront: ReadonlyMap<string, string>;
  entry: Passage;
  exit: Passage;
}): ChaseEvidence8824 | null {
  const { entry, exit, workedAtFront, entrants, segment } = input;
  const start = orderedGroups(entry);
  const end = orderedGroups(exit);
  const turns = new Map<string, ValleyTurn8824>();
  const gaps: ValleyGap8824[] = [];

  function observe(groupId: string, aheadId: string, role: ValleyTurn8824["role"]) {
    if (gaps.some(g => g.group_id === groupId && g.ahead_group_id === aheadId)) return;
    const group = start.find(g => g.id === groupId);
    const ahead = start.find(g => g.id === aheadId);
    const next = end.find(g => g.id === groupId);
    // Jagten retter sig mod nærmeste gruppe foran. Forsvaret køres i dalens forgruppe.
    const reference = role === "chase" ? end[end.findIndex(g => g.id === groupId) - 1] : end[0];
    const comparable = sameGroup(group, next) && sameGroup(ahead, reference) && sameGroup(start[0], end[0]);
    const from = separation(entry.frontSeconds, group, ahead);
    const to = comparable ? separation(exit.frontSeconds, next, reference) : null;
    gaps.push({
      group_id: groupId, ahead_group_id: aheadId, from_seconds: from, to_seconds: to,
      trend: from === null || to === null ? null : to < from ? "narrowing" : to > from ? "widening" : "stable",
    });
  }

  for (const { groupId, workerIds, assignment } of input.chases) {
    if (!assignment) continue;
    const { aheadGroupId, frontGroupId, holderIds } = assignment;
    for (const id of workerIds) {
      const team = entrants[id]?.team_id;
      if (!team || workedAtFront.get(id) !== groupId) continue;
      turns.set(id, { role: "chase", group_id: groupId, rider_id: id, team_id: team, ahead_group_id: aheadGroupId });
      observe(groupId, aheadGroupId, "chase");
    }
    for (const id of holderIds) {
      const team = entrants[id]?.team_id;
      if (!team || workedAtFront.get(id) !== frontGroupId) continue;
      const previous = turns.get(id);
      if (previous?.role === "defend") {
        if (!previous.behind_group_ids.includes(groupId)) previous.behind_group_ids.push(groupId);
      } else {
        turns.set(id, { role: "defend", group_id: frontGroupId, rider_id: id, team_id: team, behind_group_ids: [groupId] });
      }
      observe(groupId, frontGroupId, "defend");
    }
  }
  if (!turns.size) return null;
  return {
    segment_index: input.segmentIndex, from_km: segment.from_km, to_km: segment.to_km,
    turns: [...turns.values()], gaps,
  };
}
