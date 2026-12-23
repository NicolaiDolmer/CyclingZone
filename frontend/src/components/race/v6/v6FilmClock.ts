// #6350 · Filmens ur og grupperne på vejen på samme tid.
//
// Filmen styres af frontens kilometer. Løbshistoriens replay viser hver gruppe, som den var, da
// GRUPPEN selv passerede stedet. For en gruppe længere tilbage er det fremtid. Her bliver de samme
// oplysninger vendt om: hvor er hver gruppe, og hvem kører i den, når uret viser en bestemt tid?
//
// Kilden er kun løbshistorien (story) og løbsloggens egne tider (params.exact_time). Intet opfindes:
//   - Uret er historiens førerlinje. Mellem to målinger er den en ret linje, og ligger der både flad vej
//     og en stigning imellem, kan den være minutter forkert. Den rettes derfor, hvor en gruppe ved
//     fronten har sin egen tid (hentet, kørt fra eller sat). Små afvigelser rettes ikke.
//   - En gruppes afstand kendes ved målingerne og ved dens egne hændelser; derimellem jævnt fordelt.
//   - Hvem der kører i gruppen, er replayets eget svar (groupMembersAt) på det sted, gruppen er nået til.
import { groupMembersAt, groupOfRider, leaderKmAt, mainGroupId, type Cast, type GroupSpan, type RaceStory, type ReplayGroup } from "../stagePageV2/raceStoryModel.ts";

export interface V6ClockEvent { km?: number | null; type: string; params?: Record<string, unknown> | null }

export interface V6FilmClock {
  /** Løbstiden, når fronten er ved km. */
  timeAt(km: number): number;
  /** Frontens sted ved en løbstid (mål, når fronten er i mål). */
  kmAt(time: number): number;
  /** Grupperne på vejen på samme tid, den forreste først. */
  groupsAt(time: number, cast: Cast): ReplayGroup[];
}

interface Point { km: number; time: number }
/** Hvad loggen ved om en gruppe på et sted: dens egen tid, eller dens afstand til fronten. */
type Known = { km: number; time: number; gap?: undefined } | { km: number; gap: number; time?: undefined };

/** En gruppes tur på vejen: fra den bliver til, til den går op i en anden. */
interface Track {
  id: string;
  from: number;
  to: number | null;
  source: string | null;
  into: string | null;
  riders: ReadonlySet<string>;
  /** Kørte selv væk (udbrud, angreb, en gruppe der kørte frem): foran gruppen den kom fra. */
  attack: boolean;
  /** Tiden for begyndelsen er taget dér, hvor de skiltes (ikke ved næste måling). */
  inside: boolean;
  known: Known[];
  start: number | null;
  end: number | null;
  line: Point[] | null;
}

/** Rytterens grupper i rækkefølge. null = ude af løbet eller ukendt gruppe; "rest" = feltets unavngivne. */
interface Step { time: number; track: Track | null | "rest" }

const EPS = 1e-6;
/** Loggens tider er afrundet til hundrededele. */
const TIME_EPS = 0.006;
/** Uret rettes først, når loggens egen tid afviger mere end dette. */
const CLOCK_TOLERANCE_S = 5;
/** Tættere end dette på et kendt punkt ændres uret ikke. */
const SAME_PLACE_KM = 0.006;

// Motorens bogføring på stregen er ingen hændelse på vejen (som i raceStory.js).
const BOOKKEEPING = new Set(["stage_decided", "placement_gap", "gap_survived"]);
const PARTS = new Set(["breakaway_formed", "peloton_splits", "breakaway_dropped", "finale_attack"]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const round2 = (n: number) => Math.round(n * 100) / 100;
const placeOf = (e: V6ClockEvent) => num(e.params?.exact_km) ?? num(e.km) ?? 0;

function timeOn(line: readonly Point[], km: number): number {
  if (km <= line[0].km) return line[0].time;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    if (Math.abs(b.km - km) < EPS) return b.time;
    if (b.km > km) return a.time + ((b.time - a.time) * (km - a.km)) / (b.km - a.km);
  }
  return line[line.length - 1].time;
}

function addKnown(points: Known[], point: Known): void {
  const at = points.findIndex((p) => p.km >= point.km - EPS);
  if (at < 0) points.push(point);
  else if (Math.abs(points[at].km - point.km) >= EPS) points.splice(at, 0, point);
}

