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

function arrival(frontSeconds: number, group?: RaceGroup): number | null {
  if (!group || !Number.isFinite(frontSeconds) || !Number.isFinite(group.gap_seconds)) return null;
  return frontSeconds + group.gap_seconds;
}

// Brug de to passagetider ved samme sted. Tempoets forslag er ikke en måling.
function separation(frontSeconds: number, group?: RaceGroup, ahead?: RaceGroup): number | null {
  const behindTime = arrival(frontSeconds, group);
  const aheadTime = arrival(frontSeconds, ahead);
  if (behindTime === null || aheadTime === null || behindTime < aheadTime) return null;
  return round2(behindTime - aheadTime);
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
  const entryOrder = new Map(start.map((g, index) => [g.id, index]));
  const turns = new Map<string, ValleyTurn8824>();
  const gaps: ValleyGap8824[] = [];

  function worker(id: string, groupId: string) {
    const team = entrants[id]?.team_id;
    const group = start.find(g => g.id === groupId);
    if (!team || workedAtFront.get(id) !== groupId || !group?.rider_ids.includes(id)) return null;
    const time = arrival(entry.frontSeconds, group);
    return { rider_id: id, team_id: team, group_id: groupId, entry_time_seconds: time === null ? null : round2(time) };
  }

  function observe(groupId: string, aheadId: string, role: ValleyTurn8824["role"]) {
    if (gaps.some(g => g.group_id === groupId && g.ahead_group_id === aheadId)) return;
    // Jagten retter sig mod nærmeste gruppe foran. Forsvaret køres i dalens forgruppe.
    const before = entryOrder.get(groupId) ?? -1;
    const after = end.findIndex(g => g.id === groupId);
    const group = start[before];
    const next = end[after];
    const target = role === "chase" ? start[before - 1] : start[0];
    const ahead = target?.id === aheadId ? target : undefined;
    const reference = role === "chase" ? end[after - 1] : end[0];
    const comparable = sameGroup(group, next) && sameGroup(ahead, reference) && sameGroup(start[0], end[0]);
    const from = separation(entry.frontSeconds, group, ahead);
    const to = comparable ? separation(exit.frontSeconds, next, reference) : null;
    gaps.push({
      group_id: groupId, ahead_group_id: aheadId, from_gap_seconds: from, to_gap_seconds: to,
      trend: from === null || to === null ? null : to < from ? "narrowing" : to > from ? "widening" : "stable",
    });
  }

  for (const { groupId, workerIds, assignment } of input.chases) {
    if (!assignment) continue;
    const { aheadGroupId, frontGroupId, holderIds } = assignment;
    for (const id of workerIds) {
      const rider = worker(id, groupId);
      if (!rider) continue;
      turns.set(id, { ...rider, role: "chase", ahead_group_id: aheadGroupId });
      observe(groupId, aheadGroupId, "chase");
    }
    for (const id of holderIds) {
      const rider = worker(id, frontGroupId);
      if (!rider) continue;
      const previous = turns.get(id);
      if (previous?.role === "defend") {
        if (!previous.behind_group_ids.includes(groupId)) previous.behind_group_ids.push(groupId);
      } else {
        turns.set(id, { ...rider, role: "defend", behind_group_ids: [groupId] });
      }
      observe(groupId, frontGroupId, "defend");
    }
  }
  if (!turns.size) return null;
  return {
    segment_index: input.segmentIndex, from_km: segment.from_km, to_km: segment.to_km,
    // Grupperne i passageorden. Inden for en gruppe er id kun en stabil sortering.
    turns: [...turns.values()].sort((a, b) =>
      entryOrder.get(a.group_id)! - entryOrder.get(b.group_id)! || compareIds(a.rider_id, b.rider_id)),
    gaps,
  };
}
