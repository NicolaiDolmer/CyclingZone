// backend/lib/engine/v4/mechanics/breakawayHold6912.ts
// #6912 (KUN s5_profiles_v3 + kontakten breakaway_hold_6912, SLUKKET): udbrudsreglerne paa bjerg.
//
// Ejer 22/12: reglerne gaelder foerst kun bjergetaper; et hold med Neutral maa udpeges til at
// holde afstanden, kun Lad gaa fritager; "sidste hjaelper" er den ene hjaelper kaptajnen har
// tilbage i gruppen. Tre dele, der kan slaas til hver for sig i proever (HoldParts6912):
//
//  hold        Ét hold holder afstanden til et UFARLIGT udbrud (breakawayInterest7160*.ts). Foer
//              jagede ingen, og forspringet blev kun stoppet af lad-gaa-loftet. Holdet henter
//              ikke udbruddet; det holder det paa en afstand, hvor det stadig kan vinde etapen. Kan
//              intet hold, koerer udbruddet videre: forspringet stoppes kun af ryttere, der arbejder.
//  lastHelper  Kaptajnens sidste hjaelper i gruppen jager ikke, medmindre manageren har valgt Jag,
//              eller en alvorlig trussel gaelder en af klassementets forreste.
//  assess      Et hold der jager uden managerens ordre (rollens eller M14's standard), vurderer
//              jagten hvert stykke: er udbruddet farligt eller vaerd at hente, og arbejder andre
//              ikke allerede nok? Ligger i jagten, ikke i aiTactics.ts, saa holdenes egne
//              udbrudsforsoeg er uaendrede. Kun i etapeloeb (assessesChase6912).
//  ownChase    Et hold paa Jag koerer forrest og henter paa ethvert udbrud, ogsaa et ufarligt. Ét hold maa
//              ogsaa selv gaa i gang uden en ordre, i etapeloeb og endagsloeb (ejer 23/12, ownChase6912.ts).
//
// Fast raekkefoelge pr. hold: (1) managerens egen ordre, (2) egen rytter foran: jag ikke den
// gruppe, (3) samlet sejr truet: arbejd, ogsaa med sidste hjaelper, (4) ellers spares han,
// (5) farligt eller vaerd at hente, og andre arbejder ikke nok: jag, stoerst interesse foerst,
// (6) ellers vent. Holdreglen er sikkerhedsnettet ved ufarlige udbrud.
//
// REN: ingen IO, ingen rng, muterer intet input. Al uafgjorthed ender i compareIds.

import type { Entrant, GcContext, ProfileType, RaceGroup, RiderState, StageInput, TimelineEvent } from "../types.ts";
import { isS5ProfilesV3OrLater } from "../../../raceEngineRulesRevision.ts";
import { compareIds } from "../../../compareIds.ts";
import { TEAM_REACTION_TUNING } from "./teamChaseReaction.ts";
import { closeFrontChases6912, frontKmParam6912, type FrontKm6912, type FrontState6912, type FrontWork6912 } from "./frontWork6912.ts";

export type HoldParts6912 = Readonly<{ hold: boolean; lastHelper: boolean; assess: boolean; ownChase?: boolean; /** Udeladt = seniorernes. */ limits?: HoldLimits6912 }>;

const ALL_PARTS: HoldParts6912 = Object.freeze({ hold: true, lastHelper: true, assess: true, ownChase: true });

/** Reglernes knapper. Belaeg og maalinger er private (balance-internals). */
export const BREAKAWAY_HOLD_6912_TUNING = Object.freeze({
  profiles: ["mountain", "high_mountain"] as readonly ProfileType[],
  startSeconds: 780,
  targetSeconds: 840,
  releaseSeconds: 720,
  minHoldKm: 10,
  /** Motorens egen graense for en traet hjaelper. Alle hjaelpere bliver traette af at passe deres kaptajn, ogsaa de der aldrig koerte forrest. */
  minFreshness: TEAM_REACTION_TUNING.minWorkerFreshness,
  maxWorkers: 4,
  closingSecondsPerKm: 16,
  minIntensity: 0.4,
  shortSeconds: 1,
  relativeEngineBounds: [0.5, 1.5] as readonly [number, number],
  favouriteRanks: 10,
  favouritesByAbility: 20,
  overallWinRanks: 3,
  enoughTeams: 2,
  stalledKm: 10,
  stalledClosingSeconds: 10,
  stalledRestKm: 10,
});
/** Knapperne med tal, der maa vaere andre end standardens (ungdom, proever). */
export type TuningOf6912<T> = { readonly [K in keyof T]: T[K] extends number ? number : T[K] };
type Tuning = TuningOf6912<typeof BREAKAWAY_HOLD_6912_TUNING>;