/** Tiden loggen selv skrev for en gruppes begyndelse, slutning og sene ryttere, slået op på gruppe og sted. */
function ownTimes(events: readonly V6ClockEvent[]) {
  const starts = new Map<string, { time: number; inside: boolean; attack: boolean }>();
  const ends = new Map<string, number>();
  const joins = new Map<string, number>();
  for (const e of events) {
    const p = e.params ?? {};
    const id = str(p.group_id), time = num(p.exact_time), km = placeOf(e);
    if (!id || time == null) continue;
    const key = (group: string) => `${group}|${round2(km)}`;
    if (e.type === "group_merged") { if (!ends.has(key(id))) ends.set(key(id), time); continue; }
    if (!PARTS.has(e.type) || BOOKKEEPING.has(String(p.kind ?? ""))) continue;
    if (p.joined_late && !p.own_line) joins.set(key(id), time);
    const group = p.own_line ? `${id}-late` : id;
    // Stemplet ved målingen er det gruppens egen ankomst dertil; ellers er det stedet, hvor den skiltes.
    const inside = e.type === "breakaway_formed" || (num(e.km) ?? km) - km > SAME_PLACE_KM;
    const attack = e.type === "breakaway_formed" || e.type === "finale_attack" || (num(p.gap_seconds) ?? 1) <= 0;
    if (!starts.has(key(group))) starts.set(key(group), { time, inside, attack });
  }
  return { starts, ends, joins };
}

