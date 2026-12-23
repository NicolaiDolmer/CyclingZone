// #6350 · Filmens ur og grupperne på vejen på samme tid.
//
// Filmen styres af frontens kilometer. Løbshistoriens replay viser hver gruppe, som den var, da
// GRUPPEN selv passerede stedet. For en gruppe længere tilbage er det fremtid. Her bliver de samme
// oplysninger vendt om: hvor er hver gruppe, og hvem kører i den, når uret viser en bestemt tid?
//
// Kilden er kun løbshistorien (story) og løbsloggens egne tider (params.exact_time). Intet opfindes:
//   - Uret er historiens førerlinje. Mellem to målinger er den en ret linje, og ligger der både flad vej
//     og en stigning imellem, kan den være minutter forkert. Den rettes derfor, hvor en gruppe ved
//     fronten har sin egen tid (hentet, kørt fra eller sat). Små afvigelser rettes ikke. En gruppe længere
//     tilbage retter kun uret, når dens afstand er målt på begge sider af stedet.
//   - En gruppes afstand kendes ved loggens egne målinger og ved dens egne hændelser; derimellem jævnt
//     fordelt. En afstand, historien bærer videre fra en tidligere måling, er ikke en måling.
//   - Loggens tid for en hændelse kan være umulig: en gruppe bliver sat, minutter før dens egen gruppe er
//     nået frem. Modsiger gruppens egne målinger tiden, er den ukendt og bruges ingen steder.
//   - En gruppe, der er gået op i en anden, findes ikke mere, heller ikke når loggen bruger dens navn igen.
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
  /** Kan loggens egen tid for en hændelse på stedet passe? Nej, når gruppens egne målinger modsiger den. */
  isPossible(km: number, time: number): boolean;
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
/** Historien viser grupperne en sidste gang så langt før målstregen, regnet ud fra loggens måling i mål. */
const BEFORE_LINE_KM = 0.01;
/** Loggens steder er afrundet til ti meter. Op ad en stejl vej er det et par sekunder. */
const ROUNDED_S = 3;
/** Hurtigere kører ingen gruppe, heller ikke ned ad bakke. Loggens egne målinger når 75 km/t. */
const MAX_KMH = 100;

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

/** Tiden loggen selv skrev for en gruppes begyndelse og slutning, slået op på gruppe og sted. */
function ownTimes(events: readonly V6ClockEvent[], distanceKm: number) {
  const starts = new Map<string, { time: number; inside: boolean; attack: boolean; source: string | null }>();
  const ends = new Map<string, number>();
  /** Samlingerne i loggens orden. */
  const merges: Array<{ id: string; into: string; km: number }> = [];
  /** Hvornår gruppen selv kom forbi: målingerne og ankomsten til målstregen. */
  const passages = new Map<string, Point[]>();
  const passed = (id: string, km: number, time: number) => { passages.set(id, [...(passages.get(id) ?? []), { km, time }]); };
  for (const e of events) {
    const p = e.params ?? {};
    const id = str(p.group_id), time = num(p.exact_time), km = placeOf(e);
    if (!id || time == null) continue;
    const key = (group: string) => `${group}|${round2(km)}`;
    if (e.type === "gap_update") { passed(id, km, time); continue; }
    if (e.type === "group_merged") {
      if (km >= distanceKm - SAME_PLACE_KM) passed(id, km, time);
      if (!ends.has(key(id))) ends.set(key(id), time);
      const into = str(p.into_group_id);
      if (into && into !== id) merges.push({ id, into, km });
      continue;
    }
    if (!PARTS.has(e.type) || BOOKKEEPING.has(String(p.kind ?? ""))) continue;
    const group = p.own_line ? `${id}-late` : id;
    // Stemplet ved målingen er det gruppens egen ankomst dertil; ellers er det stedet, hvor den skiltes.
    const inside = e.type === "breakaway_formed" || (num(e.km) ?? km) - km > SAME_PLACE_KM;
    const attack = e.type === "breakaway_formed" || e.type === "finale_attack" || (num(p.gap_seconds) ?? 1) <= 0;
    if (!starts.has(key(group))) starts.set(key(group), { time, inside, attack, source: str(p.source_group_id) });
  }
  return { starts, ends, passages, passed, merges };
}

