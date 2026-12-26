// backend/lib/engine/v4/mechanics/helperOwnRace5574.ts
// #5574 (KUN s5_profiles_v3 + kontakten helper_if_captain_dropped_5574, SLUKKET): "Hvis kaptajnen er sat".
// Manageren kan bede en hjaelper koere sit eget loeb, naar kaptajnen er sat (ejer 21/12, 25/12, 26/12).
//
// Hvem:  hjaelper og luksushjaelper paa et hold, hvis manager har gemt ordren. Ogsaa uden etapeplan: hans
//        dag er da uaendret, til skiftet sker. Kaptajnen er holdets kaptajn, ellers dets Sprinter
//        (luxuryHelperCaptainId).
// Hvornaar (vurderes ved hver graense mellem to stykker, aldrig foer foerste stykke er koert):
//   1. Kaptajnen er udgaaet eller i en gruppe bag hjaelperens.
//   2. Hullet er reelt og har holdt lidt, saa et kort hul efter et angreb ikke udloeser den.
//   3. Er kaptajnen foran, eller er hjaelperen selv i udbrud eller angreb: intet.
//   4. Sidder den delte kaptajn i hjaelperens gruppe, hjaelper han ham foerst. Paa en flad etape gaelder
//      det ogsaa holdets Sprinter. Luksushjaelperens genvej (#5982) viger imens, saa han reelt hjaelper.
//   5. Efter et uheld hviler ordren, mens kaptajnen jager med hjaelp fra sit eget hold: til hullet vokser
//      i traek, og aldrig ind i de sidste kilometer. Udgaar han, gaelder den straks.
//   6. Er kaptajnen tilbage i gruppen, fortsaetter planen.
// Virkning: han er en fri rolle med opgaven "Koer for resultatet" i ALLE mekanikker (holdspil, jagt, udbrud,
//        finale, sprinttog), saa han hverken arbejder for eller faar hjaelp af holdet. Etapeplanen staar
//        stille saa laenge (stagePlanEngine `paused`). Arbejdet, han har gjort, refunderes ikke.
//
// Ingen lodtraekning. Uden en ordre er runtime'en null, og loopet er uroert. Haendelserne er til managerens
// egen linje efter etapen; loebsfilmen bruger dem ikke.

import type { EffortLevel, EngineState, Entrant, RaceGroup, RouteV2, Segment, TeamOrder, TimelineEvent } from "../types.ts";
import type { StagePlanTask } from "../../../stagePlan.ts";
import { STAGE_PLAN_FINAL_KM, TASK_EFFORT, isTimeTrialProfile } from "../../../stagePlan.ts";
import { EFFORT_RANK, isAttackGroup7635, observeGroups7635, type Front7635State } from "../../../stagePlanEngine.ts";
import { compareIds } from "../../../compareIds.ts";
import { STAGE_PLAN_DROPPED_7635_TUNING } from "../tuning.ts";
import { LEADOUT_ORDER_KIND, isSprintTrainProfile } from "./leadout.ts";
import { luxuryHelperCaptainId } from "./luxuryHelper5982.ts";

/** Reglens knapper. Belaeg og maalinger er private. `holdKm` er ejerens valg (26/12). */
export const HELPER_OWN_RACE_5574_TUNING = Object.freeze({
  minGapSeconds: STAGE_PLAN_DROPPED_7635_TUNING.minGapSeconds,
  holdKm: 5,
  chaseGrowSeconds: 1,
  chaseGrowPieces: 2,
});

/** Feltet paa rytterens gemte raekke. Udeladt = "Foelg planen". */
export const IF_CAPTAIN_DROPPED_FIELD = "if_captain_dropped";
export const IF_CAPTAIN_DROPPED_OWN_RACE = "own_race";
export const OWN_RACE_5574_ORDER_KIND = "helper_if_captain_dropped_5574";
export const OWN_RACE_5574_EVENT = "helper_own_race";

const OWN_TASK: StagePlanTask = "ride_for_result";
const OWN_EFFORT = TASK_EFFORT[OWN_TASK] as EffortLevel;
const KM_EPSILON = 1e-6;

type Blocked = "other_leader" | "captain_chasing";
type Helper = {
  riderId: string;
  captainId: string | null;
  /** Foerste graense, hvor hullet var reelt (regel 2). */
  since: number | null;
  active: boolean;
  /** Regel 5: kaptajnen jager efter et uheld. `rest`: ordren hviler. */
  chase: { gap: number; grown: number; rest: boolean } | null;
  everActive: boolean;
  /** Kaptajnen var sat, men noget andet gik foran: grunden til linjen efter etapen. */
  blocked: Blocked | null;
  /** Lederen, han hjalp i stedet (regel 4). */
  leaderId: string | null;
  /** Regel 4 lige nu: han hjaelper en anden leder i sin gruppe. */
  helping: boolean;
  /** Kaptajnen var allerede sat, da noget andet holdt ordren tilbage. */
  waited: boolean;
};