/** Hvor holdreglen begynder, holder og slipper. */
export type HoldLimits6912 = Readonly<Pick<Tuning, "startSeconds" | "targetSeconds" | "releaseSeconds">>;

/** Ungdommens loeb er kortere og har deres egne graenser (ejer 31/10, private). Afstanden op til dem er som hos seniorerne. */
const YOUTH_LIMITS_6912: Readonly<Record<string, HoldLimits6912>> = Object.freeze({
  u23: Object.freeze({ startSeconds: 600, targetSeconds: 660, releaseSeconds: 540 }),
  junior: Object.freeze({ startSeconds: 480, targetSeconds: 540, releaseSeconds: 420 }),
});

/** Reglens knapper i dette loeb. */
export function holdTuning6912(parts: HoldParts6912): Tuning {
  return parts.limits ? { ...BREAKAWAY_HOLD_6912_TUNING, ...parts.limits } : BREAKAWAY_HOLD_6912_TUNING;
}

/** Adapteren (teamOrdersAdapter.ts) markerer den stance manageren selv har valgt for etapen. */
export const OWN_STANCE_6912_PARAM = "own_stance_6912";

/** Hook-kontekstens felt: kun s5_profiles_v3 med kontakten paa en bjergprofil. Tomt objekt = uaendret. */
export function breakawayHold6912For(input: Pick<StageInput, "rules_revision" | "breakaway_hold_6912" | "route" | "gc_context" | "squad" | "late_catch_6912">): { breakawayHold6912?: HoldParts6912 } {
  const value = input.breakaway_hold_6912;
  if (!value || !isS5ProfilesV3OrLater(input.rules_revision) || !breakawayHold6912Profile(input.route.profile_type)) return {};
  // Ejer 28/12: endagsloeb beholder jagten som i dag, til de er maalt for sig.
  if (input.late_catch_6912 && !assessesChase6912(input.gc_context)) return {};
  if (value !== true) return { breakawayHold6912: value };
  const limits = YOUTH_LIMITS_6912[input.squad ?? "senior"];
  return { breakawayHold6912: { ...ALL_PARTS, assess: assessesChase6912(input.gc_context), ...(limits ? { limits } : {}) } };
}

/**
 * Holdene vurderer kun selv jagten i etapeloeb. I et endagsloeb er der ingen etape i morgen at spare til, og
 * hvert udbrud kan vinde loebet: dér koerer den automatiske jagt som foer (ejer 27/10: ingen forvaerring i endagsloeb).
 */
export function assessesChase6912(gc: { status?: string } | null | undefined): boolean {
  return gc?.status !== "one_day";
}

/** Reglerne gaelder denne etapeprofil. */
export function breakawayHold6912Profile(profileType: ProfileType | string | null | undefined): boolean {
  return (BREAKAWAY_HOLD_6912_TUNING.profiles as readonly string[]).includes(String(profileType));
}

const LEADER_ROLES: ReadonlySet<string> = new Set(["captain", "sprint_captain", "co_captain"]);

function teamOf(entrant: Entrant | undefined): string | null {
  return typeof entrant?.team_id === "string" && entrant.team_id.length > 0 ? entrant.team_id : null;
}

function freshnessOf(rider: RiderState | undefined): number {
  const f = rider?.team_cp_factor;
  return Number.isFinite(f) ? Math.max(0, Math.min(1, f as number)) : 1;
}

type Riders = Readonly<Record<string, RiderState>>;
type Entrants = Readonly<Record<string, Entrant>>;

/**
 * Holdenes koerende ledere og hjaelpere i én gruppe. En rytter i fri rolle er ingen af delene: han koerer sit
 * eget loeb og hverken hjaelper eller betaler (samme skel som WORKER_ROLES i teamPlay.ts og hjaelpeteksten).
 */
function squadsIn(riderIds: readonly string[], entrants: Entrants, riders: Riders): Map<string, { leaders: number; helpers: string[] }> {
  const out = new Map<string, { leaders: number; helpers: string[] }>();
  for (const id of [...riderIds].sort(compareIds)) {
    const teamId = teamOf(entrants[id]);
    if (!teamId || riders[id]?.status !== "racing" || entrants[id].role === "free_role") continue;
    const squad = out.get(teamId) ?? { leaders: 0, helpers: [] };
    if (LEADER_ROLES.has(entrants[id].role)) squad.leaders++;
    else squad.helpers.push(id);
    out.set(teamId, squad);
  }
  return out;
}

// ── Ordrer: managerens eget valg og den automatiske jagt ─────────────────────