export function v6FilmClock(story: RaceStory, events: readonly V6ClockEvent[] | null | undefined): V6FilmClock | null {
  const D = story.distance_km;
  if (!story.precise_times || story.time_trial || D == null || (story.leader_line ?? []).length < 2) return null;
  const front: Point[] = story.leader_line.map((p) => ({ km: p.km, time: p.time }));
  const times = ownTimes(events ?? []);
  // Målets grupper fra resultatet er facit på stregen, ikke en måling på vejen.
  const measured = story.snapshots.filter((s) => !s.groups.some((g) => g.gap_source === "result"));

  // ── Gruppernes ture ──
  const tracks: Track[] = [];
  const at = (span: { group_id: string }, km: number | null) => (km == null ? "" : `${span.group_id}|${round2(km)}`);
  const newTrack = (span: GroupSpan): Track => {
    const own = times.starts.get(at(span, span.from_km));
    const track: Track = {
      id: span.group_id, from: span.from_km, to: span.to_km, into: span.into_group_id, riders: new Set(span.rider_ids ?? []),
      // Uden en kendt kilde: gruppen, rytteren kørte i lige før.
      source: span.source_group_id ?? (span.from_km > 0 && span.rider_ids?.length ? groupOfRider(groupMembersAt(story, span.from_km - EPS), span.rider_ids[0]) : null),
      attack: own?.attack ?? false, inside: own?.inside ?? false, known: [], start: own?.time ?? null, end: times.ends.get(at(span, span.to_km)) ?? null, line: null,
    };
    tracks.push(track);
    return track;
  };
  for (const span of story.group_spans ?? []) if (span.to_km == null || span.to_km >= span.from_km - EPS) newTrack(span);
  const trackOf = (id: string | null, km: number): Track | null => {
    let best: Track | null = null;
    for (const t of tracks) if (t.id === id && t.from <= km + EPS && (t.to == null || t.to >= km - EPS) && (!best || t.from >= best.from)) best = t;
    return best;
  };
  for (const s of measured) for (const g of s.groups) {
    const track = trackOf(g.group_id, s.km) ?? newTrack({ group_id: g.group_id, from_km: s.km, to_km: null, source_group_id: null, into_group_id: null, rider_ids: g.rider_ids });
    addKnown(track.known, { km: s.km, gap: g.gap_s });
  }

  /** Gruppens afstand til fronten ved km: jævnt mellem de to nærmeste målinger. null før den første. */
  const gapAt = (track: Track, km: number): number | null => {
    let a: Known | null = null, b: Known | null = null;
    for (const p of track.known) if (p.km <= km + EPS) a = p; else { b = p; break; }
    const gapOn = (p: Known) => p.gap ?? Math.max(0, p.time - timeOn(front, p.km));
    if (!a) return null;
    return b ? gapOn(a) + ((gapOn(b) - gapOn(a)) * (km - a.km)) / (b.km - a.km) : gapOn(a);
  };
  const passes = (track: Track | null, km: number): number | null => {
    const gap = track ? gapAt(track, km) : null;
    return gap == null ? null : timeOn(front, km) + gap;
  };
  /** Retter uret på ét sted, hvis afvigelsen er stor nok, og rækkefølgen holder. */
  const setClock = (km: number, time: number) => {
    if (Math.abs(timeOn(front, km) - time) <= CLOCK_TOLERANCE_S) return;
    const next = front.findIndex((p) => p.km > km);
    const a = front[next - 1], b = front[next];
    if (!a || !b || km - a.km < SAME_PLACE_KM || b.km - km < SAME_PLACE_KM || time <= a.time || time >= b.time) return;
    front.splice(next, 0, { km, time });
  };

  // ── Uret og gruppernes egne tider, i rutens rækkefølge ──
  /** Er gruppen foran den anden ved næste måling? Uden en måling af begge: den, der selv kørte væk. */
  const ends = (track: Track, other: Track, km: number): boolean => {
    for (const s of measured) if (s.km > km + EPS) {
      const gaps = [track, other].map((t) => s.groups.find((g) => g.group_id === t.id)?.gap_s);
      if (gaps[0] != null && gaps[1] != null && gaps[0] !== gaps[1]) return gaps[0] < gaps[1];
      break;
    }
    return track.attack;
  };
  const marks = tracks.flatMap((track) => [
    ...(track.start != null && track.from < D - SAME_PLACE_KM ? [{ km: track.from, order: 0, track }] : []),
    ...(track.end != null && track.to != null && track.to < D - SAME_PLACE_KM ? [{ km: track.to, order: 1, track }] : []),
  ]).sort((x, y) => x.km - y.km || x.order - y.order);
  let lead = trackOf(measured[0]?.groups[0]?.group_id ?? null, 0);
  let seen = 0;
  for (const { km, order, track } of marks) {
    for (; seen < measured.length && measured[seen].km < km - EPS; seen++) {
      const first = measured[seen].groups.filter((g) => g.gap_s === 0).map((g) => trackOf(g.group_id, measured[seen].km));
      if (first.length && !first.includes(lead)) lead = first[0];
    }
    const time = (order === 0 ? track.start : track.end) as number;
    const other = trackOf(order === 0 ? track.source : track.into, km);
    if (order === 1) {
      // To grupper mødes. Er den ene forrest, er det også frontens tid.
      const atFront = lead != null && (lead === track || lead === other);
      if (atFront) { setClock(km, time); lead = other; }
      for (const t of [track, other]) if (t) addKnown(t.known, atFront ? { km, gap: 0 } : { km, time });
    } else if (!track.inside || !other) {
      addKnown(track.known, { km, time });
    } else if (other === lead) {
      setClock(km, time);
      const ahead = ends(track, other, km);
      addKnown(other.known, { km, gap: 0 });
      addKnown(track.known, ahead ? { km, gap: 0 } : { km, time });
      if (ahead) lead = track;
    } else {
      const gap = gapAt(other, km);
      if (gap != null) setClock(km, time - gap);
      addKnown(other.known, { km, time });
      addKnown(track.known, { km, time });
    }
  }
  // Ingen gruppe kan være foran fronten. Er loggens tid umulig, gælder frontens passage af stedet.
  for (const { km, order, track } of marks) {
    const time = (order === 0 ? track.start : track.end) as number;
    if (time < timeOn(front, km)) setClock(km, time);
  }
  for (const { km, order, track } of marks) {
    if (order === 0) track.start = Math.max(track.start as number, timeOn(front, km));
    else track.end = Math.max(track.end as number, timeOn(front, km));
  }

  // ── Rytternes grupper i rækkefølge ──
  const joins = new Map<string, number>();
  for (const span of story.group_spans ?? []) for (const join of span.late_joins ?? []) {
    const time = times.joins.get(`${span.group_id}|${round2(join.km)}`);
    if (time != null) for (const id of join.rider_ids) joins.set(`${span.group_id}|${round2(join.km)}|${id}`, time);
  }
  const paths = new Map<string, Step[]>();
  const restPath: Step[] = [];
  const places = [...new Set([0, ...measured.map((s) => s.km), ...tracks.flatMap((t) => (t.to == null ? [t.from] : [t.from, t.to])),
    ...(story.group_spans ?? []).flatMap((s) => (s.late_joins ?? []).map((j) => j.km)),
    ...story.moments.filter((m) => m.type === "incident" || m.type === "outside_time_limit").map((m) => m.km)])]
    .filter((km) => km < D - SAME_PLACE_KM).sort((a, b) => a - b);
  const last = (steps: readonly Step[] | undefined): Step | null => steps?.[steps.length - 1] ?? null;
  for (const km of places) {
    const members = groupMembersAt(story, km + EPS);
    const snapshot = story.snapshots.findLast((s) => s.km <= km + EPS);
    const missing = new Set([...(snapshot?.out_rider_ids ?? []), ...(snapshot?.pending_rider_ids ?? [])]);
    const now = new Map<string, Track | null>();
    let restTrack: Track | null = null;
    for (const [id, group] of members) {
      const track = trackOf(id, km);
      if (!track) continue;
      if (group.includesRest) restTrack = track;
      for (const rider of group.riders) now.set(rider, track);
    }
    const restBefore = last(restPath)?.track as Track | null | undefined;
    const step = (rider: string, steps: Step[], next: Step["track"]) => {
      const before = last(steps);
      if (before && before.track === next) return;
      const from = before?.track === "rest" || !before ? restBefore ?? restTrack : before.track;
      const to = next === "rest" ? restTrack : next;
      let time: number | null = null;
      if (to && to !== from && Math.abs(to.from - km) < EPS && (to.riders.has(rider) || rider === "")) {
        if (to.start == null) { to.start = passes(from ?? null, km) ?? timeOn(front, km); addKnown(to.known, { km, time: to.start }); }
        time = to.start;
      }
      time ??= to ? joins.get(`${to.id}|${round2(km)}|${rider}`) ?? null : null;
      if (time == null && from && from.to != null && Math.abs(from.to - km) < EPS) time = from.end;
      time ??= passes(to ?? from ?? null, km) ?? timeOn(front, km);
      steps.push({ time: before ? Math.max(before.time, time) : -Infinity, track: next });
    };
    for (const [rider, track] of now) {
      let steps = paths.get(rider);
      if (!steps) { steps = km > 0 ? [{ time: -Infinity, track: "rest" }] : []; paths.set(rider, steps); }
      step(rider, steps, track);
    }
    for (const rider of missing) if (!now.has(rider)) {
      let steps = paths.get(rider);
      if (!steps) { steps = [{ time: -Infinity, track: "rest" }]; paths.set(rider, steps); }
      step(rider, steps, null);
    }
    for (const [rider, steps] of paths) if (!now.has(rider) && !missing.has(rider)) step(rider, steps, "rest");
    if (restTrack) step("", restPath, restTrack);
  }

  // ── Opslag på uret ──
  const lineOf = (track: Track): Point[] => {
    if (track.line) return track.line;
    const kms = [...new Set([track.from, ...track.known.map((p) => p.km), ...front.map((p) => p.km), track.to ?? D])]
      .filter((km) => km >= track.from - EPS && km <= (track.to ?? D) + EPS).sort((a, b) => a - b);
    let latest = -Infinity;
    track.line = kms.flatMap((km) => {
      const time = passes(track, km);
      if (time == null) return [];
      latest = Math.max(latest, time);
      return [{ km, time: latest }];
    });
    return track.line;
  };
  const stepAt = (steps: readonly Step[], time: number): Step | null => {
    let found: Step | null = null;
    for (const s of steps) if (s.time <= time + TIME_EPS) found = s; else break;
    return found;
  };
  const kmAt = (time: number) => leaderKmAt(front, time);
  const gapOf = (track: Track, time: number) => {
    const line = lineOf(track);
    const km = line.length ? leaderKmAt(line, time) : kmAt(time);
    return { km, gap: Math.max(0, time - timeOn(front, km)) };
  };

  return {
    timeAt: (km) => timeOn(front, km),
    kmAt,
    groupsAt(time, cast) {
      const riders = new Map<Track, string[]>();
      const rest = stepAt(restPath, time)?.track as Track | null | undefined;
      let missing = 0;
      const away = new Set<string>();
      for (const [rider, steps] of paths) {
        const track = stepAt(steps, time)?.track;
        if (track === "rest" || track === undefined) continue;
        away.add(rider);
        if (track === null) missing += 1;
        else riders.set(track, [...(riders.get(track) ?? []), rider]);
      }
      if (rest && !riders.has(rest)) riders.set(rest, []);
      const total = [...riders.values()].reduce((sum, list) => sum + list.length, 0);
      const rows = [...riders].map(([track, ids]) => ({
        track, ids: ids.sort(), ...gapOf(track, time),
        size: track !== rest ? ids.length : story.field_count == null ? null : Math.max(ids.length, story.field_count - (total - ids.length) - missing),
        mine: [...cast.mine].filter((id) => (away.has(id) ? ids.includes(id) : track === rest)),
      })).filter((row) => row.size !== 0);
      if (!rows.length) return [];
      // Samme sted: den, der er foran om lidt, fører. Kan loggen ikke afgøre det, fører den, der kørte væk.
      const first = Math.min(...rows.map((row) => row.gap));
      const soon = new Map(rows.filter((row) => row.gap - first < 0.05).map((row) => [row, gapOf(row.track, time + 20).gap]));
      const leader = [...soon].sort((x, y) => (Math.abs(x[1] - y[1]) < 0.05 ? 0 : x[1] - y[1]) || Number(y[0].track.attack) - Number(x[0].track.attack) || (y[0].size ?? 0) - (x[0].size ?? 0))[0][0];
      const main = mainGroupId(rows.map((row) => ({ group_id: row.track.id, size: row.size, includes_rest: row.track === rest, gap_s: row.gap - first })));
      return rows.map((row): ReplayGroup => ({
        groupId: row.track.id, km: row.km, gapS: row === leader ? 0 : row.gap - first, size: row.size, front: row === leader,
        peloton: row.track.id === main, mine: row.mine, riderIds: row.ids, includesRest: row.track === rest,
      })).sort((x, y) => Number(y.front) - Number(x.front) || x.gapS - y.gapS || x.groupId.localeCompare(y.groupId));
    },
  };
}