export type OwnRace5574 = {
  helpers: Helper[];
  entrants: Readonly<Record<string, Entrant>>;
  distanceKm: number;
  sprintStage: boolean;
  front: Front7635State;
  /** Kaptajner med en hjaelper fra eget hold i gruppen, sidst der blev set efter (regel 5). */
  helpedCaptains: Set<string>;
};

/** Ordre-adapterens side: holdets gemte raekker med feltet. Rollen tjekkes i motoren. */
export function ownRaceOrderFromRow5574(teamId: string, row: { riders?: unknown } | undefined): TeamOrder | null {
  if (!Array.isArray(row?.riders)) return null;
  const riders = row.riders
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .filter((r) => typeof r["rider_id"] === "string" && r[IF_CAPTAIN_DROPPED_FIELD] === IF_CAPTAIN_DROPPED_OWN_RACE)
    .map((r) => r["rider_id"] as string);
  return riders.length ? { team_id: teamId, kind: OWN_RACE_5574_ORDER_KIND, params: { riders } } : null;
}

/** null naar ingen hjaelper paa etapen har ordren. */
export function createOwnRace5574(orders: readonly TeamOrder[], route: RouteV2, entrants: Readonly<Record<string, Entrant>>): OwnRace5574 | null {
  if (isTimeTrialProfile(route.profile_type)) return null;
  const ids = new Set<string>();
  for (const order of orders) {
    const riders = order.kind === OWN_RACE_5574_ORDER_KIND ? order.params?.["riders"] : undefined;
    for (const id of Array.isArray(riders) ? riders : []) {
      if (typeof id !== "string") continue;
      const entrant = entrants[id];
      if (entrant?.role === "helper" && String(entrant.team_id ?? "") === String(order.team_id)) ids.add(id);
    }
  }
  if (ids.size === 0) return null;
  return {
    helpers: [...ids].sort(compareIds).map((riderId) => ({
      riderId, captainId: luxuryHelperCaptainId(String(entrants[riderId].team_id), entrants),
      since: null, active: false, chase: null, everActive: false, blocked: null, leaderId: null, helping: false, waited: false,
    })),
    entrants,
    distanceKm: route.distance_km,
    sprintStage: isSprintTrainProfile(route.profile_type),
    front: { prevGroupOf: null, seen: new Set(), attackGroups: new Set(), streak: new Map() },
    helpedCaptains: new Set(),
  };
}

const racing = (state: EngineState, id: string) => state.riders[id]?.status === "racing";
const groupOf = (state: EngineState, id: string): RaceGroup | undefined => state.groups.find((g) => g.rider_ids.includes(id));
const sameTeam = (rt: OwnRace5574, a: string, b: string) => String(rt.entrants[a]?.team_id ?? "") === String(rt.entrants[b]?.team_id ?? "");

/**
 * Regel 5: sad en hjaelper fra kaptajnens eget hold i hans gruppe lige foer uheldene? Motoren selv taeller
 * enhver hjaelper fra ethvert hold, saa det slaas op for sig.
 */
export function noteBeforeIncidents5574(rt: OwnRace5574, state: EngineState): void {
  rt.helpedCaptains.clear();
  for (const captainId of new Set(rt.helpers.map((h) => h.captainId))) {
    if (captainId === null || !racing(state, captainId)) continue;
    const helped = groupOf(state, captainId)?.rider_ids.some((id) => rt.entrants[id]?.role === "helper" && sameTeam(rt, id, captainId) && racing(state, id));
    if (helped) rt.helpedCaptains.add(captainId);
  }
}

/** Regel 4: en anden af holdets ledere i hjaelperens gruppe. */
function otherLeaderInGroup(rt: OwnRace5574, state: EngineState, helper: Helper, group: RaceGroup): string | undefined {
  return group.rider_ids.find((id) => {
    if (id === helper.captainId || !racing(state, id) || !sameTeam(rt, id, helper.riderId)) return false;
    const role = rt.entrants[id].role;
    return role === "co_captain" || (rt.sprintStage && role === "sprint_captain");
  });
}