type StanceOrder = { team_id: string; breakaway_stance: "chase" | "neutral" | "let_go"; own_stance_6912?: true; auto_chase_6912?: true };

/** En jagt ingen manager har bedt om, bliver neutral og markeres, saa vurderingen kan vaelge den. */
export function releaseAutoChase6912<T extends StanceOrder>(orders: readonly T[]): T[] {
  return orders.map((o) => (o.breakaway_stance === "chase" && o.own_stance_6912 !== true ? { ...o, breakaway_stance: "neutral" as const, auto_chase_6912: true as const } : o));
}

// ── Hvem der aldrig jager ────────────────────────────────────────────────────

/**
 * rider_id -> team_id for dem der aldrig jager for holdet: en rytter i fri rolle, og en rytter der er bedt om at
 * spare sig. Den ordre gaelder altid (ejer 21/12), ogsaa naar manageren har valgt Jag for holdet, eller sejren er truet.
 */
export function outOfChase6912(input: { entrants: Entrants; workOf: (riderId: string) => number }): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of Object.keys(input.entrants)) {
    const teamId = teamOf(input.entrants[id]), work = input.workOf(id);
    if (teamId && (input.entrants[id].role === "free_role" || (work > 0 && work < 1))) out.set(id, teamId);
  }
  return out;
}

// ── Kaptajnens sidste hjaelper ───────────────────────────────────────────────

/** rider_id -> team_id for hver sidste hjaelper der spares. Et hold hvis manager har valgt Jag, er undtaget. */
export function sparedLastHelpers6912(input: { groups: readonly RaceGroup[]; entrants: Entrants; riders: Riders; orders: readonly StanceOrder[] }): Map<string, string> {
  const managerChase = orderedChase6912(input.orders);
  const out = new Map<string, string>();
  for (const group of input.groups) {
    for (const [teamId, squad] of squadsIn(group.rider_ids, input.entrants, input.riders)) {
      if (squad.leaders > 0 && squad.helpers.length === 1 && !managerChase.has(teamId)) out.set(squad.helpers[0], teamId);
    }
  }
  return out;
}

/**
 * Holdets samlede sejr er truet: en rytter foran er foran en af dagens forreste favoritter (favourites6912)
 * i klassementet eller taet paa, regnet med det han kan vinde paa resten. `threat` er motorens vurdering uden
 * snorens loft. Paa foerste etape staar alle lige i klassementet, og favoritterne findes paa evne.
 */
export function overallWinThreatened6912(threat: { severity: string; protected_rider_id: string | null }, gc: GcContext | null | undefined, favourites: () => readonly Ranked[], t: Tuning = BREAKAWAY_HOLD_6912_TUNING): boolean {
  if ((threat.severity !== "serious" && threat.severity !== "moderate") || gc?.status !== "standings") return false;
  const row = favourites().find((f) => f.rider_id === threat.protected_rider_id);
  return row !== undefined && row.rank <= t.overallWinRanks;
}

// ── Vurderingen af jagten ────────────────────────────────────────────────────

/** Et holds automatiske jagt: hvor den maales fra, hvor holdet sidst arbejdede, og en eventuel pause. */
export type ChaseSpell6912 = { group_id: string; km: number; gap: number; last_km: number; rest_until_km?: number };

export type HoldSpan6912 = {
  /** Holdet der holder afstanden, eller null naar ingen kunne (udbruddet koerer videre). */
  team_id: string | null;
  group_id: string;
  reason: HoldReason6912;
  from_km: number;
  gap_before: number;
  relieved_team_id?: string;
  /** Det seneste stykke holdet arbejdede paa. */
  last_km: number;
  last_gap: number;
  /** Kilometer forrest pr. rytter. Jager holdet samtidig, staar de ved jagten (frontWork6912.ts). */
  front_km?: FrontKm6912;
};

export type HoldState6912 = {
  span: HoldSpan6912 | null;
  /** Hold der ikke kunne mere. De udpeges ikke igen paa etapen. */
  tired_team_ids: readonly string[];
  chases?: Readonly<Record<string, ChaseSpell6912>>;
  front_chases?: FrontState6912["front_chases"];
};

const EMPTY_STATE: HoldState6912 = Object.freeze({ span: null, tired_team_ids: [] });

/**
 * De hold der jager dette udbrud i dette stykke. En managers ordre roeres aldrig: kun ordrer
 * frigivet af releaseAutoChase6912 kan blive til jagt igen. Et ufarligt udbrud hentes ikke
 * (holdreglen ejer graensen). `works` = de hold der allerede arbejder (klassementsreaktioner).
 */
