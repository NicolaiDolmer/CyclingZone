import type { Entrant, RaceGroup } from '../types.ts';
import { regroupOnDescentV3 } from './descent.ts';
import { compareIds } from "../../../compareIds.ts";

type DescentTravelInput = {
  groups: readonly RaceGroup[];
  durations: ReadonlyMap<string, number>;
  minimumDurations: ReadonlyMap<string, number>;
  entrants: Readonly<Record<string, Entrant>>;
  lengthKm: number;
  technicality: 1 | 2 | 3;
  isFinish: boolean;
  incidentChasers?: Readonly<Record<string, unknown>>;
  /** #8828: grupper, som netop har sat af fra samme passage. */
  sharedStart8828?: boolean;
};

/** One effective traversal from the real summit; never a second descent debit. */
export function planSharedDescentTravel(input: DescentTravelInput): Map<string, number> {
  const out = new Map(input.durations);
  const incident = (group: RaceGroup) => group.rider_ids.length > 0
    && group.rider_ids.every(id => input.incidentChasers?.[id] !== undefined);
  const eligible = input.groups.filter(group => !incident(group))
    .sort((a,b) => a.gap_seconds-b.gap_seconds || compareIds(a.id, b.id));
  if (eligible.length < 2) return out;
  // #8828: en fælles startlinje har kun ét hul at lukke. Brug den første
  // fysiske ankomst som reference og behold hver gruppes egen køretid.
  if (input.sharedStart8828) {
    const lines = new Map<number, RaceGroup[]>();
    for (const group of eligible) {
      const row = lines.get(group.gap_seconds) ?? [];
      row.push(group);
      lines.set(group.gap_seconds, row);
    }
    const starts = [...lines.values()].flatMap(row => {
      const escape = row.filter(g => g.origin === 'breakaway');
      const field = row.filter(g => g.origin !== 'breakaway');
      return [escape, field].filter(groups => groups.length).map(groups => {
        const first = groups.reduce((a,b) => input.durations.get(a.id)! <= input.durations.get(b.id)! ? a : b);
        return { ...first, rider_ids: groups.flatMap(g => g.rider_ids) };
      });
    });
    const planned = planSharedDescentTravel({ ...input, groups: starts, sharedStart8828: false });
    for (const start of starts) {
      if (start.origin === 'breakaway') continue;
      for (const group of lines.get(start.gap_seconds)!) {
        if (group.origin === 'breakaway') continue;
        const own = input.durations.get(group.id)!;
        const delay = input.isFinish ? Math.max(own, input.durations.get(starts[0].id)!)
          - Math.max(input.durations.get(start.id)!, input.durations.get(starts[0].id)!)
          : own - input.durations.get(start.id)!;
        out.set(group.id, Math.max(input.minimumDurations.get(group.id) ?? 0, planned.get(start.id)! + delay));
      }
    }
    return out;
  }
  const desired = new Map(regroupOnDescentV3(eligible, input.entrants,
    input.lengthKm, input.technicality, input.isFinish).map(group => [group.id,group]));
  const frontDuration = input.durations.get(eligible[0].id);
  if (frontDuration === undefined) throw new Error('shared descent: missing front duration');
  let reference: RaceGroup | undefined;
  for (const group of eligible) {
    const own = input.durations.get(group.id);
    if (own === undefined || !Number.isFinite(own) || own < 0) throw new Error('shared descent: invalid duration');
    if (group.origin === 'breakaway') continue;
    const target = desired.get(group.id)!;
    let duration = own;
    if (input.isFinish) {
      // Opening drift may remain; every closing estimate shares the summit cap.
      duration = Math.max(own,frontDuration) + target.gap_seconds-group.gap_seconds;
    } else if (reference) {
      const referenceTarget = desired.get(reference.id)!;
      const changeToReference = target.gap_seconds-referenceTarget.gap_seconds
        -(group.gap_seconds-reference.gap_seconds);
      duration = out.get(reference.id)! + changeToReference;
    }
    const minimum = input.minimumDurations.get(group.id) ?? 0;
    if (!Number.isFinite(minimum) || minimum < 0) throw new Error('shared descent: invalid physical minimum');
    out.set(group.id,Math.max(minimum,duration));
    reference = group;
  }
  return out;
}

// #6486 lukker ét hul pr. sammenhængende gruppe. Når samme linje netop
// har delt sig, skal lukningen ikke tilfalde det første navn i sorteringen.
export function regroupSharedStart8828<T extends { dtSeconds: number }>(
  groups: readonly RaceGroup[], tempo: Map<string, T>,
  regroup: (groups: readonly RaceGroup[]) => Map<string, T>,
  incidentChasers?: Readonly<Record<string, unknown>>,
): Map<string, T> {
  const rows = new Map<number, RaceGroup[]>();
  for (const group of groups) {
    if (group.origin === 'breakaway' || group.rider_ids.some(id => incidentChasers?.[id] !== undefined)) continue;
    const row = rows.get(group.gap_seconds) ?? [];
    row.push(group);
    rows.set(group.gap_seconds, row);
  }
  const lines = [...rows.values()].map(row => {
    const first = row.reduce((a,b) => tempo.get(a.id)!.dtSeconds <= tempo.get(b.id)!.dtSeconds ? a : b);
    return { ...first, rider_ids: row.flatMap(g => g.rider_ids) };
  });
  const times = regroup(lines);
  if (times === tempo) return tempo;
  const out = new Map(tempo);
  for (const line of lines) {
    const saved = tempo.get(line.id)!.dtSeconds - times.get(line.id)!.dtSeconds;
    if (saved <= 0) continue;
    for (const group of rows.get(line.gap_seconds)!) {
      const own = tempo.get(group.id)!;
      out.set(group.id, { ...own, dtSeconds: own.dtSeconds - saved });
    }
  }
  return out;
}
