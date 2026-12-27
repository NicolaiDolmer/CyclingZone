// #6350 · Filmens ur og grupperne på vejen på samme tid.
//
// Filmen styres af frontens kilometer. Løbshistoriens replay viser hver gruppe, som den var, da
// GRUPPEN selv passerede stedet. For en gruppe længere tilbage er det fremtid. Her bliver de samme
// oplysninger vendt om: hvor er hver gruppe, og hvem kører i den, når uret viser en bestemt tid?
//
// Kilden er kun løbshistorien (story) og løbsloggen (events). Intet opfindes:
//   - Afstandene er motorens egne. Den måler alle grupper ved hvert målested, men skriver kun en afstand, når
//     den har ændret sig siden sidst, og den skriver aldrig fronten. Er loggen tavs om en gruppe, er afstanden
//     altså den, der sidst blev skrevet. Mellem to målesteder er den jævnt fordelt.
//   - Uret er historiens førerlinje. Mellem to målinger er den en ret linje, og ligger der både flad vej
//     og en stigning imellem, kan den være minutter forkert. Den rettes derfor, hvor loggen har en tid for en
//     hændelse (hentet, kørt fra eller sat). Sker den bag fronten, var fronten der så meget før, som gruppen er
//     efter. Små afvigelser rettes ikke, og en afstand, der kun er kendt på den ene side af stedet, retter ikke.
//   - Loggens tid for en hændelse kan være umulig: en gruppe bliver sat, minutter før dens egen gruppe er
//     nået frem. Modsiger gruppens egne målinger tiden, er den ukendt og bruges ingen steder. Så sker det i
//     filmen, når gruppen efter sine egne målinger er på stedet.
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
  /** Hvornår grupperne i filmen skifter: loggens egen tid eller, kan den ikke passe, når gruppen selv er på stedet. */
  happens(km: number, time: number): number;
}

interface Point { km: number; time: number }
/** En gruppes afstand til fronten på et sted. */
interface Known { km: number; gap: number }
/** Alle gruppernes afstande ved et målested. first: den, der førte. null, når loggen siger, at de alle er bag fronten. */
interface Measure { km: number; gaps: Map<Track, number>; first: Track | null }

