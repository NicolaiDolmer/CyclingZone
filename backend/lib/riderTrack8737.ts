// backend/lib/riderTrack8737.ts
// #8737 trin 1: hver rytters position gennem etapen, til 2,5D-trackeren og senere 3D-filmen.
// Design: docs/superpowers/specs/2026-12-20-rider-track-8737-design.md
//
// Motoren regner i segmenter. Ved hver segmentgraense kender den hver rytters gruppe og
// gruppens hul til fronten (groupSnapshots), og frontens race-tid (tracen,
// snapshot_front_seconds). Mere ved motoren ikke: mellem to graenser koerer hver linje med
// konstant tempo (samme bevaegelsesgrundlag som exactPlace.ts og raceStory.js). Sporet gemmer
// derfor KUN motorens egne graense-tilstande (tabsfrit og lille), og `riderPositionsAt`
// udfolder dem til en hvilken som helst oploesning, fx hver 100 m de sidste 10 km.
//
// REN: ingen IO, input muteres aldrig, samme input giver samme output. Sporet er
// observation: det laeses efter etapen og roerer aldrig motorens tilstand eller resultat.

export const RIDER_TRACK_VERSION = 1;

export type RiderTrackGroup = {
  /** Gruppens id i motoren (samme id som tidslinjens gap_update/group_spans). */
  id: string;
  /** Motorens gruppe-art (peloton, breakaway, chase, solo, grupetto ...). */
  kind: string;
  /** Hul til fronten i sekunder, 1 decimal. */
  gap: number;
  /** Rytterne som indeks i `riders`, stigende. */
  r: number[];
};

export type RiderTrackFrame = {
  /** Segmentgraensen i km (motorens egen afrunding). */
  km: number;
  /** Frontens race-tid i sekunder siden start, 1 decimal. */
  t: number;
  groups: RiderTrackGroup[];
};

export type RiderTrackV1 = {
  version: 1;
  distance_km: number;
  /** Startlisten i motorens raekkefoelge; frames peger ind i den med indeks. */
  riders: string[];
  frames: RiderTrackFrame[];
};

type SnapshotLike = { km: number; groups: ReadonlyArray<{ group_id: string; kind: string; rider_ids: readonly string[]; gap_seconds: number }> };

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Byg sporet af motorens graense-tilstande. Returnerer null, naar tallene ikke haenger
 * sammen (ingen snapshots, laengder der ikke matcher, ikke-endelige tal): hellere intet spor
 * end et forkert.
 */
export function buildRiderTrack(args: {
  riderIds: readonly string[];
  distanceKm: number;
  groupSnapshots: readonly SnapshotLike[] | null | undefined;
  snapshotFrontSeconds: readonly number[] | null | undefined;
}): RiderTrackV1 | null {
  const { riderIds, distanceKm, groupSnapshots, snapshotFrontSeconds } = args;
  if (!Array.isArray(groupSnapshots) || !Array.isArray(snapshotFrontSeconds)) return null;
  if (!groupSnapshots.length || groupSnapshots.length !== snapshotFrontSeconds.length) return null;
  if (!Number.isFinite(distanceKm) || distanceKm <= 0 || !riderIds.length) return null;
  const index = new Map(riderIds.map((id, i) => [String(id), i]));
  if (index.size !== riderIds.length) return null;

  // Start: hele feltet samlet ved km 0, tid 0 (motorens initGroups).
  const frames: RiderTrackFrame[] = [{ km: 0, t: 0, groups: [{ id: "start", kind: "peloton", gap: 0, r: riderIds.map((_, i) => i) }] }];
  let lastKm = 0;
  let lastT = 0;
  for (let i = 0; i < groupSnapshots.length; i++) {
    const snap = groupSnapshots[i];
    const t = Number(snapshotFrontSeconds[i]);
    const km = Number(snap?.km);
    if (!Number.isFinite(t) || !Number.isFinite(km) || km < lastKm - 1e-9 || t < lastT - 1e-9) return null;
    const groups: RiderTrackGroup[] = [];
    for (const g of snap.groups ?? []) {
      const gap = Number(g.gap_seconds);
      if (!Number.isFinite(gap)) return null;
      const r: number[] = [];
      for (const id of g.rider_ids ?? []) {
        const at = index.get(String(id));
        if (at == null) return null; // en rytter uden for startlisten: tallene haenger ikke sammen
        r.push(at);
      }
      if (!r.length) continue;
      r.sort((a, b) => a - b);
      groups.push({ id: String(g.group_id), kind: String(g.kind), gap: round1(Math.max(0, gap)), r });
    }
    frames.push({ km: round2(km), t: round1(t), groups });
    lastKm = km;
    lastT = t;
  }
  return { version: RIDER_TRACK_VERSION, distance_km: round2(distanceKm), riders: riderIds.map(String), frames };
}