export function assignChase6912<T extends StanceOrder>(input: {
  orders: readonly T[];
  harmless: boolean;
  chaseGroupRiderIds: readonly string[];
  entrants: Entrants;
  riders: Riders;
  spared: ReadonlyMap<string, string> | null;
  ownAheadTeamIds: ReadonlySet<string> | undefined;
  reactingTeamIds: ReadonlySet<string>;
  interestByTeam: () => ReadonlyMap<string, number>;
  workOf: (riderId: string) => number;
  state: HoldState6912 | undefined;
  fromKm: number;
  onlyWithReason?: boolean; // ejer 28/12: uden en ordre jager kun hold med en grund, ogsaa naar der saa er faa om det
}, t: Tuning = BREAKAWAY_HOLD_6912_TUNING): T[] {
  if (input.harmless) return [...input.orders];
  const squads = squadsIn(input.chaseGroupRiderIds, input.entrants, input.riders);
  const workers = (teamId: string) => (squads.get(teamId)?.helpers ?? []).filter((id) => !input.spared?.has(id) && input.workOf(id) > 0);
  const share = (teamId: string) => Math.min(1, workers(teamId).reduce((sum, id) => sum + input.workOf(id) * freshnessOf(input.riders[id]), 0) / t.maxWorkers);
  const ahead = (teamId: string) => input.ownAheadTeamIds?.has(teamId) === true;

  let working = 0;
  for (const o of input.orders) if (o.breakaway_stance === "chase" && !ahead(o.team_id)) working += share(o.team_id);
  for (const teamId of input.reactingTeamIds) working += share(teamId);

  const interest = input.interestByTeam();
  const candidates = input.orders
    .filter((o) => o.auto_chase_6912 === true && !ahead(o.team_id) && !input.reactingTeamIds.has(o.team_id)
      && (input.onlyWithReason !== true || (interest.get(o.team_id) ?? 0) > 0)
      && !((input.state?.chases?.[o.team_id]?.rest_until_km ?? -Infinity) > input.fromKm)
      && workers(o.team_id).some((id) => freshnessOf(input.riders[id]) >= t.minFreshness))
    .sort((a, b) => (interest.get(b.team_id) ?? 0) - (interest.get(a.team_id) ?? 0) || compareIds(a.team_id, b.team_id));
  const picked = new Set<string>();
  for (const o of candidates) {
    if (working >= t.enoughTeams - 1e-9) break;
    picked.add(o.team_id);
    working += share(o.team_id);
  }
  return input.orders.map((o) => (picked.has(o.team_id) ? { ...o, breakaway_stance: "chase" as const } : o));
}

/**
 * Hold der holder pause efter en jagt der gik i staa. De har heller ingen etapeinteresse i pausen,
 * saa den almindelige interesse-jagt ikke saetter dem i arbejde igen. Et hold der reagerer for
 * klassementet, holder ikke pause. null = ingen (som foer).
 */
export function restingTeams6912(input: { orders: readonly StanceOrder[]; state: HoldState6912 | undefined; reactingTeamIds: ReadonlySet<string>; fromKm: number }): Set<string> | null {
  const resting = input.orders
    .filter((o) => o.auto_chase_6912 === true && !input.reactingTeamIds.has(o.team_id) && (input.state?.chases?.[o.team_id]?.rest_until_km ?? -Infinity) > input.fromKm)
    .map((o) => o.team_id);
  return resting.length > 0 ? new Set(resting) : null;
}

/**
 * Er jagten gaaet i staa? Et hold der har arbejdet et sammenhaengende stykke, uden at hullet blev
 * mindre, stopper og vurderer igen senere. Stod holdet stille imens, maales der forfra: andres
 * arbejde taeller hverken for eller imod det. Gaelder kun den automatiske jagt, aldrig en managers Jag.
 */
export function noteChases6912(input: { state: HoldState6912 | undefined; orders: readonly StanceOrder[]; groupId: string; chaseKm: number; toKm: number; gapBefore: number; gapAfter: number }, t: Tuning = BREAKAWAY_HOLD_6912_TUNING): HoldState6912 | undefined {
  const teams = input.orders.filter((o) => o.auto_chase_6912 === true && o.breakaway_stance === "chase").map((o) => o.team_id);
  if (!(input.chaseKm > 0) || teams.length === 0) return input.state;
  const chases: Record<string, ChaseSpell6912> = { ...(input.state?.chases ?? {}) };
  for (const teamId of teams) {
    const prior = chases[teamId];
    const startKm = input.toKm - input.chaseKm;
    const unbroken = prior && prior.group_id === input.groupId && prior.rest_until_km === undefined && prior.last_km >= startKm - KM_EPSILON;
    const spell: ChaseSpell6912 = { ...(unbroken ? prior : { group_id: input.groupId, km: startKm, gap: input.gapBefore }), last_km: input.toKm };
    if (input.toKm - spell.km < t.stalledKm) chases[teamId] = spell;
    else if (spell.gap - input.gapAfter < t.stalledClosingSeconds) chases[teamId] = { ...spell, rest_until_km: input.toKm + t.stalledRestKm };
    else chases[teamId] = { group_id: input.groupId, km: input.toKm, gap: input.gapAfter, last_km: input.toKm };
  }
  return { ...(input.state ?? EMPTY_STATE), chases };
}