/** En gruppes tur på vejen: fra den bliver til, til den går op i en anden. */
interface Track {
  id: string;
  from: number;
  to: number | null;
  source: string | null;
  into: string | null;
  /** Hvor gruppen var, da den gruppe, den blev sat af, nåede målestedet, hvor loggen stempler splittet. */
  dropped: { km: number; time: number } | null;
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
/** Uret og loggens egen tid er enige, når de ikke er længere fra hinanden end dette. */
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
/** Hændelser, motoren stempler med et målested, også når den ingen afstand skriver der. */
const AT_MEASURE = new Set(["finale_attack", "kom_passage", "gc_reaction", "bad_day"]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const round2 = (n: number) => Math.round(n * 100) / 100;
const placeOf = (e: V6ClockEvent) => num(e.params?.exact_km) ?? num(e.km) ?? 0;
/** Historiens navn til den sene halvdel af et split, indtil den når sin gruppe (#7734). */
const lateHalf = (id: string) => `${id}-late`;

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

/** Det, loggen selv skrev om en gruppes begyndelse og slutning, slået op på gruppe og sted. */
function ownTimes(events: readonly V6ClockEvent[], distanceKm: number) {
  /** time: null, når loggen ikke har en tid for afsættet. */
  const starts = new Map<string, { time: number | null; inside: boolean; attack: boolean; source: string | null }>();
  const ends = new Map<string, number>();
  /** Samlingerne i loggens orden. */
  const merges: Array<{ id: string; into: string; km: number }> = [];
  /** Hvornår gruppen selv kom forbi: målingerne og ankomsten til målstregen. */
  const passages = new Map<string, Array<Point & { measured: boolean }>>();
  const passed = (id: string, km: number, time: number, measured = false) => { passages.set(id, [...(passages.get(id) ?? []), { km, time, measured }]); };
  for (const e of events) {
    const p = e.params ?? {};
    const id = str(p.group_id), time = num(p.exact_time), km = placeOf(e);
    if (!id) continue;
    const key = (group: string) => `${group}|${round2(km)}`;
    if (e.type === "gap_update" || e.type === "group_merged") {
      if (time == null) continue;
      if (e.type === "gap_update" || km >= distanceKm - SAME_PLACE_KM) passed(id, km, time, e.type === "gap_update");
      if (e.type === "gap_update") continue;
      if (!ends.has(key(id))) ends.set(key(id), time);
      const into = str(p.into_group_id);
      if (into && into !== id) merges.push({ id, into, km });
      continue;
    }
    if (!PARTS.has(e.type) || BOOKKEEPING.has(String(p.kind ?? ""))) continue;
    const group = p.own_line ? lateHalf(id) : id;
    // Stemplet ved målingen er det gruppens egen ankomst dertil; ellers er det stedet, hvor den skiltes.
    const inside = e.type === "breakaway_formed" || (num(e.km) ?? km) - km > SAME_PLACE_KM;
    const attack = e.type === "breakaway_formed" || e.type === "finale_attack" || (num(p.gap_seconds) ?? 1) <= 0;
    if (!starts.has(key(group))) starts.set(key(group), { time, inside, attack, source: str(p.source_group_id) });
  }
  return { starts, ends, passages, passed, merges };
}

/**
 * Motorens regnskab over gruppernes afstande: den skriver kun en afstand, når den har ændret sig, så tier den,
 * gælder den sidste. En gruppe, der er gået op i en anden, er dér, hvor den anden er, og et split i to halvdele er
 * én gruppe, når stykket er kørt. Spørg om stederne i rutens rækkefølge. here: skrevet på stedet. gapOf: null, når
 * gruppen aldrig er skrevet. isHere: er afstanden skrevet på stedet? isSame: er de to navne samme gruppe?
 */
function ledger(events: readonly V6ClockEvent[], distanceKm: number, winnerTime: number) {
  const log = events.filter((e) => e.type === "gap_update" || e.type === "group_merged" || e.params?.own_line)
    .map((e) => ({ e, km: num(e.km) ?? placeOf(e) })).sort((x, y) => x.km - y.km);
  const last = new Map<string, number>(), joined = new Map<string, string>();
  let next = 0;
  return (km: number) => {
    const here = new Map<string, number>();
    for (; next < log.length && log[next].km <= km + BEFORE_LINE_KM + EPS; next++) {
      const { e, km: at } = log[next], p = e.params ?? {};
      const id = str(p.group_id), gap = num(p.gap_seconds), time = num(p.exact_time);
      if (!id) continue;
      if (p.own_line) {
        joined.set(lateHalf(id), id);
      } else if (e.type === "gap_update") {
        if (gap == null) continue;
        joined.delete(id);
        last.set(id, gap);
        here.set(id, gap);
      } else if (at < distanceKm - SAME_PLACE_KM) {
        joined.set(id, str(p.into_group_id) ?? id);
      } else if (time != null) {
        // På stregen deler motoren grupperne efter ankomst. Den første af gruppens ryttere er gruppens ankomst.
        for (const name of [id, str(p.into_group_id)]) if (name) here.set(name, Math.min(here.get(name) ?? Infinity, Math.max(0, time - winnerTime)));
      }
    }
    const nameOf = (id: string, seen = 0): string => {
      const into = here.has(id) || seen > joined.size ? undefined : joined.get(id);
      return into ? nameOf(into, seen + 1) : id;
    };
    return { here, gapOf: (id: string) => here.get(nameOf(id)) ?? last.get(nameOf(id)) ?? null, isHere: (id: string) => here.has(nameOf(id)),
      isSame: (a: string, b: string) => nameOf(a) === nameOf(b) };
  };
}

/**
 * Gruppen lige foran på listen, og hvor længe siden den kørte forbi det sted, hvor gruppen er nu. Det er ikke forskellen
 * mellem de to tal på listen: de er målt hver sit sted. null = fører selv, eller loggen kender ikke afstanden.
 */
export function groupAhead(g: ReplayGroup, rows: readonly ReplayGroup[]): { group: ReplayGroup; gapS: number } | null {
  if (g.front || g.unmeasured || g.km == null) return null;
  const group = rows.filter((x) => x !== g && (x.front || x.gapS < g.gapS)).sort((x, y) => Number(x.front) - Number(y.front) || y.gapS - x.gapS)[0];
  if (!group || group.unmeasured || (group.km == null && !group.front)) return null;
  const gapS = g.behind?.get(group.groupId);
  // Kører de lige op, er der ingen afstand at fortælle. Er der længere til gruppen lige foran end til fronten, modsiger målingerne hinanden.
  return gapS == null || gapS < 0.5 || gapS > g.gapS ? null : { group, gapS };
}

export function v6FilmClock(story: RaceStory, events: readonly V6ClockEvent[] | null | undefined): V6FilmClock | null {
  const D = story.distance_km;
  if (!story.precise_times || story.time_trial || D == null || (story.leader_line ?? []).length < 2) return null;
  const front: Point[] = story.leader_line.map((p) => ({ km: p.km, time: p.time }));
  const times = ownTimes(events ?? [], D);
  // Målets grupper fra resultatet er facit på stregen, ikke en måling på vejen.
  const measured = story.snapshots.filter((s) => !s.groups.some((g) => g.gap_source === "result"));

  // ── Gruppernes ture ──
  const tracks: Track[] = [];
  const at = (span: { group_id: string }, km: number | null) => (km == null ? "" : `${span.group_id}|${round2(km)}`);
  const newTrack = (span: GroupSpan): Track => {
    const own = times.starts.get(at(span, span.from_km));
    // Nævner loggen ingen kilde, er det gruppen, rytteren kørte i lige før. Historien gætter på feltet.
    const before = !own?.source && span.from_km > 0 && span.rider_ids?.length ? groupOfRider(groupMembersAt(story, span.from_km - EPS), span.rider_ids[0]) : null;
    const track: Track = {
      id: span.group_id, from: span.from_km, to: span.to_km, into: span.into_group_id, dropped: null, riders: new Set(span.rider_ids ?? []),
      source: own?.source ?? before ?? span.source_group_id,
      attack: own?.attack ?? false, inside: own?.inside ?? false, known: [], start: own?.time ?? null, end: times.ends.get(at(span, span.to_km)) ?? null, line: null,
    };
    tracks.push(track);
    return track;
  };
  // Historien lader en unavngiven rest blive tilbage, når loggens samling ikke nævner alle. Måler loggen
  // aldrig gruppen igen, er den gået op i den anden.
  const lives = (id: string, km: number) => times.passages.get(id)?.some((p) => p.km > km + SAME_PLACE_KM);
  /** Mangler gruppen hos historien, er den der kun, hvis loggen nævner den igen. Styrter eller udgår de sidste i den, opløser motoren den uden et ord. */
  const isNamedAfter = (id: string, km: number) => lives(id, km) || times.merges.some((m) => m.id === id && m.km > km + EPS);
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

  // ── Gruppernes afstande ved målestederne ──
  /**
   * Motoren regner et stykke vej under ét og stempler alt, der sker på det, med enden af stykket. Er noget sket før
   * km og stemplet efter, ligger km midt i et stykke, som en top inde i en brostensvej. Dér har den ikke målt.
   */
  const amid = (km: number) => (events ?? []).some((e) => placeOf(e) < km - SAME_PLACE_KM && (num(e.km) ?? 0) > km + SAME_PLACE_KM);
  /** Historiens målesteder og dem, hvor loggen har hændelser, men ingen ny afstand. */
  const silent = new Set((events ?? []).filter((e) => AT_MEASURE.has(e.type)).map((e) => round2(num(e.km) ?? 0)).filter((km) => !amid(km)));
  const checkpoints: Array<{ km: number; groups: RaceStory["snapshots"][number]["groups"] | null }> = [
    ...measured.map((s) => ({ km: s.km, groups: s.groups })),
    ...[...silent].filter((km) => km > 0 && km < D - SAME_PLACE_KM && !measured.some((s) => Math.abs(s.km - km) < SAME_PLACE_KM)).map((km) => ({ km, groups: null })),
  ].sort((x, y) => x.km - y.km);
  const read = ledger(events ?? [], D, timeOn(front, D));
  const measures: Measure[] = [];
  /**
   * Et uheld, der koster tid, giver rytteren et nyt gruppenavn i motoren. Kørte han alene, findes hans gamle gruppe
   * ikke mere. Nævner loggen ikke det nye navn, ved ingen, hvor langt efter han er. Her: stedet for uheldet.
   */
  const crashes = new Map<Track, number>();
  for (const e of events ?? []) {
    const rider = str(e.params?.rider_id), km = placeOf(e);
    if (e.type !== "incident" || e.params?.outcome !== "time_loss" || !rider) continue;
    const members = groupMembersAt(story, km), track = trackOf(groupOfRider(members, rider), km);
    const own = track ? members.get(track.id) : null;
    if (track && own?.riders.size === 1 && !own.includesRest && track.from < km - EPS && !crashes.has(track)) crashes.set(track, km);
  }
  const crashed = (track: Track, km: number) => (crashes.get(track) ?? Infinity) <= km + EPS;
  let ledBy: Track | null = null;
  for (const { km, groups } of checkpoints) {
    const { here, gapOf, isHere, isSame } = read(km);
    // En gruppe, der først samles med en anden på målstregen, er der stadig, og ankomsten er dens egen måling.
    const alive = tracks.filter((t) => t.from < km - EPS && (t.to == null || t.to > km + EPS || (km > D - SAME_PLACE_KM && t.to > km - EPS)));
    const listed = groups?.flatMap((g) => {
      const track = trackOf(g.group_id, km) ?? newTrack({ group_id: g.group_id, from_km: km, to_km: null, source_group_id: null, into_group_id: null, rider_ids: g.rider_ids });
      // Historien kan kalde gruppen ved navnet på en, der er gået op i den. Er dens egen afstand skrevet, er den her.
      return track.id === g.group_id || gapOf(track.id) != null ? [track] : [];
    });
    // Historien kan mangle en gruppe på stedet: den har delt den efter ankomst, eller loggen nævner rytterne i to
    // grupper på samme stykke. Loggens egen måling viser, at den er der.
    const arrived = alive.filter((t) => here.has(t.id));
    const present = [...new Set(listed ? [...listed, ...arrived] : alive)].filter((t) => !crashed(t, km));
    const gaps = new Map<Track, number>(), fresh: Track[] = [];
    for (const track of present) {
      const gap = gapOf(track.id);
      if (gap == null) fresh.push(track); else gaps.set(track, gap);
    }
    // Skriver loggen nul, er det fronten. Er det en gruppe, historien har flyttet rytterne ud af, er den ikke her.
    const zero = [...here].filter(([id, gap]) => gap === 0 && trackOf(id, km, true)?.id === id).map(([id]) => id);
    let first = present.find((t) => zero.includes(t.id)) ?? null;
    if (!zero.length) {
      // Ellers har motoren ikke skrevet fronten. En ny gruppe skriver den altid ved det første målested, medmindre den
      // fører, så det er den, der selv kørte væk (eller feltet fra start). Er der ingen, er det den tavse, der førte
      // ved det forrige eller har hentet den, også når historien har flyttet rytterne ud af den, eller den nærmeste.
      const quiet = [...gaps.keys()].filter((t) => !isHere(t.id)).sort((x, y) => (gaps.get(x) as number) - (gaps.get(y) as number));
      const same = trackOf(ledBy?.id ?? null, km, true);
      const unseen = same && isNamedAfter(same.id, km) && alive.includes(same) && !present.includes(same) && !crashed(same, km) ? same : null;
      first = fresh.find((t) => t.attack || t.from < EPS) ?? quiet.find((t) => t === same) ?? unseen ?? quiet[0] ?? null;
      // Historien kan have både den, der fører, og en gruppe, der er gået op i den. Så er de samme sted.
      if (first) for (const track of [first, ...gaps.keys()]) if (isSame(track.id, first.id)) gaps.set(track, 0);
    }
    ledBy = first;
    measures.push({ km, gaps, first });
    for (const [track, gap] of gaps) addKnown(track.known, { km, gap });
  }
  // Går en gruppe op i en anden, dér hvor den anden er målt, er de lige langt efter. Loggen skriver ingen tid,
  // når den sene halvdel af et split når sin gruppe (#7734).
  for (const track of tracks) if (track.to != null && track.end == null) {
    const { to } = track;
    const there = trackOf(track.into, to, true)?.known.find((p) => Math.abs(p.km - to) < BEFORE_LINE_KM + EPS);
    if (there) addKnown(track.known, { km: to, gap: there.gap });
  }

  /** Gruppens afstand til fronten ved km: jævnt mellem de to nærmeste målinger. null før den første. */
  const gapAt = (track: Track, km: number): number | null => {
    let a: Known | null = null, b: Known | null = null;
    for (const p of track.known) if (p.km <= km + EPS) a = p; else { b = p; break; }
    if (!a) return null;
    return b ? a.gap + ((b.gap - a.gap) * (km - a.km)) / (b.km - a.km) : a.gap;
  };
  const passes = (track: Track | null, km: number): number | null => {
    const gap = track ? gapAt(track, km) : null;
    return gap == null ? null : timeOn(front, km) + gap;
  };
  /**
   * Gruppens afstand på et sted, hvor loggen har en tid for den. Er afstanden kendt på begge sider af stedet,
   * gælder den. Ellers er tiden det eneste, loggen siger om, hvor langt efter gruppen var.
   */
  const gapBy = (track: Track | null, km: number, time: number): number => (
    track && track.known.some((p) => p.km <= km + EPS) && track.known.some((p) => p.km >= km - EPS)
      ? gapAt(track, km) as number : Math.max(0, time - timeOn(front, km)));
  /** Holder uret fast på ét sted: på loggens tid eller, er de to enige, hvor det var. Kun når rækkefølgen holder. */
  const setClock = (km: number, logged: number) => {
    const now = timeOn(front, km);
    const time = Math.abs(now - logged) <= CLOCK_TOLERANCE_S ? now : logged;
    const next = front.findIndex((p) => p.km > km);
    const a = front[next - 1], b = front[next];
    if (!a || !b || km - a.km < SAME_PLACE_KM || b.km - km < SAME_PLACE_KM || time <= a.time || time >= b.time) return;
    front.splice(next, 0, { km, time });
  };

  // ── Loggens umulige tider ──
  const impossible = new Map<string, { track: Track; begins: boolean }>();
  const moment = (km: number, time: number) => `${round2(km)}|${round2(time)}`;
  // Den, der førte ved et målested, kom forbi, da fronten gjorde, også selv om loggen ikke skriver fronten.
  for (const { km, first } of measures) if (first && front.some((p) => Math.abs(p.km - km) < EPS)) times.passed(first.id, km, timeOn(front, km));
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
    impossible.set(moment(km, time), { track, begins });
    if (begins) track.start = null; else track.end = null;
  }

  // ── Uret og gruppernes egne tider, i rutens rækkefølge ──
  /** Er gruppen foran den anden ved næste måling? Uden en måling af begge: den, der selv kørte væk. */
  const ends = (track: Track, other: Track, km: number): boolean => {
    const next = measures.find((m) => m.km > km + EPS)?.gaps;
    const own = next?.get(track), its = next?.get(other);
    return own != null && its != null && own !== its ? own < its : track.attack;
  };
  const marks = tracks.flatMap((track) => [
    ...(track.from < D - SAME_PLACE_KM ? [{ km: track.from, order: 0, track }] : []),
    ...(track.end != null && track.to != null && track.to < D - SAME_PLACE_KM ? [{ km: track.to, order: 1, track }] : []),
  ]).sort((x, y) => x.km - y.km || x.order - y.order);
  let lead = measures[0]?.first ?? null;
  let seen = 0;
  /**
   * Fører en ældre gruppe ved næste måling, og er den samlede gruppe målt bag den, førte den også her. Loggen
   * skriver ikke, når en angriber bliver passeret af det udbrud, han kørte fra. Er den samlede gruppe selv gået
   * op i en anden dér, er det den anden, der er målt.
   */
  const leadsAlready = (group: Track | null, km: number): Track | null => {
    const next = measures.find((m) => m.km > km + EPS), first = next?.first;
    const there = next && group ? trackOf(group.id, next.km, true) : null;
    const gap = next && group ? next.gaps.get(group) ?? (there && next.gaps.get(there)) : null;
    return first && first !== group && first !== there && first.from < km - SAME_PLACE_KM && (gap ?? 0) > 0 ? first : null;
  };
  /** Grupperne, der samles på stedet. Er en af dem forrest, er det også frontens tid. */
  const merge = (km: number, merged: Track[]) => {
    for (const into of new Set(merged.map((t) => trackOf(t.into, km, true)))) {
      const group = merged.filter((t) => trackOf(t.into, km, true) === into);
      const first = group.find((t) => t === lead) ?? group.find((t) => t.into === into?.id) ?? group[0];
      if (lead === into || lead === first) lead = leadsAlready(into, km) ?? lead;
      const atFront = lead != null && (lead === into || lead === first);
      if (atFront) lead = into;
      const gap = atFront ? 0 : gapBy(into, km, first.end as number);
      setClock(km, (first.end as number) - gap);
      for (const t of into ? [into, ...group] : group) addKnown(t.known, { km, gap });
    }
  };
  for (const [i, { km, order, track }] of marks.entries()) {
    for (; seen < measures.length && measures[seen].km < km - EPS; seen++) {
      const { gaps, first } = measures[seen];
      if (!lead || gaps.get(lead) !== 0) lead = first ?? lead;
    }
    if (order === 1) {
      const here = (m: (typeof marks)[number] | undefined) => m?.order === 1 && Math.abs(m.km - km) < EPS;
      if (!here(marks[i - 1])) merge(km, marks.filter(here).map((m) => m.track));
      continue;
    }
    const time = track.start;
    // Er tiden gruppens egen ankomst til målestedet, siger den kun noget om gruppen selv.
    const other = track.inside ? trackOf(track.source, km) : null;
    const atFront = other != null && other === lead;
    if (time == null && !atFront) continue;
    const gap = atFront ? 0 : gapBy(other, km, time as number);
    if (time != null) setClock(km, time - gap);
    if (atFront && ends(track, other, km)) lead = track;
    for (const t of other ? [other, track] : [track]) addKnown(t.known, { km, gap });
  }
  // Skilles to grupper og samles igen, uden at der var et målested imellem, siger loggen kun, at de var hver for
  // sig. Så er den ene gruppes afstand ukendt så længe: den, der kom fra den anden. Er det den, der er foran, er
  // det den anden. Skrev loggen gruppens afstand lige dér, hvor de skiltes eller samledes, er den kendt.
  const written = (id: string, from: number, to: number) => times.passages.get(id)?.some((p) => p.measured && p.km > from - EPS && p.km < to + EPS);
  const loose = new Map<Track, Array<{ from: number; to: number }>>();
  for (const track of tracks) for (const together of [track.to, trackOf(track.source, track.from)?.to]) {
    const { from } = track, left = trackOf(track.source, from);
    if (together == null || !left || together <= from + EPS || (track.to != null && track.to < together - EPS)) continue;
    if (trackOf(left.id, together, true) !== trackOf(track.id, together, true) || measures.some((m) => m.km > from + EPS && m.km < together - EPS) || written(track.id, from, together)) continue;
    const atFront = [from, together - EPS].every((km) => gapAt(left, km) === 0);
    for (const group of atFront ? [track, left] : [track]) loose.set(group, [...(loose.get(group) ?? []), { from, to: together }]);
  }
  /** Kørte gruppen forbi et målested, uden at loggen kender dens afstand? Eller har et uheld givet den et nyt navn? */
  const untimed = new Set(tracks.filter((t) => measures.some((m) => m.km > t.from + EPS && m.km < (t.to ?? D) - EPS) && !measures.some((m) => m.gaps.has(t)) && !written(t.id, t.from, t.to ?? D)));
  const isLost = (track: Track, km: number) => untimed.has(track) || crashed(track, km);
  const isLoose = (track: Track, km: number) => isLost(track, km) || (loose.get(track)?.some((x) => km >= x.from - EPS && km < x.to - EPS) ?? false);
  // Ingen gruppe kan være foran fronten. Nogle få sekunder er afrunding; mere end det er en umulig tid.
  for (const { km, order, track } of marks) {
    const begins = order === 0, logged = begins ? track.start : track.end, first = timeOn(front, km);
    if (logged == null) continue;
    const fitting = logged >= first - CLOCK_TOLERANCE_S ? Math.max(logged, first) : null;
    if (fitting == null) impossible.set(moment(km, logged), { track, begins });
    if (begins) track.start = fitting; else track.end = fitting;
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
    const gap = [trackOf(track.source, km), from].map((t) => (t ? gapAt(t, km) : null)).find((g) => g != null) ?? 0;
    track.start = timeOn(front, km) + gap;
    addKnown(track.known, { km, gap });
  };
  /**
   * Stempler loggen et split ved et målested, er tiden de sattes egen ankomst dertil. Men afstanden er målt på
   * stedet, så de var allerede bagude, da den gamle gruppe kom forbi. Fra da af kører de for sig.
   */
  const drop = (track: Track, km: number) => {
    if (track.dropped || track.inside || track.attack) return;
    const gap = track.known.find((p) => Math.abs(p.km - km) < SAME_PLACE_KM)?.gap, time = passes(trackOf(track.source, km), km);
    if (gap == null || time == null || time >= timeOn(front, km) + gap) return;
    const back = leaderKmAt(front, time - gap);
    if (back <= EPS) return;
    track.dropped = { km: back, time };
    addKnown(track.known, { km: back, gap });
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
        drop(to, km);
        time = to.dropped?.time ?? to.start;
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
    const from = track.dropped?.km ?? track.from;
    const kms = [...new Set([from, ...track.known.map((p) => p.km), ...front.map((p) => p.km), track.to ?? D])]
      .filter((km) => km >= from - EPS && km <= (track.to ?? D) + EPS).sort((a, b) => a - b);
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
  /**
   * Er alle grupper, loggen kender, skrevet bag fronten før eller efter stedet, ved den ikke, hvem der fører dér. Har
   * historien flyttet rytterne ud af den, der førte sidst, er den på vejen, men ikke på listen. Så fører ingen af de
   * andre, heller ikke en, der lige er kørt fra den. Er ingen ved fronten, gælder det samme for den, der fører næste gang.
   */
  const knowsLeader = (time: number, nearest: number, shown: readonly Track[]) => {
    const km = kmAt(time), next = measures.findIndex((m) => m.km > km + EPS);
    const before = measures[(next < 0 ? measures.length : next) - 1], after = measures[next];
    const isHidden = (t: Track | null | undefined) => t != null && !shown.includes(t) && t.from < km + EPS && (t.start ?? -Infinity) < time - TIME_EPS && (t.to ?? Infinity) > km + EPS
      && isNamedAfter(t.id, Math.min(km, (D as number) - 2 * SAME_PLACE_KM)); // på stregen gælder det, der blev skrevet lige før
    // På stregen deler historien grupperne efter ankomst. Dér er den, der er kommet i mål sammen med vinderen, stadig den første.
    if (isHidden(before?.first) && (nearest >= 0.5 || km < (D as number) - SAME_PLACE_KM)) return false;
    return nearest < 0.5 || (!isHidden(after?.first) && [before, after].every((m) => !m || m.first));
  };
  const gapOf = (track: Track, time: number) => {
    const line = lineOf(track);
    const km = line.length ? leaderKmAt(line, time) : kmAt(time);
    // I mål går uret ikke videre for gruppen: så er afstanden den, den kom i mål med.
    const end = line.at(-1), home = end && end.km >= (D as number) - EPS && end.time < time ? end.time : time;
    return { km, gap: Math.max(0, home - timeOn(front, km)) };
  };

  /** Hvor langt gruppen er efter en anden på gruppens eget sted. Er den anden først blevet til længere fremme, er det den, den kom fra. */
  const behindOf = (track: Track, other: Track, km: number, gap: number): number | null => {
    const seen = new Set<Track>([track]);
    /** Stedet, hvor de skiltes. Derhen kørte de sammen, så gruppens senere målinger gælder ikke for den, der kørte. */
    let parted: Known | null = null;
    for (let t: Track | null = other; t && !seen.has(t); t = trackOf(t.source, km)) {
      seen.add(t);
      if (isLoose(t, km)) return null;
      let there = gapAt(t, km);
      const before = t.known.findLast((p) => p.km <= km + EPS);
      if (before && parted && parted.km > km && !t.known.some((p) => p.km > km + EPS && p.km < (parted as Known).km - EPS)) {
        there = before.gap + ((parted.gap - before.gap) * (km - before.km)) / (parted.km - before.km);
      }
      // Få tiendedele foran er afrunding: så kører de lige op.
      if (there != null) return gap - there > -0.5 ? Math.max(0, gap - there) : null;
      parted = t.known[0] ?? null;
    }
    return null;
  };

  return {
    timeAt: (km) => timeOn(front, km),
    kmAt,
    isPossible: (km, time) => !impossible.has(moment(km, time)),
    happens(km, time) {
      const event = impossible.get(moment(km, time));
      if (!event) return time;
      return (event.begins ? event.track.start : passes(trackOf(event.track.into, km, true), km)) ?? timeOn(front, km);
    },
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
      // En gruppe, loggen har mistet, kan ikke føre, når der er andre.
      const written = rows.filter((row) => !isLost(row.track, row.km));
      const candidates = written.length ? written : rows;
      const nearest = Math.min(...candidates.map((row) => row.gap));
      // Samme sted: den, der er foran om lidt, fører. Kan loggen ikke afgøre det, fører den, der kørte væk.
      const soon = new Map(candidates.filter((row) => row.gap - nearest < 0.05).map((row) => [row, gapOf(row.track, time + 20).gap]));
      const known = knowsLeader(time, nearest, rows.map((row) => row.track));
      const first = known ? nearest : 0;
      const leader = !known ? null : [...soon].sort((x, y) => (Math.abs(x[1] - y[1]) < 0.05 ? 0 : x[1] - y[1]) || Number(y[0].track.attack) - Number(x[0].track.attack) || (y[0].size ?? 0) - (x[0].size ?? 0))[0][0];
      const main = mainGroupId(rows.map((row) => ({ group_id: row.track.id, size: row.size, includes_rest: row.track === rest, gap_s: row.gap - first })));
      /**
       * Afstanden til den, der fører nu. Uret måler til den, der førte, da fronten var på stedet, og føringen kan være
       * skiftet siden. Kender loggen ikke afstanden til den nye, er det urets egen.
       */
      const toLeader = (row: (typeof rows)[number]): number => {
        const now = leader ? behindOf(row.track, leader.track, row.km, row.gap) : null;
        return now ?? Math.max(0, row.gap - first);
      };
      return rows.map((row): ReplayGroup => ({
        groupId: row.track.id, km: row.km, gapS: row === leader ? 0 : toLeader(row), size: row.size, front: row === leader,
        peloton: row.track.id === main, mine: row.mine, riderIds: row.ids, includesRest: row.track === rest,
        unmeasured: row !== leader && isLoose(row.track, row.km),
        behind: new Map(rows.flatMap((other) => {
          const gap = other !== row ? behindOf(row.track, other.track, row.km, row.gap) : null;
          return gap == null ? [] : [[other.track.id, gap] as const];
        })),
      })).sort((x, y) => Number(y.front) - Number(x.front) || x.gapS - y.gapS || x.groupId.localeCompare(y.groupId));
    },
  };
}
