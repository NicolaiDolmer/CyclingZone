import type { Cast, ReplayGroup, StoryNarrativeContext } from "../stagePageV2/raceStoryModel.ts";

export interface ChaseLine {
  kind: "chase8824";
  kmTo?: null;
  time?: number | null;
  /** Altid tom: linjen nævner rytterne ved navn og siger intet om, hvis de er. */
  mineIds: string[];
  known_time: number | null;
  id: string;
  km: number;
  role: "defend" | "chase" | "reaction";
  groupId: string | null;
  groupSize: number | null;
  protectedName: string | null;
  riderIds: string[];
  names: string[];
  gap: { from: number; to: number } | null;
  frontGap: number | null;
}

export const isChaseLine = (line: { kind: string }): line is ChaseLine => line.kind === "chase8824";

function measured(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function id(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Kun den offentlige log. Ukendte ryttere, tidspunkter og hensigter giver ingen linje. */
export function chaseLines(
  events: StoryNarrativeContext["events"], cast: Pick<Cast, "nameOf">, version: number | null, distance: number,
): ChaseLine[] {
  if (version !== 2 || !measured(distance)) return [];
  const lines: ChaseLine[] = [];
  for (const e of events) {
    const p = e?.params;
    if (!p || !measured(p.exact_km) || p.exact_km > distance || !Array.isArray(p.rider_ids)) continue;
    const reaction = e?.type === "gc_reaction" && p.status === "started" && p.chase_report === true;
    if (!reaction && e?.type !== "valley_chase_8824") continue;
    const role = reaction ? "reaction" : p.role;
    if (role !== "chase" && role !== "defend" && !reaction) continue;
    const protectedName = reaction && id(p.protected_rider_id) ? cast.nameOf(p.protected_rider_id) : null;
    const groupId = id(p.group_id) ? p.group_id : null;
    if (reaction ? !protectedName : !groupId) continue;
    const riderIds = [...new Set(p.rider_ids.filter(id))];
    const names = riderIds.map(r => cast.nameOf(r)).filter(id);
    if (!names.length) continue;
    const gap = role === "chase" && id(p.reference_group_id) && p.reference_group_id !== groupId &&
      measured(p.from_gap_seconds) && measured(p.to_gap_seconds)
      ? { from: p.from_gap_seconds, to: p.to_gap_seconds } : null;
    lines.push({
      kind: "chase8824", id: "turn-" + lines.length, km: p.exact_km, role: reaction ? "reaction" : role === "defend" ? "defend" : "chase",
      known_time: measured(p.known_time) ? p.known_time : reaction && measured(p.exact_time) ? p.exact_time : null,
      groupId, groupSize: measured(p.group_size) ? p.group_size : null, protectedName, riderIds, names, gap, mineIds: [],
      frontGap: measured(p.front_gap_seconds) ? p.front_gap_seconds : null,
    });
  }
  return lines.sort((a, b) => a.km - b.km);
}

/** Spol aldrig en fremtidig eller interpoleret måling ind i gruppen. `time` er filmens eget ur (#6350): så gælder linjens
 * øjeblik, for dér er de forreste kørt videre fra linjens kilometer, og gruppens afstand er målt et andet sted. */
export function chaseDetail(
  lines: readonly (ChaseLine & { known?: number | null })[], g: Pick<ReplayGroup, "groupId" | "gapS" | "size" | "riderIds">, km: number, time: number | null = null,
): ChaseLine | null {
  const gapFits = (l: ChaseLine) => l.frontGap != null && Math.abs(g.gapS - l.frontGap) < 0.01;
  // På uret uden linjens øjeblik foldes intet ud: kun de forreste er ved kilometeren, og ingen ved, hvornår gruppen når den.
  const isNow = (l: ChaseLine & { known?: number | null }) => (time != null ? l.known != null && Math.abs(l.known - time) < 0.006 : l.km === km && gapFits(l));
  return lines.find(l => l.role === "chase" && isNow(l) && l.groupId === g.groupId && l.gap &&
    l.frontGap != null && l.groupSize === g.size && g.size === g.riderIds.length &&
    l.riderIds.every(r => g.riderIds.includes(r))) ?? null;
}

type Passage = { kind: string; km: number; kmTo?: number | null; time?: number | null; known_time?: number | null };

export function withChaseLines<T extends Passage>(lines: T[], turns: ChaseLine[]): (T | ChaseLine)[] {
  if (!turns.length) return lines;
  // Nyheden om et helt stykke kendes ved slutningen, selv om listen er sorteret efter start.
  const at = (l: Passage) => Math.max(l.km, l.kmTo ?? l.km);
  const clock = (l: Passage) => l.known_time ?? l.time ?? Infinity;
  return [...lines, ...turns].sort((a, b) => at(a) - at(b)
    || Number(a.kind === "finish") - Number(b.kind === "finish")
    || clock(a) - clock(b));
}
