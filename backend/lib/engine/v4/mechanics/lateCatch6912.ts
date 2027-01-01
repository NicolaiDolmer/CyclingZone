// backend/lib/engine/v4/mechanics/lateCatch6912.ts
// #6912 (KUN kontakten breakaway_hold_6912, SLUKKET): feltet holder dagens udbrud paa afstand og henter det sent.
//
// I dag henter de automatiske jagter (klassementshold og hold med etapeinteresse) saa hurtigt de kan, og
// terraenet aeder resten. Her styrer feltet efter et forspring, der passer til det, der er tilbage: over maalet
// jages som foer, under maalet saetter feltet farten ned. Foerst naar jagten skal begynde, koeres der for alvor.
// En managers Jag (ejer 28/12): holdet koerer forrest og holder udbruddet kortere, og det bliver hentet sent, hvis
// kraefterne raekker. Det koster kraefter hele vejen, og flere hold holder det kortere og henter hurtigere.
// REN: ingen IO, ingen rng.
import type { ProfileType, RaceGroup, RouteV2, StageInput } from "../types.ts";
import { LATE_CATCH_6912_TUNING } from "../tuning.ts";
import { compareIds } from "../../../compareIds.ts";
import { finalClimbStartIndex } from "./mountainSelection.ts";
import { isS5ProfilesV3OrLater } from "../../../raceEngineRulesRevision.ts";

export type LateCatchTuning = {
  profiles: readonly ProfileType[];
  /** Hvor mange km foer maal jagten begynder; paa en stigning mod maal: foer finalestigningens fod. */
  catchKm: number; catchKmByKey?: Record<string, number>;
  /** Forspringet feltet vil have, naar jagten begynder. */
  startSeconds: number; startByKey?: Record<string, number>;
  secondsPerKm: number; // hvor meget mere pr. km laengere ude
  capSeconds: number; // aldrig mere end dette
  easePerKm: number; // hvor hurtigt hullet kan vokse igen, naar feltet slaar af
  climbLoss: number; // forventet tab pr. km pr. procent paa finalestigningen
  freshLoss?: number; freshClimbing?: number; // er der kun klatret lidt foer finalestigningen, er feltet friskt og henter saa meget mere
  dangerSeconds?: number; // kan udbruddet kun faa saa lidt uden at tage loebet, er det farligt
  dangerExtraKm?: number; // et farligt udbrud jages saa meget tidligere
  roomShare: number; // hvor stor en del af det, udbruddet kan vinde uden at tage loebet, holdene giver
  roomLoss?: number; // saa stor en del af det ventede tab paa finalestigningen laegger holdene oveni
  minRoom: number; // en farlig rytter holdes ned paa dette til sidst
  controlPerKm: number; // hvor hurtigt klassementsholdene kan lukke ned til graensen
  /** Kraften fra saa mange friske, staerke hold paa Jag giver den korteste snor. Mindre kraft traekker den ind i forhold. */
  orderTeamsFull: number;
  orderCut: number; // saa stor en del af forspringet tager den korteste snor
  orderFloor: number; // men aldrig under dette
  orderLoad: number; // hvad det koster at koere forrest og holde farten, som del af en fuld jagt
  /** Paa flade etaper: saa mange sekunder pr. km kan sprinterholdene hoejst hente til sidst, naar de traekker `floorPull` tilsammen mod et udbrud med kraften 1. */
  floorPerKm?: Partial<Record<ProfileType, number>>; floorPull: number;
  byStage?: Record<string, Partial<LateCatchTuning>>; // etapens egen type og afslutning, foer motoren oversaetter den
  attackChase: { secondsPerKm: number; climbShare: number; fullForce: number }; // jagten paa et angreb fra en valgt stigning
  /** Kraft mod kraft (ejer 28/12): et udbrud paa `forceSize` jaevne ryttere har kraften 1. */
  forceSize: number; forceSizeExp: number; forceTeamMax: number; forceBounds: readonly [number, number];
  startByKeyWeek?: Record<string, number>; // i korte etapeloeb
  /**
   * Ejer 31/12, kun store etapeloeb: der er klatret meget foer finalestigningen, og feltet giver udbruddet mere plads; er der
   * klatret lidt, giver det mindre. `full` km x procent er fuldt ud, og `mid` af det aendrer intet.
   */
  climbBeforeByKey?: Record<string, { seconds: number; mid: number; full: number }>;
  /** Ejer 31/12, endagsloeb for senior i bjergene: er der intet at klatre foer den sidste stigning, er snoren `share` af i dag; fra `full` km x procent er den som i dag. */
  oneDayLeash?: OneDayLeash6912;
  nearlyCaughtSeconds: number; // "naesten hentet": saa taet foran jagten skal holdets egen rytter vaere, foer dets Jag gaelder igen
  maxClosePerKm: number; // saa mange sekunder pr. km kan en gruppe hoejst hente paa de forreste, uanset hvem der jager
  dangerFloor: number; // farligt udbrud: aldrig over snoren, men heller ikke hentet under dette
};

