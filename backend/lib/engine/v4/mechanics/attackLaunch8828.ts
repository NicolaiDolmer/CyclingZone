// #8828: isoleret motorinput. Alle afgørelser ved foden læser samme indgangsbillede.
import type { EngineState, RaceGroup, StageInput, TimelineEvent } from "../types.ts";
import { splitGroup } from "../groups.ts";
import { round2 } from "../timeline.ts";
import { longAttackGroupId7884 } from "./longAttack7884.ts";
import { bookFinishDescentClosure, finishDescentRemainingCapSeconds } from "./timeModel.ts";

export type LaunchPlan8828 = {
  save: ReadonlySet<string>;
  wheel?: StageInput["follow_wheel_8828"];
  pending: Map<string, { leg: number; source: RaceGroup }>;
  followed?: string;
};

export function launchPlan8828(input: StageInput): LaunchPlan8828 | undefined {
  if (input.long_attack_7884 !== true || input.attack_launch_8828 !== true) return undefined;
  return {
    save: new Set(Object.entries(input.heavy_legs_8828 ?? {}).filter(([, choice]) => choice === "save").map(([id]) => id)),
    wheel: input.follow_wheel_8828 && { ...input.follow_wheel_8828 },
    pending: new Map(),
  };
}

export function sourceAtFoot8828(state: EngineState, id: string, plan: LaunchPlan8828): RaceGroup | undefined {
  const rider = state.riders[id];
  if (rider?.status !== "racing" || (plan.save.has(id) && rider.wprime <= 0)) return undefined;
  const source = state.groups.find(g => g.rider_ids.includes(id));
  if (!source || !Number.isFinite(source.gap_seconds)) return undefined;
  return source.rider_ids.some(other => other !== id && state.riders[other]?.status === "racing") ? source : undefined;
}

// #6200: passagen giver ikke et nyt loft. Også den nye gruppe har kørt fra toppen.
export function limitDescentClosure8828(
  durations: Map<string, number>, summit: readonly RaceGroup[], groups: readonly RaceGroup[], lengthKm: number,
  delays: ReadonlyMap<string, number> = new Map(),
  book?: EngineState["finish_descent_regroup"],
) {
  const frontTime = Math.min(...groups.filter(g => g.gap_seconds === 0).map(g => durations.get(g.id) ?? Infinity));
  if (!Number.isFinite(frontTime)) return;
  const top = new Map(summit.flatMap(g => g.rider_ids.map(id => [id, g.gap_seconds] as const)));
  for (const group of groups) {
    const time = durations.get(group.id);
    if (time === undefined || time >= frontTime || group.origin === "breakaway") continue;
    const topGapSeconds = Math.min(...group.rider_ids.map(id => top.get(id)!));
    // At hente eget stop bag følgebilerne bruger ikke af hullet ved toppen.
    const stopped = Math.min(group.gap_seconds, ...group.rider_ids.map(id => delays.get(id) ?? 0));
    const gap = group.gap_seconds - stopped;
    const closedSeconds = Math.max(topGapSeconds - gap, book?.[group.id]?.closedSeconds ?? 0);
    const remaining = stopped + finishDescentRemainingCapSeconds(gap, lengthKm, { topGapSeconds, closedSeconds });
    durations.set(group.id, Math.max(time, frontTime - remaining));
  }
}

// Husk også samling efter #6486. Et nyt hul efter afsættet må ikke
// frigive det, gruppen allerede har hentet fra toppen.
export function carryDescentBook8828(state: EngineState, summit: readonly RaceGroup[]) {
  const top = new Map(summit.flatMap(g => g.rider_ids.map(id => [id, g.gap_seconds] as const)));
  const original = new Map(summit.map(g => [g.id, g.gap_seconds]));
  let book = state.finish_descent_regroup;
  for (const group of state.groups) {
    const gap = original.get(group.id) ?? Math.min(...group.rider_ids.map(id => top.get(id)!));
    const paid = book?.[group.id]?.closedSeconds ?? 0;
    book = bookFinishDescentClosure(book, group.id, gap, round2(gap - group.gap_seconds) - paid);
  }
  return book === state.finish_descent_regroup ? state : { ...state, finish_descent_regroup: book };
}

export function launchAtFoot8828(
  entryGroups: RaceGroup[], plan: LaunchPlan8828, segmentIndex: number, km: number, frontSeconds: number,
  follow?: StageInput["follow_wheel_8828"],
) {
  let groups = entryGroups;
  const starts: { id: string; leg: number; event: TimelineEvent }[] = [];
  let follower: string | undefined;
  for (const id of [...plan.pending.keys()].sort()) {
    const { leg, source } = plan.pending.get(id)!;
    // splitGroup tillader også den sidste i den oprindelige gruppe at sætte af samtidigt.
    const members = follow?.target_id === id ? [id, follow.rider_id] : [id];
    const groupId = longAttackGroupId7884(id, segmentIndex);
    groups = splitGroup(groups, source.id, members, {
      id: groupId, gapSecondsDelta: 0,
      kind: members.length === 1 ? "solo" : source.origin === "breakaway" ? "breakaway" : "chase",
    });
    const launched = groups.find(g => g.id === groupId && g.rider_ids.includes(id));
    if (!launched) continue;
    const event: TimelineEvent = {
      km: round2(km), type: "attack_story",
      params: {
        phase: "started", rider_id: id, reference_group_id: source.id, group_id: launched.id,
        exact_km: round2(km), exact_time: round2(frontSeconds + source.gap_seconds),
      },
    };
    starts.push({ id, leg, event });
    if (follow?.target_id === id && launched.rider_ids.includes(follow.rider_id)) follower = follow.rider_id;
  }
  return { groups, starts, follower };
}
