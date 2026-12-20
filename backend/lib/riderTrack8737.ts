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
  /** Udgaaede ryttere (#7639): indeks i `riders` og km for udgaaelsen. Mangler = ingen. */
  out?: Array<{ r: number; km: number }>;
};

type TimelineEventLike = { km?: unknown; type?: unknown; params?: Record<string, unknown> | null };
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
  /** Motorens tidslinje: udgaaelser (incident, outcome "abandoned") laeses herfra. */
  timeline?: readonly TimelineEventLike[] | null;
}): RiderTrackV1 | null {
  const { riderIds, distanceKm, groupSnapshots, snapshotFrontSeconds, timeline } = args;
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
  // #7639: motoren parkerer en udgaaet rytter i sin egen gruppe, saa han staar stadig i
  // snapshots. Sporet noterer hvor han udgik, og laesesiden viser ham ikke derefter.
  const out: Array<{ r: number; km: number }> = [];
  for (const e of timeline ?? []) {
    if (e?.type !== "incident" || e.params?.outcome !== "abandoned") continue;
    const at = index.get(String(e.params?.rider_id));
    const km = Number(e.km);
    if (at == null || !Number.isFinite(km) || out.some((o) => o.r === at)) continue;
    out.push({ r: at, km: round2(km) });
  }
  const track: RiderTrackV1 = { version: RIDER_TRACK_VERSION, distance_km: round2(distanceKm), riders: riderIds.map(String), frames };
  if (out.length) track.out = out.sort((a, b) => a.r - b.r);
  return track;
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

type Arrival = { km: number; at: number; id: string; kind: string };

/** Hver rytters ankomst ved hver graense (frontens tid + gruppens hul), i raekkefoelge. */
const arrivalCache = new WeakMap<RiderTrackV1, Arrival[][]>();
function arrivals(track: RiderTrackV1): Arrival[][] {
  const cached = arrivalCache.get(track);
  if (cached) return cached;
  const lines: Arrival[][] = track.riders.map(() => []);
  const outKm = new Map((track.out ?? []).map((o) => [o.r, o.km]));
  for (const f of track.frames) {
    for (const g of f.groups) for (const r of g.r) {
      const line = lines[r];
      if (!line) continue;
      // #7639: motoren giver en udgaaet rytter et kunstigt hul (abandonedGapSeconds) efter
      // uheldet. Hans linje slutter derfor ved udgaaelsen; senere graenser bruges ikke.
      const out = outKm.get(r);
      if (out != null && f.km >= out - 1e-9 && f.km > 0) continue;
      const prev = line[line.length - 1];
      // Ankomsten kan aldrig vaere foer den forrige (afrunding); hold linjen ikke-faldende.
      line.push({ km: f.km, at: Math.max(prev ? prev.at : 0, f.t + g.gap), id: g.id, kind: g.kind });
    }
  }
  // Den udgaaede rytters sidste punkt: udgaaelsens km, med hullet fra hans gruppe foer uheldet.
  for (const [r, km] of outKm) {
    const line = lines[r];
    const prev = line?.[line.length - 1];
    if (!prev || prev.km >= km - 1e-9) continue;
    line.push({ km, at: Math.max(prev.at, frontTimeAt(track, km) + (prev.at - frontTimeAt(track, prev.km))), id: prev.id, kind: prev.kind });
  }
  arrivalCache.set(track, lines);
  return lines;
}

/**
 * Hver rytters position, da fronten var ved `frontKm`. Motorens model: mellem to graenser
 * koerer rytteren med konstant tempo fra sin ankomst ved den ene graense (frontens tid +
 * gruppens hul) til sin ankomst ved den naeste. Positionen findes ved at interpolere
 * rytterens EGEN ankomstlinje paa frontens tidspunkt (ikke ved at forskyde frontens bane).
 * Hullet er tidsforskellen til fronten paa samme sted. En rytter der mangler i naeste
 * graense, vises ikke ud over sin sidste kendte graense; en udgaaet rytter (#7639) vises
 * ikke efter udgaaelsens km.
 */
export function riderPositionsAt(track: RiderTrackV1, frontKm: number): RiderPosition[] {
  const t = frontTimeAt(track, frontKm);
  const lines = arrivals(track);
  const outKm = new Map((track.out ?? []).map((o) => [o.r, o.km]));
  const lastKm = track.frames[track.frames.length - 1].km;
  const res: RiderPosition[] = [];
  lines.forEach((line, r) => {
    if (!line.length) return;
    let j = 0;
    while (j + 1 < line.length && line[j + 1].at <= t + 1e-9) j++;
    const a = line[j], b = line[j + 1];
    let km: number;
    if (!b) {
      if (a.km < lastKm - 1e-9 && t > a.at + 1e-9) return; // ude foer naeste graense: ingen position vi kan staa inde for
      km = a.km;
    } else {
      km = b.at === a.at ? b.km : a.km + ((b.km - a.km) * Math.min(1, Math.max(0, (t - a.at) / (b.at - a.at))));
    }
    if (outKm.has(r) && !b && t > a.at + 1e-9) return; // udgaaet (#7639): vaek efter udgaaelsen
    const gap = round1(Math.max(0, t - frontTimeAt(track, km)));
    res.push({ rider_id: track.riders[r], km: round2(km), gap_s: gap, group_id: a.id, group_kind: a.kind });
  });
  return res.sort((x, y) => x.gap_s - y.gap_s || x.rider_id.localeCompare(y.rider_id));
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