// ── Holdreglen ───────────────────────────────────────────────────────────────

export type HoldReason6912 =
  | "leader" // klassementsfoererens hold
  | "favourite" // et hold med en af klassementets forreste eller en af dagens bedste
  | "relief" // tog over efter et andet hold
  | "no_team"; // intet hold koerer foran, saa udbruddet koerer videre. Hvorfor staar der ikke: det kan vaere et skjult valg

export type HoldEventParams6912 = {
  phase: "start" | "end";
  group_id: string;
  team_id: string | null;
  reason: HoldReason6912;
  relieved_team_id?: string;
  from_km: number;
  gap_before_seconds: number;
  to_km?: number;
  gap_after_seconds?: number;
  relieved_by_team_id?: string;
  /** Kilometer forrest pr. rytter (frontWork6912.ts). */
  front_km?: Record<string, number>;
};

const KM_EPSILON = 1e-6;
const round2 = (n: number): number => Math.round(n * 100) / 100;

function startEvent(span: HoldSpan6912): TimelineEvent {
  const params: HoldEventParams6912 = {
    phase: "start", group_id: span.group_id, team_id: span.team_id, reason: span.reason,
    ...(span.relieved_team_id ? { relieved_team_id: span.relieved_team_id } : {}),
    from_km: round2(span.from_km), gap_before_seconds: round2(span.gap_before),
  };
  return { km: round2(span.from_km), type: "breakaway_hold_6912", params };
}

function endEvent(span: HoldSpan6912, relievedBy?: string | null): TimelineEvent {
  const params: HoldEventParams6912 = {
    ...(startEvent(span).params as HoldEventParams6912), phase: "end",
    to_km: round2(span.last_km), gap_after_seconds: round2(span.last_gap),
    ...(relievedBy ? { relieved_by_team_id: relievedBy } : {}), ...frontKmParam6912(span.front_km),
  };
  return { km: round2(span.last_km), type: "breakaway_hold_6912", params };
}

/** Et hold koerer forrest lige nu. */
export function frontOpen6912(state: HoldState6912 | undefined): boolean {
  return Boolean(state?.span) || Object.keys(state?.front_chases ?? {}).length > 0;
}

/** Udbruddet er hentet, eller etapen er slut: holdene der koerte forrest, er faerdige. */
export function closeHold6912(state: HoldState6912 | undefined): { state: HoldState6912 | undefined; events: TimelineEvent[] } {
  if (!state) return { state, events: [] };
  const chases = closeFrontChases6912(state.span ? { ...state, span: null } : state);
  return { state: chases.state, events: [...(state.span ? [endEvent(state.span)] : []), ...chases.events] };
}

type Ranked = { rider_id: string; rank: number };

/** Dagens favoritter: klassementet, og paa foerste etape (intet klassement) klassementsevnen. */
export function favourites6912(input: { gc: GcContext | null | undefined; entrants: Entrants; abilityOf: (entrant: Entrant) => number }, t: Tuning = BREAKAWAY_HOLD_6912_TUNING): Ranked[] {
  if (input.gc?.status === "standings" && input.gc.standings.length > 0 && (input.gc as { first_stage?: boolean }).first_stage !== true) {
    return input.gc.standings.map((s) => ({ rider_id: s.rider_id, rank: Number(s.rank) })).sort((a, b) => a.rank - b.rank || compareIds(a.rider_id, b.rider_id));
  }
  return Object.keys(input.entrants)
    .map((id) => ({ id, ability: input.abilityOf(input.entrants[id]) }))
    .sort((a, b) => b.ability - a.ability || compareIds(a.id, b.id))
    .slice(0, t.favouritesByAbility)
    .map(({ id }, i) => ({ rider_id: id, rank: i + 1 }));
}

