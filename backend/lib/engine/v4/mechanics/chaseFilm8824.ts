import type { ChaseEvidence8824, SegmentGroupSnapshot, TimelineEvent } from "../types.ts";
import { round2 } from "../timeline.ts";

const gcThreats = new Set(["rival_close", "rival_ahead", "leader_jersey_at_risk", "leader_at_risk"]);

// Også grupper uden for dalens kæde kan ligge imellem på vejen.
function adjacent(point: SegmentGroupSnapshot | undefined, id: string, ahead: string): boolean {
  const here = point?.groups.find(g => g.group_id === id);
  const target = point?.groups.find(g => g.group_id === ahead);
  return !!point && !!here && !!target && here.gap_seconds > target.gap_seconds &&
    !point.groups.some(g => g !== here && g !== target &&
      g.gap_seconds >= target.gap_seconds && g.gap_seconds <= here.gap_seconds);
}

/** Arbejdet gælder hele stykket. Vent på den sidste af de nævnte ryttere, også efter et split. */
function knownAt(end: SegmentGroupSnapshot, front: number | undefined, turns: ChaseEvidence8824["turns"]): number | undefined {
  if (front == null || !Number.isFinite(front) || front < 0) return;
  let latest = 0;
  for (const { rider_id } of turns) {
    const matches = end.groups.filter(g => g.rider_ids.includes(rider_id));
    if (matches.length !== 1) return;
    const gap = matches[0].gap_seconds;
    if (!Number.isFinite(gap) || gap < 0) return;
    latest = Math.max(latest, gap);
  }
  return round2(front + latest);
}

/** Kun filmens lokale opt-in. Den rå observation og gruppens indgangsur bliver i løkken. */
export function chaseFilmEvents8824(
  timeline: TimelineEvent[],
  observations: readonly ChaseEvidence8824[],
  snapshots: readonly SegmentGroupSnapshot[],
  hasStandings: boolean,
  frontSeconds: readonly number[] = [],
): TimelineEvent[] {
  const events = timeline.map(e => {
    const p = e.params;
    if (hasStandings && e.type === "gc_reaction" && p.status === "started" &&
        typeof p.reason === "string" && gcThreats.has(p.reason) && p.protected_rider_id &&
        Array.isArray(p.rider_ids) && p.rider_ids.length) {
      return { ...e, params: { ...p, chase_report: true } };
    }
    return e;
  });
  for (const observation of observations) {
    const { to_km: km, turns, gaps } = observation;
    // Et afsæt midt på en nedkørsel giver et ekstra målepunkt, så stykkets nummer passer ikke altid på listen.
    // Dalens stykke deles aldrig: dets slutning er det første punkt på kilometeren, og punktet før er dets start.
    const index = snapshots.findIndex(s => s.km === km);
    const end = snapshots[index];
    if (!end) continue;
    // Rytterne gør arbejdet på det afsluttede stykke. Gruppen kan siden være delt.
    const groups = new Map<string, typeof turns>();
    for (const turn of turns) {
      const row = groups.get(turn.group_id) ?? [];
      row.push(turn);
      groups.set(turn.group_id, row);
    }
    for (const [id, row] of groups) {
      const first = row[0];
      const params: Record<string, unknown> = {
        exact_km: km, role: first.role, group_id: id, rider_ids: row.map(turn => turn.rider_id),
      };
      const known = knownAt(end, frontSeconds[index], row);
      if (known != null) params.known_time = known;
      // Et forsvar kan gælde flere grupper. Kun jagten har én nærmeste gruppe foran.
      if (first.role === "chase") {
        const ahead = first.ahead_group_id;
        const gap = gaps.find(g => g.group_id === id && g.ahead_group_id === ahead);
        const here = end.groups.find(g => g.group_id === id);
        const start = snapshots[index - 1];
        if (gap?.trend && here && start?.km === observation.from_km && adjacent(start, id, ahead) &&
            adjacent(end, id, ahead) && row.every(t => here.rider_ids.includes(t.rider_id))) {
          params.reference_group_id = ahead;
          params.from_gap_seconds = gap.from_gap_seconds;
          params.to_gap_seconds = gap.to_gap_seconds;
          params.front_gap_seconds = round2(here.gap_seconds);
          params.group_size = here.rider_ids.length;
        }
      }
      events.push({ type: "valley_chase_8824", km, params });
    }
  }
  return events;
}