function trackChase(rt: OwnRace5574, state: EngineState, helper: Helper, gap: number, segment: Segment): void {
  const { chaseGrowSeconds, chaseGrowPieces } = HELPER_OWN_RACE_5574_TUNING;
  const captainId = helper.captainId!;
  if (state.incident_chasers?.[captainId] === undefined) {
    helper.chase = null;
    return;
  }
  if (!helper.chase) helper.chase = { gap, grown: 0, rest: !helper.active && rt.helpedCaptains.has(captainId) };
  else {
    helper.chase.grown = gap > helper.chase.gap + chaseGrowSeconds ? helper.chase.grown + 1 : 0;
    helper.chase.gap = gap;
    if (helper.chase.grown >= chaseGrowPieces) helper.chase.rest = false;
  }
  // Naeste graense er for sent: motoren fjerner ham foerst fra listen, naar han naar en gruppe.
  if (rt.distanceKm - segment.to_km < STAGE_PLAN_FINAL_KM - KM_EPSILON) helper.chase.rest = false;
}

function ownRaceEvent(rt: OwnRace5574, helper: Helper, km: number, phase: "on" | "off" | "none", reason: string, leaderId?: string | null): TimelineEvent {
  const { riderId, captainId } = helper;
  // Har holdet ingen kaptajn, er lederen dets Sprinter, og linjen skal sige det.
  const leaderRole = captainId !== null && rt.entrants[captainId]?.role === "sprint_captain" ? { leader_role: "sprint_captain" } : {};
  return { km: Math.round(km * 100) / 100, type: OWN_RACE_5574_EVENT, params: { rider_id: riderId, captain_id: captainId, ...leaderRole, phase, reason, ...(leaderId ? { leader_id: leaderId } : {}) } };
}

/** Skift ved stykkets start (tilstanden er udgangen af det forrige stykke). */
export function advanceOwnRace5574(rt: OwnRace5574, args: { state: EngineState; segment: Segment; segmentIndex: number }): TimelineEvent[] {
  const { state, segment, segmentIndex } = args;
  const events: TimelineEvent[] = [];
  observeGroups7635(rt.front, state.groups);
  const stop = (helper: Helper, reason: string, leaderId?: string) => {
    if (!helper.active) return;
    helper.active = false;
    events.push(ownRaceEvent(rt, helper, segment.from_km, "off", reason, leaderId));
  };
  for (const helper of segmentIndex === 0 ? [] : rt.helpers) {
    const { riderId, captainId } = helper;
    const own = groupOf(state, riderId);
    helper.helping = false;
    if (captainId === null || !own || !racing(state, riderId)) {
      helper.active = false;
      continue;
    }
    const captainOut = !racing(state, captainId);
    const captainGroup = captainOut ? undefined : groupOf(state, captainId);
    const gap = captainOut ? Infinity : captainGroup && captainGroup.id !== own.id ? captainGroup.gap_seconds - own.gap_seconds : 0;
    if (!(gap > 0)) {
      helper.since = null;
      helper.waited = false;
      helper.chase = null;
      if (helper.blocked === "captain_chasing") helper.blocked = null; // han naaede tilbage
      stop(helper, gap < 0 ? "helper_dropped" : "captain_back");
      continue;
    }
    if (gap >= HELPER_OWN_RACE_5574_TUNING.minGapSeconds) helper.since ??= segment.from_km;
    else if (!helper.active) {
      helper.since = null;
      helper.waited = false;
    }
    if (captainOut) helper.chase = null;
    else trackChase(rt, state, helper, gap, segment);

    const held = captainOut || helper.active || (helper.since !== null && segment.from_km - helper.since >= HELPER_OWN_RACE_5574_TUNING.holdKm - KM_EPSILON);
    if (!held) continue;
    // Er han foerst i gang, maa han gerne selv angribe.
    if (!helper.active && (own.kind === "breakaway" || isAttackGroup7635(own, rt.front.attackGroups))) {
      helper.waited = true;
      continue;
    }
    const leaderId = otherLeaderInGroup(rt, state, helper, own);
    if (leaderId) {
      helper.blocked = "other_leader";
      helper.leaderId = leaderId;
      helper.helping = true;
      helper.waited = true;
      stop(helper, "other_leader", leaderId);
      continue;
    }
    if (helper.chase?.rest) {
      helper.blocked = "captain_chasing";
      helper.waited = true;
      continue;
    }
    if (helper.active) continue;
    helper.active = true;
    helper.everActive = true;
    events.push(ownRaceEvent(rt, helper, segment.from_km, "on", captainOut ? "captain_out" : helper.waited ? "dropped_earlier" : "dropped"));
  }
  noteBeforeIncidents5574(rt, state);
  return events;
}