/** Favoritgruppen: flest af de forreste; ved lige den der ligger foran. Uden favoritter den stoerste gruppe. */
export function favouriteGroup6912(groups: readonly RaceGroup[], favourites: readonly Ranked[], t: Tuning = BREAKAWAY_HOLD_6912_TUNING): RaceGroup | null {
  const top = new Set(favourites.slice(0, t.favouriteRanks).map((f) => f.rider_id));
  const behind = groups.filter((g) => g.kind !== "breakaway").map((g) => ({ g, n: g.rider_ids.filter((id) => top.has(id)).length }));
  const withTop = behind.filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.g.gap_seconds - b.g.gap_seconds || compareIds(a.g.id, b.g.id));
  if (withTop.length > 0) return withTop[0].g;
  return behind.sort((a, b) => b.g.rider_ids.length - a.g.rider_ids.length || compareIds(a.g.id, b.g.id))[0]?.g ?? null;
}

export type HoldResult6912 = {
  groups: RaceGroup[];
  state: HoldState6912 | undefined;
  events: TimelineEvent[];
  /** Holdets arbejde i favoritgruppen, eller null. */
  work: FrontWork6912 | null;
};

/**
 * Forspringet fra udbryderne til disse ryttere i den foerste stilling, hvor de ikke sad i samme gruppe. Kun til
 * haendelserne. Grupper deles, samles og skifter navn undervejs, saa det er rytterne, der foelges: gruppen, hvor
 * flest af dem sad. null = de sad sammen i alle stillinger.
 */
export function gapToRiders6912(standings: ReadonlyArray<readonly RaceGroup[] | undefined>, frontIds: readonly string[], riderIds: readonly string[]): number | null {
  const holding = (groups: readonly RaceGroup[], ids: ReadonlySet<string>) => groups.map((g) => ({ g, n: g.rider_ids.filter((id) => ids.has(id)).length })).filter((q) => q.n > 0)
    .sort((a, b) => b.n - a.n || a.g.gap_seconds - b.g.gap_seconds || compareIds(a.g.id, b.g.id))[0]?.g;
  const ahead = new Set(frontIds), behind = new Set(riderIds);
  for (const groups of standings) {
    const front = holding(groups ?? [], ahead), chase = holding(groups ?? [], behind);
    if (front && chase && front.id !== chase.id) return Math.max(0, chase.gap_seconds - front.gap_seconds);
  }
  return null;
}

/**
 * Dagens udbrud, naar det koerer forrest, ellers null. Er det delt, er det den forreste del. Afgoeres én gang pr.
 * stykke, hvor stykket begynder: delene kan bytte plads, mens de regnes igennem, og et hold maa kun jage og betale
 * for én af dem.
 */
export function frontBreakaway6912(groups: readonly RaceGroup[]): RaceGroup | null {
  const front = groups.filter((g) => g.kind === "breakaway").sort((a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id))[0];
  return front?.origin === "breakaway" ? front : null;
}

/** Dagens udbrud, den forreste del, ogsaa naar et senere angreb er foran det. */
export function dayBreakaway6912(groups: readonly RaceGroup[]): RaceGroup | null {
  return frontBreakaway6912(groups.filter((g) => g.origin === "breakaway"));
}

/**
 * Hvor en egen rytter er foran, saa hans hold ikke koerer forrest mod ham (ejer 5/10, #6187): blandt de forreste, og
 * i enhver gruppe der er taettere paa dem end paa favoritterne. Dem ville jagten hente foerst. Er han taettere paa
 * favoritterne, er han sat af, og holdet maa koere igen. Er udbruddet selv koert forbi af favoritterne, er ingen foran.
 */
export function aheadGroups6912(front: RaceGroup, groups: readonly RaceGroup[], favourites: readonly Ranked[], nearlyCaughtSeconds = Infinity): RaceGroup[] {
  const behind = favouriteGroup6912(groups, favourites)?.gap_seconds ?? front.gap_seconds;
  if (front.gap_seconds > behind) return [];
  return groups.filter((g) => g.id === front.id || g.gap_seconds - front.gap_seconds < behind - g.gap_seconds || behind - g.gap_seconds > nearlyCaughtSeconds);
}

/**
 * Hvor en egen rytter er foran for et hold UDEN en ordre: enhver gruppe foran favoritterne (ejer 23/12: nej, aldrig).
 * Undtagelsen for en rytter, der er sat af og naesten hentet, gaelder kun managerens egen ordre (aheadGroups6912).
 */
export function anyAheadGroups6912(front: RaceGroup, groups: readonly RaceGroup[], favourites: readonly Ranked[]): RaceGroup[] {
  const behind = favouriteGroup6912(groups, favourites)?.gap_seconds ?? front.gap_seconds;
  if (front.gap_seconds > behind) return [];
  return groups.filter((g) => g.id === front.id || g.gap_seconds < behind);
}