export function v6FilmClock(story: RaceStory, events: readonly V6ClockEvent[] | null | undefined): V6FilmClock | null {
  const D = story.distance_km;
  if (!story.precise_times || story.time_trial || D == null || (story.leader_line ?? []).length < 2) return null;
  const front: Point[] = story.leader_line.map((p) => ({ km: p.km, time: p.time }));
  const times = ownTimes(events ?? [], D);
  // Målets grupper fra resultatet er facit på stregen, ikke en måling på vejen.
  const measured = story.snapshots.filter((s) => !s.groups.some((g) => g.gap_source === "result"));
  /**
   * De afstande, loggen selv har målt. En gruppe uden en måling bærer i historien sin seneste afstand videre
   * eller får nul, og det er ingen måling. Fronten måles aldrig: den er den eneste på nul.
   */
  const gapsAt = new Map(measured.map((s) => [s, s.groups.filter((g) => g.gap_source === "reported"
    || times.passages.get(g.group_id)?.some((p) => Math.abs(p.km - s.km) < BEFORE_LINE_KM + EPS)
    || (g.gap_s === 0 && !s.groups.some((o) => o !== g && o.gap_s === 0)))]));

  // ── Gruppernes ture ──
  const tracks: Track[] = [];
  const at = (span: { group_id: string }, km: number | null) => (km == null ? "" : `${span.group_id}|${round2(km)}`);
  const newTrack = (span: GroupSpan): Track => {
    const own = times.starts.get(at(span, span.from_km));
    // Nævner loggen ingen kilde, er det gruppen, rytteren kørte i lige før. Historien gætter på feltet.
    const before = !own?.source && span.from_km > 0 && span.rider_ids?.length ? groupOfRider(groupMembersAt(story, span.from_km - EPS), span.rider_ids[0]) : null;
    const track: Track = {
      id: span.group_id, from: span.from_km, to: span.to_km, into: span.into_group_id, riders: new Set(span.rider_ids ?? []),
      source: own?.source ?? before ?? span.source_group_id,
      attack: own?.attack ?? false, inside: own?.inside ?? false, known: [], start: own?.time ?? null, end: times.ends.get(at(span, span.to_km)) ?? null, line: null,
    };
    tracks.push(track);
    return track;
  };
  // Historien lader en unavngiven rest blive tilbage, når loggens samling ikke nævner alle. Måler loggen
  // aldrig gruppen igen, er den gået op i den anden.
  const lives = (id: string, km: number) => times.passages.get(id)?.some((p) => p.km > km + SAME_PLACE_KM);
  const spans = (story.group_spans ?? []).filter((s) => s.to_km == null || s.to_km >= s.from_km - EPS).map((s) => {
    const end = times.merges.find((m) => m.id === s.group_id && m.km >= s.from_km - EPS && m.km < D - SAME_PLACE_KM && !lives(m.id, m.km));
    return end && (s.to_km == null || s.to_km > end.km + SAME_PLACE_KM) ? { ...s, to_km: round2(end.km), into_group_id: end.into } : s;
  });
  /** Loggen kan bruge navnet på en gruppe, der er gået op i en anden. Uden en ny begyndelse er det ikke en ny gruppe. */
  const isGone = (span: GroupSpan) => !times.starts.has(at(span, span.from_km))
    && spans.some((s) => s !== span && s.group_id === span.group_id && s.into_group_id != null && s.to_km != null && s.to_km <= span.from_km + EPS);
  for (const span of spans) if (!isGone(span)) newTrack(span);
  /**
   * Gruppen med det navn ved km. Er den gået op i en anden, er det gruppen, der kører videre; loggen kan
   * samle flere i en kæde på samme sted. after: også når samlingen sker lige her.
   */
  const trackOf = (id: string | null, km: number, after = false): Track | null => {
    let track: Track | null = null;
    const seen = new Set<string>();
    for (let name = id; name && !seen.has(name); name = (track as Track).into) {
      seen.add(name);
      track = null;
      for (const t of tracks) if (t.id === name && t.from <= km + EPS && (!track || t.from >= (track as Track).from)) track = t;
      if (!track || track.to == null || (after ? track.to > km + EPS : track.to >= km - EPS)) return track;
    }
    return track?.into ? track : null;
  };
  for (const s of measured) {
    const gaps = gapsAt.get(s) ?? [];
    for (const g of s.groups) {
      const track = trackOf(g.group_id, s.km) ?? newTrack({ group_id: g.group_id, from_km: s.km, to_km: null, source_group_id: null, into_group_id: null, rider_ids: g.rider_ids });
      if (track.id === g.group_id && gaps.includes(g)) addKnown(track.known, { km: s.km, gap: g.gap_s });
    }
  }
  // Går en gruppe op i en anden, dér hvor den anden er målt, er de lige langt efter. Loggen skriver ingen tid,
  // når den sene halvdel af et split når sin gruppe (#7734).
  for (const track of tracks) if (track.to != null && track.end == null) {
    const { to } = track;
    const there = trackOf(track.into, to, true)?.known.find((p) => Math.abs(p.km - to) < BEFORE_LINE_KM + EPS);
    if (there) addKnown(track.known, there);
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
  /** Er gruppens afstand kendt på begge sider af stedet, mellem de samme to målinger af fronten? Ellers er den et gæt. */
  const isMeasuredAround = (track: Track, km: number) => {
    const from = story.leader_line.findLast((p) => p.km <= km + EPS)?.km, to = story.leader_line.find((p) => p.km >= km - EPS)?.km;
    return from != null && to != null && track.known.some((p) => p.km >= from - EPS && p.km <= km + EPS) && track.known.some((p) => p.km >= km - EPS && p.km <= to + EPS);
  };
  /** Retter uret på ét sted, hvis afvigelsen er stor nok, og rækkefølgen holder. */
  const setClock = (km: number, time: number) => {
    if (Math.abs(timeOn(front, km) - time) <= CLOCK_TOLERANCE_S) return;
    const next = front.findIndex((p) => p.km > km);
    const a = front[next - 1], b = front[next];
    if (!a || !b || km - a.km < SAME_PLACE_KM || b.km - km < SAME_PLACE_KM || time <= a.time || time >= b.time) return;
    front.splice(next, 0, { km, time });
  };

  // ── Loggens umulige tider ──
  const impossible = new Set<string>();
  const moment = (km: number, time: number) => `${round2(km)}|${round2(time)}`;
  /** Sekunder, en gruppe mindst er om det stykke vej. */
  const atLeast = (km: number) => (km * 3600) / MAX_KMH - ROUNDED_S;
  /**
   * Kunne gruppen være på stedet på det tidspunkt, når loggen ved, hvornår den kom forbi andre steder?
   * together: gruppen var der selv. Er tiden kun den anden gruppes, kan den her være kommet længere.
   */
  const fits = (track: Track | null, km: number, time: number, together = true) => !times.passages.get(track?.id ?? "")?.some((p) =>
    (p.km < km - SAME_PLACE_KM && time - p.time < atLeast(km - p.km)) || (together && p.km > km + SAME_PLACE_KM && p.time - time < atLeast(p.km - km)));
  const told = tracks.flatMap((track) => [
    { track, km: track.from, time: track.start, other: trackOf(track.source, track.from), begins: true },
    { track, km: track.to, time: track.end, other: track.to == null ? null : trackOf(track.into, track.to, true), begins: false },
  ]).filter((x) => x.km != null && x.time != null).sort((x, y) => (x.km as number) - (y.km as number)) as Array<{ track: Track; km: number; time: number; other: Track | null; begins: boolean }>;
  for (const { track, km, time, other, begins } of told) {
    const together = !begins || track.inside;
    if (fits(track, km, time) && fits(other, km, time, together)) {
      // En tid, der passer, siger også, hvornår gruppen var på stedet.
      for (const group of together ? [track, other] : [track]) if (group) times.passed(group.id, km, time);
      continue;
    }
    impossible.add(moment(km, time));
    if (begins) track.start = null; else track.end = null;
  }

  // ── Uret og gruppernes egne tider, i rutens rækkefølge ──
  /** Er gruppen foran den anden ved næste måling? Uden en måling af begge: den, der selv kørte væk. */
  const ends = (track: Track, other: Track, km: number): boolean => {
    for (const s of measured) if (s.km > km + EPS) {
      const gaps = [track, other].map((t) => gapsAt.get(s)?.find((g) => g.group_id === t.id)?.gap_s);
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
  /**
   * Fører en ældre gruppe ved næste måling, og er den samlede gruppe målt bag den, førte den også her. Loggen
   * skriver ikke, når en angriber bliver passeret af det udbrud, han kørte fra.
   */
  const leadsAlready = (group: Track | null, km: number): Track | null => {
    const next = measured.find((s) => s.km > km + EPS);
    const gaps = (next && gapsAt.get(next)) ?? [];
    const first = gaps.find((g) => g.gap_s === 0);
    const track = next && first ? trackOf(first.group_id, next.km) : null;
    return track && track !== group && track.from < km - SAME_PLACE_KM && gaps.some((g) => g.group_id === group?.id && g.gap_s > 0) ? track : null;
  };
  /** Grupperne, der samles på stedet. Er en af dem forrest, er det også frontens tid. */
  const merge = (km: number, merged: Track[]) => {
    for (const into of new Set(merged.map((t) => trackOf(t.into, km, true)))) {
      const group = merged.filter((t) => trackOf(t.into, km, true) === into);
      const first = group.find((t) => t === lead) ?? group.find((t) => t.into === into?.id) ?? group[0];
      if (lead === into || lead === first) lead = leadsAlready(into, km) ?? lead;
      const atFront = lead != null && (lead === into || lead === first);
      if (atFront) { setClock(km, first.end as number); lead = into; }
      if (into) addKnown(into.known, atFront ? { km, gap: 0 } : { km, time: first.end as number });
      for (const t of group) addKnown(t.known, atFront ? { km, gap: 0 } : { km, time: t.end as number });
    }
  };
  for (const [i, { km, order, track }] of marks.entries()) {
    for (; seen < measured.length && measured[seen].km < km - EPS; seen++) {
      const first = (gapsAt.get(measured[seen]) ?? []).filter((g) => g.gap_s === 0).map((g) => trackOf(g.group_id, measured[seen].km));
      if (first.length && !first.includes(lead)) lead = first[0];
    }
    if (order === 1) {
      const here = (m: (typeof marks)[number] | undefined) => m?.order === 1 && Math.abs(m.km - km) < EPS;
      if (!here(marks[i - 1])) merge(km, marks.filter(here).map((m) => m.track));
      continue;
    }
    const time = track.start as number;
    const other = trackOf(track.source, km);
    if (!track.inside || !other) {
      addKnown(track.known, { km, time });
    } else if (other === lead) {
      setClock(km, time);
      const ahead = ends(track, other, km);
      addKnown(other.known, { km, gap: 0 });
      addKnown(track.known, ahead ? { km, gap: 0 } : { km, time });
      if (ahead) lead = track;
    } else {
      const gap = gapAt(other, km);
      if (gap != null && isMeasuredAround(other, km)) setClock(km, time - gap);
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
  const paths = new Map<string, Step[]>();
  const restPath: Step[] = [];
  const places = [...new Set([0, ...measured.map((s) => s.km), ...tracks.flatMap((t) => (t.to == null ? [t.from] : [t.from, t.to])),
    ...(story.group_spans ?? []).flatMap((s) => (s.late_joins ?? []).map((j) => j.km)),
    ...story.moments.filter((m) => m.type === "incident" || m.type === "outside_time_limit").map((m) => m.km)])]
    .filter((km) => km < D - SAME_PLACE_KM).sort((a, b) => a - b);
  const last = (steps: readonly Step[] | undefined): Step | null => steps?.[steps.length - 1] ?? null;
  /** Kender loggen ikke tiden, begynder gruppen, når den gruppe, den kom fra, er på stedet. */
  const begin = (track: Track, from: Track | null, km: number) => {
    track.start = passes(trackOf(track.source, km), km) ?? passes(from, km) ?? timeOn(front, km);
    addKnown(track.known, { km, time: track.start });
  };
  for (const km of places) {
    const members = groupMembersAt(story, km + EPS);
    const snapshot = story.snapshots.findLast((s) => s.km <= km + EPS);
    const missing = new Set([...(snapshot?.out_rider_ids ?? []), ...(snapshot?.pending_rider_ids ?? [])]);
    const now = new Map<string, Track | null>();
    let restTrack: Track | null = null;
    for (const [id, group] of members) {
      const track = trackOf(id, km, true);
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
        if (to.start == null) begin(to, from ?? null, km);
        time = to.start;
      }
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
    // Kører alle gruppens ryttere stadig i en anden gruppe (v6OwnTimeStory), begynder den også.
    for (const track of tracks) if (track.start == null && Math.abs(track.from - km) < EPS) begin(track, null, km);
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
    isPossible: (km, time) => !impossible.has(moment(km, time)),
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