export type OneDayLeash6912 = { share: number; full: number };

/** Etapens tal for jagten: motorens egne, eller proevens. Null naar kontakten er slukket. */
export function lateCatchOf(input: Pick<StageInput, "late_catch_6912">): LateCatchTuning | null {
  return input.late_catch_6912 === true ? LATE_CATCH_6912_TUNING : input.late_catch_6912 ?? null;
}

const GRAND_TOUR_STAGES = 15; // saa mange etaper har et stort etapeloeb mindst
const FLOOR_BREAK_SHARE = 0.6; // sprinterholdenes sidste jagt mod et udbrud med kraften 1

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;
type Route = Pick<RouteV2, "distance_km" | "segments" | "profile_type" | "finale_type">;
const pick = (t: LateCatchTuning, r: Route) => t.startByKey?.[`${r.profile_type}:${r.finale_type}`] ?? t.startByKey?.[r.profile_type] ?? t.startSeconds;

/** Klatring i km x procent paa et stykke af ruten. */
const climbing = (segments: RouteV2["segments"]) => segments.reduce((sum, s) => sum + (s.kind === "climb" ? (s.to_km - s.from_km) * Math.max(0, s.avg_gradient) : 0), 0);

/** Hvor meget af snoren udbruddet faar i et endagsloeb: mindre, naar der er lidt at klatre foer den sidste stigning. */
export function oneDayLeashShare6912(route: Pick<RouteV2, "segments">, leash: OneDayLeash6912): number {
  return leash.share + (1 - leash.share) * clamp(climbing(route.segments.slice(0, Math.max(0, finalClimbStartIndex(route.segments)))) / leash.full, 0, 1);
}

/** Hook-kontekstens felt: kun s5_profiles_v3 med kontakten, endagsloeb i bjergene, aldrig ungdom. Tomt objekt = uaendret. */
export function oneDayLeash6912For(input: Pick<StageInput, "rules_revision" | "route" | "gc_context" | "squad" | "late_catch_6912">): { oneDayLeash6912?: number } {
  const leash = lateCatchOf(input)?.oneDayLeash;
  const applies = isS5ProfilesV3OrLater(input.rules_revision) && input.gc_context?.status === "one_day" && (input.squad ?? "senior") === "senior" && (input.route.profile_type === "mountain" || input.route.profile_type === "high_mountain");
  return leash && applies ? { oneDayLeash6912: oneDayLeashShare6912(input.route, leash) } : {};
}

/** Kan en rytter i udbruddet snart true loebet? Saa jages der tidligere. */
const isDanger = (tolerated: number | null, r: Route, t: LateCatchTuning): boolean => tolerated !== null && tolerated < Math.min(pick(t, r), t.dangerSeconds ?? Infinity);

/** Km hvor jagten begynder. */
export function lateCatchStartKm(route: Route, t: LateCatchTuning, danger = false): number {
  const foot = finalClimbStartIndex(route.segments), before = t.catchKmByKey?.[`${route.profile_type}:${route.finale_type}`] ?? t.catchKmByKey?.[route.profile_type] ?? t.catchKm;
  const end = foot >= 0 && /mountain/.test(route.profile_type) ? route.segments[foot].from_km : route.distance_km;
  return clamp(end - before - (danger ? t.dangerExtraKm ?? 0 : 0), 0, route.distance_km);
}

/** Hvad udbruddet ventes at tabe fra `km` til maal paa en finalestigning, som holdene kan regne med. */
function climbAhead(route: Route, km: number, t: LateCatchTuning): number {
  const foot = finalClimbStartIndex(route.segments);
  if (!t.roomLoss || foot < 0 || !/mountain/.test(route.profile_type)) return 0;
  return t.roomLoss * t.climbLoss * route.segments.slice(foot).reduce((sum, s) => sum + (s.kind === "climb" ? Math.max(0, s.to_km - Math.max(s.from_km, km)) * Math.max(0, s.avg_gradient) : 0), 0);
}