/** Holdene, hvis manager selv har valgt Jag. */
export function orderedChase6912(orders: readonly StanceOrder[]): Set<string> {
  return new Set(orders.filter((o) => o.breakaway_stance === "chase" && o.own_stance_6912 === true).map((o) => o.team_id));
}

/**
 * Ét stykke af etapen for dagens forreste udbrud. `grownSeconds` er det lad-gaa-fasen lagde til i
 * stykket: holdet i front stopper foerst den vaekst og lukker saa mod maalet, aldrig under det.
 * Uden et hold sker intet: ingen afstand holdes uden ryttere, der betaler for det.
 */
export function holdDistance6912(input: {
  groups: RaceGroup[];
  /** Dagens forreste udbrud (frontBreakaway6912). */
  breakaway: RaceGroup;
  harmless: boolean;
  /** Hvor udbruddet blev dannet (kun relevant i dannelsens eget stykke): en haendelse staar aldrig foer det. */
  formationKm: number;
  /** Udbruddets forspring til disse ryttere, hvor stykket begynder (hvor en haendelse skrives). Se gapToRiders6912. */
  entryGapOf: (riderIds: readonly string[]) => number;
  /** Nedkoerslen mod maal har sit eget loft (timeModel.ts); reglen lukker ikke oven i det. */
  descentFinish: boolean;
  segment: { from_km: number; to_km: number };
  entrants: Entrants;
  riders: Riders;
  favourites: () => readonly Ranked[];
  /** Holdenes chance for etapen blandt disse ryttere: samme maal som vurderingen af jagten (assignChase6912). */
  interestByTeam: (riderIds: readonly string[]) => ReadonlyMap<string, number>;
  ownAheadTeamIds: ReadonlySet<string> | undefined;
  letGoTeamIds: ReadonlySet<string>;
  grownSeconds: number;
  workOf: (riderId: string) => number;
  engineOf: (riderId: string) => number;
  fieldEngine: number;
  state: HoldState6912 | undefined;
}, t: Tuning = BREAKAWAY_HOLD_6912_TUNING): HoldResult6912 {
  const { groups, segment } = input;
  const unchanged: HoldResult6912 = { groups, state: input.state, events: [], work: null };
  if (!input.harmless || input.descentFinish) return unchanged;
  const front = groups.find((g) => g.id === input.breakaway.id);
  if (!front) return unchanged;
  const favourites = input.favourites();
  const ref = favouriteGroup6912(groups, favourites, t);
  if (!ref) return unchanged;

  const gap = ref.gap_seconds - front.gap_seconds;
  const events: TimelineEvent[] = [];
  const prior = input.state ?? EMPTY_STATE;
  let span = prior.span;
  const tired = new Set(prior.tired_team_ids);
  // Et stykke hvor reglen ikke gjaldt: arbejdet stoppede, hvor det sidst stod. Koerer nogle af udbryderne fra resten,
  // er det stadig det samme arbejde (som i jagten, frontWork6912.ts): holdet slap ikke foeringen.
  if (span && Math.max(segment.from_km, input.formationKm) > span.last_km + KM_EPSILON) {
    events.push(endEvent(span));
    span = null;
  }
  // Det mindste stykke maales der, hvor arbejdet faktisk stopper (det seneste stykkes slutning).
  if (span && gap < t.releaseSeconds && span.last_km - span.from_km >= t.minHoldKm) {
    events.push(endEvent(span));
    span = null;
  }
  if (!span && gap < t.startSeconds) return events.length > 0 ? { ...unchanged, state: { ...prior, span: null }, events } : unchanged;

  const squads = squadsIn(ref.rider_ids, input.entrants, input.riders);
  const fresh = (id: string) => freshnessOf(input.riders[id]);
  // Holdets arbejdere. Én frisk hjaelper bliver altid hos kaptajnen: den der er sat til at spare sig
  // (den ordre gaelder altid, ejer 21/12), ellers den bedste klatrer. Ingen arbejdere = holdet kan ikke.
  const crewOf = (teamId: string): string[] => {
    const fit = (squads.get(teamId)?.helpers ?? []).filter((id) => input.workOf(id) > 0 && fresh(id) >= t.minFreshness);
    const willing = fit.filter((id) => input.workOf(id) >= 1);
    const climbing = (id: string) => input.entrants[id].abilities.climbing ?? 0;
    const stays = willing.length < fit.length ? null : [...fit].sort((a, b) => climbing(b) - climbing(a) || fresh(b) - fresh(a) || compareIds(a, b))[0];
    return willing.filter((id) => id !== stays).sort((a, b) => fresh(b) - fresh(a) || compareIds(a, b)).slice(0, t.maxWorkers);
  };
  const [lo, hi] = t.relativeEngineBounds;
  const pullOf = (ids: readonly string[]) => ids.reduce((sum, id) => sum + input.workOf(id) * fresh(id) * (input.fieldEngine > 0 ? Math.max(lo, Math.min(hi, input.engineOf(id) / input.fieldEngine)) : 1), 0);
  const canHold = (teamId: string) => !input.ownAheadTeamIds?.has(teamId) && !input.letGoTeamIds.has(teamId) && !tired.has(teamId) && crewOf(teamId).length > 0;

  if (!span || span.team_id === null || !canHold(span.team_id)) {
    const relieved = span?.team_id ?? null;
    if (relieved && crewOf(relieved).length === 0) tired.add(relieved);
    const inRef = new Set(ref.rider_ids);
    const rankByTeam = new Map<string, number>();
    for (const f of favourites.slice(0, t.favouriteRanks)) {
      const teamId = teamOf(input.entrants[f.rider_id]);
      if (teamId && inRef.has(f.rider_id) && !rankByTeam.has(teamId)) rankByTeam.set(teamId, f.rank);
    }
    const leaderTeam = teamOf(input.entrants[favourites[0]?.rider_id]);
    // Foererens hold foerst, ellers det staerkeste favorithold: det med den bedste chance for etapen. Kan eller vil
    // intet hold med en af klassementets forreste, gaar det videre til de oevrige hold med en af dagens bedste.
    const interest = input.interestByTeam(ref.rider_ids);
    const others = [...interest.keys()].filter((id) => !rankByTeam.has(id));
    const able = [...rankByTeam.keys(), ...others].filter(canHold)
      .sort((a, b) => Number(b === leaderTeam) - Number(a === leaderTeam) || Number(rankByTeam.has(b)) - Number(rankByTeam.has(a)) || (interest.get(b) ?? 0) - (interest.get(a) ?? 0) || (rankByTeam.get(a) ?? 0) - (rankByTeam.get(b) ?? 0) || compareIds(a, b));
    const next = able[0] ?? null;
    if (!span || next !== span.team_id) {
      if (span) events.push(endEvent(span, next));
      // Ingen kan tage over, men hullet er under graensen: der er intet at holde lige nu.
      if (next === null && gap < t.startSeconds) return { ...unchanged, state: { ...prior, span: null, tired_team_ids: [...tired].sort(compareIds) }, events };
      const fromKm = Math.max(segment.from_km, input.formationKm);
      const gapBefore = span ? span.last_gap : input.entryGapOf(ref.rider_ids);
      span = {
        team_id: next, group_id: front.id,
        reason: next === null ? "no_team" : relieved ? "relief" : next === leaderTeam ? "leader" : "favourite",
        from_km: fromKm, gap_before: gapBefore,
        ...(relieved ? { relieved_team_id: relieved } : {}),
        last_km: fromKm, last_gap: gapBefore,
      };
      events.push(startEvent(span));
    }
  }

  const segKm = Math.max(0, segment.to_km - segment.from_km);
  const growth = Math.max(0, input.grownSeconds);
  const need = Math.max(0, gap - t.targetSeconds);
  const crew = span.team_id === null ? [] : crewOf(span.team_id);
  const capacity = Math.min(1, pullOf(crew) / t.maxWorkers) * t.closingSecondsPerKm * segKm;
  const closed = crew.length === 0 ? 0 : Math.min(need, growth + capacity);
  const target = ref.gap_seconds - closed;
  // Grupper mellem maalet og favoritgruppen koeres op af den. Den del der kun standser vaeksten, er ikke et
  // ryk: feltet foelger udbruddets fart, saa ryttere bag favoritterne beholder deres afstand til dem.
  const kept = Math.min(closed, growth);
  const moved = closed > 0 ? groups.map((g) => {
    if (g.kind === "breakaway" || g.gap_seconds <= target) return g;
    return { ...g, gap_seconds: g.gap_seconds <= ref.gap_seconds ? target : g.gap_seconds - kept };
  }) : groups;
  let work: FrontWork6912 | null = null;
  if (span.team_id !== null) {
    const intensity = Math.max(t.minIntensity, Math.min(1, Math.max(0, need - growth) / Math.max(1e-9, capacity)));
    work = { groupId: ref.id, byRider: new Map(crew.map((id) => [id, input.workOf(id) * intensity])), km: segKm };
    if (need - closed > t.shortSeconds) tired.add(span.team_id);
  }
  span = { ...span, group_id: front.id, last_km: segment.to_km, last_gap: gap - closed };
  return { groups: moved, state: { ...prior, span, tired_team_ids: [...tired].sort(compareIds) }, events, work };
}