/** Frontens km ved race-tid t (konstant tempo mellem graenserne). */
export function frontKmAt(track: RiderTrackV1, t: number): number {
  const f = track.frames;
  if (t <= f[0].t) return f[0].km;
  for (let i = 1; i < f.length; i++) {
    const a = f[i - 1], b = f[i];
    if (b.t >= t) return b.t === a.t ? b.km : a.km + ((b.km - a.km) * (t - a.t)) / (b.t - a.t);
  }
  return f[f.length - 1].km;
}

/** Frontens race-tid ved km (konstant tempo mellem graenserne). */
export function frontTimeAt(track: RiderTrackV1, km: number): number {
  const f = track.frames;
  if (km <= f[0].km) return f[0].t;
  for (let i = 1; i < f.length; i++) {
    const a = f[i - 1], b = f[i];
    if (b.km >= km) return b.km === a.km ? b.t : a.t + ((b.t - a.t) * (km - a.km)) / (b.km - a.km);
  }
  return f[f.length - 1].t;
}

export type RiderPosition = {
  rider_id: string;
  /** Rytterens km paa vejen, da fronten var ved `front_km`. */
  km: number;
  /** Hul til fronten i sekunder. */
  gap_s: number;
  /** Gruppen rytteren koerte i ved seneste graense (motorens egen tilstand). */
  group_id: string;
  group_kind: string;
};

type RiderAt = { gap: number; id: string; kind: string };

function riderStates(frame: RiderTrackFrame): Map<number, RiderAt> {
  const out = new Map<number, RiderAt>();
  for (const g of frame.groups) for (const r of g.r) out.set(r, { gap: g.gap, id: g.id, kind: g.kind });
  return out;
}

/**
 * Hver rytters position, da fronten var ved `frontKm`. Hullet interpoleres pr. rytter mellem
 * de to graenser omkring tidspunktet (motorens konstante tempo); rytterens km er der, hvor
 * fronten var `gap` sekunder tidligere. En rytter der ikke findes i den naeste graense
 * (udgaaet), vises ikke efter sin sidste kendte graense.
 */
export function riderPositionsAt(track: RiderTrackV1, frontKm: number): RiderPosition[] {
  const f = track.frames;
  const t = frontTimeAt(track, frontKm);
  let ai = 0;
  while (ai + 1 < f.length && f[ai + 1].t <= t + 1e-9 && f[ai + 1].km <= frontKm + 1e-9) ai++;
  const a = f[ai];
  const b = f[Math.min(ai + 1, f.length - 1)];
  const sa = riderStates(a);
  const sb = b === a ? sa : riderStates(b);
  const share = b === a || b.t === a.t ? 1 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
  const out: RiderPosition[] = [];
  for (const [r, ra] of sa) {
    const rb = sb.get(r);
    if (!rb) continue; // ude foer naeste graense: ingen position vi kan staa inde for
    const gap = round1(ra.gap + (rb.gap - ra.gap) * share);
    out.push({ rider_id: track.riders[r], km: round2(frontKmAt(track, t - gap)), gap_s: gap, group_id: ra.id, group_kind: ra.kind });
  }
  return out.sort((x, y) => x.gap_s - y.gap_s || x.rider_id.localeCompare(y.rider_id));
}

/** Positioner med fast skridt (fx 0,1 km) over de sidste `windowKm` km. */
export function riderTrackSamples(track: RiderTrackV1, { windowKm = 10, stepKm = 0.1 } = {}): Array<{ front_km: number; riders: RiderPosition[] }> {
  const end = track.distance_km;
  const from = Math.max(0, end - windowKm);
  const steps = Math.round((end - from) / stepKm);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const km = round2(Math.min(end, from + i * stepKm));
    out.push({ front_km: km, riders: riderPositionsAt(track, km) });
  }
  return out;
}