/** Rytterne, der koerer deres eget loeb lige nu. Etapeplanen staar stille for dem. */
export function ownRacePaused5574(rt: OwnRace5574): ReadonlySet<string> {
  return new Set(rt.helpers.filter((h) => h.active).map((h) => h.riderId));
}

/** Startlisten for stykket. Samme objekt, naar ordren intet aendrer. */
export function ownRaceEntrants5574(rt: OwnRace5574, entrants: Record<string, Entrant>): Record<string, Entrant> {
  const changed = rt.helpers.filter((h) => h.active || (h.helping && entrants[h.riderId].luxury_helper === true));
  if (changed.length === 0) return entrants;
  const out = { ...entrants };
  for (const { riderId, active } of changed) {
    // Genvejen goer ham til en fri rolle, naar kaptajnen ikke er i gruppen (luxuryHelperTeamPlayEntrants).
    const { luxury_helper: _shortcut, ...rest } = entrants[riderId];
    out[riderId] = active ? { ...rest, role: "free_role", effort: OWN_EFFORT } : rest;
  }
  return out;
}

export function ownRaceTasks5574(rt: OwnRace5574, tasks: Record<string, StagePlanTask> | undefined): Record<string, StagePlanTask> | undefined {
  const active = ownRacePaused5574(rt);
  if (active.size === 0) return tasks;
  const out = { ...tasks };
  for (const id of active) out[id] = OWN_TASK;
  return out;
}

/** Sprinttoget uden dem, der koerer deres eget loeb. Samme liste, naar ingen goer. */
export function ownRaceOrders5574(rt: OwnRace5574, orders: readonly TeamOrder[]): readonly TeamOrder[] {
  const active = ownRacePaused5574(rt);
  if (active.size === 0) return orders;
  return orders.map((order) => {
    const train = order.params?.["leadout_rider_ids"];
    if (order.kind !== LEADOUT_ORDER_KIND || !Array.isArray(train) || !train.some((id) => active.has(id))) return order;
    return { ...order, params: { ...order.params, leadout_rider_ids: train.filter((id) => !active.has(id)) } };
  });
}

type Efforts = Record<string, EffortLevel> | undefined;

/**
 * Indsatsen til juryen (den sidste) og til traetheden (den haardeste). null = ingen koerte sit eget loeb,
 * og etapeplanens tal er uroerte.
 */
export function ownRaceEfforts5574(rt: OwnRace5574, entrants: Readonly<Record<string, Entrant>>, plan: { final: Efforts; load: Efforts }): { final: Record<string, EffortLevel>; load: Record<string, EffortLevel> } | null {
  const ridden = rt.helpers.filter((h) => h.everActive);
  if (ridden.length === 0) return null;
  const final = { ...plan.final }, load = { ...plan.load };
  for (const { riderId, active } of ridden) {
    const base = entrants[riderId].effort;
    final[riderId] = active ? OWN_EFFORT : final[riderId] ?? base;
    const planned = load[riderId] ?? base;
    load[riderId] = EFFORT_RANK[planned] >= EFFORT_RANK[OWN_EFFORT] ? planned : OWN_EFFORT;
  }
  return { final, load };
}

/** Lige foer finalen: hvorfor ordren ikke gik i gang, for hver hjaelper, der stadig er i loebet. */
export function finishOwnRace5574(rt: OwnRace5574, state: EngineState, km: number): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const helper of rt.helpers) {
    if (helper.everActive || !racing(state, helper.riderId)) continue;
    const { captainId, blocked } = helper;
    const own = groupOf(state, helper.riderId), captain = captainId === null ? undefined : groupOf(state, captainId);
    const captainOut = captainId !== null && !racing(state, captainId);
    const behind = own && captain && own.id !== captain.id ? captain.gap_seconds - own.gap_seconds : 0;
    // Foran i et udbrud eller et angreb er kaptajnen ikke noedvendigvis sat, bare bagved.
    const ahead = !!own && (own.kind === "breakaway" || isAttackGroup7635(own, rt.front.attackGroups));
    const real = HELPER_OWN_RACE_5574_TUNING.minGapSeconds;
    const reason = captainId === null ? "no_captain" : blocked
      ?? (ahead && (behind > 0 || captainOut) ? "helper_away"
        : captainOut ? "captain_out_late"
        : behind >= real ? "too_late"
        : behind <= -real ? "helper_dropped" : "captain_not_dropped");
    events.push(ownRaceEvent(rt, helper, km, "none", reason, reason === "other_leader" ? helper.leaderId : null));
  }
  return events;
}
