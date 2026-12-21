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