/** Forspringet feltet styrer efter ved `km`; null naar jagten er i gang. */
export function lateCatchTarget(route: Route, km: number, tolerated: number | null, t: LateCatchTuning): number | null {
  const danger = isDanger(tolerated, route, t);
  const from = lateCatchStartKm(route, t, danger);
  if (km > from + 1e-6) return null;
  const foot = finalClimbStartIndex(route.segments);
  let loss = 0;
  if (foot >= 0 && /mountain/.test(route.profile_type)) {
    const before = climbing(route.segments.slice(0, foot)), even = t.climbBeforeByKey?.[`${route.profile_type}:${route.finale_type}`];
    loss = climbing(route.segments.slice(foot)) * t.climbLoss * (1 + (t.freshLoss ?? 0) * clamp(1 - before / (t.freshClimbing ?? 100), 0, 1));
    if (even) loss += even.seconds * (clamp(before / even.full, 0, 1) - even.mid);
  }
  const free = Math.min(t.capSeconds, pick(t, route) + loss + (from - km) * t.secondsPerKm);
  return tolerated === null ? free : Math.min(free, Math.max(t.dangerFloor, tolerated + climbAhead(route, km, t)));
}

export function groupOf(groups: readonly RaceGroup[], ids: readonly string[]): RaceGroup | null {
  const s = new Set(ids);
  return groups.map((g) => ({ g, n: g.rider_ids.filter((id) => s.has(id)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || compareIds(a.g.id, b.g.id))[0]?.g ?? null;
}

/**
 * Efter jagten i stykket: foer jagten for alvor begynder, saetter feltet farten ned, saa forspringet staar ved maalet.
 * Feltet og alle bag det bliver sat tilbage med forskellen: det er dem, der koerer langsommere. De forreste holder deres egen fart og tid. Begynder jagten midt i stykket, faar
 * de sidste km den jagt, der allerede er regnet. Et udbrud, der er hentet i stykket foer jagten, er ikke hentet endnu.
 */
export function easeField(input: { groups: RaceGroup[]; entry: readonly RaceGroup[]; front: RaceGroup; field: RaceGroup; breakIds?: ReadonlySet<string>; route: Route; fromKm: number; toKm: number; tolerated: number | null; tighten?: number }, t: LateCatchTuning): { groups: RaceGroup[]; eased: number; target: number | null; hold: { km: number; gap: number } | null } {
  const { groups, route, fromKm, toKm } = input;
  const none = { groups, eased: 0, target: null, hold: null };
  const start = lateCatchStartKm(route, t, isDanger(input.tolerated, route, t)), holdTo = Math.min(toKm, start), km = holdTo - fromKm;
  if (!(km > 0)) return none;
  const target = tightened(lateCatchTarget(route, holdTo, input.tolerated, t), input.tighten ?? 0, t);
  const front = groups.find((g) => g.id === input.front.id), field = groups.find((g) => g.id === input.field.id);
  if (target === null || !front || !field) return none;
  const gap = field.gap_seconds - front.gap_seconds;
  const e = groupOf(input.entry, front.rider_ids), f = groupOf(input.entry, field.rider_ids);
  const before = Math.max(0, e && f && e.id !== f.id ? f.gap_seconds - e.gap_seconds : 0);
  const share = km / Math.max(1e-9, toKm - fromKm);
  const atStart = Math.min(target, before + t.easePerKm * km);
  const want = Math.max(0, atStart + (1 - share) * Math.min(0, gap - before));
  const eased = Math.max(0, want - gap), hold = { km: holdTo, gap: atStart };
  if (!(eased > 1e-9)) return { ...none, target, hold };
  const ahead = (g: RaceGroup) => g.id !== field.id && (g.gap_seconds < field.gap_seconds || g.id === front.id || input.breakIds?.has(g.id) === true);
  return { groups: groups.map((g) => (ahead(g) ? g : { ...g, gap_seconds: g.gap_seconds + eased })), eased, target, hold };
}

/**
 * Udbruddets kraft: hvor mange der arbejder, og hvor staerke de er mod feltets gennemsnit. De deler vinden, saa
 * dobbelt saa mange giver mere kraft, men ikke det dobbelte. `engines` er motoren pr. rytter, der arbejder.
 */
export function breakForce(engines: readonly number[], fieldEngine: number, t: LateCatchTuning): number {
  const [lo, hi] = t.forceBounds;
  if (engines.length === 0) return lo;
  const strength = fieldEngine > 0 ? engines.reduce((sum, e) => sum + e, 0) / engines.length / fieldEngine : 1;
  return clamp(strength * Math.pow(engines.length / t.forceSize, t.forceSizeExp), lo, hi);
}

/** Jagtens kraft: friske hjaelpere gange styrke pr. hold, lagt sammen. Et jaevnt hold med `reference` friske hjaelpere er 1. */
export const chaseForce = (pullByTeam: ReadonlyMap<string, number>, reference: number, t: LateCatchTuning): number =>
  [...pullByTeam.values()].reduce((sum, p) => sum + clamp(p / reference, 0, t.forceTeamMax), 0);

/** Hold paa Jag traekker snoren ind. */
export const tightened = <N extends number | null>(target: N, share: number, t: LateCatchTuning): N => (target === null ? target : (target - Math.min(target * t.orderCut, Math.max(0, target - t.orderFloor)) * clamp(share, 0, 1)) as N);

/**
 * Den del af stykket, feltets jagt gaelder for, efter at feltet satte farten ned. Den koster, resten er gratis. Foer
 * jagten begynder (`holdShare` af stykket) er det den del, der ikke blev givet tilbage. Derefter er det det hele.
 */
export const paidShare = (closedSeconds: number, easedSeconds: number, holdShare: number): number =>
  Math.max(1 - clamp(holdShare, 0, 1), closedSeconds > 1e-9 ? clamp(1 - easedSeconds / closedSeconds, 0, 1) : easedSeconds > 0 ? 0 : 1);

/**
 * Hvor meget udbruddet kan vinde i dag, uden at en af dets ryttere fremskrevet vinder loebet: den farligste rytters
 * forventede slutafstand til den bedste, der ikke er med. null = intet klassement at beskytte.
 */
export function breakRoomSeconds(gaps: ReadonlyMap<string, number>, breakIds: readonly string[]): number | null {
  const inBreak = new Set(breakIds); let ahead = Infinity, field = Infinity;
  for (const [id, g] of gaps) if (inBreak.has(id)) ahead = Math.min(ahead, g); else field = Math.min(field, g);
  return Number.isFinite(ahead) && Number.isFinite(field) ? Math.max(0, ahead - field) : null;
}

/** Klassementsholdenes graense i stykket: foer jagten feltets maal, derefter (hele vejen til maal) det de kan give uden at tabe loebet. */
export function roomCeiling(route: Route, km: number, room: number, t: LateCatchTuning, tighten = 0): number {
  const target = tightened(lateCatchTarget(route, km, room, t), tighten, t);
  return target ?? Math.max(t.minRoom, room + climbAhead(route, km, t));
}

/** Hvor meget af stykket ligger foer jagten? */
export function holdKm(route: Route, fromKm: number, toKm: number, tolerated: number | null, t: LateCatchTuning): number {
  return Math.max(0, Math.min(toKm, lateCatchStartKm(route, t, isDanger(tolerated, route, t))) - fromKm);
}

/**
 * Hvor meget sprinterholdene hoejst henter paa stykket. Flere og staerkere hold henter hurtigere, men ikke i forhold:
 * de deler den samme vej. Et udbrud med flere mand skiftes til at foere og er svaerere at hente.
 */
export function floorCap(input: { pull: number; floorKm: number; profile: ProfileType; breakForce: number }, t: LateCatchTuning): number {
  const perKm = t.floorPerKm?.[input.profile];
  return perKm === undefined ? Infinity : perKm * Math.sqrt(Math.max(0, input.pull) / t.floorPull) * (FLOOR_BREAK_SHARE / input.breakForce) * input.floorKm;
}

/** Korte etapeloeb har deres egne maal for forspringet, naar jagten begynder. */
export function lateCatchForRace(t: LateCatchTuning, stages: number | undefined): LateCatchTuning {
  if ((stages ?? Infinity) >= GRAND_TOUR_STAGES || !(t.startByKeyWeek || t.climbBeforeByKey)) return t;
  return { ...t, startByKey: { ...t.startByKey, ...t.startByKeyWeek }, climbBeforeByKey: undefined };
}

/**
 * Jagten flytter feltet frem mod udbruddet, og grupperne bag feltet foelger med. Hvor meget de selv taber, afgoer deres
 * eget tempo. Det, en gruppe selv har hentet i stykket, taeller med: den faar ikke baade sin egen og feltets fremgang.
 */
export function followField(input: { before: readonly RaceGroup[]; after: RaceGroup[]; entry: readonly RaceGroup[]; fieldId: string; eased: number }): RaceGroup[] {
  const { before, after, entry, eased } = input, find = (groups: readonly RaceGroup[], id: string) => groups.find((g) => g.id === id);
  const was = find(before, input.fieldId), now = find(after, input.fieldId), closed = was && now ? was.gap_seconds - now.gap_seconds + eased : 0;
  if (!was || !(closed > 0)) return after;
  return after.map((g) => {
    const old = find(before, g.id);
    if (!old || g.id === was.id || old.gap_seconds < was.gap_seconds) return g;
    const itself = Math.max(0, (groupOf(entry, old.rider_ids)?.gap_seconds ?? old.gap_seconds) - old.gap_seconds);
    return { ...g, gap_seconds: Math.min(g.gap_seconds, old.gap_seconds - Math.max(0, closed - itself) + eased) };
  });
}

/** Det, der bestemmer, hvor i et stykke feltet naar udbruddet. Alle huller er fra udbruddet til dem, der jager. */
export type CatchMoves6912 = {
  fromKm: number; toKm: number;
  entryGap: number; // hvor stykket begynder
  ownPaceGap: number; // hvor stykket slutter, hvis alle kun koerte deres eget tempo
  letGoKm: number; growth: number; // saa laenge faar udbruddet lov at koere, og saa meget vokser hullet imens
  closing: number; // det, jagten har kraft til at hente i resten af stykket
  hold: { km: number; gap: number } | null; // feltet holder afstanden til dette sted
  chasers?: readonly string[]; // kun til afslutningen: rytterne i feltet, der jager
};

/**
 * Stedet, hvor feltet naar udbruddet i et stykke, hvor det bliver hentet. Regnes til sidst, ud fra hullet, naar jagten
 * begynder, og den fart, der kan koeres: aldrig hurtigere end loftet, og aldrig senere end stykkets slutning.
 */
export function catchPlaceKm(m: CatchMoves6912, t: Pick<LateCatchTuning, "maxClosePerKm">): number {
  const km = m.toKm - m.fromKm, ownPace = km > 0 ? (m.entryGap - m.ownPaceGap) / km : 0; // det, udbruddet selv taber pr. km
  const grownKm = m.fromKm + clamp(m.letGoKm, 0, Math.max(0, km));
  const start = m.hold ? m.hold.km : grownKm, left = m.toKm - start;
  const top = Math.max(t.maxClosePerKm, ownPace);
  const gap = m.hold ? Math.max(m.hold.gap, m.entryGap - top * (start - m.fromKm)) : m.entryGap - ownPace * (grownKm - m.fromKm) + m.growth;
  if (!(left > 0) || !Number.isFinite(gap)) return m.toKm;
  const perKm = Math.min(top, Math.max(gap / left, m.closing / Math.max(1e-9, m.toKm - grownKm) + ownPace));
  return perKm > 0 ? round2(clamp(start + Math.max(0, gap) / perKm, m.fromKm, m.toKm)) : m.toKm;
}

/**
 * Stederne, naar feltet foerst naar udbruddet i afslutningen. `closedBy` er det, hver gruppe henter i afslutningen oven i
 * jagten. Kun feltets egen fart taeller: en rytter imellem kan naa udbruddet foerst, men flytter ikke feltet. Var feltet
 * allerede forbi, da stykket begyndte, er stedet dér. Null, naar feltet ikke henter noget.
 */
export function finishCatchPlaces6912(moves: Readonly<Record<string, CatchMoves6912>> | undefined, groups: readonly RaceGroup[], closedBy: ReadonlyMap<string, number>, t: LateCatchTuning | undefined): Record<string, number> | null {
  if (!moves || !t) return null;
  const places = groups.flatMap((g) => {
    const m = moves[g.id], closing = m ? closedBy.get(groupOf(groups, m.chasers ?? [])?.id ?? "") ?? 0 : 0;
    if (m && m.entryGap <= 0) return [[g.id, m.fromKm] as const];
    return closing > 0 ? [[g.id, catchPlaceKm({ ...m, closing: m.closing + closing }, t)] as const] : [];
  });
  return places.length > 0 ? Object.fromEntries(places) : null;
}

/** Ingen gruppe henter mere, end der kan koeres. Loftet gaelder kun jagtens del; det, gruppen selv har hentet, roeres ikke. */
export function capClosing(input: { before: readonly RaceGroup[]; after: RaceGroup[]; entry: readonly RaceGroup[]; km: number }, t: LateCatchTuning): RaceGroup[] {
  return input.after.map((g) => {
    const old = input.before.find((x) => x.id === g.id), entry = old && groupOf(input.entry, old.rider_ids);
    return old && entry ? { ...g, gap_seconds: Math.max(g.gap_seconds, Math.min(old.gap_seconds, entry.gap_seconds - t.maxClosePerKm * input.km)) } : g;
  });
}
