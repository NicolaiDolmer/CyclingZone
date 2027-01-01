import { GROUP_CLOCK_CONTACT_EPSILON } from "../groupClock.ts";
import { findFieldChaseGroup, findChaseGroup, floorChaseWanted7730, isBreakawayPiece, judgeFloorChase7730, rejoinBreakawayPiece, withBreakawayDrops } from "./chaseGroup.ts";
import { pursuitContactKm } from "../exactPlace.ts";
// backend/lib/engine/v4/mechanics/breakaway.ts
// Race Engine v4 F3 (#4030, #3855): M5 - udbrud v2, jagt-interesse-modellen
// fra #2416, foldet ind som v4's udbrudsmekanik (mor-spec §3.3/§4 M5).
// SSOT: docs/superpowers/specs/2026-08-20-race-engine-v4-intra-stage-design.md
// §3.3/§4 M5. Ordre-kontrakt: docs/superpowers/specs/2026-08-21-race-tactics-
// orders-v1-design.md (T3: breakaway_stance + try_break, bounded).
//
// REN — ingen import fra oevrigt backend, ingen IO/Date/Math.random. rng bruges
// KUN via ctx.rngFor (seedet, per-rytter-hash). Muterer aldrig input-state.
//
// ARKITEKTUR-NOTE:
//
//  1. WIRET 3/9 (#4615): `SegmentHookContext` baerer nu `orders: readonly
//     TeamOrder[]` (den AABNE konvolut fra types.ts), `MechanicHooks` har et
//     `breakaway`-felt, og `index.ts`'s LIVE_MECHANIC_HOOKS kalder dette hook
//     paa HVERT segment — efter climb/descent, foer finale. Ordrerne laeses via
//     `parseBreakawayOrders` (kind === "team_tactics"), samme moenster som
//     `mechanics/leadout.ts`'s `parseLeadoutOrders` (kind === "leadout").
//  2. `TeamOrder` er BEVIDST stadig konvolutten og ikke T3-formen: rolle-vs-
//     ordre-modsigelsen (#4246, `hunter` vs `try_break`) er ejer-gated og ikke
//     afgjort. `BreakawayTeamOrder` nedenfor er specens T3-form 1:1; naar #4246
//     er afgjort og konvolutten fryses, kollapser parseren til identitet.
//  3. HOLDSPECIFIK JAGT (#5570, ejer 23/9: lag 1 i "Holdmoedet"). Foer tog
//     `stanceSignal` gennemsnittet over ALLE hold med en ordre, og
//     teamOrdersAdapter giver hvert hold paa startlisten en ordre (default
//     neutral) — én spillers "jag" flyttede derfor signalet med 1/N, og jagten
//     var gratis. `Entrant.team_id` findes nu (M16), saa `teamChasePlan` goer
//     det holdvist: et holds "jag" virker GENNEM holdets egne ryttere i
//     jagtgruppen (antal, evne relativt til feltet, effort, og hvor meget de
//     allerede har brugt), neutrale hold udvander intet, og "lad gaa" traekker
//     holdets andel af jagtgruppen ud af den naturlige jagt. Jagten koster
//     jaegerne hold-CP (`team_cp_factor`, samme valuta og samme gulv/loft som
//     M16's holdspil) — se `applyChaseCost`. `try_break` laeses stadig direkte
//     fra `order.riders[].rider_id`. En startliste uden `team_id` har ingen
//     hold at jage med: signalet er 0 og ingen betaler (golden fixtures uaendret).
//
// MEKANIK (mor-spec §3.3 + §4 M5 + #2416):
//  - Formation: forsoeges PRAECIS ÉN gang pr. etape, paa det foerste segment
//    (segmentIndex === 0). Kandidat-score pr. rytter = vaegtet
//    aggression/endurance/tempo, `try_break` OEGER scoren BOUNDED (garanterer
//    ALDRIG medlemskab — score->sandsynlighed, seeded rng-rul pr. rytter).
//    Gruppestoerrelsen er BOUNDED ([MIN,MAX]) via deterministisk score-baseret
//    fyld/trim naar antallet af rul falder uden for baandet — se
//    `selectBreakawayRiders` for det fulde, testbare kontrakt-udkast.
//  - Jagt-interesse (#2416): hvert efterfoelgende segment (mens en udbruds-
//    gruppe eksisterer og ikke er indhentet) beregnes en NETTO jagt-fordel af
//    sprinterhold-interesse (finale-type-vaegtet feltets kollektive sprint-evne)
//    + GC-trussel-proxy (udbrydernes kollektive climbing/tempo/tt — F2 har intet
//    reelt GC, jf. `virtual_gc`-kommentaren i types.ts) + sen-etape-uro, MINUS
//    udbruddets egen motorstyrke (kollektiv endurance/tempo + antal-bonus).
//    Hold-ordrers `breakaway_stance` justerer nettofordelen BOUNDED (chase
//    forstaerker, let_go daemper — clamp forhindrer fortegns-omvending), nu
//    holdspecifikt og med en pris (punkt 3 ovenfor, #5570).
//  - Fanget: naar den akkumulerede lukning bringer jagt-gruppens gap under
//    `tuning.groups.mergeThresholdSeconds`, emitteres `breakaway_caught` —
//    den FAKTISKE sammensmeltning sker af segmentLoop's egen `mergeGroups`-kald
//    (som koerer LIGE EFTER hooks, samme moenster som descent.ts/climbSelection.ts).
//  - Overlevet: hvis udbruddet stadig eksisterer som egen gruppe paa etapens
//    SIDSTE segment, emitteres `breakaway_survived` (finale.ts afgoer derefter
//    om forspringet baeres helt i maal eller indhentes i selve finalen).

import { bookFinishDescentClosure, finishDescentIndexFor, finishDescentRemainingCapSeconds, S5_ONE_DAY_LET_GO_MAX_GAP_SCALE_BY_PROFILE, timeModelTuningFor } from "./timeModel.ts";
import type {
  AbilityKey,
  Entrant,
  EngineState,
  FinaleType,
  ProfileType,
  RaceGroup,
  RiderState,
  SegmentHookContext,
  TeamOrder,
  SegmentHookResult,
  TimelineEvent,
} from "../types.ts";
import { makeGroupId, splitGroup } from "../groups.ts";
import { fieldFinaleTypeBehindBreakaway, isBunchCatchRoute } from "../finale.ts";
import { BREAKAWAY_CHASE_V3_TUNING, BREAKAWAY_EXTRA_TUNING, EFFORT_GAIN_EXTRA_TUNING, S5_PROFILES_TUNING, S5_V3_BREAKAWAY_TUNING, S5_V3_GC_LEASH_7258_TUNING, TEAM_PLAY_EXTRA_TUNING } from "../tuning.ts";
import { helperCostMultiplier } from "./teamPlay.ts";
import {
  applySmallBreakPullCost,
  BREAKAWAY_SIZE_OFFICIAL_V3_EXTRA,
  breakawayMaxSizeV3,
  breakawaySizeProfileOfficialV3,
  breakawaySizeProfileV3,
  type BreakawaySizeProfile,
  DANGEROUS_ATTEMPT_TUNING,
  effectiveTryBreakByRider,
  resolveMorningBreakFormation,
  smallBreakPaceV3,
  type FormationRider,
  type FormationStance,
} from "./breakawayPermission.ts";
import {
  assessGcThreat,
  formationDangerTeams,
  isSyntheticFirstStage,
  normalizeGcContext,
  oneDayProtectedRider,
  protectedRiderForTeam,
  s5MorningGcExcludedRiders,
  raceGcAbilityModel,
  s5ReformationExcludedRiders,
  type DangerModel,
  type GcDangerTuning,
  type GcThreat,
} from "./gcThreat.ts";
import {
  advanceTeamReaction,
  availableReactionWorkers,
  capPreventiveIntensity,
  brakedLetGoGrowth,
  letGoBrake,
  letGoBrakingTeams,
  letGoOrderTeamIds, // #7557
  MANAGER_LET_GO_7557_PARAM, // #7557
  LET_GO_BRAKE_TUNING,
  planTeamReaction,
  type ReactionStance,
  type TeamReactionPlan,
} from "./teamChaseReaction.ts";
import type { EngineTuning, GcContext, RouteV2, TeamReactionState } from "../types.ts";
import { finalClimbStartIndex, mountainSelectionKnobsFor, phaseChaseClosingScale, phaseLetGoMaxGapScale, preFinalChaseClosingScale6912 } from "./mountainSelection.ts";
import { MANAGER_CHASE_6912_PARAM, addWork, breakawayCurve6912Applies, curveAppliesToBreak, curveChaseWork, curveClosingCapSeconds, curveControlActive, curveControlledClosing, curveFloorExtraSeconds, curveLetGoSplitKm, curvePeakSeconds, curveScaledGrowthSeconds, curveTargetSeconds, curveTopKm, curvePreFinalLift, curveUpperBoundApplies } from "./breakawayCurve6912.ts"; // #6912
import { rollingLetGoBalance } from "./rollingBreakaway.ts";
import { isLongAttackGroup7884 } from "./longAttack7884.ts"; // #7884 (slukket)
import { openAttacks6912, trackAttacks6912 } from "./openAttacks6912.ts"; // #6912 + #7884 (slukket)
import { breakForce, breakRoomSeconds, capClosing, catchPlaceKm, chaseForce, easeField, floorCap, followField, groupOf, holdKm, lateCatchForRace, lateCatchStartKm, paidShare, roomCeiling, type CatchMoves6912, type LateCatchTuning } from "./lateCatch6912.ts"; // #6912 (slukket)
import { OWN_STANCE_6912_PARAM, aheadGroups6912, anyAheadGroups6912, assignChase6912, closeHold6912, dayBreakaway6912, favouriteGroup6912, favourites6912, frontBreakaway6912, frontOpen6912, gapToRiders6912, holdDistance6912, holdTuning6912, noteChases6912, orderedChase6912, outOfChase6912, overallWinThreatened6912, releaseAutoChase6912, restingTeams6912, sparedLastHelpers6912 } from "./breakawayHold6912.ts"; // #6912
import { chasingCrews6912, chasingTeams6912, ownChase6912, type Chase6912 } from "./ownChase6912.ts"; // #6912
import { bookJagKm6912, kmLeft6912, mergeFrontWork6912, noteFrontWork6912, type FrontWork6912 } from "./frontWork6912.ts"; // #6912
import { lateAttack } from "./lateAttack.ts";
import { hillyFinish8189ChaseScale, hillyFinish8189LetGoScale } from "./hillyFinish8189.ts"; // #8189
import { s5V3AutoChaseIntensity, s5V3ClimbChaseApplies, s5V3ClimbChaseClosing, s5V3ClimbChaseIntensity, s5V3ClimbChaseLeashSeconds, s5V3ControlledClosing, s5V3ControlTargetSeconds, s5V3FinaleWeightScale, s5V3HillyChaseApplies, s5V3InControlFinale, s5V3InterestedTeamIds, s5V3LetGoMaxGapScale, s5V3PreFinalChaseClosingScale, s5V3RealisticLeadApplies, s5V3RealisticLeadCeilingSeconds } from "./breakawayV3_6804.ts";
import { compareIds } from "../../../compareIds.ts";
import { s5V3MountainLetGoInterestScale } from "./breakawayInterest7160.ts"; // #7160
import { s5V3P2OffForHarmlessBreak } from "./breakawayInterest7160P2.ts"; // #7160 valg A2
import { projectedFinalGaps, projectedTopRiders, s5V3ProjectedControlTargetSeconds, stageFavourites, stageFavouriteSpontaneousScale } from "./gcBreakawayLeash7258.ts"; // #7258
import { s5FinaleDemandVector } from "../s5Profiles.ts"; // #7258 (C)

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function normAbility(v: number | undefined): number {
  return clamp(Number(v) || 0, 0, 99) / 99;
}

// ── Ordre-kontrakt (T3, tactics-orders-v1-design.md) ─────────────────────────
// Se filens toppe-kommentar punkt 2: matcher specens form 1:1 og parses ud af
// types.ts's aabne TeamOrder-konvolut.

export type BreakawayStance = "chase" | "neutral" | "let_go";

export type BreakawayTeamOrder = {
  team_id: string;
  breakaway_stance: BreakawayStance;
  riders: Array<{ rider_id: string; try_break: boolean }>;
  // #6912 (KUN kontakten breakawayCurve6912): manageren har selv gemt stancen for etapen
  // (broen saetter MANAGER_CHASE_6912_PARAM). Udeladt = holdets standard (rolle/M14).
  manager_set?: true;
  manager_let_go?: true; // #7557 (kontakten): se MANAGER_LET_GO_7557_PARAM
  own_stance_6912?: true; // #6912 (kontakten breakaway_hold_6912): managerens eget valg (OWN_STANCE_6912_PARAM)
  auto_chase_6912?: true; // #6912: automatisk jagt som vurderingen kan vaelge igen (releaseAutoChase6912)
};

/** Konvolut-`kind` M5 fortolker (orders/teamOrdersAdapter.ts's toEngineTeamOrder skriver den). */
export const TEAM_TACTICS_ORDER_KIND = "team_tactics";

const VALID_STANCES: ReadonlySet<string> = new Set(["chase", "neutral", "let_go"]);

/**
 * Udtraekker M5's T3-ordrer fra den aabne `TeamOrder`-konvolut (samme moenster
 * som leadout.ts's parseLeadoutOrders). Defensiv mod drift: ukendt stance
 * falder til "neutral", ikke-arrays til tom rytterliste, ryttere uden
 * `rider_id` droppes — en korrupt ordre maa aldrig vaelte en simulering.
 * Ét hold kan kun have ÉN team_tactics-ordre pr. etape; ved dubletter vinder
 * den sidste (array-raekkefolge, deterministisk).
 */
export function parseBreakawayOrders(orders: readonly TeamOrder[] | undefined): BreakawayTeamOrder[] {
  if (!orders || orders.length === 0) return [];
  const byTeam = new Map<string, BreakawayTeamOrder>();
  for (const order of orders) {
    if (order.kind !== TEAM_TACTICS_ORDER_KIND) continue;
    const params = order.params ?? {};
    const rawStance = params["breakaway_stance"];
    const stance: BreakawayStance = VALID_STANCES.has(rawStance as string)
      ? (rawStance as BreakawayStance)
      : "neutral";
    const rawRiders = Array.isArray(params["riders"]) ? (params["riders"] as unknown[]) : [];
    const riders = rawRiders
      .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
      .filter((r) => typeof r["rider_id"] === "string")
      .map((r) => ({ rider_id: r["rider_id"] as string, try_break: r["try_break"] === true }));
    byTeam.set(order.team_id, { team_id: order.team_id, breakaway_stance: stance, riders, ...(params[MANAGER_CHASE_6912_PARAM] === true ? { manager_set: true as const } : {}), ...(params[MANAGER_LET_GO_7557_PARAM] === true || (stance === "let_go" && params[OWN_STANCE_6912_PARAM] === true) ? { manager_let_go: true as const } : {}), ...(params[OWN_STANCE_6912_PARAM] === true ? { own_stance_6912: true as const } : {}) });
  }
  return [...byTeam.values()].sort((a, b) => compareIds(a.team_id, b.team_id));
}

/** Ordrerne som jagten laeser dem. #6912 (KUN kontakten): en automatisk jagt er frigivet til vurderingen. */
function chaseOrders(ctx: SegmentHookContext, state: EngineState): BreakawayTeamOrder[] {
  const parsed = parseBreakawayOrders(ctx.orders);
  const orders = ctx.breakawayHold6912?.assess ? releaseAutoChase6912(parsed) : parsed;
  if (!ctx.lateCatch6912) return orders;
  // Ejer 28/12: et hold uden managerens ordre jager kun med en grund, paa alle terraener. Uden en chance paa etapen er holdet
  // neutralt, og saa kan klassementets reaktion stadig faa det til at koere, hvis dets samlede placering er truet.
  const { interestByTeam } = stageWinChaseForceV3({ chaseGroupRiderIds: state.groups.flatMap((g) => g.rider_ids), entrants: ctx.entrants, finaleType: ctx.route.finale_type, abilityScale: 1, profileType: ctx.route.profile_type, teamSignals: new Map() });
  return orders.map((o) => (o.breakaway_stance === "chase" && o.own_stance_6912 !== true && !((interestByTeam.get(o.team_id) ?? 0) > 0) ? { ...o, breakaway_stance: "neutral" as const } : o));
}

export type BreakawayHookContext = SegmentHookContext;

export type BreakawayHook = (state: EngineState, ctx: BreakawayHookContext) => SegmentHookResult;

// ── Formation (lokale konstanter — samme "intern implementeringsdetalje"-
// praecedens som climbSelection.ts's GRADIENT_NORM_PCT: kun de reelt kali-
// brerbare haandtag ligger i tuning.ts's BREAKAWAY_EXTRA_TUNING) ──────────────

const FORMATION_SEGMENT_INDEX = 0;
const MIN_BREAKAWAY_SIZE = 2;
const MAX_BREAKAWAY_SIZE = 8;
const INITIAL_GAP_SECONDS = 25; // hovedstart ved formation (reelle udbrud har typisk allerede et forspring km 1)
// #5812: udbruddet gaar kort inde i foerste segment, ikke paa dets to_km. Paa en
// rute hvor foerste segment er langt (en flad etape skrevet som ét segment)
// ville "udbrud gaar" ellers staa paa maalstregen.
const FORMATION_WINDOW_KM = 12;

/** Km hvor udbruddet dannes paa formations-segmentet (#5812). Eksporteret for kontrakt-tests. */
export function formationKmFor(segment: { from_km: number; to_km: number }): number {
  return round2(Math.min(segment.to_km, segment.from_km + FORMATION_WINDOW_KM));
}

const JOIN_SCORE_WEIGHTS: Readonly<Record<"aggression" | "endurance" | "tempo", number>> = {
  aggression: 0.45,
  endurance: 0.3,
  tempo: 0.25,
};
const TRY_BREAK_SCORE_BOOST = 0.12; // bounded additiv boost — "oeger sandsynligheden, garanterer ALDRIG" (T3)
const JOIN_PROBABILITY_BASE = 0.05;
const JOIN_PROBABILITY_SCORE_GAIN = 0.35;
const JOIN_PROBABILITY_BOUNDS: readonly [number, number] = [0.02, 0.5];

type JoinCandidate = { riderId: string; score: number; wantsToJoin: boolean };

/**
 * Kandidat-score (stoej-fri): vaegtet aggression/endurance/tempo + bounded
 * try_break-boost + (#5580) indsats-plus for en leder paa `protect`.
 */
export function computeJoinScore(
  abilities: Record<AbilityKey, number>,
  tryBreak: boolean,
  effortBoost = 0,
): number {
  const base =
    JOIN_SCORE_WEIGHTS.aggression * normAbility(abilities.aggression) +
    JOIN_SCORE_WEIGHTS.endurance * normAbility(abilities.endurance) +
    JOIN_SCORE_WEIGHTS.tempo * normAbility(abilities.tempo);
  const boost = Number.isFinite(effortBoost) ? Math.max(0, effortBoost) : 0;
  return clamp(base + (tryBreak ? TRY_BREAK_SCORE_BOOST : 0) + boost, 0, 1);
}

/** Roller der er holdets leder (modtager arbejdet) og dermed kan "angribe" paa protect. */
const LEADER_ROLES: ReadonlySet<string> = new Set(["captain", "sprint_captain", "co_captain"]); // #5981: delt kaptajn som kaptajnen

/**
 * #5580 (M1 punkt 3, ejer 23/9 valg 1c: `protect` = "arbejd eller angrib"):
 * en kaptajn/sprint-kaptajn paa `protect` foelger angreb, dvs. et lille plus i
 * join-scoren. For hjaelpere, jaegere og fri rolle er plusset ALTID 0: for dem
 * betyder `protect` at arbejde for holdet. Mindre end try_break-boostet (laast
 * af test), saa en eksplicit ordre vejer tungere end indsatstrinnet.
 *
 * Eksporteret for direkte kontrakt-tests.
 */
export function effortJoinBoost(
  role: string | undefined,
  effort: string | undefined,
  boost: number = EFFORT_GAIN_EXTRA_TUNING.leaderProtectJoinBoost,
): number {
  if (effort !== "protect" || !role || !LEADER_ROLES.has(role)) return 0;
  return Number.isFinite(boost) ? Math.max(0, boost) : 0;
}

/** try_break-boostet, eksporteret saa testen kan laase at indsats-plusset er mindre. */
export const TRY_BREAK_JOIN_SCORE_BOOST = TRY_BREAK_SCORE_BOOST;

/** Score -> sandsynlighed, bounded [0.02, 0.5] — aldrig 0 (fuldstaendig umulig) eller 1 (garanteret). */
export function joinProbability(score: number): number {
  return clamp(JOIN_PROBABILITY_BASE + JOIN_PROBABILITY_SCORE_GAIN * score, ...JOIN_PROBABILITY_BOUNDS);
}

/**
 * Udbruds-udvaelgelse (eksporteret for direkte kontrakt-tests). Rene input
 * (candidateIds, score-lookup, rng-lookup) -> deterministisk udvalgt delmaengde,
 * BOUNDED til [MIN_BREAKAWAY_SIZE, MAX_BREAKAWAY_SIZE] naar feltet er stort nok.
 * Rul afgoer FOERST hvem der "vil med" (score-drevet sandsynlighed, seeded pr.
 * rytter); et deterministisk score-sorteret fyld/trim retter derefter KUN
 * stoerrelsen til baandet — try_break-flaget paavirker ALDRIG fyld/trim-trinnet
 * (kun selve join-rullet), saa flaget aldrig kan "garantere" medlemskab.
 */
export function selectBreakawayRiders(
  candidates: JoinCandidate[],
  minSize: number = MIN_BREAKAWAY_SIZE,
  maxSize: number = MAX_BREAKAWAY_SIZE,
): string[] {
  const bySeed = candidates.filter((c) => c.wantsToJoin).map((c) => c.riderId);
  const scoreDesc = [...candidates].sort((a, b) => b.score - a.score || compareIds(a.riderId, b.riderId));

  let selected = new Set(bySeed);
  if (selected.size < Math.min(minSize, candidates.length)) {
    for (const c of scoreDesc) {
      if (selected.size >= Math.min(minSize, candidates.length)) break;
      selected.add(c.riderId);
    }
  } else if (selected.size > maxSize) {
    const kept = scoreDesc.filter((c) => selected.has(c.riderId)).slice(0, maxSize);
    selected = new Set(kept.map((c) => c.riderId));
  }
  return [...selected].sort();
}

/**
 * Formations-forsoeg (kaldes kun paa FORMATION_SEGMENT_INDEX). Behandler den
 * (typisk ene) start-peloton uafhaengigt af antal grupper — hvis flere grupper
 * allerede eksisterer (usaedvanligt paa segment 0), forsoeges formation KUN i
 * den stoerste (peloton-lignende) gruppe.
 */
function attemptFormation(
  state: EngineState,
  ctx: BreakawayHookContext,
  tryBreakRiderIds: ReadonlySet<string>,
  // #6369 (KUN s5_profiles_v1, nyt udbrud efter tidlig indhentning): udelukkede
  // ryttere, egen km og egen rng-stroem. Udeladt = morgenudbruddet, bit-identisk.
  reform?: { excluded: ReadonlySet<string>; km: number },
): SegmentHookResult {
  const events: TimelineEvent[] = [];
  const sourceGroup = [...state.groups].sort((a, b) => b.rider_ids.length - a.rider_ids.length || compareIds(a.id, b.id))[0];
  if (!sourceGroup || sourceGroup.rider_ids.length < MIN_BREAKAWAY_SIZE + 1) return { state, events };

  const candidates: JoinCandidate[] = [];
  for (const riderId of sourceGroup.rider_ids) {
    const entrant = ctx.entrants[riderId];
    const riderState = state.riders[riderId];
    if (!entrant || !riderState || riderState.status !== "racing") continue;
    if (reform?.excluded.has(riderId)) continue;
    // M12-wiring (#4632, ejer-beslutning 6/9): en rytter i grupettoen forsoeger
    // ALDRIG at komme med i udbruddet. Det er ikke en sandsynligheds-daempning
    // men en udelukkelse af KANDIDAT-listen: "grupetto" betyder ordret at
    // rytteren har opgivet dagen og koerer med for at komme hjem inden for
    // tidsgraensen (M15), og et udbrud er det stik modsatte valg. Udelukkelsen
    // sker FOER rullet, saa den hverken bruger eller forbruger rng-stroemmen
    // for rytteren — determinismen for de OEVRIGE ryttere er dermed uaendret
    // (hver rytters rul er seedet paa hans eget rider_id, ikke paa et index).
    if (entrant.effort === "grupetto") continue;
    const tryBreak = tryBreakRiderIds.has(riderId);
    const score = computeJoinScore(entrant.abilities, tryBreak, effortJoinBoost(entrant.role, entrant.effort));
    const p = joinProbability(score);
    const roll = ctx.rngFor(reform ? "breakaway_rejoin" : "breakaway_join", riderId)();
    candidates.push({ riderId, score, wantsToJoin: roll < p });
  }
  if (candidates.length < MIN_BREAKAWAY_SIZE + 1) return { state, events };

  const maxSize = Math.min(MAX_BREAKAWAY_SIZE, candidates.length - 1);
  const selected = selectBreakawayRiders(candidates, MIN_BREAKAWAY_SIZE, maxSize);
  if (selected.length === 0) return { state, events };

  // #6369: et nyt udbrud kan dannes i SAMME segment som morgenudbruddet (hentet i
  // et langt segment); eget id-rum, saa film og historik aldrig blander de to.
  const newGroupId = makeGroupId("breakaway", ctx.segmentIndex * 1000 + (reform ? 500 : 0));
  const groups = splitGroup(state.groups, sourceGroup.id, selected, {
    id: newGroupId,
    kind: "breakaway",
    gapSecondsDelta: -INITIAL_GAP_SECONDS,
    // #5578: dagens udbrud. Udbrudsankeret taeller kun sejre herfra.
    origin: "breakaway",
  });

  events.push({
    km: reform ? reform.km : formationKmFor(ctx.segment),
    type: "breakaway_formed",
    // #6369: et nyt udbrud efter indhentningen er maerket, saa deltagelses-
    // historikken (raceParticipationHistory.ts) goer det til dagens udbrud.
    params: { group_id: newGroupId, rider_ids: [...selected], ...(reform ? { reformation: true } : {}) },
  });

  return { state: { ...state, groups }, events };
}

/**
 * #6369 (KUN s5_profiles_v1): et nyt udbrud efter en tidlig indhentning. S5's
 * trusselsmodel jager et morgenudbrud med en farlig klassementsrytter straks
 * (8 hold, hentet efter faa km paa en flad etape). Uden dette koerte feltet
 * samlet resten af dagen; i virkeligheden gaar et nyt udbrud uden ham. Hentes
 * udbruddet inden for `maxStageFraction` af etapen, forsoeges ét nyt (hoejst
 * `maxReformations`), uden det hentede udbruds ryttere og uden klassementets
 * forreste. Eksporteret for kontrakt-tests.
 */
export const S5_REFORMATION_TUNING = Object.freeze({
  maxReformations: 1,
  maxStageFraction: 0.4,
  excludeGcRankAtMost: 20,
  afterCatchKm: 5,
});

/**
 * #6818 (ejer 21/10: klassementsryttere "slet ikke generelt faar lov til at komme
 * afsted i udbrud, det er meningen at det skal ske meget sjaeldent"). KUN s5_profiles_v2.
 *  - excludeGcRankAtMost: stillingens top (fra etape 2 i et etapeloeb).
 *  - potentialMaxGapSeconds: klassementspotentialet taeller kun inden for dette hul til foereren.
 * Plus klassementspotentialet: feltets bedste paa klassementsevne (gcThreat.s5MorningGcExcludedRiders);
 * paa foerste etape (alle lige) kun evnen.
 * Endagsloeb og loeb uden stilling: intet blokeres.
 */
export const S5_MORNING_GC_EXCLUSION = Object.freeze({ excludeGcRankAtMost: 10, potentialMaxGapSeconds: 600 });

/** #6818: de ryttere hvis morgenudbrudsforsoeg blokeres under s5_profiles_v2. Eksporteret for kontrakt-tests. */
export function s5MorningGcBlockedRiders(ctx: Pick<BreakawayHookContext, "gcContext" | "entrants">, racingRiderIds: readonly string[]): Set<string> {
  return s5MorningGcExcludedRiders(normalizeGcContext(ctx.gcContext), ctx.entrants, S5_MORNING_GC_EXCLUSION.excludeGcRankAtMost, new Set(racingRiderIds), S5_MORNING_GC_EXCLUSION.potentialMaxGapSeconds);
}

function withS5Reformation(result: SegmentHookResult, ctx: BreakawayHookContext): SegmentHookResult {
  const current = findBreakawayGroups(result.state.groups).filter((g) => g.origin === "breakaway"); // kun morgen-/reformationsudbrud, aldrig et nedkoerselsangreb
  if (current.length > 0) {
    // Husk udbruddets ryttere; indhentningen (sammenlaegningen) sker senere i loopet.
    // Akkumuleret: en udbryder der allerede er sat af, er stadig fra det hentede udbrud.
    const roster = new Set([...(result.state.s5_last_break_rider_ids ?? []), ...current.flatMap((g) => g.rider_ids)]);
    return { ...result, state: { ...result.state, s5_last_break_rider_ids: [...roster].sort() } };
  }
  const last = result.state.s5_last_break_rider_ids;
  const used = result.state.breakaway_reformations ?? 0;
  if (!last || last.length === 0 || used >= S5_REFORMATION_TUNING.maxReformations) return result;
  // Indhentningens km: motorens eget breakaway_caught i dette segment, ellers
  // segmentets start (sammenlaegningen skete i slutningen af det forrige).
  const caughtEvent = result.events.find((e) => e.type === "breakaway_caught");
  // #6748 (KUN s5_profiles_v2): kun en rigtig indhentning giver et nyt udbrud.
  // Et udbrud der forsvandt uden en (sidste udbryder flyttet af et uheld/split
  // til en gruppe for sig selv) venter, til feltet faktisk har ham.
  if (ctx.s5ProfilesV2 === true && !caughtEvent && !s5BreakMergedWithField(result.state, last)) return result;
  const caughtKm = caughtEvent ? Number(caughtEvent.params?.exact_km ?? caughtEvent.km) : ctx.segment.from_km;
  if (!(ctx.route.distance_km > 0) || !Number.isFinite(caughtKm) || caughtKm > ctx.route.distance_km * S5_REFORMATION_TUNING.maxStageFraction) return result;
  const km = round2(Math.min(ctx.segment.to_km, caughtKm + S5_REFORMATION_TUNING.afterCatchKm));
  // #6748 (KUN s5_profiles_v2): paa foerste etape udelukkes feltets bedste paa klassementsevne.
  const v2Exclusion = ctx.s5ProfilesV2 === true ? { abilityOnFirstStage: true, racingRiderIds: new Set(result.state.groups.flatMap((g) => g.rider_ids)) } : undefined;
  const excluded = new Set([...last, ...s5ReformationExcludedRiders(normalizeGcContext(ctx.gcContext), ctx.entrants, S5_REFORMATION_TUNING.excludeGcRankAtMost, v2Exclusion)]);
  // #7258 (KUN s5_profiles_v3): det nye udbrud efter en tidlig indhentning holder samme vagter som
  // morgenudbruddet: feltets bedste paa fremskrevet slutklassement og dagens favoritter er ikke med.
  if (ctx.s5ProfilesV3 === true) {
    const guards = s5V3FormationGuards7258(ctx, result.state.groups.flatMap((g) => g.rider_ids));
    for (const id of [...guards.projectedTop, ...guards.favourites]) excluded.add(id);
  }
  const formed = attemptFormation(result.state, ctx, flattenTryBreakRiderIds(parseBreakawayOrders(ctx.orders)), { excluded, km });
  // #6748 (KUN s5_profiles_v2): det nye udbrud er sin egen formation (raceParticipationHistory.ts).
  const events = ctx.s5ProfilesV2 === true
    ? formed.events.map((e) => e.type === "breakaway_formed" && e.params.reformation === true ? { ...e, params: { ...e.params, separate_formation: true } } : e)
    : formed.events;
  return { state: { ...formed.state, breakaway_reformations: used + 1 }, events: [...result.events, ...events] };
}

/**
 * #6748 (KUN s5_profiles_v2): bevis paa en rigtig indhentning. Mindst én af
 * udbrudets ryttere der stadig sad i udbruddet (ikke meldt sat af,
 * `breakaway_dropped_ids`), koerer nu i samme gruppe som en rytter der aldrig
 * var med i det (`roster`). Et udbrud der blot forsvandt (uheld/split til en
 * gruppe for sig selv, eller kun med andre udbrydere) er ikke hentet.
 * Eksporteret for kontrakt-tests.
 */
export function s5BreakMergedWithField(state: Pick<EngineState, "groups" | "breakaway_dropped_ids">, roster: readonly string[]): boolean {
  const inRoster = new Set(roster);
  const dropped = new Set(state.breakaway_dropped_ids ?? []);
  return state.groups.some((g) => g.rider_ids.some((id) => inRoster.has(id) && !dropped.has(id)) && g.rider_ids.some((id) => !inRoster.has(id)));
}

/**
 * #6201/#6431: dannelsens trin for etapen. orders_gc_v3/official_times_v2:
 * breakawaySizeProfileV3 (flad: intet). official_times_v3: også flad
 * (breakawaySizeProfileOfficialV3), plus revisionens ekstra tillaeg.
 * s5_profiles_v1: samme trin, men trængslen er S5's (s5BreakawaySizeProfile).
 */
function sizeProfileFor(ctx: BreakawayHookContext): BreakawaySizeProfile | null {
  if (ctx.ordersGcV3 !== true) return null;
  const v3 = ctx.sharedGroupTime?.timeModelGeneration === 3;
  const base = v3 ? breakawaySizeProfileOfficialV3(ctx.route.profile_type) : breakawaySizeProfileV3(ctx.route.profile_type);
  if (!base) return null;
  const sized = officialTimesV3SizeProfile(base, ctx);
  return ctx.s5ProfilesV1 === true ? s5BreakawaySizeProfile(sized) : sized;
}

/**
 * #6201 (KUN s5_profiles_v1, ejer 5/10 udbrudstrappen): et overfyldt forsoeg
 * giver et udbrud omkring profilens plads, uanset hvor mange der forsoeger
 * (S5_PROFILES_TUNING.breakawaySize). Under de aeldre revisioner voksede
 * udbruddet med antallet af forsoeg, saa bjergudbruddet i et felt med mange
 * AI-hold laa over trappen. Pladsen, loftet, tillaegget og "ingen fyldning"
 * er uaendrede. Eksporteret for kontrakt-tests.
 */
export function s5BreakawaySizeProfile(size: BreakawaySizeProfile): BreakawaySizeProfile {
  return { ...size, roomCrowdWeight: S5_PROFILES_TUNING.breakawaySize.roomCrowdWeight };
}

/**
 * #6201 R3 (official_times_v3 og senere): et farligt forsoeg fylder ikke i
 * traengslen for de andre. KUN s5_profiles_v1 paa bjerg og hoejfjeld taeller
 * det med igen: i et taet klassement er mange forsoeg farlige, og uden dem i
 * traengslen gik bjergudbruddet til loftet. Den haarde modstand mod netop den
 * farlige rytter er uaendret. Eksporteret for kontrakt-tests.
 */
export function dangerousAttemptOutsideRoom(ctx: Pick<BreakawayHookContext, "sharedGroupTime" | "s5ProfilesV1" | "route">): boolean {
  if (ctx.sharedGroupTime?.timeModelGeneration !== 3) return false;
  return !(ctx.s5ProfilesV1 === true && S5_PROFILES_TUNING.breakawaySize.dangerousInRoomProfiles.includes(ctx.route.profile_type));
}

function officialTimesV3SizeProfile(size: BreakawaySizeProfile, ctx: BreakawayHookContext): BreakawaySizeProfile {
  const extra = ctx.sharedGroupTime?.timeModelGeneration === 3 ? BREAKAWAY_SIZE_OFFICIAL_V3_EXTRA.successBonusByProfile[ctx.route.profile_type] : undefined;
  return extra ? { ...size, successBonus: size.successBonus + extra } : size;
}

/**
 * #5955 (orders_gc_v1): ordrestyret, omstridt morgenudbrud. Samme kildegruppe
 * og samme udbrudsgruppe-form som legacy (`attemptFormation`), men hvem der
 * kommer afsted afgoeres af mechanics/breakawayPermission.ts: tilladelse ->
 * forsoeg med pris -> rivalholdenes faktiske modreaktion -> eventuel dannelse.
 * Ingen fyldning: lykkes ingen forsoeg, er der intet morgenudbrud.
 *
 * Events: `breakaway_attempt` (hvem forsoegte, hvem kom afsted, hvilke hold
 * reagerede — ingen sandsynligheder/vaegte, fog-gate #1791) og, kun ved mindst
 * én udbryder, `breakaway_formed` i samme form som legacy.
 */
function attemptOrderedFormation(state: EngineState, ctx: BreakawayHookContext): SegmentHookResult {
  const events: TimelineEvent[] = [];
  const sourceGroup = [...state.groups].sort((a, b) => b.rider_ids.length - a.rider_ids.length || compareIds(a.id, b.id))[0];
  if (!sourceGroup) return { state, events };

  const tryBreakByRider = effectiveTryBreakByRider(ctx.orders);
  // #6818 (ejer 21/10, KUN s5_profiles_v2): en rytter der ligger godt i klassementet eller
  // kan komme til det, gaar ikke i morgenudbrud. Forsoeget blokeres (ingen ordre, ingen
  // spontan chance); rytteren bliver i feltet og kan stadig arbejde imod andres forsoeg.
  const gcBlocked = ctx.s5ProfilesV2 === true ? s5MorningGcBlockedRiders(ctx, sourceGroup.rider_ids) : null;
  // #7258 (KUN s5_profiles_v3): (B) ogsaa feltets bedste paa FREMSKREVET slutklassement
  // (evne x resterende etaper) blokeres; (C) dagens favoritter forsoeger sjaeldent spontant og
  // moeder alle andre holds modstand (gcBreakawayLeash7258.ts).
  const v3Formation = ctx.s5ProfilesV3 === true ? s5V3FormationGuards7258(ctx, sourceGroup.rider_ids) : null;
  if (gcBlocked && v3Formation) for (const id of v3Formation.projectedTop) gcBlocked.add(id);
  const favouriteScale = stageFavouriteSpontaneousScale();
  const formationRiders: FormationRider[] = [];
  for (const riderId of sourceGroup.rider_ids) {
    const entrant = ctx.entrants[riderId];
    const riderState = state.riders[riderId];
    if (!entrant || !riderState || riderState.status !== "racing") continue;
    const strength = computeJoinScore(entrant.abilities, false, 0);
    const factor = riderState.team_cp_factor;
    const blocked = gcBlocked?.has(riderId) === true;
    const favourite = v3Formation?.favourites.has(riderId) === true; // #7258 (C)
    // #7258 (C): en af dagens favoritter gaar sjaeldent i morgenudbrud, ogsaa med en udbrudsordre (eller
    // som jaeger): ordren gaelder kun med samme faktor som et spontant forsoeg (egen stream, deterministisk).
    const orderHeld = !favourite || ctx.rngFor("breakaway_favourite_order", riderId)() < favouriteScale;
    formationRiders.push({
      rider_id: riderId,
      team_id: teamIdOf(entrant),
      role: entrant.role,
      effort: entrant.effort,
      tryBreak: blocked || !orderHeld ? false : tryBreakByRider.get(riderId),
      strength,
      spontaneousChance: blocked ? 0 : favourite ? joinProbability(strength) * favouriteScale : joinProbability(strength),
      engine: collectiveAbility([riderId], ctx.entrants, CHASE_ENGINE_KEYS),
      freshness: clamp(Number.isFinite(factor) ? (factor as number) : 1, 0, 1),
    });
  }
  // Et udbrud kraever et felt at koere fra.
  if (formationRiders.length < 2) return { state, events };

  const stances = new Map<string, FormationStance>();
  for (const order of parseBreakawayOrders(ctx.orders)) stances.set(order.team_id, order.breakaway_stance);

  // #5978 (KUN orders_gc_v3): et forsoeg fra en farlig rytter moeder haardere
  // modreaktion fra de hold der har noget at forsvare (gcThreat.formationDangerTeams).
  const gcContext = ctx.ordersGcV3 === true ? normalizeGcContext(ctx.gcContext) : null;
  const gcDangerTeams = gcContext && (gcContext.status === "standings" || gcContext.status === "one_day")
    ? formationDangerLookup(state, ctx, gcContext, sourceGroup)
    : undefined;
  // #7258 (C): et forsoeg fra en af dagens favoritter er farligt for alle andre hold (fuld fare).
  const dangerTeams = v3Formation && v3Formation.favourites.size > 0
    ? withStageFavouriteDanger(gcDangerTeams, v3Formation.favourites, sourceGroup, ctx.entrants)
    : gcDangerTeams;
  const formation = resolveMorningBreakFormation({
    riders: formationRiders,
    stances,
    roll: (stream, riderId) => ctx.rngFor(stream === "attempt" ? "breakaway_attempt" : "breakaway_attempt_success", riderId)(),
    maxSize: Math.min(ctx.ordersGcV3 === true ? breakawayMaxSizeV3(ctx.route.profile_type) : MAX_BREAKAWAY_SIZE, formationRiders.length - 1),
    ...(dangerTeams ? { dangerTeams } : {}),
    // #5578 robust (KUN official_times_v2): klassementets forreste moeder den haardeste modstand.
    ...(dangerTeams && gcContext ? rankedFormationPressure(gcContext, timeModelTuningFor(ctx).gcDanger) : {}),
    ...(sizeProfileFor(ctx) ? { sizeProfile: sizeProfileFor(ctx)! } : {}), // #6201/#6431
    // #6201 R3 (KUN official_times_v3): et farligt forsoeg fylder ikke i traengslen (S5 bjerg: jo).
    ...(dangerousAttemptOutsideRoom(ctx) ? { dangerousOutsideRoom: true } : {}),
  });
  if (formation.attempted.length === 0) return { state, events };

  // Pris: forsoeget (én gang, ogsaa ved fiasko) og modreaktionen, i samme
  // team_cp_factor-valuta og med samme gulv/loft som M16/jagten.
  const floor = TEAM_PLAY_EXTRA_TUNING.minCpFactor;
  const ceiling = 1 + TEAM_PLAY_EXTRA_TUNING.captainMaxBonusFraction;
  let riders: Record<string, RiderState> | null = null;
  for (const costs of [formation.attemptCost, formation.reactionCost]) {
    for (const [riderId, paid] of [...costs.entries()].sort((a, b) => compareIds(a[0], b[0]))) {
      const current = (riders ?? state.riders)[riderId];
      if (!current || !(paid > 0)) continue;
      const factor = Number.isFinite(current.team_cp_factor) ? (current.team_cp_factor as number) : 1;
      riders ??= { ...state.riders };
      riders[riderId] = { ...current, team_cp_factor: clamp(factor - paid, floor, ceiling) };
    }
  }

  const km = formationKmFor(ctx.segment);
  events.push({
    km,
    type: "breakaway_attempt",
    params: {
      rider_ids: [...formation.attempted],
      escaped_rider_ids: [...formation.escaped],
      reacting_team_ids: [...formation.reactingTeamIds],
    },
  });

  let groups = state.groups;
  if (formation.escaped.length > 0) {
    const newGroupId = makeGroupId("breakaway", ctx.segmentIndex * 1000);
    groups = splitGroup(state.groups, sourceGroup.id, formation.escaped, {
      id: newGroupId,
      kind: "breakaway",
      gapSecondsDelta: -INITIAL_GAP_SECONDS,
      origin: "breakaway",
    });
    events.push({ km, type: "breakaway_formed", params: { group_id: newGroupId, rider_ids: [...formation.escaped] } });
  }

  return { state: { ...state, groups, ...(riders ? { riders } : {}) }, events };
}

/**
 * #5978 (KUN orders_gc_v3): for hvilke hold er et forsoeg fra rytteren farligt?
 * Vurderet fra kildegruppen uden forspring, paa hele dagens rute.
 */
function formationDangerLookup(
  state: EngineState,
  ctx: BreakawayHookContext,
  gcContext: GcContext,
  sourceGroup: RaceGroup,
): ((riderId: string) => readonly string[]) | undefined {
  const dangerModel = dangerModelFor(ctx, gcContext);
  if (gcContext.status === "one_day" && !dangerModel.routeDemand) return undefined;
  const racingRiderIds = new Set(Object.values(state.riders).filter((r) => r.status === "racing").map((r) => r.rider_id));
  const teamIds = [...new Set(sourceGroup.rider_ids.map((id) => teamIdOf(ctx.entrants[id])).filter((id): id is string => !!id))];
  return (riderId: string) => formationDangerTeams({
    gcContext, riderId, teamIds, groups: [sourceGroup], entrants: ctx.entrants, route: ctx.route,
    km: ctx.route.segments[0]?.from_km ?? 0, racingRiderIds, dangerModel,
  });
}

/**
 * #7258 (KUN s5_profiles_v3): dannelsens to vagter.
 *  - projectedTop (B): feltets bedste paa fremskrevet slutklassement (etapeloeb med stilling).
 *  - favourites (C): dagens favoritter paa finalens krav (demand_vector), endagsloeb og etapeloeb.
 * Eksporteret for kontrakt-tests.
 */
export function s5V3FormationGuards7258(ctx: Pick<BreakawayHookContext, "gcContext" | "entrants" | "route" | "tuning">, sourceRiderIds: readonly string[]): { projectedTop: Set<string>; favourites: Set<string> } {
  const gc = normalizeGcContext(ctx.gcContext);
  const racing = new Set(sourceRiderIds);
  const projectedTop = projectedTopRiders({
    gc, entrants: ctx.entrants, racingRiderIds: racing, abilityOf: raceGcAbilityModel(gc),
    topN: S5_V3_GC_LEASH_7258_TUNING.projectedExcludeTopN, syntheticFirstStage: gc.status === "standings" && isSyntheticFirstStage(gc),
  });
  const finaleType = ctx.route.finale_type === "breakaway" ? fieldFinaleTypeBehindBreakaway(ctx.route) : ctx.route.finale_type;
  // Dagens favoritter maales paa det krav finalen faktisk afgoeres paa under S5 (s5FinaleDemandVector,
  // som finale.ts), ellers finaletypens grundkrav.
  const demand = (finaleType ? s5FinaleDemandVector({ ...ctx.route, finale_type: finaleType }) : null) ?? (finaleType ? ctx.tuning.finale.demandVectorByFinaleType[finaleType] : undefined);
  // Kun naar loebet er kendt (endagsloeb eller etapeloeb med stilling); uden gc-kontekst er dannelsen som v2.
  const known = gc.status === "one_day" || gc.status === "standings";
  return { projectedTop, favourites: known ? stageFavourites({ riderIds: sourceRiderIds, entrants: ctx.entrants, demand }) : new Set<string>() };
}

/**
 * #7258 (C): dannelsens fare-opslag hvor et forsoeg fra en af dagens favoritter er farligt for
 * alle andre hold i kildegruppen med fuld fare (1). Andre forsoeg som `base` (eller intet).
 */
function withStageFavouriteDanger(
  base: ((riderId: string) => readonly string[]) | undefined,
  favourites: ReadonlySet<string>,
  sourceGroup: RaceGroup,
  entrants: Readonly<Record<string, Entrant>>,
): (riderId: string) => readonly string[] {
  const teamIds = [...new Set(sourceGroup.rider_ids.map((id) => teamIdOf(entrants[id])).filter((id): id is string => !!id))].sort((a, b) => compareIds(a, b));
  return (riderId: string) => {
    const prior = base ? base(riderId) : [];
    if (!favourites.has(riderId)) return prior;
    const own = teamIdOf(entrants[riderId]);
    const out = [...new Set([...prior, ...teamIds.filter((t) => t !== own)])].sort((a, b) => compareIds(a, b)) as string[] & { danger?: ReadonlyMap<string, number> };
    out.danger = new Map(out.map((t) => [t, 1]));
    return out;
  };
}

/**
 * #5578 robust (KUN official_times_v2): et forsoeg fra en af klassementets
 * forreste (rang <= rivalRankAlways) moeder de forsvarende holds modstand med
 * sin egen vaegt; alle andre farlige forsoeg som under orders_gc_v3. Uden
 * knappen (orders_gc_v3 og aeldre): intet (bit-identisk).
 * #5978 (KUN s5_profiles_v1): paa S5's syntetiske foerste etape staar alle paa
 * rang 1 uden et rigtigt klassement, saa ingen er "forrest" (som assessGcThreat).
 */
export function rankedFormationPressure(gcContext: GcContext, danger: GcDangerTuning | null): { dangerPressureWeight?: (riderId: string) => number } {
  const weight = danger?.formationRankedPressureWeight;
  const rankLimit = danger?.rivalRankAlways;
  if (typeof weight !== "number" || typeof rankLimit !== "number" || gcContext.status !== "standings") return {};
  if (isSyntheticFirstStage(gcContext)) return {};
  const ranked = new Set(gcContext.standings.filter((s) => s.rank <= rankLimit).map((s) => s.rider_id));
  return { dangerPressureWeight: (riderId) => (ranked.has(riderId) ? weight : DANGEROUS_ATTEMPT_TUNING.pressureWeight) };
}

// ── Jagt-interesse (#2416) ─────────────────────────────────────────────────────

const CHASE_ENGINE_KEYS: AbilityKey[] = ["endurance", "tempo"];
const GC_THREAT_KEYS: AbilityKey[] = ["climbing", "tempo", "time_trial"];
/**
 * Feltets evne-reference (#4707) maales paa PRAECIS de evner jagt-modellens
 * evne-afledte led selv laeser (sprint + GC-trussel + motor), saa referencen
 * og leddene skalerer med samme faktor naar feltet bliver staerkere/svagere.
 */
const CHASE_REFERENCE_KEYS: AbilityKey[] = ["sprint", "climbing", "tempo", "time_trial", "endurance"];

/** #6818 (KUN s5_profiles_v2): den loebsspecifikke klassementsevne pr. rytter (gcThreat.raceGcAbilityModel). */
export type GcAbilityOf = (entrant: Entrant | undefined) => number;

/**
 * #6818: gruppens klassementstrussel. Med en loebsspecifik evne (v2) er det snittet af den;
 * uden er det PRAECIS den gamle faste trussel (klatring/tempo/enkeltstart), bit-identisk.
 */
function gcThreatAbility(riderIds: string[], entrants: Readonly<Record<string, Entrant>>, gcAbilityOf?: GcAbilityOf | null): number {
  if (!gcAbilityOf) return collectiveAbility(riderIds, entrants, GC_THREAT_KEYS);
  let total = 0;
  let n = 0;
  for (const riderId of riderIds) {
    const entrant = entrants[riderId];
    if (!entrant?.abilities) continue;
    total += gcAbilityOf(entrant);
    n++;
  }
  return n > 0 ? total / n : 0;
}

function collectiveAbility(riderIds: string[], entrants: Readonly<Record<string, Entrant>>, keys: AbilityKey[]): number {
  if (riderIds.length === 0 || keys.length === 0) return 0;
  let total = 0;
  let n = 0;
  for (const riderId of riderIds) {
    const abilities = entrants[riderId]?.abilities;
    if (!abilities) continue;
    let s = 0;
    for (const key of keys) s += normAbility(abilities[key]);
    total += s / keys.length;
    n++;
  }
  return n > 0 ? total / n : 0;
}

// ── Holdspecifik jagt (#5570) ─────────────────────────────────────────────────
// Lokale START-KANDIDATER (samme "intern implementeringsdetalje"-praecedens som
// formations-konstanterne ovenfor). De er reelt kalibrerbare og hoerer paa sigt
// i tuning.ts's BREAKAWAY_EXTRA_TUNING; de bor her, fordi denne aendring kun
// ejer breakaway.ts (boelge-lane), og flyttes naar tuning.ts alligevel roeres.
const TEAM_CHASE = {
  // Effektive jagt-ryttere (fuld effort, friske, feltets gennemsnits-motor) der
  // giver ét hold dets FULDE bidrag. Flere end det flytter ikke signalet mere,
  // men deler prisen (se applyChaseCost).
  referenceChasers: 4,
  // Ét holds maks. bidrag til stance-signalet i [-1, 1]. Under 1 med vilje:
  // ét hold alene kan aldrig naa multiplikatorens loft — to hold i fuld jagt kan.
  maxTeamSignal: 0.5,
  // Rytterens motor (endurance/tempo) relativt til feltets gennemsnit — clampet,
  // saa én staerk rouleur ikke er et helt hold, og en svag stadig taeller.
  relativeEngineBounds: [0.5, 1.5] as readonly [number, number],
  // Prisen for at jage en HEL etape alene, som andel af rytterens egen CP —
  // samme valuta som M16's helperCostFraction*. Betales pr. km-andel, kun
  // mens der faktisk jages, og deles naar flere hold jager.
  chaseCostFraction: 0.15,
};

// ── #5955 (#5984 Task 3+6, KUN orders_gc_v1): udbrud/jagt-balance ───────────
// Under orders_gc_v1 bestaar morgenudbruddet af de ryttere der FAKTISK fik en
// udbrudsordre (typisk jaegere og frie roller) — ikke laengere af kaptajner der
// blev fyldt ind som under legacy. Den lad-gaa-model legacy er kalibreret paa,
// forudsatte de staerke ryttere i udbruddet; med de faktiske udbrydere blev
// udbruddet hentet paa naesten hver etape. Feltet giver derfor et ikke-farligt
// udbrud mere plads under denne regel-revision, pr. profil:
//  - maxGapFactor: ganges paa letGoMaxGapSeconds (hvor meget feltet giver).
//  - letGoRateFactor: ganges paa letGoSecondsPerKm (hvor hurtigt hullet
//    vokser). Paa bjergetaper skal hullet vaere bygget foer foerste stigning.
// Jagt-modellen, jagt-gulvet og klatre-selektionen er uaendrede. Legacy laeser
// intet herfra (golden fixtures uaendrede). Lokale kalibrerings-kandidater (samme
// praecedens som TEAM_CHASE ovenfor); tallene og maalingen ligger i den private
// kalibreringsrapport, kvalitetsmaalene er ejer-gated (#5984 Task 6).
// Genkalibreret 2/10 (#5955) oven paa GC-reaktionen (#6033) og GC-bremsen:
// med reaktionen taendt holdt udbruddet langt sjaeldnere end under legacy, saa
// pladsen og vaeksten er haevet (ogsaa paa rullende/kuperet terraen), indtil
// overlevelsen pr. profil ligger paa legacy-niveau. Reaktionen og bremsen
// rammer stadig de farlige udbrud (de kan holde hullet nede inden for budgettet).
const ORDERS_GC_V1_LET_GO: Readonly<{
  maxGapFactorByProfile: Readonly<Partial<Record<ProfileType, number>>>;
  letGoRateFactorByProfile: Readonly<Partial<Record<ProfileType, number>>>;
}> = Object.freeze({
  maxGapFactorByProfile: Object.freeze({ flat: 1.9, rolling: 4, hilly: 2.4, mountain: 2.7, high_mountain: 5.5 }),
  letGoRateFactorByProfile: Object.freeze({ rolling: 2, hilly: 1.3, mountain: 2.5, high_mountain: 3.5 }),
});

// #6074 (KUN orders_gc_v1): loft paa det ekstra lad-gaa-forspring, naar mange
// hold i jagtgruppen SAMTIDIG lader gaa. Faktorerne ovenfor er kalibreret paa
// et felt hvor en del af holdene lader gaa; lader naesten alle det gaa, stabler
// den ekstra plads oven i et felt der slet ikke jager, og udbruddet holder langt
// oftere end under legacy. Over `fromShare` (andel af jagtgruppens hold med
// "let_go") trappes det ekstra (faktor - 1) lineaert ned til `floorAtAll` af sig
// selv, naar alle hold lader gaa. Under taersklen er intet aendret.
const ORDERS_GC_V1_LET_GO_CROWD: Readonly<{ fromShare: number; floorAtAll: number }> = Object.freeze({
  fromShare: 0.8,
  floorAtAll: 0.45,
});

/**
 * #6074: daempning [floorAtAll, 1] af det ekstra lad-gaa-forspring ud fra
 * andelen af hold der lader gaa. 1 = ingen daempning. Monotont ikke-stigende
 * i andelen. Eksporteret for kontrakt-tests.
 */
export function letGoCrowdDamping(letGoShare: number): number {
  const { fromShare, floorAtAll } = ORDERS_GC_V1_LET_GO_CROWD;
  if (!Number.isFinite(letGoShare) || letGoShare <= fromShare) return 1;
  const t = clamp((letGoShare - fromShare) / Math.max(1e-9, 1 - fromShare), 0, 1);
  return 1 - t * (1 - floorAtAll);
}

/**
 * #6074: andelen af hold med koerende ryttere i jagtgruppen, hvis ordre er
 * "let_go". Hold uden ordre taeller som neutrale. 0 naar gruppen er tom.
 * Deterministisk, ingen evne-akse. Eksporteret for kontrakt-tests.
 */
export function letGoTeamShare(input: {
  orders: readonly BreakawayTeamOrder[];
  chaseGroupRiderIds: readonly string[];
  entrants: Readonly<Record<string, Entrant>>;
  riders: Readonly<Record<string, RiderState>>;
}): number {
  const teams = new Set<string>();
  for (const id of input.chaseGroupRiderIds) {
    if (input.riders[id]?.status !== "racing") continue;
    const teamId = teamIdOf(input.entrants[id]);
    if (teamId) teams.add(teamId);
  }
  if (teams.size === 0) return 0;
  let letGo = 0;
  for (const order of input.orders) if (order.breakaway_stance === "let_go" && teams.has(order.team_id)) letGo += 1;
  return Math.min(1, letGo / teams.size);
}

// #6088 (KUN orders_gc_v1, kun terraen med stigninger): den ekstra plads ovenfor
// kompenserer for at udbruddet under orders_gc_v1 er SVAGERE end under legacy
// (ingen kaptajner fyldt ind), saa stigningerne ellers spiste det. Sender
// holdene staerke ryttere med (en ordre til en kaptajn/hjaelper), klatrer
// udbruddet ikke laengere fra hinanden, og hele det ekstra loft blev etapens
// forspring: kaptajnerne bag tabte langt mere tid end under legacy (beregningsfejl:
// kompensationen blev givet ogsaa der hvor det den kompenserer for ikke findes).
// Det ekstra loft (ikke vaeksthastigheden) trappes derfor ned, men KUN for et
// udbrud der er staerkt paa begge maal: samlet trussel (udbrud-/felt-forholdet,
// samme som letGoMaxGapSeconds) OG en klatrer paa favoritniveau (udbruddets
// bedste klatrer mod snittet af feltets bedste klatrere). Hvert maal giver en
// andel, fuld ved baandets `[0]` og ingen ved `[1]`; den STOERSTE andel gaelder,
// saa et bredt men harmloest udbrud (mange jaegere) beholder pladsen.
// Profiler uden noegle er uaendrede.
const ORDERS_GC_V1_LET_GO_THREAT_BAND: Readonly<Partial<Record<ProfileType, readonly [number, number]>>> = Object.freeze({
  hilly: Object.freeze([1.25, 1.55] as const),
  mountain: Object.freeze([1.2, 1.5] as const),
  high_mountain: Object.freeze([1.2, 1.4] as const),
});
const ORDERS_GC_V1_LET_GO_CLIMB_LEAD: Readonly<{ band: readonly [number, number]; fieldTopN: number }> = Object.freeze({
  band: Object.freeze([0.75, 0.95] as const),
  fieldTopN: 10,
});

/** #6088: maalene for hvor staerkt et udbrud er (se breakawayStrength). */
export type BreakawayStrength = { threatRatio: number; climbLead: number };

/**
 * #6088: andel [0, 1] af det ekstra lad-gaa-loft et udbrud faar. 1 = fuld plads,
 * 0 = intet ekstra (kun naar udbruddet er staerkt paa BEGGE maal). Monotont
 * ikke-stigende i hvert maal. Udeladt/ugyldigt = 1. Eksporteret for kontrakt-tests.
 */
export function letGoThreatDamping(profileType: ProfileType, strength: BreakawayStrength | undefined): number {
  const band = ORDERS_GC_V1_LET_GO_THREAT_BAND[profileType];
  if (!band || !strength || !Number.isFinite(strength.threatRatio) || !Number.isFinite(strength.climbLead)) return 1;
  const share = (value: number, [lo, hi]: readonly [number, number]) => clamp((hi - value) / Math.max(1e-9, hi - lo), 0, 1);
  return Math.max(share(strength.threatRatio, band), share(strength.climbLead, ORDERS_GC_V1_LET_GO_CLIMB_LEAD.band));
}

/**
 * #6088: udbruddets styrke. `threatRatio`: GC-trussel som forhold til feltets
 * (1 naar feltet er tomt). `climbLead`: udbruddets bedste klatrer mod snittet
 * af feltets bedste klatrere (0 naar feltet er tomt). Ren, ingen rng.
 */
export function breakawayStrength(
  breakawayRiderIds: string[],
  fieldRiderIds: string[],
  entrants: Readonly<Record<string, Entrant>>,
  gcAbilityOf?: GcAbilityOf | null,
): BreakawayStrength {
  const fieldThreat = gcThreatAbility(fieldRiderIds, entrants, gcAbilityOf);
  const threatRatio = fieldThreat > 0 ? gcThreatAbility(breakawayRiderIds, entrants, gcAbilityOf) / fieldThreat : 1;
  const climbing = (id: string) => normAbility(entrants[id]?.abilities?.climbing);
  const top = fieldRiderIds.map(climbing).sort((a, b) => b - a).slice(0, ORDERS_GC_V1_LET_GO_CLIMB_LEAD.fieldTopN);
  const topMean = top.length > 0 ? top.reduce((a, b) => a + b, 0) / top.length : 0;
  const best = breakawayRiderIds.length > 0 ? Math.max(...breakawayRiderIds.map(climbing)) : 0;
  return { threatRatio, climbLead: topMean > 0 ? best / topMean : 0 };
}

/**
 * #5955: lad-gaa-faktorerne for en etape. Legacy (og enhver anden revision)
 * faar altid 1/1, saa legacy-stien er bit-identisk. Eksporteret for kontrakt-tests.
 * #6074: `letGoShare` (andel af jagtgruppens hold der lader gaa) daemper det
 * ekstra over 1 via letGoCrowdDamping. Udeladt = ingen daempning.
 * #6088: `strength` (breakawayStrength) daemper det ekstra LOFT via
 * letGoThreatDamping. Udeladt = ingen daempning.
 */
export function letGoBalanceFor(
  rulesRevision: string | undefined,
  profileType: ProfileType,
  letGoShare?: number,
  strength?: BreakawayStrength,
): { maxGapFactor: number; rateFactor: number } {
  if (rulesRevision !== "orders_gc_v1") return { maxGapFactor: 1, rateFactor: 1 };
  const damping = letGoShare === undefined ? 1 : letGoCrowdDamping(letGoShare);
  const damp = (factor: number) => 1 + (factor - 1) * damping;
  const threatDamping = letGoThreatDamping(profileType, strength);
  return {
    maxGapFactor: 1 + (damp(ORDERS_GC_V1_LET_GO.maxGapFactorByProfile[profileType] ?? 1) - 1) * threatDamping,
    rateFactor: damp(ORDERS_GC_V1_LET_GO.letGoRateFactorByProfile[profileType] ?? 1),
  };
}

/**
 * En leder trækker ikke jagten: kaptajnen og sprint-kaptajnen er dem holdet
 * jager FOR (samme rolle-skel som M16's WORKER_ROLES/protectedRoleOrder).
 */
const CHASE_EXEMPT_ROLES: ReadonlySet<string> = new Set(["captain", "sprint_captain", "co_captain"]); // #5981

function teamIdOf(entrant: Entrant | undefined): string | null {
  const raw = entrant?.team_id;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

/**
 * #6050: aktoeren bag en indhentning, til loebsfilmen (ren beskrivelse, ingen tal).
 * chase_group_kind = jagt-gruppens art (fx "peloton"/"chase"); chasing_team_ids =
 * sorterede team_ids med ryttere i jagt-arbejde, udeladt naar ingen hold jagede.
 */
export function catchActorParams(
  chase: { id: string; kind: string },
  chaserWork: ReadonlyMap<string, number> | undefined,
  entrants: Readonly<Record<string, Entrant>>,
  /** #6912: hold, der koerte forrest for at hente udbruddet. */
  frontTeamIds: readonly string[] = [],
): Record<string, unknown> {
  const teamIds = new Set<string>(frontTeamIds);
  for (const [riderId, work] of chaserWork ?? []) {
    const teamId = work > 0 ? teamIdOf(entrants[riderId]) : null;
    if (teamId) teamIds.add(teamId);
  }
  return {
    chase_group_id: chase.id,
    chase_group_kind: chase.kind,
    ...(teamIds.size > 0 ? { chasing_team_ids: [...teamIds].sort((a, b) => compareIds(a, b)) } : {}),
  };
}

export type TeamChasePlan = {
  /** Signeret stance-signal i [-1, 1] — samme akse som computeNetChaseAdvantage's `stance`. */
  signal: number;
  /** rider_id -> arbejds-vaegt (0, 1] for de ryttere der jager dette segment (betaler i applyChaseCost). */
  chaserWork: Map<string, number>;
  /**
   * #6441 (KUN official_times_v3, kun med `withTeamSignals`): hvert holds eget
   * signerede bidrag (foer summen clampes). Udeladt ellers (bit-identisk).
   */
  teamSignals?: Map<string, number>;
};

/**
 * Holdspecifik jagt (#5570). Erstatter det gamle 1/N-gennemsnit over alle hold.
 *
 *  - "chase": holdets EGNE ryttere i jagtgruppen trækker. Hver rytters traek =
 *    effort-vaegt (M16's helperCostMultiplier: all_out arbejder ikke for
 *    holdet, save/grupetto halvt) x friskhed (hans nuvaerende team_cp_factor,
 *    saa et hold der har jaget laenge trækker svagere) x motor relativt til
 *    feltet. Holdets bidrag = maxTeamSignal x min(1, sum / referenceChasers).
 *    Et hold uden ryttere i jagtgruppen (alle i udbruddet, sat af, udgaaet)
 *    kan ikke jage. Ledere trækker ikke.
 *  - "let_go": holdets andel af jagtgruppens ryttere traekkes ud af den
 *    naturlige jagt. Lader ALLE hold i jagtgruppen det gaa, er signalet -1.
 *  - "neutral": 0 — og, modsat foer, udvander et neutralt hold intet.
 *
 * Summen clampes til [-1, 1], og computeNetChaseAdvantage's multiplikator-
 * bounds er uaendrede: ét valg kan stadig aldrig vaelte et loeb.
 *
 * SKALA-INVARIANT (#4707): motor-leddet er et FORHOLD til feltets egen motor
 * (homogent af grad 0), friskhed og effort har ingen evne-akse.
 * MONOTONI: signalet paavirker kun gruppens jagt, aldrig en rytters placering
 * direkte; prisen er en andel af rytterens EGEN CP (se applyChaseCost).
 * DETERMINISTISK: ingen rng, fast hold- og rytter-raekkefoelge.
 */
export function teamChasePlan(input: {
  orders: readonly BreakawayTeamOrder[];
  chaseGroupRiderIds: readonly string[];
  entrants: Readonly<Record<string, Entrant>>;
  riders: Readonly<Record<string, RiderState>>;
  /** Feltet motor-referencen maales paa (typisk hele det koerende felt). Default: jagtgruppen. */
  fieldRiderIds?: readonly string[];
  /**
   * #5978 (KUN orders_gc_v1): holdenes GC-reaktion i DENNE jagtgruppe,
   * team_id -> intensitet (0, 1] + de hjaelpere der reagerer. Udeladt = den
   * uaendrede legacy-beregning nedenfor (bit-identisk).
   */
  reactions?: ReadonlyMap<string, { intensity: number; workers: readonly string[] }>;
  /**
   * #6187 (KUN orders_gc_v3): hold med en egen koerende rytter i den gruppe der
   * jages. De foerer ikke jagten: hverken jagt-ordren eller GC-reaktionen
   * saetter deres ryttere til at trække ("let_go" er uaendret). Udeladt =
   * ingen saadan regel (bit-identisk).
   */
  ownRiderAheadTeamIds?: ReadonlySet<string>;
  /** #6441 (KUN official_times_v3): returnér ogsaa hvert holds bidrag (`teamSignals`). */
  withTeamSignals?: true;
  /** #6912 (KUN kontakten): kaptajnernes sidste hjaelpere, der spares. Udeladt = som foer. */
  spared?: ReadonlyMap<string, string>;
}): TeamChasePlan {
  if (input.reactions && input.reactions.size > 0) return teamChasePlanWithReactions(input, input.reactions);
  const chaserWork = new Map<string, number>();
  const teamSignals = input.withTeamSignals ? new Map<string, number>() : undefined;
  const done = (signal: number): TeamChasePlan => (teamSignals ? { signal, chaserWork, teamSignals } : { signal, chaserWork });
  if (input.orders.length === 0) return done(0);

  const racing = [...input.chaseGroupRiderIds]
    .filter((id) => input.entrants[id] && input.riders[id]?.status === "racing")
    .sort((a, b) => compareIds(a, b));
  if (racing.length === 0) return done(0);

  const membersByTeam = new Map<string, string[]>();
  for (const riderId of racing) {
    const teamId = teamIdOf(input.entrants[riderId]);
    if (!teamId) continue;
    const list = membersByTeam.get(teamId) ?? [];
    list.push(riderId);
    membersByTeam.set(teamId, list);
  }
  if (membersByTeam.size === 0) return done(0);

  const fieldIds =
    input.fieldRiderIds && input.fieldRiderIds.length > 0 ? [...input.fieldRiderIds] : racing;
  const fieldEngine = collectiveAbility(fieldIds, input.entrants, CHASE_ENGINE_KEYS);
  const [engineLo, engineHi] = TEAM_CHASE.relativeEngineBounds;

  let signal = 0;
  for (const order of [...input.orders].sort((a, b) => compareIds(a.team_id, b.team_id))) {
    const members = membersByTeam.get(order.team_id);
    if (!members || members.length === 0) continue;

    if (order.breakaway_stance === "let_go") {
      signal -= members.length / racing.length;
      teamSignals?.set(order.team_id, -members.length / racing.length);
      continue;
    }
    if (order.breakaway_stance !== "chase") continue;
    if (input.ownRiderAheadTeamIds?.has(order.team_id)) continue; // #6187: egen mand foran slaar jagt-ordren fra

    let pull = 0;
    for (const riderId of members) {
      const entrant = input.entrants[riderId];
      if (!entrant || CHASE_EXEMPT_ROLES.has(entrant.role) || input.spared?.has(riderId)) continue;
      const work = helperCostMultiplier(entrant.effort);
      if (!(work > 0)) continue;
      const factor = input.riders[riderId]?.team_cp_factor;
      const freshness = clamp(Number.isFinite(factor) ? (factor as number) : 1, 0, 1);
      const relativeEngine =
        fieldEngine > 0
          ? clamp(collectiveAbility([riderId], input.entrants, CHASE_ENGINE_KEYS) / fieldEngine, engineLo, engineHi)
          : 1;
      pull += work * freshness * relativeEngine;
      chaserWork.set(riderId, work);
    }
    const teamSignal = TEAM_CHASE.maxTeamSignal * clamp(pull / TEAM_CHASE.referenceChasers, 0, 1);
    signal += teamSignal;
    teamSignals?.set(order.team_id, teamSignal);
  }

  return done(clamp(signal, -1, 1));
}

/**
 * #5978 (orders_gc_v1): samme holdvise jagt som teamChasePlan, men et hold med
 * en GC-reaktion (og uden eksplicit "chase") trækker med sine REAGERENDE
 * hjaelpere, skaleret med reaktionens intensitet, i stedet for sin stance
 * ("neutral" = 0, "let_go" = trukket ud). Eksplicit "chase" er uaendret og
 * ignorerer reaktionen (den er ikke begraenset af undtagelsens budget).
 */
function teamChasePlanWithReactions(
  input: Parameters<typeof teamChasePlan>[0],
  reactions: ReadonlyMap<string, { intensity: number; workers: readonly string[] }>,
): TeamChasePlan {
  const chaserWork = new Map<string, number>();
  const teamSignals = input.withTeamSignals ? new Map<string, number>() : undefined;
  const done = (signal: number): TeamChasePlan => (teamSignals ? { signal, chaserWork, teamSignals } : { signal, chaserWork });
  const racing = [...input.chaseGroupRiderIds]
    .filter((id) => input.entrants[id] && input.riders[id]?.status === "racing")
    .sort((a, b) => compareIds(a, b));
  if (racing.length === 0) return done(0);

  const membersByTeam = new Map<string, string[]>();
  for (const riderId of racing) {
    const teamId = teamIdOf(input.entrants[riderId]);
    if (!teamId) continue;
    const list = membersByTeam.get(teamId) ?? [];
    list.push(riderId);
    membersByTeam.set(teamId, list);
  }
  if (membersByTeam.size === 0) return done(0);

  const fieldIds = input.fieldRiderIds && input.fieldRiderIds.length > 0 ? [...input.fieldRiderIds] : racing;
  const fieldEngine = collectiveAbility(fieldIds, input.entrants, CHASE_ENGINE_KEYS);
  const [engineLo, engineHi] = TEAM_CHASE.relativeEngineBounds;
  const stanceByTeam = new Map<string, BreakawayStance>();
  for (const order of input.orders) stanceByTeam.set(order.team_id, order.breakaway_stance);
  const teamIds = [...new Set([...stanceByTeam.keys(), ...reactions.keys()])].sort((a, b) => compareIds(a, b));

  const pullOf = (riderId: string, intensity: number): number => {
    const entrant = input.entrants[riderId];
    if (!entrant || CHASE_EXEMPT_ROLES.has(entrant.role) || input.spared?.has(riderId)) return 0;
    const work = helperCostMultiplier(entrant.effort);
    if (!(work > 0)) return 0;
    const factor = input.riders[riderId]?.team_cp_factor;
    const freshness = clamp(Number.isFinite(factor) ? (factor as number) : 1, 0, 1);
    const relativeEngine =
      fieldEngine > 0
        ? clamp(collectiveAbility([riderId], input.entrants, CHASE_ENGINE_KEYS) / fieldEngine, engineLo, engineHi)
        : 1;
    chaserWork.set(riderId, work * intensity);
    return work * freshness * relativeEngine * intensity;
  };

  let signal = 0;
  for (const teamId of teamIds) {
    const members = membersByTeam.get(teamId);
    if (!members || members.length === 0) continue;
    const stance = stanceByTeam.get(teamId) ?? "neutral";
    // #6187: et hold med egen mand i den jagede gruppe foerer hverken med sin
    // GC-reaktion eller sin jagt-ordre. "let_go" traekker stadig ud som foer.
    const ownAhead = input.ownRiderAheadTeamIds?.has(teamId) === true;
    const reaction = stance === "chase" || ownAhead ? undefined : reactions.get(teamId);
    if (reaction && reaction.intensity > 0) {
      const intensity = clamp(reaction.intensity, 0, 1);
      const allowed = new Set(reaction.workers);
      let pull = 0;
      for (const riderId of members) if (allowed.has(riderId)) pull += pullOf(riderId, intensity);
      const reactionSignal = TEAM_CHASE.maxTeamSignal * clamp(pull / TEAM_CHASE.referenceChasers, 0, 1);
      signal += reactionSignal;
      teamSignals?.set(teamId, reactionSignal);
      continue;
    }
    if (stance === "let_go") {
      signal -= members.length / racing.length;
      teamSignals?.set(teamId, -members.length / racing.length);
      continue;
    }
    if (stance !== "chase" || ownAhead) continue;
    let pull = 0;
    for (const riderId of members) pull += pullOf(riderId, 1);
    const chaseSignal = TEAM_CHASE.maxTeamSignal * clamp(pull / TEAM_CHASE.referenceChasers, 0, 1);
    signal += chaseSignal;
    teamSignals?.set(teamId, chaseSignal);
  }
  return done(clamp(signal, -1, 1));
}

/** #5978: arbejdet pr. rytter flettet som max (fast, sorteret raekkefoelge). */
export function mergeWork(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => compareIds(x, y))) {
    out.set(id, Math.max(a.get(id) ?? 0, b.get(id) ?? 0));
  }
  return out;
}

/**
 * #5978 (review af #6213, punkt 1, KUN orders_gc_v3): to jagtplaner for samme
 * jagtgruppe (hver sit udbrud) flettet: en rytter der jager mindst ét af
 * udbruddene, betaler sit stoerste arbejde én gang.
 */
export function mergeChasePlans(a: TeamChasePlan, b: TeamChasePlan): TeamChasePlan {
  return { signal: Math.max(a.signal, b.signal), chaserWork: mergeWork(a.chaserWork, b.chaserWork) };
}

/**
 * Jagtens pris (#5570): hver jaeger betaler en andel af sin EGEN CP via
 * `team_cp_factor` — samme valuta, samme additive bogfoering og samme
 * [minCpFactor, 1 + captainMaxBonusFraction]-clamp som M16's holdspil, saa de
 * to priser deler gulv og aldrig kan stable en rytter under det.
 *
 * Arbejdet DELES: jager flere ryttere end referenceChasers (et stort hold, eller
 * flere hold sammen), betaler hver mindre. Et hold der jager alene, baerer
 * hele prisen selv. Prisen er km-andels-skaleret (samme granularitets-
 * uafhaengighed som M16) og betales ogsaa naar jagten ikke lukker hullet —
 * man har stadig koert forrest.
 *
 * GARANTIER: prisen er ALDRIG negativ (ingen gratis CP), og den er en andel af
 * rytterens egen CP, saa to jaegere med samme effort beholder deres indbyrdes
 * CP-orden (monotoni). Returnerer null naar ingen betaler (state uaendret).
 */
export function applyChaseCost(
  riders: Readonly<Record<string, RiderState>>,
  chaserWork: ReadonlyMap<string, number>,
  segmentShare: number,
): Record<string, RiderState> | null {
  if (!(segmentShare > 0) || chaserWork.size === 0) return null;
  let totalWork = 0;
  for (const work of chaserWork.values()) totalWork += Math.max(0, work);
  if (!(totalWork > 0)) return null;
  const loadShare = Math.min(1, TEAM_CHASE.referenceChasers / totalWork);
  const floor = TEAM_PLAY_EXTRA_TUNING.minCpFactor;
  const ceiling = 1 + TEAM_PLAY_EXTRA_TUNING.captainMaxBonusFraction;

  let next: Record<string, RiderState> | null = null;
  for (const [riderId, work] of [...chaserWork.entries()].sort((a, b) => compareIds(a[0], b[0]))) {
    const riderState = riders[riderId];
    if (!riderState) continue;
    const paid = Math.max(0, TEAM_CHASE.chaseCostFraction * work * segmentShare * loadShare);
    if (paid <= 0) continue;
    const current = Number.isFinite(riderState.team_cp_factor) ? (riderState.team_cp_factor as number) : 1;
    next ??= { ...riders };
    next[riderId] = { ...riderState, team_cp_factor: clamp(current - paid, floor, ceiling) };
  }
  return next;
}

function finaleTypeChaseWeight(finaleType: FinaleType | null): number {
  if (!finaleType) return BREAKAWAY_EXTRA_TUNING.finaleTypeChaseWeightDefault;
  return BREAKAWAY_EXTRA_TUNING.finaleTypeChaseWeight[finaleType] ?? BREAKAWAY_EXTRA_TUNING.finaleTypeChaseWeightDefault;
}

/**
 * Evne-skalaen jagt-modellens evne-afledte led maales i (#4707): forholdet
 * mellem kalibrerings-referencen (`abilityReferenceLevel`) og feltets EGEN
 * kollektive evne paa `CHASE_REFERENCE_KEYS`. Et felt der er praecis saa
 * staerkt som referencen faar skala 1; et felt der er dobbelt saa staerkt faar
 * 0,5 — saa et evne-led der fordobles med feltet, forbliver uaendret.
 * Et felt uden maalbar evne (alle 0) har ingen evne-led at skalere: 1.
 */
export function chaseAbilityScale(fieldRiderIds: string[], entrants: Readonly<Record<string, Entrant>>): number {
  const fieldReference = collectiveAbility(fieldRiderIds, entrants, CHASE_REFERENCE_KEYS);
  if (!(fieldReference > 0)) return 1;
  return BREAKAWAY_EXTRA_TUNING.abilityReferenceLevel / fieldReference;
}

/** #6441 (KUN official_times_v3): profiler hvor en udbruds-/punchfinale afgoeres paa punch (ellers klatring). */
const STAGE_WIN_PUNCH_PROFILES: ReadonlySet<ProfileType> = new Set<ProfileType>(["flat", "rolling", "hilly", "classic", "cobbles", "gravel"]);

/**
 * #6441 (KUN official_times_v3): den evne dagens finale afgoeres paa. Spurt ->
 * sprint; lang stigning -> klatring; punch-, udbruds- og nedkoerselsfinaler ->
 * punch paa aabent og kuperet terraen, klatring paa bjerg; enkeltstart -> tid.
 * Eksporteret for kontrakt-tests.
 */
export function stageWinDemandKeys(finaleType: FinaleType | null, profileType: ProfileType): AbilityKey[] {
  // #6363 (S5): flad og stigende spurt afgoeres paa sprint, muren paa punch (alle profiler).
  if (finaleType === "bunch_sprint" || finaleType === "reduced_sprint" || finaleType === "flat_sprint" || finaleType === "uphill_sprint") return ["sprint"];
  if (finaleType === "wall_finish") return ["punch"];
  if (finaleType === "long_climb") return ["climbing"];
  if (finaleType === "solo_tt") return ["time_trial"];
  if (finaleType === null && profileType === "flat") return ["sprint"];
  return STAGE_WIN_PUNCH_PROFILES.has(profileType) ? ["punch"] : ["climbing"];
}

export type StageWinChaseV3Input = {
  profileType: ProfileType;
  /** Hvert holds signerede ordre-/GC-reaktionsbidrag (teamChasePlan med withTeamSignals). */
  teamSignals: ReadonlyMap<string, number>;
  /** Hold med en egen koerende rytter i udbruddet: ingen etapeinteresse i at jage det. */
  excludedTeamIds?: ReadonlySet<string>;
  /** #6804 P1 (KUN s5_profiles_v3, kuperet etapeloeb): faktor paa finalevaegten. Udeladt = 1 (bit-identisk). */
  finaleWeightScale?: number;
  /** #7160 (KUN s5_profiles_v3, bjerg i etapeloeb): faktor pr. hold paa etapeinteressen. Udeladt = 1 (bit-identisk). */
  teamInterestScale?: ReadonlyMap<string, number>;
  /** #7557 (kontakten): hold hvis gemte "lad gaa" vinder; de staar helt uden for etapeinteressen. Udeladt = som foer. */
  letGoOrderTeams?: ReadonlySet<string>;
};

/**
 * #6441 (KUN official_times_v3, ejer 11/10): holdenes samlede jagtkraft.
 *
 *  - Etapeinteresse: jagtgruppens bedste `stageWinTopRiders` ryttere paa
 *    finalens krav (stageWinDemandKeys) x finalevaegt, maalt relativt til
 *    feltets evne (abilityScale, #4707). Hvert hold ejer sin andel (summen af
 *    dets rytteres bidrag); et hold med egen mand i udbruddet ejer intet.
 *  - Ordre/GC-reaktion: et holds positive signal x `teamSignalWeight`. "Lad
 *    gaa" (negativt signal) bidrager 0 og bremser aldrig feltet.
 *  - Pr. hold max(interesse, ordre), aldrig summen. Det ordrerne tilfoejer ud
 *    over interessen er hoejst `teamSignalWeight` (samme loft som det samlede
 *    stance-signal paa 1), saa ét valg aldrig kan vaelte et loeb.
 *
 * MONOTONI: en "jag"-ordre kan kun oege kraften, "lad gaa" kan aldrig mindske
 * den. SKALA-INVARIANT (#4707) via abilityScale. DETERMINISTISK: fast raekkefoelge.
 * Eksporteret for kontrakt-tests.
 */
export function stageWinChaseForceV3(input: StageWinChaseV3Input & {
  chaseGroupRiderIds: readonly string[];
  entrants: Readonly<Record<string, Entrant>>;
  finaleType: FinaleType | null;
  abilityScale: number;
}): { total: number; interest: number; orderExcess: number; interestByTeam: Map<string, number> } {
  const v3 = BREAKAWAY_CHASE_V3_TUNING;
  const keys = stageWinDemandKeys(input.finaleType, input.profileType);
  const tableWeight = input.finaleType
    ? (v3.stageWinFinaleWeight[input.finaleType] ?? v3.stageWinFinaleWeightDefault)
    : v3.stageWinFinaleWeightDefault;
  // #6804 P1.1 (KUN s5_profiles_v3): kun ganget naar faktoren er sat (aeldre revisioner bit-identiske).
  const finaleWeight = input.finaleWeightScale !== undefined ? tableWeight * input.finaleWeightScale : tableWeight;
  const ranked = input.chaseGroupRiderIds
    .filter((id) => input.entrants[id]?.abilities)
    // #7557: foer udvaelgelsen, saa pladsen gaar til et hold der vil jage, og feltet ikke bremses.
    .filter((id) => !input.letGoOrderTeams?.has(teamIdOf(input.entrants[id]) ?? ""))
    .map((id) => ({ id, ability: collectiveAbility([id], input.entrants, keys) }))
    .sort((a, b) => b.ability - a.ability || compareIds(a.id, b.id))
    .slice(0, Math.max(0, v3.stageWinTopRiders));
  const unit = ranked.length > 0 ? (v3.stageWinInterestWeight * input.abilityScale * finaleWeight) / ranked.length : 0;
  const interestByTeam = new Map<string, number>();
  for (const { id, ability } of ranked) {
    const teamId = teamIdOf(input.entrants[id]);
    if (!teamId || input.excludedTeamIds?.has(teamId)) continue;
    interestByTeam.set(teamId, (interestByTeam.get(teamId) ?? 0) + unit * ability * (input.teamInterestScale?.get(teamId) ?? 1)); // #7160: x1 er eksakt
  }
  let interest = 0;
  let orderExcess = 0;
  const teamIds = [...new Set([...interestByTeam.keys(), ...input.teamSignals.keys()])].sort((a, b) => compareIds(a, b));
  for (const teamId of teamIds) {
    const teamInterest = interestByTeam.get(teamId) ?? 0;
    const order = v3.teamSignalWeight * Math.max(0, input.teamSignals.get(teamId) ?? 0);
    interest += teamInterest;
    orderExcess += Math.max(0, order - teamInterest);
  }
  orderExcess = Math.min(v3.teamSignalWeight, orderExcess);
  return { total: interest + orderExcess, interest, orderExcess, interestByTeam };
}

/**
 * Netto jagt-fordel for ÉT segment (eksporteret for direkte kontrakt-tests).
 * Positiv => jagt-gruppen lukker hullet; negativ => udbruddet trækker fra.
 * BOUNDED af stance-multiplikatoren (clamp forhindrer fortegns-omvending fra
 * en enkelt holdordre alene, jf. mor-spec §5's "spillerens valg aldrig kan
 * vaelte et loeb").
 *
 * SKALA-INVARIANT (#4707, RULES §7 raekke 14): de evne-afledte led
 * (sprinter-interesse, GC-trussel, motorstyrke) maales RELATIVT til feltets
 * egen evne-reference (`chaseAbilityScale`), mens sen-etape-uroen og udbruddets
 * stoerrelse er strukturelle led (etape-fremdrift og rytterantal) uden en
 * evne-akse. Foer stod de to strukturelle led som absolutte konstanter mod
 * evne-led der skalerede med populationen: det samme scenarie gav en anden
 * jagt ved median-evne 11 end ved 60, og enhver populationsaendring flyttede
 * balancen mellem "hvem er i udbruddet" og "hvor langt er vi". Nu er netto-
 * fordelen homogen af grad 0 i evne-niveauet: skaleres hele feltet (jagt,
 * udbrud og reference) med samme faktor, er jagten identisk. Kalibrerings-
 * referencen er valgt saa den aegte population ligger taet paa skala 1, saa
 * bjerg-ankeret (overskuds-grenen i fart-modellen) ikke flyttes af omlaegningen.
 */
export function computeNetChaseAdvantage(input: {
  chaseGroupRiderIds: string[];
  breakawayRiderIds: string[];
  entrants: Readonly<Record<string, Entrant>>;
  finaleType: FinaleType | null;
  remainingKmFraction: number; // 0 (etapestart) .. 1 (maal)
  stance: number; // [-1, 1], se teamChasePlan (#5570: holdspecifikt)
  /** Feltet evne-referencen maales paa (typisk alle ryttere i loebet). Default: jagt-gruppe + udbrud. */
  fieldRiderIds?: string[];
  /**
   * #6187 (KUN orders_gc_v3): de udbrydere der faktisk koerer foran. Ryttere
   * paa hjul (ownRidersOnWheel) bidrager hverken med motor eller antal til
   * udbruddets modstand; de er stadig en trussel (gcThreat). Udeladt = hele
   * udbruddet koerer (bit-identisk).
   */
  pullingBreakawayRiderIds?: string[];
  /** #6818 (KUN s5_profiles_v2): den loebsspecifikke klassementsevne. Udeladt = den faste (bit-identisk). */
  gcAbilityOf?: GcAbilityOf | null;
  /**
   * #6441 (KUN official_times_v3): etapeinteresse + additiv holdjagt i stedet
   * for sprinter-interessen og stance-multiplikatoren (se stageWinChaseForceV3).
   * Udeladt = den uaendrede beregning (bit-identisk for alle aeldre revisioner).
   */
  officialTimesV3?: StageWinChaseV3Input;
}): number {
  const extra = BREAKAWAY_EXTRA_TUNING;
  const pullers = input.pullingBreakawayRiderIds ?? input.breakawayRiderIds;
  const fieldRiderIds =
    input.fieldRiderIds && input.fieldRiderIds.length > 0
      ? input.fieldRiderIds
      : [...input.chaseGroupRiderIds, ...input.breakawayRiderIds];
  const abilityScale = chaseAbilityScale(fieldRiderIds, input.entrants);

  if (input.officialTimesV3) {
    const pullerShareV3 = pullers === input.breakawayRiderIds || input.breakawayRiderIds.length === 0 ? 1 : pullers.length / input.breakawayRiderIds.length;
    const teamForce = stageWinChaseForceV3({
      chaseGroupRiderIds: input.chaseGroupRiderIds,
      entrants: input.entrants,
      finaleType: input.finaleType,
      abilityScale,
      ...input.officialTimesV3,
    });
    const chaseForceV3 =
      teamForce.total +
      extra.gcThreatWeight * gcThreatAbility(input.breakawayRiderIds, input.entrants, input.gcAbilityOf) * abilityScale +
      extra.lateRaceUrgencyWeight * clamp(input.remainingKmFraction, 0, 1);
    const resistanceV3 =
      extra.enginePowerResistanceWeight * collectiveAbility(pullers, input.entrants, CHASE_ENGINE_KEYS) * abilityScale * pullerShareV3 +
      extra.countResistanceWeight * clamp(pullers.length / extra.breakawayReferenceCount, 0, 1.5);
    return chaseForceV3 - resistanceV3;
  }

  const sprinterInterest =
    collectiveAbility(input.chaseGroupRiderIds, input.entrants, ["sprint"]) * abilityScale * finaleTypeChaseWeight(input.finaleType);
  const gcThreat = gcThreatAbility(input.breakawayRiderIds, input.entrants, input.gcAbilityOf) * abilityScale;
  const lateRaceUrgency = clamp(input.remainingKmFraction, 0, 1);

  // #6187: en rytter paa hjul bidrager med 0 (summen over de koerende delt med
  // hele udbruddet), saa modstanden aldrig kan stige af at nogen sidder paa hjul.
  const pullerShare = pullers === input.breakawayRiderIds || input.breakawayRiderIds.length === 0 ? 1 : pullers.length / input.breakawayRiderIds.length;
  const enginePower = collectiveAbility(pullers, input.entrants, CHASE_ENGINE_KEYS) * abilityScale * pullerShare;
  const countFactor = clamp(pullers.length / extra.breakawayReferenceCount, 0, 1.5);

  const chaseForce =
    extra.sprinterInterestWeight * sprinterInterest +
    extra.gcThreatWeight * gcThreat +
    extra.lateRaceUrgencyWeight * lateRaceUrgency;
  const breakawayResistance = extra.enginePowerResistanceWeight * enginePower + extra.countResistanceWeight * countFactor;

  const netAdvantage = chaseForce - breakawayResistance;
  const stanceMultiplier = clamp(1 + extra.stanceEffectWeight * input.stance, extra.stanceMultiplierBounds[0], extra.stanceMultiplierBounds[1]);
  return netAdvantage * stanceMultiplier;
}

/**
 * #5812 (a): loftet paa "lad gaa"-hullet — hvor meget forspring feltet giver
 * dette udbrud, foer det begynder at jage. Terraenets grundloft
 * (`maxGapSecondsByProfile`) ganget med en trussel-faktor: udbruddets
 * kollektive GC-trussel (samme evner som jagt-modellens gcThreat) som FORHOLD
 * til feltets. Et udbrud af feltets farligste ryttere faar mindre, et af
 * harmloese ryttere faar mere — bounded af `maxGapFactorBounds`.
 *
 * SKALA-INVARIANT (#4707): forholdet er homogent af grad 0 i evne-niveauet.
 * MONOTONI: faktoren er ikke-stigende i udbruddets trussel. Ingen rng.
 * Eksporteret for direkte kontrakt-tests.
 */
export function letGoMaxGapSeconds(input: {
  breakawayRiderIds: string[];
  fieldRiderIds: string[];
  entrants: Readonly<Record<string, Entrant>>;
  profileType: ProfileType;
  finaleType?: FinaleType | null;
  /** #5578 (KUN official_times_v2): finalens faktor i stedet for maxGapFinaleFactor. Udeladt = tabellen. */
  finaleFactor?: number;
  /** #6818 (KUN s5_profiles_v2): den loebsspecifikke klassementsevne. Udeladt = den faste (bit-identisk). */
  gcAbilityOf?: GcAbilityOf | null;
}): number {
  const extra = BREAKAWAY_EXTRA_TUNING;
  const profileBase = extra.maxGapSecondsByProfile[input.profileType] ?? extra.maxGapSecondsDefault;
  const finaleFactor = input.finaleFactor ?? (input.finaleType ? (extra.maxGapFinaleFactor[input.finaleType] ?? 1) : 1);
  const base = profileBase * Math.max(0, finaleFactor);
  const fieldThreat = gcThreatAbility(input.fieldRiderIds, input.entrants, input.gcAbilityOf);
  const breakawayThreat = gcThreatAbility(input.breakawayRiderIds, input.entrants, input.gcAbilityOf);
  const ratio = fieldThreat > 0 ? breakawayThreat / fieldThreat : 1;
  const [lo, hi] = extra.maxGapFactorBounds;
  const reference = extra.threatReferenceRatio > 0 ? extra.threatReferenceRatio : 1;
  const factor = clamp(1 - extra.threatGapSensitivity * (ratio / reference - 1), lo, hi);
  return Math.max(0, base * factor);
}

/**
 * #5813 (del 2): jagt-gulvet. Hvor mange af segmentets JAGT-km ligger i
 * etapens sidste `chaseFloorFinalKm` km paa aabent terraen (flad/rullende
 * profil), hvor feltet altid overtager jagten sent? Jagt-km er segmentets
 * sidste `chaseKm` (lad-gaa-fasen ligger foerst, se letGoSplitKm). 0 paa
 * alle andre profiler og foer vinduet.
 *
 * Strukturelt led (etape-fremdrift og profil), ingen evne-akse og ingen rng.
 * Eksporteret for direkte kontrakt-tests.
 */
export function chaseFloorKm(input: {
  profileType: ProfileType;
  distanceKm: number;
  toKm: number;
  chaseKm: number;
}): number {
  const extra = BREAKAWAY_EXTRA_TUNING;
  if (!extra.chaseFloorProfileTypes.includes(input.profileType)) return 0;
  if (!(extra.chaseFloorFinalKm > 0) || !(input.chaseKm > 0)) return 0;
  const windowStart = input.distanceKm - extra.chaseFloorFinalKm;
  const chaseStart = input.toKm - input.chaseKm;
  return clamp(input.toKm - Math.max(chaseStart, windowStart), 0, input.chaseKm);
}

/**
 * #5813 (del 2): hvilket forspring feltet koerer udbruddet ned til ved maal
 * paa DENNE etape. Paa en massefinale `chaseFloorTargetGapSeconds` (et hul
 * finalens antals-vindue altid henter); paa andre finaler 0 (feltet koerer
 * det helt ind, der er intet antals-vindue). Med sandsynligheden for
 * finaletypen (`chaseFloorLateChanceByFinale`, ellers
 * `chaseFloorLateChanceDefault`) regner feltet forkert og kommer for sent:
 * `chaseFloorLateTargetGapSeconds`, og et udbrud med et reelt forspring kan
 * holde. `lateRoll` er etapens ene lodtraekning (uniform 0-1).
 * Eksporteret for direkte kontrakt-tests.
 */
export function chaseFloorTargetGapSeconds(
  route: { finale_type: FinaleType | null; profile_type: ProfileType },
  lateRoll: number,
  /** #6441 (KUN official_times_v3): v3's lodtraekning pr. finale (oevrige finaler som foer). */
  officialTimesV3: boolean = false,
): number {
  const extra = BREAKAWAY_EXTRA_TUNING;
  const v3Chance = officialTimesV3 && route.finale_type ? BREAKAWAY_CHASE_V3_TUNING.chaseFloorLateChanceByFinale[route.finale_type] : undefined;
  const lateChance = v3Chance
    ?? (route.finale_type ? extra.chaseFloorLateChanceByFinale[route.finale_type] : undefined)
    ?? extra.chaseFloorLateChanceDefault;
  if (lateRoll < lateChance) return extra.chaseFloorLateTargetGapSeconds;
  // Paa en massefinale henter finalens antals-vindue et kort forspring
  // (finale.ts isBunchCatchRoute); ellers koerer feltet hullet helt i.
  return isBunchCatchRoute(route) ? extra.chaseFloorTargetGapSeconds : 0;
}

/**
 * #5813 (del 2): sekunder jagt-gulvet lukker paa segmentets gulv-km. Inden for
 * vinduet koerer sprinterholdene hullet ned mod dagens maal (`targetGapSeconds`)
 * ved maalstregen, jaevnt over de km der er tilbage: paa hvert segment lukkes
 * segmentets andel af resten (`floorKm / kmToFinish`), saa hullet ved maal
 * hoejst er maalet, uanset hvor stort det var da vinduet begyndte. Aldrig
 * negativ, og et hul under maalet roeres ikke. Uafhaengigt af holdordrer (en
 * ordre kan hverken fjerne gulvet eller skabe et forspring).
 * Eksporteret for direkte kontrakt-tests.
 */
export function chaseFloorClosingSeconds(input: {
  separationSeconds: number;
  floorKm: number;
  kmToFinish: number;
  targetGapSeconds: number;
}): number {
  if (!(input.floorKm > 0)) return 0;
  const excess = Math.max(0, input.separationSeconds - Math.max(0, input.targetGapSeconds));
  if (excess === 0) return 0;
  const share = input.kmToFinish > 0 ? clamp(input.floorKm / input.kmToFinish, 0, 1) : 1;
  return excess * share;
}

/**
 * #5812 (a): er jagtgruppen et FELT der kan lade et udbrud gaa? Delt af M5
 * (lad-gaa-fasen) og segmentLoop (nulstillet tempo-drift), saa de to halvdele
 * af mekanikken altid er slaaet til og fra sammen. #5578: `minRiders` er
 * official_times_v2's egen graense (timeModel.letGoMinChaseRiders); udeladt =
 * BREAKAWAY_EXTRA_TUNING.letGoMinChaseRiders (alle andre revisioner).
 */
export function isLetGoChaseGroup(chaseRiderCount: number, minRiders: number = BREAKAWAY_EXTRA_TUNING.letGoMinChaseRiders): boolean {
  return Number.isFinite(chaseRiderCount) && chaseRiderCount >= minRiders;
}

/**
 * #5812 (a): hvor mange af segmentets km der hoerer til "lad gaa"-fasen, og
 * hvor mange til jagten. Fasen er STATELESS afledt af distancen: udbruddet
 * dannes altid paa rutens foerste segment (`formationKmFor`), og fasen varer
 * de km det tager hullet at vokse fra hovedstarten til loftet med
 * `letGoSecondsPerKm`. Et segment kan derfor rumme begge faser (fx et langt
 * foerste segment paa en legacy-rute). Kun km EFTER dannelsen taeller.
 * Eksporteret for direkte kontrakt-tests.
 */
export function letGoSplitKm(input: {
  formationKm: number;
  maxGapSeconds: number;
  fromKm: number;
  toKm: number;
  /** #5955 (KUN orders_gc_v1): lad-gaa-hastighed. Udeladt = BREAKAWAY_EXTRA_TUNING.letGoSecondsPerKm. */
  secondsPerKm?: number;
}): { letGoKm: number; chaseKm: number } {
  const rate = input.secondsPerKm ?? BREAKAWAY_EXTRA_TUNING.letGoSecondsPerKm;
  const start = Math.max(input.fromKm, input.formationKm);
  const span = Math.max(0, input.toKm - start);
  const letGoEndKm = rate > 0
    ? input.formationKm + Math.max(0, input.maxGapSeconds - INITIAL_GAP_SECONDS) / rate
    : input.formationKm;
  const letGoKm = clamp(letGoEndKm - start, 0, span);
  return { letGoKm, chaseKm: span - letGoKm };
}

function flattenTryBreakRiderIds(orders: readonly BreakawayTeamOrder[] | undefined): Set<string> {
  const set = new Set<string>();
  if (!orders) return set;
  for (const order of orders) {
    for (const rider of order.riders) {
      if (rider.try_break) set.add(rider.rider_id);
    }
  }
  return set;
}

/** Finder alle grupper med kind==='breakaway', sorteret for deterministisk behandlingsraekkefolge. */
function findBreakawayGroups(groups: RaceGroup[]): RaceGroup[] {
  return groups.filter((g) => g.kind === "breakaway").sort((a, b) => compareIds(a.id, b.id));
}



// ── #5978 (orders_gc_v1): GC-kontekst og reaktionsbudget ─────────────────────

type TeamGcDecision = {
  teamId: string;
  threat: GcThreat;
  stance: ReactionStance;
  workers: string[];
  plan: TeamReactionPlan;
};

/**
 * #6457 (KUN official_times_v3 paa jagtens vejprofiler): et hold med "jag" har
 * ingen GC-reaktion (planTeamReaction: eksplicit jagt styrer selv), men under
 * v3's additive jagt (#6441) maa "jag" aldrig give MINDRE end neutral. I
 * lad-gaa-fasen bremser og lofter holdet derfor som et reagerende hold ved
 * en trussel i udbruddet: forspringet vokser ikke forbi det holdet tolererer
 * (letGoCapAtTolerated) og bremsen virker med holdets jagtarbejde. Kun
 * lad-gaa-vurderingen laeser dette; reaktioner, events og jagtplanen er uaendrede.
 */
export function chaseStanceBrakesAsReaction<T extends { stance: ReactionStance; plan: { intensity: number } }>(decisions: readonly T[]): T[] {
  return decisions.map((d) => (d.stance === "chase" && !(d.plan.intensity > 0) ? { ...d, plan: { ...d.plan, intensity: 1 } } : d));
}

type GcReactionSetup = {
  decisions: TeamGcDecision[];
  /** jagtgruppe-id -> (team_id -> reaktion), til teamChasePlan's `reactions`. */
  reactionsByChaseGroup: Map<string, Map<string, { intensity: number; workers: readonly string[] }>>;
  /** #5978 (KUN orders_gc_v3): snoren er i spil (se planTeamReaction). */
  leash?: boolean;
  /** #6912 (KUN kontakten): dem der ikke jager, naar truslerne er vurderet. */
  spared?: ReadonlyMap<string, string>;
};

/** #6912 (KUN kontakten): kaptajnernes sidste hjaelpere, dem der aldrig jager, og dagens favoritter (breakawayHold6912.ts). */
type Sparing6912 = { lastHelpers: ReadonlyMap<string, string>; outOfChase: ReadonlyMap<string, string>; favourites: () => ReturnType<typeof favourites6912> };

/** Er GC-reaktionen i spil for dette hook-kald? KUN orders_gc_v1. */
function gcReactionActive(ctx: BreakawayHookContext): boolean {
  return ctx.rulesRevision === "orders_gc_v1";
}

/**
 * #5978 (KUN orders_gc_v3): hvad farlighed maales paa. Etapeloeb: etaper tilbage
 * (klassement-konteksten). Endagsloeb: dagens evne-vektor (finalens krav; en
 * udbrudsfinale maales paa feltets finale bag udbruddet).
 */
function dangerModelFor(ctx: BreakawayHookContext, gcContext: GcContext): DangerModel {
  return dangerModelOf(ctx.route, ctx.tuning, gcContext, timeModelTuningFor(ctx).gcDanger, ctx.s5ProfilesV3 === true);
}

/** #5978: dangerModelFor uden hook-konteksten (segmentLoop's hjul-kobling). */
function dangerModelOf(route: RouteV2, tuning: EngineTuning, gcContext: GcContext, gcDanger: GcDangerTuning | null = null, s5V3 = false): DangerModel {
  if (gcContext.status === "standings") {
    // #5578 (KUN official_times_v2): den kalibrerede farligheds-tuning (timeModel.ts).
    // #6804 P6 (KUN s5_profiles_v3): klassementskontrol paa snor (gcThreat.ts, DangerModel.s5V3).
    const danger = { ...(gcDanger ? { tuning: gcDanger } : {}), ...(s5V3 ? { s5V3: true as const } : {}) };
    return gcContext.stages_remaining !== undefined ? { stagesRemaining: gcContext.stages_remaining, ...danger } : { ...danger };
  }
  if (gcContext.status !== "one_day") return {};
  const finaleType = route.finale_type === "breakaway" ? fieldFinaleTypeBehindBreakaway(route) : route.finale_type;
  const demand = finaleType ? tuning.finale.demandVectorByFinaleType[finaleType] : undefined;
  return demand ? { routeDemand: demand } : {};
}

/**
 * Hvert holds GC-vurdering og reaktionsplan for segmentet, ud fra tilstanden
 * ved segmentets start. Kun hold med en klassificeret GC-rytter vurderes; et
 * hold uden GC-interesse har intet at reagere paa (almindelig default).
 */
function gcReactionSetup(state: EngineState, ctx: BreakawayHookContext, gcContext: GcContext, sparing6912: Sparing6912 | null = null): GcReactionSetup {
  const spared = sparing6912 ? new Map([...sparing6912.lastHelpers, ...sparing6912.outOfChase]) : null;
  const decisions: TeamGcDecision[] = [];
  const reactionsByChaseGroup: GcReactionSetup["reactionsByChaseGroup"] = new Map();
  // #5978 (KUN orders_gc_v3): farlighed med potentiale, snoren og endagsloebet.
  const dangerModel = ctx.ordersGcV3 === true ? dangerModelFor(ctx, gcContext) : undefined;
  const oneDay = gcContext.status === "one_day" && dangerModel?.routeDemand !== undefined;
  if (gcContext.status !== "standings" && !oneDay) return { decisions, reactionsByChaseGroup, ...(dangerModel ? { leash: true } : {}), ...(spared ? { spared } : {}) };

  const breakawayGroups = findBreakawayGroups(state.groups);
  const chasingGroupIds = new Set<string>();
  for (const breakaway of breakawayGroups) {
    const chase = findChaseGroup(state.groups, breakaway);
    if (chase && breakaway.gap_seconds <= chase.gap_seconds) chasingGroupIds.add(chase.id);
  }
  const racingRiderIds = new Set(Object.values(state.riders).filter((r) => r.status === "racing").map((r) => r.rider_id));
  const stanceByTeam = new Map<string, BreakawayStance>();
  for (const order of chaseOrders(ctx, state)) stanceByTeam.set(order.team_id, order.breakaway_stance);
  const letGoOrderTeams = letGoOrderTeamIds(parseBreakawayOrders(ctx.orders)); // #7557

  const teamIds = new Set<string>();
  for (const riderId of racingRiderIds) {
    const teamId = teamIdOf(ctx.entrants[riderId]);
    if (teamId) teamIds.add(teamId);
  }
  const segmentShareBound = ctx.route.distance_km > 0
    ? clamp(Math.max(0, ctx.segment.to_km - ctx.segment.from_km) / ctx.route.distance_km, 0, 1)
    : 0;

  for (const teamId of [...teamIds].sort((a, b) => compareIds(a, b))) {
    const protectedRiderId = oneDay
      ? oneDayProtectedRider({ teamId, groups: state.groups, entrants: ctx.entrants, routeDemand: dangerModel!.routeDemand!, racingRiderIds })
      : protectedRiderForTeam({ gcContext, teamId, entrants: ctx.entrants });
    if (!protectedRiderId) continue;
    // Truslen vurderes KUN mod dagens udbrudsgrupper (det M5's jagt kan virke
    // paa) og GC-rytterens egen gruppe.
    const threatGroups = state.groups.filter((g) => g.kind === "breakaway" || g.rider_ids.includes(protectedRiderId));
    const assess = (model: DangerModel | undefined) => assessGcThreat({
      gcContext,
      groups: threatGroups,
      entrants: ctx.entrants,
      route: ctx.route,
      protectedRiderId,
      km: ctx.segment.from_km,
      racingRiderIds,
      chasingGroupIds,
      // #6187: under orders_gc_v3 jager et hold aldrig en gruppe med egen mand i.
      ...(ctx.ordersGcV3 ? { ownTeamId: teamId, skipOwnRiderGroups: true } : {}),
      ...(model ? { dangerModel: model } : {}),
    });
    const threat = assess(dangerModel);
    const stance: ReactionStance = stanceByTeam.get(teamId) ?? "neutral";
    const groupRiderIds = threat.chase_group_id
      ? state.groups.find((g) => g.id === threat.chase_group_id)?.rider_ids ?? []
      : [];
    // #6912: er holdets samlede sejr truet, arbejder ogsaa kaptajnens sidste hjaelper. Snorens loft regner en
    // af de forreste for alvorlig, saa snart han er et par minutter foran; her taeller hans rigtige afstand.
    const ownLast = sparing6912 ? [...sparing6912.lastHelpers].filter(([id, team]) => team === teamId && !sparing6912.outOfChase.has(id)) : [];
    if (sparing6912 && ownLast.length > 0) {
      const uncapped = dangerModel?.tuning ? { ...dangerModel, tuning: { ...dangerModel.tuning, rankedLeadCapSeconds: null } } : dangerModel;
      if (overallWinThreatened6912(assess(uncapped), gcContext, sparing6912.favourites)) for (const [id] of ownLast) spared!.delete(id);
    }
    const workers = availableReactionWorkers({ teamId, groupRiderIds, entrants: ctx.entrants, riders: state.riders, ...(spared ? { spared } : {}) });
    const prior = state.team_reactions?.[teamId];
    let plan = planTeamReaction({ prior, threat, stance, availableWorkers: workers, ...(dangerModel ? { leash: true } : {}), ...(letGoOrderTeams.has(teamId) ? { letGoOrderWins: true } : {}) });
    if (plan.mode === "preventive") {
      // OEVRE skon paa segmentets pris ved fuld intensitet: alle hjaelpere
      // jager hele segmentet alene (ingen deling). Den faktiske pris er <= den.
      let bound = 0;
      for (const riderId of workers) {
        bound += TEAM_CHASE.chaseCostFraction * helperCostMultiplier(ctx.entrants[riderId]?.effort) * segmentShareBound;
      }
      plan = { ...plan, intensity: capPreventiveIntensity(plan, bound) };
    }
    decisions.push({ teamId, threat, stance, workers, plan });
    if (plan.intensity > 0 && threat.chase_group_id) {
      const byTeam = reactionsByChaseGroup.get(threat.chase_group_id) ?? new Map();
      byTeam.set(teamId, { intensity: plan.intensity, workers });
      reactionsByChaseGroup.set(threat.chase_group_id, byTeam);
    }
  }
  return { decisions, reactionsByChaseGroup, ...(dangerModel ? { leash: true } : {}), ...(spared ? { spared } : {}) };
}

// ── #6187 (KUN orders_gc_v3): eget hold jagter aldrig sine egne ──────────────

/** Et holds ryttere paa hjul i én udbrudsgruppe (se ownRidersOnWheel). */
export type OwnRidersOnWheel = { team_id: string; group_id: string; rider_ids: string[]; protected_rider_id: string };

/**
 * "Paa hjul" (ejer 5/10): holdets egne udbrydere foerer ikke i udbruddet, naar
 * gruppen rummer en trussel mod holdets GC-rytter bag dem. Truslen er samme
 * vurdering som GC-reaktionens (assessGcThreat), minus holdets egne. Holdets
 * GC-rytter selv i gruppen = intet at beskytte (han koerer sit eget loeb).
 * #5978 (review af #5978, punkt 1): under orders_gc_v3 faar vurderingen samme
 * DangerModel som reaktionen (potentiale, resterende etaper, hvem har noget at
 * forsvare, endagsloebets kaptajn), og snoren taeller som trussel (det hold der
 * holder snoren, jager stadig). Udeladt dangerModel = #6187-vurderingen.
 * Ren og deterministisk (hold og grupper sorteret).
 */
export function ownRidersOnWheel(input: {
  groups: readonly RaceGroup[];
  riders: Readonly<Record<string, RiderState>>;
  entrants: Readonly<Record<string, Entrant>>;
  gcContext: GcContext;
  route: RouteV2;
  km: number;
  dangerModel?: DangerModel;
}): OwnRidersOnWheel[] {
  const out: OwnRidersOnWheel[] = [];
  const model = input.dangerModel;
  const oneDay = input.gcContext.status === "one_day" && model?.routeDemand !== undefined;
  if (input.gcContext.status !== "standings" && !oneDay) return out;
  const racing = new Set(Object.values(input.riders).filter((r) => r.status === "racing").map((r) => r.rider_id));
  for (const group of findBreakawayGroups([...input.groups])) {
    const byTeam = new Map<string, string[]>();
    for (const riderId of group.rider_ids) {
      const teamId = racing.has(riderId) ? teamIdOf(input.entrants[riderId]) : null;
      if (teamId) byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), riderId]);
    }
    for (const teamId of [...byTeam.keys()].sort((a, b) => compareIds(a, b))) {
      const protectedRiderId = oneDay
        ? oneDayProtectedRider({ teamId, groups: input.groups, entrants: input.entrants, routeDemand: model!.routeDemand!, racingRiderIds: racing })
        : protectedRiderForTeam({ gcContext: input.gcContext, teamId, entrants: input.entrants });
      if (!protectedRiderId || group.rider_ids.includes(protectedRiderId)) continue;
      const protectedGroup = input.groups.find((g) => g.rider_ids.includes(protectedRiderId));
      if (!protectedGroup) continue;
      const threat = assessGcThreat({
        gcContext: input.gcContext,
        groups: [group, protectedGroup],
        entrants: input.entrants,
        route: input.route,
        protectedRiderId,
        km: input.km,
        racingRiderIds: racing,
        ownTeamId: teamId,
        ...(model ? { dangerModel: model } : {}),
      });
      if (threat.severity === "none" && threat.leash_hold !== true) continue;
      out.push({ team_id: teamId, group_id: group.id, rider_ids: [...(byTeam.get(teamId) ?? [])].sort((a, b) => compareIds(a, b)), protected_rider_id: protectedRiderId });
    }
  }
  return out;
}

/**
 * #5978 (review af #6213, punkt 2): segmentLoop's kobling. Hjulsidderne ved
 * segmentets start (raa klassement-kontekst), saa tempoet og hooket bruger
 * samme saet (SegmentHookContext.ownRidersOnWheel). Kaldes KUN under
 * orders_gc_v3, og faar derfor altid reaktionens DangerModel (review af #5978,
 * punkt 1): etaper tilbage fra klassement-konteksten, endagsloebets krav-vektor
 * fra finalen.
 */
export function ownRidersOnWheelRaw(
  input: Omit<Parameters<typeof ownRidersOnWheel>[0], "gcContext" | "dangerModel"> & { gcContext: unknown; tuning: EngineTuning; sharedGroupTime?: true; s5ProfilesV3?: true },
): OwnRidersOnWheel[] {
  const { tuning, sharedGroupTime, s5ProfilesV3, ...rest } = input;
  const gcContext = normalizeGcContext(input.gcContext);
  // Kaldes KUN under orders_gc_v3 og senere; med den faelles gruppeklokke er det official_times_v2 (#5578).
  const gcDanger = timeModelTuningFor({ ordersGcV3: true, ...(sharedGroupTime ? { sharedGroupTime } : {}) }).gcDanger;
  // #6804 P6: samme DangerModel som hooket (dangerModelFor) under s5_profiles_v3.
  return ownRidersOnWheel({ ...rest, gcContext, dangerModel: dangerModelOf(input.route, tuning, gcContext, gcDanger, s5ProfilesV3 === true) });
}

/** #6187: holdets koerende ryttere i gruppen, sorteret. */
function teamRacingRiderIds(group: RaceGroup, teamId: string, riders: Readonly<Record<string, RiderState>>, entrants: Readonly<Record<string, Entrant>>): string[] {
  return group.rider_ids
    .filter((id) => riders[id]?.status === "racing" && teamIdOf(entrants[id]) === teamId)
    .sort((a, b) => compareIds(a, b));
}

/** #6187: hold med mindst én koerende rytter i gruppen. */
function racingTeamIdsIn(group: RaceGroup, riders: Readonly<Record<string, RiderState>>, entrants: Readonly<Record<string, Entrant>>): Set<string> {
  const teams = new Set<string>();
  for (const riderId of group.rider_ids) {
    if (riders[riderId]?.status !== "racing") continue;
    const teamId = teamIdOf(entrants[riderId]);
    if (teamId) teams.add(teamId);
  }
  return teams;
}

/**
 * #6804 P2 (KUN s5_profiles_v3): jagt-interessen bag et udbrud, laest fra BEGGE kilder som i
 * stageWinChaseForceV3 (samme input som jagtens netto-fordel): etapeinteressen pr. hold og de
 * positive ordre-/klassementssignaler. Udelukkede hold (egne foran, #6187) har ingen.
 */
function realisticLeadInterest(input: {
  chaseGroup: RaceGroup;
  breakaway: RaceGroup;
  chasePlan: TeamChasePlan;
  fieldRiderIds: string[];
  excludedTeamIds: ReadonlySet<string>;
  ctx: BreakawayHookContext;
  finaleWeightScale: number;
  teamInterestScale?: ReadonlyMap<string, number>; // #7160
}): { interestByTeam: Map<string, number>; teamIds: string[] } {
  const teamSignals = input.chasePlan.teamSignals ?? new Map<string, number>();
  const letGoOrderTeams = letGoOrderTeamIds(parseBreakawayOrders(input.ctx.orders)); // #7557
  const { interestByTeam } = stageWinChaseForceV3({
    chaseGroupRiderIds: input.chaseGroup.rider_ids,
    entrants: input.ctx.entrants,
    finaleType: input.ctx.route.finale_type,
    abilityScale: chaseAbilityScale(input.fieldRiderIds, input.ctx.entrants),
    profileType: input.ctx.route.profile_type,
    teamSignals,
    excludedTeamIds: input.excludedTeamIds,
    ...(input.finaleWeightScale !== 1 ? { finaleWeightScale: input.finaleWeightScale } : {}),
    ...(input.teamInterestScale ? { teamInterestScale: input.teamInterestScale } : {}),
    ...(letGoOrderTeams.size > 0 ? { letGoOrderTeams } : {}),
  });
  return { interestByTeam, teamIds: s5V3InterestedTeamIds({ interestByTeam, teamSignals, excludedTeamIds: input.excludedTeamIds }) };
}

/**
 * #6804 P2.4 (KUN s5_profiles_v3): feltet bag udbruddets jagtgruppe, hvis det ikke ER
 * jagtgruppen: den stoerste gruppe der ikke er et udbrud, med mindst en fjerdedel af rytterne
 * uden for udbruddene (samme felt-maal som testportens G2), og som ligger bag jagtgruppen. REN.
 */
export function climbChaseFieldBehind(groups: readonly RaceGroup[], breakawayId: string, chaseGroupId: string, chaseGap: number): RaceGroup | null {
  const others = groups.filter((g) => g.kind !== "breakaway" && g.id !== breakawayId);
  const total = others.reduce((n, g) => n + g.rider_ids.length, 0);
  const field = others
    .filter((g) => g.rider_ids.length >= CLIMB_CHASE_FIELD_MIN_SHARE * total)
    .sort((a, b) => b.rider_ids.length - a.rider_ids.length || compareIds(a.id, b.id))[0];
  return field && field.id !== chaseGroupId && field.gap_seconds > chaseGap ? field : null;
}
const CLIMB_CHASE_FIELD_MIN_SHARE = 0.25;

/**
 * #6804 P2.4 (KUN s5_profiles_v3): klatrerne der saetter farten for hvert interesseret hold:
 * holdets koerende ryttere i jagtgruppen, aldrig kaptajner (som en ordret jagt), sorteret efter
 * klatreevne, hoejst climbChaseRidersPerTeam. Hold uden saadanne ryttere er ikke med. REN.
 */
export function climbChaseClimbers(input: {
  teamIds: readonly string[];
  chaseGroupRiderIds: readonly string[];
  entrants: Readonly<Record<string, Entrant>>;
  riders: Readonly<Record<string, RiderState>>;
  /** #6912: flat/rolling workers use their engine ability; climb selection stays unchanged. */
  demandKeys?: readonly AbilityKey[];
  spared?: ReadonlyMap<string, string>; // #6912
}): Map<string, string[]> {
  const teams = new Set(input.teamIds);
  const byTeam = new Map<string, string[]>();
  for (const riderId of input.chaseGroupRiderIds) {
    const entrant = input.entrants[riderId];
    const teamId = teamIdOf(entrant);
    if (!entrant || !teamId || !teams.has(teamId)) continue;
    if (input.riders[riderId]?.status !== "racing" || CHASE_EXEMPT_ROLES.has(entrant.role) || input.spared?.has(riderId)) continue;
    if (input.demandKeys && !(helperCostMultiplier(entrant.effort) > 0)) continue;
    byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), riderId]);
  }
  const n = S5_V3_BREAKAWAY_TUNING.p2.climbChaseRidersPerTeam;
  for (const [teamId, ids] of byTeam) {
    byTeam.set(teamId, ids.sort((a, b) => (input.demandKeys
      ? collectiveAbility([b], input.entrants, [...input.demandKeys]) - collectiveAbility([a], input.entrants, [...input.demandKeys])
      : (input.entrants[b].abilities.climbing ?? 0) - (input.entrants[a].abilities.climbing ?? 0)) || compareIds(a, b)).slice(0, n));
  }
  return byTeam;
}

/**
 * #6804 P2 (KUN s5_profiles_v3): automatisk jagt baerer arbejde. Et hold med etapeinteresse,
 * men uden jagt-arbejde fra en ordre eller reaktion, jager med sine ryttere i jagtgruppen efter
 * samme udvaelgelse som en ordret jagt (ikke kaptajner, effort-vaegt), i forhold til interessen.
 * Kun work-mappen (traethed og "hvem jagede"); signalet og lukningen roeres ikke.
 */
function withAutoChaseWork(input: {
  chaserWork: ReadonlyMap<string, number>;
  interest: { interestByTeam: ReadonlyMap<string, number>; teamIds: readonly string[] };
  chaseGroupRiderIds: readonly string[];
  entrants: Readonly<Record<string, Entrant>>;
  riders: Readonly<Record<string, RiderState>>;
  spared?: ReadonlyMap<string, string>; // #6912
}): Map<string, number> {
  const work = new Map(input.chaserWork);
  const interested = new Set(input.interest.teamIds);
  const working = new Set<string>();
  for (const [riderId, w] of work) {
    const teamId = w > 0 ? teamIdOf(input.entrants[riderId]) : null;
    if (teamId) working.add(teamId);
  }
  const fullOrder = BREAKAWAY_CHASE_V3_TUNING.teamSignalWeight * TEAM_CHASE.maxTeamSignal;
  for (const riderId of [...input.chaseGroupRiderIds].sort((a, b) => compareIds(a, b))) {
    const entrant = input.entrants[riderId];
    const teamId = teamIdOf(entrant);
    if (!entrant || !teamId || !interested.has(teamId) || working.has(teamId)) continue;
    if (input.riders[riderId]?.status !== "racing" || CHASE_EXEMPT_ROLES.has(entrant.role) || input.spared?.has(riderId)) continue;
    const w = helperCostMultiplier(entrant.effort) * s5V3AutoChaseIntensity(input.interest.interestByTeam.get(teamId) ?? 0, fullOrder);
    if (w > 0) work.set(riderId, w);
  }
  return work;
}

/**
 * #6187: etapens ene linje pr. hold om at holdet ikke foerer, fordi det har
 * folk foran. Kun naar reglen faktisk aendrer noget (en GC-reaktion eller en
 * jagt-ordre der ikke koeres, eller ryttere paa hjul). Ingen tal (fog-gate).
 */
function ownRiderAheadEvent(km: number, teamId: string, groupId: string, riderIds: readonly string[], reason: "gc_reaction" | "chase_order" | "on_wheel" | null, protectedRiderId: string | null): TimelineEvent {
  return {
    km,
    type: "own_riders_ahead",
    params: {
      team_id: teamId,
      group_id: groupId,
      rider_ids: [...riderIds],
      ...(reason ? { reason } : {}),
      ...(protectedRiderId ? { protected_rider_id: protectedRiderId } : {}),
    },
  };
}

/**
 * Bogfoerer segmentets FAKTISKE reaktionsarbejde (hjaelpernes betalte
 * team_cp_factor, inkl. gulvet) og fremskriver hvert holds tilstand. Arbejdet
 * er kumulativt for hele etapen (EngineState.team_reactions).
 */
function finishGcReactions(input: {
  setup: GcReactionSetup;
  before: Readonly<Record<string, RiderState>>;
  after: Readonly<Record<string, RiderState>>;
  prior: Readonly<Record<string, TeamReactionState>> | undefined;
  km: number;
  /** #5978 (review af #5978, punkt 7): etapens sidste segment (kun brugt med snoren, v3). */
  lastSegment: boolean;
}): { teamReactions: Record<string, TeamReactionState> | null; events: TimelineEvent[] } {
  const events: TimelineEvent[] = [];
  let teamReactions: Record<string, TeamReactionState> | null = null;
  for (const decision of input.setup.decisions) {
    let performed = 0;
    if (decision.plan.intensity > 0) {
      for (const riderId of decision.workers) {
        const was = input.before[riderId]?.team_cp_factor;
        const now = input.after[riderId]?.team_cp_factor;
        const wasF = Number.isFinite(was) ? (was as number) : 1;
        const nowF = Number.isFinite(now) ? (now as number) : 1;
        performed += Math.max(0, wasF - nowF);
      }
    }
    const prior = input.prior?.[decision.teamId];
    const advanced = advanceTeamReaction({
      prior,
      threat: decision.threat,
      stance: decision.stance,
      availableWorkers: decision.workers,
      performedWork: performed,
      teamId: decision.teamId,
      km: input.km,
      plan: decision.plan,
      ...(input.setup.leash ? { leash: true, ...(input.lastSegment ? { lastSegment: true } : {}) } : {}),
    });
    events.push(...advanced.events);
    if (advanced.next !== prior && !(prior === undefined && advanced.next.status === "idle" && advanced.next.reason === null)) {
      teamReactions ??= { ...(input.prior ?? {}) };
      teamReactions[decision.teamId] = advanced.next;
    }
  }
  return { teamReactions, events };
}

/**
 * #5978: ét aerligt diagnose-event pr. etape (formations-segmentet) om hvilken
 * GC-kontekst reaktionen arbejder med. Kun under orders_gc_v1; params er kun
 * tilstanden (ingen tal).
 */
function gcContextEvents(ctx: BreakawayHookContext): TimelineEvent[] {
  if (!gcReactionActive(ctx)) return [];
  const gcContext = normalizeGcContext(ctx.gcContext);
  return [{ km: round2(ctx.segment.from_km), type: "gc_context", params: { status: gcContext.status } }];
}

/** Feltets jagt paa et stykke, som filmen og referatet fortaeller om den (#6912). */
type FrontChase6912 = { breakawayId: string; groupId: string; chasingTeamIds: string[]; work: FrontWork6912[]; fromKm: number; gapBeforeOf: (riderIds: readonly string[]) => number };

/** Hvem kan traekke, og hvor staerke er de mod feltets gennemsnit? Jagt og udbrud maales ens (ejer 28/12: kraft mod kraft). */
type ChasePower6912 = { canPull: (id: string) => boolean; engineOf: (id: string) => number; fieldEngine: number; breakForceOf: (group: RaceGroup) => number };

/** Sparer rytteren sig? Saa koerer han hverken forrest i feltet eller i udbruddet. */
const savesHimself6912 = (entrant: Entrant | undefined): boolean => entrant?.effort === "save" || entrant?.effort === "grupetto";

function chasePower6912(state: EngineState, ctx: SegmentHookContext, fieldRiderIds: string[], spared: ReadonlyMap<string, unknown> | null, t: LateCatchTuning): ChasePower6912 {
  const works = (id: string) => state.riders[id]?.status === "racing" && !savesHimself6912(ctx.entrants[id]);
  const engineOf = (id: string) => collectiveAbility([id], ctx.entrants, CHASE_ENGINE_KEYS), fieldEngine = collectiveAbility(fieldRiderIds, ctx.entrants, CHASE_ENGINE_KEYS);
  return {
    // Koerer han alt ud for sig selv, arbejder han ikke for holdet: han er ikke en af dem forrest, hverken i dag eller i morgen.
    canPull: (id) => works(id) && helperCostMultiplier(ctx.entrants[id]?.effort) > 0 && !CHASE_EXEMPT_ROLES.has(ctx.entrants[id]?.role) && !spared?.has(id),
    engineOf, fieldEngine,
    breakForceOf: (group) => breakForce(group.rider_ids.filter(works).map(engineOf), fieldEngine, t),
  };
}

/**
 * Hvilke hold har en egen rytter foran feltet, nu eller da stykket begyndte (#6912, KUN kontakten)? `any` stopper et hold
 * uden en ordre (ejer 23/12: nej, aldrig). `far` stopper ogsaa managerens Jag: rytteren er ikke sat af og naesten hentet (ejer 5/10).
 * Har han selv angrebet, er han paa vej frem og aldrig sat af.
 */
function teamsWithRiderAhead6912(input: { moments: ReadonlyArray<{ groups: readonly RaceGroup[]; frontGap: number; fieldGap: number }>; state: EngineState; ctx: SegmentHookContext; seconds: number }): { any: Set<string>; far: Set<string> } {
  const any = new Set<string>(), far = new Set<string>();
  for (const { groups, frontGap, fieldGap } of input.moments) for (const own of groups) {
    if (own.gap_seconds >= fieldGap) continue;
    const near = !attackGroup6912(own, input.state) && nearlyCaught6912(own.gap_seconds, frontGap, fieldGap, input.seconds);
    for (const teamId of racingTeamIdsIn(own, input.state.riders, input.ctx.entrants)) { any.add(teamId); if (!near) far.add(teamId); }
  }
  return { any, far };
}

/** En gruppe, der er begyndt som et angreb fra et valgt sted, og hvor angriberen er med og ikke er hentet. */
const attackGroup6912 = (group: RaceGroup, state: EngineState): boolean => isLongAttackGroup7884(group.id) && openAttacks6912(state.long_attacks_6912).some((id) => group.rider_ids.includes(id));

/** Sat af og naesten hentet: taettere paa jagten end paa de forreste, og kun faa sekunder foran jagten. */
const nearlyCaught6912 = (ownGap: number, frontGap: number, chaserGap: number, seconds: number): boolean => ownGap - frontGap >= chaserGap - ownGap && chaserGap - ownGap <= seconds;

/** En rytters bidrag til en jagt: hans arbejde gange friskhed og styrke mod feltets gennemsnit. */
function pullOf6912(id: string, work: number, riders: EngineState["riders"], power: Pick<ChasePower6912, "engineOf" | "fieldEngine">): number {
  const fresh = riders[id]?.team_cp_factor, [lo, hi] = TEAM_CHASE.relativeEngineBounds;
  return work * clamp(Number.isFinite(fresh) ? (fresh as number) : 1, 0, 1) * clamp(power.fieldEngine > 0 ? power.engineOf(id) / power.fieldEngine : 1, lo, hi);
}

/** Kraften i en jagt: hvor mange hjaelpere hvert hold har fremme, hvor friske og hvor staerke de er. Et jaevnt, frisk hold er 1. */
export function crewForce6912(input: { crews: ReadonlyMap<string, readonly string[]>; workOf: (id: string) => number; riders: EngineState["riders"]; power: Pick<ChasePower6912, "engineOf" | "fieldEngine">; tuning: LateCatchTuning }): number {
  const { crews, workOf, riders, power, tuning } = input;
  return chaseForce(new Map([...crews].map(([team, ids]) => [team, ids.reduce((sum, id) => sum + pullOf6912(id, workOf(id), riders, power), 0)])), TEAM_CHASE.referenceChasers, tuning);
}

/**
 * Dagens udbrud holdes paa afstand, til jagten begynder (#6912, KUN kontakten).
 *
 * 1. Hvem er foran, og hvor meget kan udbruddet vinde, uden at en af dem fremskrevet vinder loebet?
 * 2. Holdene paa Jag og klassementsholdene lukker ned til den graense. Aldrig mod en egen rytter foran.
 * 3. Er hullet mindre end maalet, slaar feltet af.
 * 4. Kun de km, hvor feltet stadig jagede, koster kraefter. Holdene paa Jag koerer forrest hele vejen.
 */
function holdUntilChase6912(input: {
  tuning: LateCatchTuning; power: ChasePower6912; state: EngineState; ctx: SegmentHookContext; groups: RaceGroup[]; formationKm: number;
  gc: ReturnType<typeof normalizeGcContext> | null; gcAbilityOf: ReturnType<typeof raceGcAbilityModel> | null; favourites: () => ReturnType<typeof favourites6912>;
  teamOrders: BreakawayTeamOrder[]; letGoOrderTeams: ReadonlySet<string>; fieldRiderIds: string[]; sparing: { spared?: NonNullable<Parameters<typeof teamChasePlan>[0]["spared"]> };
  workOf: (id: string) => number; descentFinish: boolean; holdWork: readonly FrontWork6912[]; front: FrontChase6912 | null; tellFront: boolean;
}): { groups: RaceGroup[]; eased: number; paid: number; fieldId: string; holdWork: FrontWork6912[]; front: FrontChase6912 | null; kmAtFront: Map<string, number>; frontId: string; hold: { km: number; gap: number } | null; gcClosed: number } | null {
  const { tuning: t, power, state, ctx, sparing, workOf } = input;
  const front = dayBreakaway6912(input.groups), field = favouriteGroup6912(input.groups, input.favourites());
  if (!front || !field || field.gap_seconds < front.gap_seconds) return null;
  let groups = input.groups;
  const fromKm = Math.max(ctx.segment.from_km, input.formationKm), toKm = ctx.segment.to_km, km = Math.max(0, toKm - fromKm);

  // 1. En del af udbruddet, som feltet foerst naaede eller koerte forbi i dette stykke, var ogsaa foran.
  const inBreak = (g: RaceGroup) => g.id === front.id || g.kind === "breakaway" || isBreakawayPiece(g);
  const gapAt = (id: string) => state.groups.find((g) => g.id === id)?.gap_seconds, fieldAt = gapAt(field.id) ?? field.gap_seconds;
  const ahead = groups.filter((g) => g.id !== field.id && (g.gap_seconds < field.gap_seconds || g.id === front.id || (inBreak(g) && (gapAt(g.id) ?? Infinity) < fieldAt)));
  const breakGroups = ahead.filter(inBreak), others = ahead.filter((g) => !inBreak(g));
  const own = teamsWithRiderAhead6912({ moments: [{ groups: state.groups, frontGap: gapAt(front.id) ?? front.gap_seconds, fieldGap: fieldAt }, { groups, frontGap: front.gap_seconds, fieldGap: field.gap_seconds }], state, ctx, seconds: t.nearlyCaughtSeconds });
  for (const teamId of racingTeamIdsIn(front, state.riders, ctx.entrants)) { own.any.add(teamId); own.far.add(teamId); }
  const finals = projectedFinalGaps({ gc: input.gc, entrants: ctx.entrants, racingRiderIds: new Set(Object.keys(state.riders).filter((id) => state.riders[id].status === "racing")), abilityOf: (e) => (e ? input.gcAbilityOf?.(e) ?? 0 : 0) });
  const mayGain = breakRoomSeconds(finals, breakGroups.flatMap((g) => g.rider_ids)), room = mayGain === null ? null : mayGain * t.roomShare;

  // 2. Kraften foelger, hvor mange der koerer, hvor staerke og hvor friske de er, maalt mod udbruddets.
  const lastHelpers = sparedLastHelpers6912({ groups: state.groups, entrants: ctx.entrants, riders: state.riders, orders: parseBreakawayOrders(ctx.orders) });
  const able = field.rider_ids.filter((id) => power.canPull(id) && ctx.entrants[id]?.role !== "free_role" && !lastHelpers.has(id));
  const crewsOf = (teamIds: readonly string[]) => new Map([...climbChaseClimbers({ teamIds, chaseGroupRiderIds: able, entrants: ctx.entrants, riders: state.riders, ...sparing, ...(ctx.segment.kind === "climb" ? {} : { demandKeys: CHASE_ENGINE_KEYS }) })].filter(([, ids]) => ids.length > 0));
  const jagOrders = input.teamOrders.filter((o) => o.breakaway_stance === "chase" && o.own_stance_6912 === true && !own.far.has(o.team_id));
  const jagCrews = crewsOf(jagOrders.map((o) => o.team_id));
  const jagPlan = teamChasePlan({ orders: jagOrders.filter((o) => jagCrews.has(o.team_id)), chaseGroupRiderIds: able, entrants: ctx.entrants, riders: state.riders, fieldRiderIds: input.fieldRiderIds, withTeamSignals: true, ...sparing });
  const pullBy = new Map<string, number>();
  for (const [id, work] of jagPlan.chaserWork) {
    const team = teamIdOf(ctx.entrants[id]);
    if (team) pullBy.set(team, (pullBy.get(team) ?? 0) + pullOf6912(id, work, state.riders, power));
  }
  const against = power.breakForceOf(front), force = chaseForce(pullBy, TEAM_CHASE.referenceChasers, t) / against, tighten = Math.min(1, force / t.orderTeamsFull);
  const threatened = room !== null && room < t.capSeconds;
  let gcCrews = new Map<string, string[]>(), pulled = 0, gcClosed = 0;
  // Aldrig oven i nedkoerslens eget loft.
  if ((threatened || tighten > 0) && !input.descentFinish && km > 0) {
    const gcTeams = threatened ? leadingTeams6912(finals, field, ctx.entrants).filter((id) => !own.any.has(id) && !input.letGoOrderTeams.has(id) && !jagCrews.has(id)) : [];
    gcCrews = crewsOf([...new Set(gcTeams)]);
    const most = t.controlPerKm * Math.min(1, (crewForce6912({ crews: gcCrews, workOf, riders: state.riders, power, tuning: t }) / against + force) / 3) * km;
    const wanted = Math.min(Math.max(0, field.gap_seconds - front.gap_seconds - roomCeiling(ctx.route, toKm, room ?? t.capSeconds, t, tighten)), most);
    const to = Math.max(field.gap_seconds - wanted, ...others.map((g) => g.gap_seconds)), closed = field.gap_seconds - to;
    if (closed > 0) { groups = groups.map((g) => (g.id === field.id ? { ...g, gap_seconds: to } : g)); pulled = closed / most; gcClosed = closed; }
  }

  // 3. Feltet slaar ikke af, naar en favorit er koert fra det, eller naar loebets bedste selv sidder i udbruddet.
  const favouriteAhead = others.length > 0 && (breakRoomSeconds(finals, others.flatMap((g) => g.rider_ids)) ?? Infinity) < t.dangerFloor;
  const hasStandings = input.gc?.status === "standings" && input.gc.standings.some((x) => x.gap_seconds > 0);
  // Ejer 31/12: heller ikke, mens en rytter paa "Angrib paa" er koert fra det. Ellers fik angriberen tiden foraeret.
  // Hvem der har et angreb i gang, huskes i openAttacks6912.ts.
  const attackers = openAttacks6912(state.long_attacks_6912), attackerAhead = ahead.some((g) => g.id !== front.id && g.rider_ids.some((id) => attackers.includes(id)));
  const mayEase = !favouriteAhead && !attackerAhead && !(hasStandings && mayGain !== null && mayGain <= 0);
  const held = mayEase ? easeField({ groups, entry: ctx.sharedGroupTime?.entryGroups ?? state.groups, front, field, breakIds: new Set(breakGroups.map((g) => g.id)), route: ctx.route, fromKm, toKm, tolerated: room, tighten }, t) : null;
  const eased = held?.eased ?? 0, hold = held?.hold ?? null;
  if (held && eased > 0) groups = held.groups;

  // 4. Prisen. Holdet paa Jag koerer forrest hele vejen, til jagten begynder, ogsaa naar hullet er lille nok. Klassementsholdene kun, naar de lukker.
  const chased = (groupOf(state.groups, field.rider_ids)?.gap_seconds ?? field.gap_seconds) - field.gap_seconds, before = holdKm(ctx.route, fromKm, toKm, room, t);
  const paid = eased > 0 && km > 0 ? paidShare(chased, eased, before / km) : 1;
  const holdWork = input.holdWork.map((h) => (h.groupId === field.id && paid < 1 ? { ...h, km: h.km * paid } : h));
  const jagKm = pulled > 0 ? km : before, atFront = new Map<string, { load: number; km: number }>();
  if (jagKm > 0) for (const ids of jagCrews.values()) for (const id of ids) atFront.set(id, { load: t.orderLoad + (1 - t.orderLoad) * pulled, km: jagKm });
  if (pulled > 0) for (const ids of gcCrews.values()) for (const id of ids) atFront.set(id, { load: pulled, km });
  if (atFront.size > 0) {
    // Det, rytteren allerede betaler for paa stykket, traekkes fra.
    const booked = (id: string) => holdWork.filter((h) => h.groupId === field.id).reduce((sum, h) => sum + ((h.byRider.get(id) ?? 0) * h.km) / km, 0);
    const byRider = new Map([...atFront].map(([id, x]) => [id, Math.max(0, (workOf(id) * x.load * x.km) / km - booked(id))]));
    holdWork.push({ groupId: field.id, byRider, km });
  }
  const kmAtFront = new Map([...atFront].map(([id, x]) => [id, x.km]));
  const told = input.front, sameChase = told === null || (told.breakawayId === front.id && told.groupId === field.id);
  if (!input.tellFront || !sameChase || (atFront.size === 0 && !(told && paid < 1))) return { groups, eased, paid, fieldId: field.id, holdWork, front: told, kmAtFront, frontId: front.id, hold, gcClosed };
  const kmBy = new Map(kmAtFront);
  for (const h of told?.work ?? []) for (const id of h.byRider.keys()) kmBy.set(id, Math.max(kmBy.get(id) ?? 0, h.km * paid));
  const teams = new Set([...(paid > 0 ? told?.chasingTeamIds ?? [] : []), ...(jagKm > 0 ? jagCrews.keys() : []), ...(pulled > 0 ? gcCrews.keys() : [])]);
  return {
    groups, eased, paid, fieldId: field.id, holdWork, kmAtFront, frontId: front.id, hold, gcClosed,
    front: teams.size === 0 && paid === 0 ? null : {
      breakawayId: front.id, groupId: field.id, chasingTeamIds: [...teams], fromKm: told?.fromKm ?? fromKm,
      work: [...kmBy].filter(([, n]) => n > 0).map(([id, n]) => ({ groupId: field.id, byRider: new Map([[id, 1]]), km: n })),
      gapBeforeOf: told?.gapBeforeOf ?? (() => Math.max(0, fieldAt - (gapAt(front.id) ?? fieldAt))),
    },
  };
}

/** Holdene bag de fem i gruppen, der fremskrevet ligger bedst i loebet, bedste foerst. Et hold kan staa flere gange. */
function leadingTeams6912(finals: ReadonlyMap<string, number>, group: RaceGroup, entrants: Readonly<Record<string, Entrant>>): string[] {
  return [...finals].filter(([id]) => group.rider_ids.includes(id)).sort((a, b) => a[1] - b[1] || compareIds(a[0], b[0])).slice(0, 5)
    .map(([id]) => teamIdOf(entrants[id])).filter((x): x is string => typeof x === "string" && x !== "");
}

function progressChase(state: EngineState, ctx: BreakawayHookContext): SegmentHookResult {
  const entryState = state;
  // #6818 (KUN s5_profiles_v2, ejer 21/10 "Ja, med A"): loebsspecifik klassementsevne i jagt og snor.
  const normalizedGc = ctx.s5ProfilesV2 === true ? normalizeGcContext(ctx.gcContext) : null;
  const gcAbilityOf = normalizedGc ? raceGcAbilityModel(normalizedGc) : null;
  // #6804 P1 (KUN s5_profiles_v3, slukket): jagten paa kuperet i etapeloeb (breakawayV3_6804.ts).
  const p1Hilly = s5V3HillyChaseApplies({ s5ProfilesV3: ctx.s5ProfilesV3, profileType: ctx.route.profile_type, gcContext: normalizedGc });
  const p1FinaleWeightScale = s5V3FinaleWeightScale(p1Hilly, ctx.route.finale_type)
    * (ctx.hillyFinish8189 === true ? hillyFinish8189ChaseScale(true, ctx.route) : 1); // #8189 (slukket = x1, eksakt)
  const events: TimelineEvent[] = [];
  const breakawayGroups = findBreakawayGroups(state.groups);
  // #5978: under orders_gc_v1 skal et hold der reagerer, kvittere for stoppet
  // ogsaa naar udbruddet er vaek (indhentet): bogfoeringen koerer da alene.
  const gcContext = gcReactionActive(ctx) ? normalizeGcContext(ctx.gcContext) : null;
  // #6804 P6.1 (KUN s5_profiles_v3): klassementskontrol paa snor, kun i etapeloeb (endagsloeb uaendret).
  const p6Control = ctx.s5ProfilesV3 === true && gcContext?.status === "standings";
  const anyReacting = Object.values(state.team_reactions ?? {}).some((r) => r.status === "reacting");
  // #6912 (KUN kontakten paa bjerg): udbrudsreglerne (breakawayHold6912.ts).
  const rules6912 = ctx.breakawayHold6912;
  if (rules6912 && frontOpen6912(state.breakaway_hold_6912) && !breakawayGroups.some((g) => g.origin === "breakaway")) {
    const closed = closeHold6912(state.breakaway_hold_6912);
    state = { ...state, breakaway_hold_6912: closed.state };
    events.push(...closed.events);
  }
  const dayFavourites = () => favourites6912({ gc: normalizedGc, entrants: ctx.entrants, abilityOf: gcAbilityOf ?? ((e) => e.abilities.climbing ?? 0) }); // #6912
  const sparing6912: Sparing6912 | null = !rules6912?.lastHelper ? null : {
    lastHelpers: sparedLastHelpers6912({ groups: state.groups, entrants: ctx.entrants, riders: state.riders, orders: parseBreakawayOrders(ctx.orders) }),
    outOfChase: outOfChase6912({ entrants: ctx.entrants, workOf: (id) => helperCostMultiplier(ctx.entrants[id].effort) }),
    favourites: dayFavourites,
  };
  const gcSetup = gcContext && (breakawayGroups.length > 0 || anyReacting) ? gcReactionSetup(state, ctx, gcContext, sparing6912) : null;
  const spared = gcSetup?.spared ?? null;
  const sparing = spared && spared.size > 0 ? { spared } : {};
  if (breakawayGroups.length === 0) {
    if (!gcSetup) return { state, events };
    const finished = finishGcReactions({ setup: gcSetup, before: state.riders, after: state.riders, prior: state.team_reactions, km: round2(ctx.segment.to_km), lastSegment: !ctx.intermediateDescent8828 && ctx.segmentIndex === ctx.route.segments.length - 1 });
    if (!finished.teamReactions) return { state, events: [...events, ...finished.events] };
    return { state: { ...state, team_reactions: finished.teamReactions }, events: [...events, ...finished.events] };
  }

  const remainingKmFraction = ctx.route.distance_km > 0 ? clamp(ctx.segment.to_km / ctx.route.distance_km, 0, 1) : 0;
  const segmentLengthKm = Math.max(0, ctx.segment.to_km - ctx.segment.from_km);
  // Evne-referencen (#4707) er hele det koerende felt — ikke kun de to grupper
  // jagten staar imellem — saa en afhaegtet grupetto som "jagt-gruppe" ikke
  // selv flytter skalaen den maales paa.
  const fieldRiderIds = state.groups.flatMap((g) => g.rider_ids);
  // #6912 (KUN kontakten): et hold paa Jag, hvor ingen kan koere (alle sparer, eller kun kaptajner er tilbage), er som et hold uden ordren.
  const late6912 = ctx.lateCatch6912 ? { tuning: ctx.lateCatch6912, power: chasePower6912(state, ctx, fieldRiderIds, spared, ctx.lateCatch6912) } : null;
  const allOrders = chaseOrders(ctx, state);
  const teamOrders = late6912 ? allOrders.map((o) => (o.breakaway_stance === "chase" && !fieldRiderIds.some((id) => teamIdOf(ctx.entrants[id]) === o.team_id && late6912.power.canPull(id)) ? { ...o, breakaway_stance: "neutral" as const } : o)) : allOrders;
  const letGoOrderTeams = letGoOrderTeamIds(teamOrders); // #7557
  const holdWork: FrontWork6912[] = []; // #6912
  let front6912: FrontChase6912 | null = null; // #6912
  const workByChaseGroup = new Map<string, { plan: ReturnType<typeof teamChasePlan>; km: number }>();
  const pursuitByBreakaway = new Map<string, string[]>();
  const pursuitKey = (breakawayId: string, chaseId: string): string => JSON.stringify([breakawayId, chaseId]);
  const contactKmByBreakaway = new Map<string, number>(); // #6199, KUN official_times_v2
  const moves6912 = new Map<string, { breakId: string; chaseId: string; moves: CatchMoves6912 }>(); // #6912 (KUN kontakten): stedet for hentningen regnes foerst, naar alle har flyttet sig
  const finishMoves6912 = new Map<string, CatchMoves6912>();
  const brakeByChaseGroup = new Map<string, { work: Map<string, number>; km: number }>();
  const smallBreakWork = new Map<string, { riderIds: readonly string[]; pace: ReturnType<typeof smallBreakPaceV3>; km: number }>(); // #6201

  let groups = state.groups;
  let changed = false;

  const isLastSegment = !ctx.intermediateDescent8828 && ctx.segmentIndex === ctx.route.segments.length - 1;
  // #6200 (KUN official_times_v3): paa nedkoerslen mod maal og stykket uden stigning
  // efter den gaelder loftet fra toppen til segmentets slutning (km fra toppen).
  // null = ikke en v3-nedkoerselsfinale (alle aeldre revisioner som foer).
  const v3FinishDescentIndex = ctx.sharedGroupTime?.timeModelGeneration === 3 ? finishDescentIndexFor(ctx.route, timeModelTuningFor(ctx)) : -1;
  const finishDescentCapKm = v3FinishDescentIndex >= 0 && ctx.segmentIndex >= v3FinishDescentIndex
    ? Math.max(0, ctx.segment.to_km - ctx.route.segments[v3FinishDescentIndex].from_km)
    : null;
  const formationSegment = ctx.route.segments[FORMATION_SEGMENT_INDEX];
  const formationKm = formationSegment ? formationKmFor(formationSegment) : ctx.segment.from_km;
  const ordersGcV1 = ctx.rulesRevision === "orders_gc_v1";
  // #6441 (KUN official_times_v3): etapeinteresse + additiv holdjagt, kuperet jagt
  // uden daempning foer finalen og v3's lodtraekning paa jagt-gulvet.
  const chaseV3 = ctx.sharedGroupTime?.timeModelGeneration === 3 && BREAKAWAY_CHASE_V3_TUNING.profileTypes.includes(ctx.route.profile_type);
  // #6804 P2 (KUN s5_profiles_v3, etapeloeb): realistisk forspring (breakawayV3_6804.ts).
  const p2Lead = s5V3RealisticLeadApplies({ s5ProfilesV3: ctx.s5ProfilesV3, chaseV3, gcContext: normalizedGc })
    // #6912 (owner mandate 27/10): the flat hard gate also covers one-day races.
    // Their sprint teams use the same active control; other one-day profiles stay unchanged.
    || (ctx.s5ProfilesV3 === true && chaseV3 && normalizedGc?.status === "one_day"
      && (ctx.route.profile_type === "flat" || ctx.route.profile_type === "rolling"));
  const p2Flat = p2Lead && (ctx.route.profile_type === "flat" || ctx.route.profile_type === "rolling");

  // #6187 (KUN orders_gc_v3): et hold foerer aldrig jagten paa en gruppe med
  // egen mand i, og dets udbrydere sidder paa hjul ved en trussel mod holdets
  // GC-rytter. Holdet faar etapens ene forklarende linje foerste gang reglen
  // aendrer noget for det. Under orders_gc_v1/v2 er alt herunder tomt.
  const ordersGcV3 = ctx.ordersGcV3 === true;
  // #5978 (review af #6213, punkt 2): segmentLoop har sat hjulsidderne ud fra
  // tilstanden ved segmentets start (det tempoet blev regnet paa); hooket bruger
  // samme saet. Kaldt uden (direkte hook-tests) regnes det her.
  const onWheel = ordersGcV3 && gcContext
    ? (ctx.ownRidersOnWheel ? [...ctx.ownRidersOnWheel] : ownRidersOnWheel({ groups: state.groups, riders: state.riders, entrants: ctx.entrants, gcContext, route: ctx.route, km: ctx.segment.from_km, dangerModel: dangerModelFor(ctx, gcContext) }))
    : [];
  const wheelSitterIds = new Set(onWheel.flatMap((w) => w.rider_ids));
  const planByBreakaway = new Map<string, ReturnType<typeof teamChasePlan>>();
  const announcedTeams = new Set(state.own_rider_ahead_teams ?? []);
  const ownAheadEvents: TimelineEvent[] = [];
  // #6912 (KUN kontakten), begge fundet nedenfor: holdene der vil koere forrest, og dem hvis ordre om Jag staar stille,
  // med gruppen hvor deres egen forreste rytter er.
  let chase6912: Chase6912 | null = null;
  const stopped6912 = new Map<string, RaceGroup>();
  const atFront6912 = new Set<string>(); // holdene, der koerer forrest paa stykket, ogsaa det der selv er gaaet i gang
  const announce = (teamId: string, groupId: string, riderIds: readonly string[], reason: "gc_reaction" | "chase_order" | "on_wheel", protectedRiderId: string | null) => {
    // #6912: et hold paa Jag, der maa koere forrest, "jagter", ogsaa naar en egen rytter er sat af de forreste.
    if (announcedTeams.has(teamId) || riderIds.length === 0 || chase6912?.teamIds.has(teamId) || atFront6912.has(teamId)) return;
    announcedTeams.add(teamId);
    // Aldrig foer udbruddet er dannet (linjen ville staa foer "udbrud dannet" i filmen).
    // #6912: alle hold kan hente linjen, og i et etapeloeb kommer "chase_order" kun fra en managers eget valg af Jag (i et endagsloeb ogsaa fra den automatiske jagt). Saa siger den ikke, om det var en ordre.
    ownAheadEvents.push(ownRiderAheadEvent(round2(Math.max(ctx.segment.from_km, formationKm)), teamId, groupId, riderIds, rules6912 && reason !== "on_wheel" ? null : reason, protectedRiderId));
  };
  // En jagt-ordre, der ikke koeres, fordi holdet har egen rytter i gruppen foran. #6912 (KUN kontakten): er det klassementsrytteren
  // selv, siger filmen intet. Linjen ville sige, at holdet omkring ham har ham foran, og kun en ordre kan give den.
  const announceOrder = (teamId: string, group: RaceGroup) => {
    const riderIds = teamRacingRiderIds(group, teamId, state.riders, ctx.entrants), protectedRiderId = gcContext ? protectedRiderForTeam({ gcContext, teamId, entrants: ctx.entrants }) : null;
    if (rules6912 && protectedRiderId !== null && riderIds.includes(protectedRiderId)) return;
    announce(teamId, group.id, riderIds, "chase_order", protectedRiderId);
  };

  // #6912: the field and an intermediate group keep their own active chase.
  // Only the field gives let-go room; each pursuit pays and books its own closure.
  const pursuits = breakawayGroups.flatMap((breakaway) => {
    const nearest = findChaseGroup(state.groups, breakaway);
    if (!nearest) return [];
    const flatLead = p2Flat && breakaway.origin === "breakaway";
    const field = flatLead ? findFieldChaseGroup(state.groups, breakaway, CLIMB_CHASE_FIELD_MIN_SHARE) : nearest;
    const chasers = field && field.id !== nearest.id ? [field, nearest] : [nearest];
    return chasers.map((chaseGroup) => ({ breakaway, chaseGroup, flatLead, allowLetGo: !flatLead || chaseGroup.id === field?.id }));
  });
  const workOf = (id: string) => helperCostMultiplier(ctx.entrants[id].effort);
  const stageInterest6912 = (riderIds: readonly string[]) => stageWinChaseForceV3({ chaseGroupRiderIds: riderIds, entrants: ctx.entrants, finaleType: ctx.route.finale_type, abilityScale: 1, profileType: ctx.route.profile_type, teamSignals: new Map() }).interestByTeam;
  // #6912 (KUN kontakten): holdene der vil koere forrest og jage dagens udbrud (ownChase6912.ts). Ét svar for
  // hele stykket, ogsaa naar udbruddet er delt: det er den forreste del, de jager.
  const break6912 = rules6912 ? frontBreakaway6912(state.groups) : null;
  // Et hold med en rytter foran koerer ikke forrest mod ham, heller ikke naar udbruddet er delt (ejer 5/10, #6187).
  // Han er ogsaa foran i et senere angreb, der ligger foran dagens udbrud; saa koerer ingen hold forrest (break6912 er null).
  const day6912 = rules6912 ? dayBreakaway6912(state.groups) : null;
  const ahead6912 = day6912 ? aheadGroups6912(day6912, state.groups, dayFavourites(), ctx.lateCatch6912?.nearlyCaughtSeconds) : [];
  // Hvert hold med en rytter foran og den forreste gruppe, han er i. Uden en ordre taeller enhver gruppe foran favoritterne (ejer 23/12: nej, aldrig).
  const teamsAhead6912 = new Map<string, RaceGroup>();
  if (day6912) {
    const ordered = orderedChase6912(teamOrders), near = new Set(ahead6912.map((g) => g.id));
    for (const g of anyAheadGroups6912(day6912, state.groups, dayFavourites()).sort((a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id))) {
      for (const teamId of racingTeamIdsIn(g, state.riders, ctx.entrants)) if (!teamsAhead6912.has(teamId) && (near.has(g.id) || !ordered.has(teamId))) teamsAhead6912.set(teamId, g);
    }
  }
  const favourites = rules6912 ? favouriteGroup6912(state.groups, dayFavourites()) : null; // gruppen, favoritterne er i
  const ownAhead6912 = new Set(teamsAhead6912.keys());
  if (rules6912?.ownChase && ahead6912.length > 0) {
    const footIndex = finalClimbStartIndex(ctx.route.segments), footKm = footIndex >= 0 ? ctx.route.segments[footIndex].from_km : ctx.route.distance_km;
    const { stoppedTeamIds, ...chasers } = chasingTeams6912({ orders: teamOrders, ownAheadTeamIds: ownAhead6912, interestByTeam: () => stageInterest6912(favourites?.rider_ids ?? []) });
    if (break6912) chase6912 = {
      ...chasers,
      oneDay: normalizedGc?.status === "one_day", spared: spared ?? new Map(), footKm, segment: ctx.segment,
      entrants: ctx.entrants, riders: state.riders, favourites: dayFavourites, workOf,
      engineOf: (id) => collectiveAbility([id], ctx.entrants, CHASE_ENGINE_KEYS), breakEngine: collectiveAbility(break6912.rider_ids, ctx.entrants, CHASE_ENGINE_KEYS),
    };
    // Filmen siger, hvorfor en ordre om Jag staar stille, ogsaa naar egen rytter er mellem de forreste og favoritterne.
    const rides = (group: RaceGroup | null | undefined, teamId: string) => group != null && teamRacingRiderIds(group, teamId, state.riders, ctx.entrants).length > 0;
    for (const teamId of stoppedTeamIds) {
      const group = ahead6912.find((g) => rides(g, teamId));
      if (!group) continue;
      stopped6912.set(teamId, group);
      if (ctx.segment.to_km <= footKm && rides(favourites, teamId)) announceOrder(teamId, group);
    }
  }
  const crews6912 = chase6912 !== null ? chasingCrews6912({ ...chase6912, groups })?.crews ?? null : null, canChase6912 = crews6912 !== null;
  for (const crew of crews6912 ?? []) atFront6912.add(crew.teamId);
  if (ordersGcV3 && gcSetup) {
    for (const d of gcSetup.decisions) {
      // Kun naar holdet ellers ville have reageret (neutral, med hjaelpere).
      if (d.threat.reason !== "own_rider_ahead" || d.stance !== "neutral" || d.workers.length === 0) continue;
      const group = state.groups.find((g) => g.id === d.threat.own_rider_group_id);
      if (group) announce(d.teamId, group.id, teamRacingRiderIds(group, d.teamId, state.riders, ctx.entrants), "gc_reaction", d.threat.protected_rider_id);
    }
  }
  const chasing6912 = Object.keys(state.breakaway_hold_6912?.front_chases ?? {}).length > 0; // et hold koerer allerede forrest
  for (const { breakaway, chaseGroup, flatLead, allowLetGo } of pursuits) {
    const ownAheadTeamIds = ordersGcV3 ? racingTeamIdsIn(breakaway, state.riders, ctx.entrants) : undefined;
    // #6912 (KUN kontakten): et delt udbrud er ét udbrud. Har holdet en rytter foran jagtgruppen, jager det ingen af delene, med eller uden en ordre.
    const stoppedBehind = (group: RaceGroup) => (breakaway.origin === "breakaway" ? [...teamsAhead6912].filter(([, own]) => own.gap_seconds < group.gap_seconds).map(([teamId]) => teamId) : []);
    for (const teamId of stoppedBehind(chaseGroup)) ownAheadTeamIds?.add(teamId);
    // Ejer 23/12 ("nej, aldrig"): en egen rytter foran jagtgruppen stopper holdet, uanset hvilken gruppe han er i, og hvem der jages.
    // Kun managerens egen ordre gaelder igen, naar han er naesten hentet (ejer 5/10).
    if (late6912 && ownAheadTeamIds) {
      const ordered = orderedChase6912(teamOrders), ahead = teamsWithRiderAhead6912({ moments: [{ groups: state.groups, frontGap: breakaway.gap_seconds, fieldGap: chaseGroup.gap_seconds }], state, ctx, seconds: late6912.tuning.nearlyCaughtSeconds });
      for (const teamId of ahead.any) if (ahead.far.has(teamId) || !ordered.has(teamId)) ownAheadTeamIds.add(teamId);
    }
    // #6912 (KUN kontakten): er udbruddet ufarligt, og hvem jager det uden managerens ordre?
    const harmless6912 = rules6912 !== undefined && p2Lead && s5V3P2OffForHarmlessBreak({ harmlessGcTeams: s5V3MountainLetGoInterestScale({ s5ProfilesV3: ctx.s5ProfilesV3, profileType: ctx.route.profile_type, gcContext: normalizedGc, chaseGroupRiderIds: chaseGroup.rider_ids, breakawayRiderIds: breakaway.rider_ids, entrants: ctx.entrants }), chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, gcContext: normalizedGc });
    const parsedOrders = rules6912?.assess
      ? assignChase6912({
          orders: teamOrders, harmless: harmless6912, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders, spared, ownAheadTeamIds,
          reactingTeamIds: new Set(gcSetup?.reactionsByChaseGroup.get(chaseGroup.id)?.keys() ?? []), workOf, state: state.breakaway_hold_6912, fromKm: ctx.segment.from_km, ...(ctx.lateCatch6912 ? { onlyWithReason: true } : {}),
          interestByTeam: () => stageInterest6912(chaseGroup.rider_ids),
        })
      : teamOrders;
    const resting6912 = rules6912?.assess ? restingTeams6912({ orders: parsedOrders, state: state.breakaway_hold_6912, reactingTeamIds: new Set(gcSetup?.reactionsByChaseGroup.get(chaseGroup.id)?.keys() ?? []), fromKm: ctx.segment.from_km }) : null;
    const idle6912 = resting6912 ? new Set([...(ownAheadTeamIds ?? racingTeamIdsIn(breakaway, state.riders, ctx.entrants)), ...resting6912]) : null;
    // #5955: lad-gaa-balancen under orders_gc_v1 (legacy: 1/1, bit-identisk).
    // #6074: daempet naar mange af jagtgruppens hold lader gaa.
    const letGoShare = ordersGcV1 ? letGoTeamShare({ orders: parsedOrders, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders }) : undefined;
    // #6089: det ekstra lad-gaa-forspring er til et IKKE-farligt udbrud. Rummer
    // udbruddet en alvorlig GC-trussel som et hold i jagtgruppen reagerer paa
    // (samme dom som GC-bremsen), daempes det ekstra som naar hele feltet lader
    // gaa (#6074's gulv), saa en GC-rytter med udbrudsordre ikke faar et forspring
    // der goer ham til klassementets foerer etape efter etape.
    // #5978 (KUN orders_gc_v3): ogsaa et hold der holder snoren paa en rytter i udbruddet.
    const inBreak = (d: TeamGcDecision) => d.threat.threat_rider_ids.some((id) => breakaway.rider_ids.includes(id))
      || (ordersGcV3 && (d.threat.leash_rider_ids ?? []).some((id) => breakaway.rider_ids.includes(id)));
    // #5578 robust (KUN official_times_v2): paa en profil med troje-tolerance goer
    // en trussel kun mod troejen (en svagere udbryder) ikke udbruddet farligt og
    // bremser ikke; den lofter kun forspringet (snoren i gcThreat). Ellers som foer.
    const letGoTuning = timeModelTuningFor(ctx);
    const jerseyTolerance = letGoTuning.gcDanger?.jerseyAllowanceSeconds?.[ctx.route.profile_type] !== undefined;
    // #6457 (KUN official_times_v3): "jag" bremser og lofter lad-gaa-fasen mindst som en reaktion.
    const brakeDecisions = gcSetup && chaseV3 && BREAKAWAY_CHASE_V3_TUNING.chaseStanceBrakesProfiles.includes(ctx.route.profile_type) ? chaseStanceBrakesAsReaction(gcSetup.decisions) : gcSetup?.decisions ?? [];
    const letGoDecisions = gcSetup && jerseyTolerance
      ? brakeDecisions.filter((d) => !(d.threat.reason === "leader_jersey_at_risk" && d.threat.leash_hold !== true))
      : brakeDecisions;
    const dangerous = gcSetup !== null
      && letGoBrakingTeams(letGoDecisions.filter(inBreak), chaseGroup.id, ordersGcV3).size > 0;
    // #6088: et udbrud med staerke ryttere faar ikke det ekstra loft.
    const strength = ordersGcV1 ? breakawayStrength(breakaway.rider_ids, fieldRiderIds, ctx.entrants, gcAbilityOf) : undefined;
    // #6073 (KUN orders_gc_v2 paa rullende): mindre ekstra plads (rollingBreakaway.ts).
    const letGoBalance = rollingLetGoBalance(ctx.rollingBreakawayV2, letGoBalanceFor(ctx.rulesRevision, ctx.route.profile_type, dangerous ? 1 : letGoShare, strength), ORDERS_GC_V1_LET_GO.maxGapFactorByProfile.rolling ?? 1);
    // #6201 (KUN orders_gc_v3): farten foelger antallet der deler foeringerne i dagens udbrud
    // (1-3 mand er langsommere). Ryttere paa hjul (#6187) koerer ikke foran og betaler ikke.
    const smallBreakPullers = breakaway.rider_ids.filter((id) => state.riders[id]?.status === "racing" && !wheelSitterIds.has(id));
    const smallPace = ordersGcV3 && breakaway.origin === "breakaway" ? smallBreakPaceV3(smallBreakPullers.length) : null;
    const letGoRate = BREAKAWAY_EXTRA_TUNING.letGoSecondsPerKm * letGoBalance.rateFactor * (smallPace?.growthScale ?? 1);
    const reactions = gcSetup?.reactionsByChaseGroup.get(chaseGroup.id);
    // #6804 P6.1: planen kan bygges uden reaktionerne (kontrollens grundjagt nedenfor).
    const chasePlanWith = (withReactions: boolean) => teamChasePlan({ orders: parsedOrders, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders, fieldRiderIds, ...(reactions && withReactions ? { reactions } : {}), ...(ownAheadTeamIds ? { ownRiderAheadTeamIds: ownAheadTeamIds } : {}), ...(chaseV3 ? { withTeamSignals: true as const } : {}), ...sparing });
    const chasePlan = chasePlanWith(true);
    // WIRING-GUARD (#4615): en gruppe med kind "breakaway" er ikke
    // noedvendigvis ET udbrud M5 selv dannede — M3's descent attack bruger
    // samme art. Er "udbruddet" ikke foran jagt-gruppen, er der intet hul at
    // lukke, og et blindt kald ville emittere et falsk breakaway_caught.
    if (breakaway.gap_seconds > chaseGroup.gap_seconds) continue;
    // #6804 P2: hvilke hold har jagt-interesse i DETTE udbrud (etapeinteresse eller positivt signal)?
    // #7160 (KUN s5_profiles_v3, bjerg i etapeloeb): klassementshold vaegter etapeinteressen ned bag et ufarligt udbrud.
    const mountainLetGo = chaseV3 ? s5V3MountainLetGoInterestScale({ s5ProfilesV3: ctx.s5ProfilesV3, profileType: ctx.route.profile_type, gcContext: normalizedGc, chaseGroupRiderIds: chaseGroup.rider_ids, breakawayRiderIds: breakaway.rider_ids, entrants: ctx.entrants }) : undefined;
    // #7160 valg A2: P2's snor gaelder ikke paa bjerg, naar udbruddet er ufarligt for hvert klassementshold i jagtgruppen.
    const p2Interest = p2Lead && !s5V3P2OffForHarmlessBreak({ harmlessGcTeams: mountainLetGo, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, gcContext: normalizedGc }) ? realisticLeadInterest({ chaseGroup, breakaway, chasePlan, fieldRiderIds, excludedTeamIds: idle6912 ?? ownAheadTeamIds ?? racingTeamIdsIn(breakaway, state.riders, ctx.entrants), ctx, finaleWeightScale: p1FinaleWeightScale, ...(mountainLetGo ? { teamInterestScale: mountainLetGo } : {}) }) : null;
    // #6187: en jagt-ordre der ikke koeres, fordi holdet har egen mand foran.
    // #6912 (KUN kontakten): er gruppen koert forbi af favoritterne, er ingen i den foran.
    const passed6912 = favourites !== null && breakaway.gap_seconds > favourites.gap_seconds;
    if (ownAheadTeamIds) {
      for (const order of parsedOrders) {
        if (order.breakaway_stance !== "chase" || !ownAheadTeamIds.has(order.team_id)) continue;
        if (teamRacingRiderIds(chaseGroup, order.team_id, state.riders, ctx.entrants).length === 0) continue;
        const group = stopped6912.get(order.team_id) ?? (breakaway.origin === "breakaway" ? teamsAhead6912.get(order.team_id) : undefined) ?? (passed6912 ? null : breakaway);
        if (group) announceOrder(order.team_id, group);
      }
    }

    // #5812 (a): "lad gaa"-fasen. Kun dagens udbrud (M5's egen oprindelse)
    // faar den — et nedkoerselsangreb (M3) er et angreb feltet reagerer paa
    // med det samme. Segmentets km deles i lad-gaa-km (hullet vokser mod
    // loftet) og jagt-km (jagt-modellen nedenfor lukker).
    let letGoKm = 0;
    // Dagens udbrud findes foerst fra dannelses-km: paa formations-segmentet
    // jages kun resten af segmentet (CodeRabbit-fund), ogsaa uden lad-gaa-fase.
    let chaseKm = breakaway.origin === "breakaway"
      ? Math.max(0, ctx.segment.to_km - Math.max(ctx.segment.from_km, formationKm))
      : segmentLengthKm;
    let maxGapSeconds = 0;
    let oneDayScale = 1; // #6428 (KUN official_times_v3), se nedenfor
    // #6912 (KUN kontakten breakawayCurve6912, interesserede hold, ikke-farligt udbrud): forspringskurven
    // (breakawayCurve6912.ts). Et farligt udbrud jages som foer (GC-bremsen og snoren ejer det).
    const curveOn = curveAppliesToBreak({ origin: breakaway.origin, dangerous, profileApplies: breakawayCurve6912Applies(ctx.breakawayCurve6912, ctx.route.profile_type), interestedTeams: p2Interest?.teamIds.length ?? 0 });
    let curvePeak = 0;
    let curveTop = formationKm;
    // #5578: official_times_v2's kalibrerede lad-gaa-knapper (timeModel.ts); neutrale ellers.
    if (allowLetGo && breakaway.origin === "breakaway" && isLetGoChaseGroup(chaseGroup.rider_ids.length, letGoTuning.letGoMinChaseRiders ?? undefined)) {
      const finaleFactor = ctx.route.finale_type ? letGoTuning.letGoFinaleFactorByFinale[ctx.route.finale_type] : undefined;
      maxGapSeconds = letGoMaxGapSeconds({
        breakawayRiderIds: breakaway.rider_ids,
        fieldRiderIds,
        entrants: ctx.entrants,
        profileType: ctx.route.profile_type,
        finaleType: ctx.route.finale_type,
        ...(finaleFactor !== undefined ? { finaleFactor } : {}),
        ...(gcAbilityOf ? { gcAbilityOf } : {}),
      });
      maxGapSeconds *= letGoBalance.maxGapFactor;
      // #6084 (KUN orders_gc_v2 paa bjerg): feltet holder samlet, saa loftet skaleres (mountainSelection.ts).
      if (ctx.mountainSelectionPhase) maxGapSeconds *= phaseLetGoMaxGapScale(ctx.mountainSelectionPhase, mountainSelectionKnobsFor(ctx.route.profile_type).letGoMaxGapScale);
      // #6199 (KUN official_times_v2): uden v3s ikke-fysiske lukning paa nedkoerslen
      // skal jagten hente det fysisk; feltet giver derfor et andet lad-gaa-loft,
      // #5578: kalibreret pr. etapeprofil mod udbrudsmaalene.
      maxGapSeconds *= letGoTuning.letGoMaxGapScaleByProfile[ctx.route.profile_type] ?? letGoTuning.letGoMaxGapScale;
      // #6804 P1.3 (KUN s5_profiles_v3, kuperet etapeloeb): lavere lad-gaa-loft.
      if (p1Hilly) maxGapSeconds *= s5V3LetGoMaxGapScale(true);
      if (ctx.hillyFinish8189 === true) maxGapSeconds *= hillyFinish8189LetGoScale(true, ctx.route); // #8189 (slukket)
      // #6369 (KUN s5_profiles_v1, endagsloeb): uden klassementshold der lofter
      // udbruddet skal bjerg-bucket'ens loft vaere endagsloebets eget (timeModel.ts).
      if (ctx.s5ProfilesV1 === true && gcContext?.status === "one_day") {
        maxGapSeconds *= S5_ONE_DAY_LET_GO_MAX_GAP_SCALE_BY_PROFILE[ctx.route.profile_type] ?? 1;
      }
      if (ctx.oneDayLeash6912 !== undefined) maxGapSeconds *= ctx.oneDayLeash6912; // #6912 (slukket): ejer 31/12, lateCatch6912.ts
      // #5578 (KUN official_times_v2, udbrudsmaal 6): et farligt udbrud vokser aldrig
      // forbi det mindste forspring de bremsende hold tolererer. #5578 robust: ogsaa
      // troejens tolerance lofter (alle reagerende hold, ikke kun de farlige).
      if (letGoTuning.letGoCapAtTolerated && gcSetup) {
        const tolerated = [...letGoBrakingTeams(brakeDecisions.filter(inBreak), chaseGroup.id, ordersGcV3).values()];
        if (tolerated.length > 0) maxGapSeconds = Math.min(maxGapSeconds, Math.max(INITIAL_GAP_SECONDS, Math.min(...tolerated)));
      }
      // #6804 P2 (KUN s5_profiles_v3, etapeloeb): lad-gaa-fasen slutter ved det feltet tolererer
      // (mellemzonen med jagt-interesse, ellers den oevre zone); derefter jager de interesserede.
      if (p2Interest) maxGapSeconds = Math.min(maxGapSeconds, Math.max(INITIAL_GAP_SECONDS, s5V3RealisticLeadCeilingSeconds(ctx.route.profile_type, p2Interest.teamIds.length > 0)));
      // #6912 (KUN kontakten): et ufarligt udbruds frihed (#7160 valg A2) gaelder, saa laenge intet hold kan jage det.
      if (harmless6912 && canChase6912) maxGapSeconds = Math.min(maxGapSeconds, s5V3RealisticLeadCeilingSeconds(ctx.route.profile_type, true));
      // #6428 (KUN official_times_v3; tom tabel i alle aeldre tidsmodeller): i et
      // endagsloeb vil alle hold vinde loebet, saa feltet kontrollerer udbruddet
      // paa hoejst endags-loftet (ogsaa naar ingen har en jagtordre). Hele
      // forloebet skaleres ned (vaekst og jagt), saa udfaldet (holder udbruddet
      // hjem eller ej) er det samme; kun forspringet er realistisk.
      const oneDayCap = gcContext?.status === "one_day" ? letGoTuning.letGoOneDayMaxGapSecondsByProfile[ctx.route.profile_type] : undefined;
      if (oneDayCap !== undefined && maxGapSeconds > oneDayCap) oneDayScale = Math.max(INITIAL_GAP_SECONDS, oneDayCap) / maxGapSeconds;
      if (late6912 && breakaway.origin === "breakaway") maxGapSeconds = Math.min(maxGapSeconds, Math.max(INITIAL_GAP_SECONDS, late6912.tuning.capSeconds)); // #6912
      if (curveOn) {
        // #6912: vaeksten flader ud mod toppen, og lad-gaa-fasen slutter dér; loftet er uaendret.
        // Tolererer feltet intet forspring (toppen = hovedstarten), er der ingen kurve: lad-gaa-fasen som foer.
        const peak = curvePeakSeconds({ ceilingSeconds: maxGapSeconds, profileType: ctx.route.profile_type, initialGapSeconds: INITIAL_GAP_SECONDS });
        curvePeak = peak > INITIAL_GAP_SECONDS ? peak : 0;
      }
      if (curvePeak > 0) {
        const curveInput = { formationKm, peakSeconds: curvePeak, secondsPerKm: letGoRate, initialGapSeconds: INITIAL_GAP_SECONDS, profileType: ctx.route.profile_type };
        curveTop = curveTopKm(curveInput);
        ({ letGoKm, chaseKm } = curveLetGoSplitKm({ ...curveInput, fromKm: ctx.segment.from_km, toKm: ctx.segment.to_km }));
      } else ({ letGoKm, chaseKm } = letGoSplitKm({
        formationKm,
        maxGapSeconds,
        fromKm: ctx.segment.from_km,
        toKm: ctx.segment.to_km,
        secondsPerKm: letGoRate,
      }));
    }
    // #6912: terrain can reach the tolerance before the elapsed let-go phase ends.
    // Interested teams then work on the actual gap, rather than waiting for that timer.
    if (flatLead && p2Interest && chaseGroup.gap_seconds - breakaway.gap_seconds >= s5V3RealisticLeadCeilingSeconds(ctx.route.profile_type, p2Interest.teamIds.length > 0)) {
      letGoKm = 0;
      chaseKm = Math.max(0, ctx.segment.to_km - Math.max(ctx.segment.from_km, formationKm));
    }
    // #6912 (KUN kontakten): saa laenge et hold koerer forrest og jager, giver feltet ikke udbruddet mere plads.
    if (chasing6912) {
      chaseKm += letGoKm;
      letGoKm = 0;
    }
    const priorWork = workByChaseGroup.get(chaseGroup.id);
    // #5978 (review af #6213, punkt 1, KUN orders_gc_v3): planerne kan vaere
    // forskellige pr. udbrud (egne ryttere foran). Arbejdet flettes pr. rytter
    // (max) paa tvaers af udbruddene bag samme jagtgruppe, saa raekkefoelgen
    // aldrig afgoer om et hold betaler. Under v1/v2 er planerne ens: sidste vinder.
    // #6804 P2: den automatiske jagt baerer arbejde (kun work-mappen; signalet/lukningen er uaendret).
    const workPlan = p2Interest ? { ...chasePlan, chaserWork: withAutoChaseWork({ chaserWork: chasePlan.chaserWork, interest: p2Interest, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders, ...sparing }) } : chasePlan;
    const mergedPlan = ordersGcV3 && priorWork ? mergeChasePlans(priorWork.plan, workPlan) : workPlan;
    workByChaseGroup.set(chaseGroup.id, { plan: mergedPlan, km: Math.max(priorWork?.km ?? 0, chaseKm) });
    if (ordersGcV3) planByBreakaway.set(pursuitKey(breakaway.id, chaseGroup.id), workPlan); // #6187: filmens "hvem hentede" pr. udbrud
    // #5955 (ejer-valg B, KUN orders_gc_v1 via gcSetup): GC-bremsen i lad-gaa-fasen.
    const brake = gcSetup && letGoKm > 0 ? letGoBrake({ chaserWork: chasePlan.chaserWork, braking: letGoBrakingTeams(letGoDecisions, chaseGroup.id, ordersGcV3), entrants: ctx.entrants, riders: state.riders, ...(ordersGcV3 ? { maxBrake: LET_GO_BRAKE_TUNING.leashMaxBrake } : {}) }) : null;
    // #6912: under kurven flader vaeksten ud mod toppen (i endagsloebets skala, regnet tilbage).
    const rawLetGoGrowth = curvePeak > 0
      ? curveScaledGrowthSeconds({ separationSeconds: chaseGroup.gap_seconds - breakaway.gap_seconds, peakSeconds: curvePeak, secondsPerKm: letGoRate, km: letGoKm, oneDayScale })
      : letGoKm * letGoRate;
    const braked = brake ? brakedLetGoGrowth({ separationSeconds: chaseGroup.gap_seconds - breakaway.gap_seconds, growthSeconds: rawLetGoGrowth, fraction: brake.fraction, toleratedSeconds: brake.toleratedSeconds, ceilingSeconds: maxGapSeconds }) : null;
    if (brake && braked && braked.brakedShare > 0) {
      const priorBrake = brakeByChaseGroup.get(chaseGroup.id);
      const work = ordersGcV3 && priorBrake ? mergeWork(priorBrake.work, brake.work) : brake.work; // #5978: som jagt-arbejdet
      brakeByChaseGroup.set(chaseGroup.id, { work, km: Math.max(priorBrake?.km ?? 0, letGoKm * braked.brakedShare) });
    }

    const advantageOf = (plan: ReturnType<typeof teamChasePlan>) => computeNetChaseAdvantage({
      chaseGroupRiderIds: chaseGroup.rider_ids,
      breakawayRiderIds: breakaway.rider_ids,
      entrants: ctx.entrants,
      finaleType: ctx.route.finale_type,
      remainingKmFraction,
      stance: plan.signal,
      fieldRiderIds,
      // #6187: ryttere paa hjul koerer ikke foran i udbruddet.
      ...(breakaway.rider_ids.some((id) => wheelSitterIds.has(id)) ? { pullingBreakawayRiderIds: breakaway.rider_ids.filter((id) => !wheelSitterIds.has(id)) } : {}),
      ...(gcAbilityOf ? { gcAbilityOf } : {}),
      // #6441: et hold med egen koerende mand i udbruddet har ingen etapeinteresse i at jage det.
      ...(chaseV3 ? { officialTimesV3: { ...(letGoOrderTeams.size > 0 ? { letGoOrderTeams } : {}), profileType: ctx.route.profile_type, teamSignals: plan.teamSignals ?? new Map<string, number>(), excludedTeamIds: idle6912 ?? ownAheadTeamIds ?? racingTeamIdsIn(breakaway, state.riders, ctx.entrants), ...(p1FinaleWeightScale !== 1 ? { finaleWeightScale: p1FinaleWeightScale } : {}), ...(mountainLetGo ? { teamInterestScale: mountainLetGo } : {}) } } : {}),
    });
    const netAdvantage = advantageOf(chasePlan);
    // WIRING-GUARD (#4615): jagt-interessen kan KUN lukke et hul, aldrig aabne
    // et. En holdordre (stancen) virker kun gennem jagten, saa den kan aldrig
    // SKABE et forspring (mor-spec §5: spillerens valg kan aldrig vaelte et
    // loeb). Hullet vokser KUN i lad-gaa-fasen ovenfor, som ingen ordre roerer
    // under legacy (under orders_gc_v1 kan GC-bremsen kun DAEMPE vaeksten, #5955).
    // #5813 (del 2): paa aabent terraen overtager feltet jagten i etapens
    // sidste km (jagt-gulvet). De km jages ikke af netto-fordelen.
    const floorKm = chaseFloorKm({
      profileType: ctx.route.profile_type,
      distanceKm: ctx.route.distance_km,
      toKm: ctx.segment.to_km,
      chaseKm,
    });
    // #5812: jagten virker kun paa segmentets jagt-km.

    // #6084 (KUN orders_gc_v2 paa bjerg): kontrolleret jagt foer finalestigningen (mountainSelection.ts).
    // En GC-reaktion (et farligt udbrud) jager uden daempning.
    // #6441 (KUN official_times_v3): kuperet jager uden daempning foer finalen (bjerg uaendret).
    const phaseKnobs = mountainSelectionKnobsFor(ctx.route.profile_type, chaseV3);
    // #6804 P1.2 (KUN s5_profiles_v3, kuperet etapeloeb): daempet jagt foer finalestigningen.
    // #6912 (KUN kontakten): under kurvens styring loeftes daempningen (ikke ved klassementskontrollen P6).
    const curveControl = curveControlActive({ peakSeconds: curvePeak, p6Control, reacting: reactions !== undefined && reactions.size > 0 });
    const preFinalClosingScale = preFinalChaseClosingScale6912(s5V3PreFinalChaseClosingScale(p1Hilly) ?? phaseKnobs.preFinalChaseClosingScale, curveControl && curvePreFinalLift(ctx.route.profile_type) !== null, curvePreFinalLift(ctx.route.profile_type) ?? 1);
    const closingOf = (advantage: number, reacting: boolean) => {
      const raw = Math.max(
        0,
        advantage * (chaseKm - floorKm) * BREAKAWAY_EXTRA_TUNING.closingSecondsPerKmPerUnit,
      );
      return (ctx.mountainSelectionPhase && !reacting ? raw * phaseChaseClosingScale(ctx.mountainSelectionPhase, preFinalClosingScale, phaseKnobs.finalChaseClosingScale) : raw) * (smallPace?.closingScale ?? 1) * oneDayScale;
    };
    const netClosingSeconds = closingOf(netAdvantage, Boolean(reactions && reactions.size > 0));
    if (smallPace) smallBreakWork.set(breakaway.id, { riderIds: smallBreakPullers, pace: smallPace, km: Math.max(smallBreakWork.get(breakaway.id)?.km ?? 0, letGoKm + chaseKm) });
    const letGoGrowth = (braked ? braked.growthSeconds : rawLetGoGrowth) * oneDayScale;
    const letGoCeiling = maxGapSeconds * oneDayScale;

    // Jagten maales paa SEPARATIONEN mellem de to grupper, ikke paa jagt-
    // gruppens absolutte gap (#4615). Begge felter er "sekunder bag fronten",
    // og hvem der ER fronten afhaenger af hvornaar i segmentet hooket kaldes:
    // paa formations-segmentet er pelotonen stadig 0 og udbruddet negativt,
    // paa alle senere segmenter er det omvendt (segmentLoop rebaseliner efter
    // hvert hook-kald). Blev jagten maalt paa jagt-gruppens eget gap, ville et
    // udbrud dannet i dette segment fremstaa fanget med det samme.
    //
    // The pursuer closes by advancing. Closing alone never delays escapees.
    const currentChase = groups.find((g) => g.id === chaseGroup.id);
    const currentBreakaway = groups.find((g) => g.id === breakaway.id);
    if (!currentChase || !currentBreakaway) continue;
    const separation = chaseGroup.gap_seconds - (flatLead ? currentBreakaway.gap_seconds : breakaway.gap_seconds);
    // Lad gaa: hullet vokser mod loftet, men et hul der allerede er over
    // loftet (fx et nedkoerselsforspring) krympes aldrig af fasen selv.
    const grown = separation >= 0 && separation < letGoCeiling ? Math.min(letGoCeiling, separation + letGoGrowth) : separation;
    // #6912 (KUN kontakten): et hold paa Jag gaar frem paa den km, hvor forspringet holder op med at vokse.
    const chaseFromKm6912 = Math.max(ctx.segment.from_km, formationKm) + (letGoGrowth > 0 ? letGoKm * Math.min(1, (grown - separation) / letGoGrowth) : 0);
    // #6804 P2 (K6): forspringet vokser forbi mellemzonen, fordi intet hold vil jage; filmen kan sige det.
    if (p2Interest && p2Interest.teamIds.length === 0 && (!flatLead || allowLetGo)) {
      const tolerated = s5V3RealisticLeadCeilingSeconds(ctx.route.profile_type, true);
      const entryChase = flatLead ? ctx.sharedGroupTime?.entryGroups.find(g => g.id === chaseGroup.id) : undefined;
      const entryBreak = flatLead ? ctx.sharedGroupTime?.entryGroups.find(g => g.id === breakaway.id) : undefined;
      // Terrain can cross the tolerance before this hook's let-go growth.
      const previousSeparation = entryChase && entryBreak ? entryChase.gap_seconds - entryBreak.gap_seconds : separation;
      if (flatLead ? Math.min(separation, previousSeparation) <= tolerated + GROUP_CLOCK_CONTACT_EPSILON && grown - tolerated > GROUP_CLOCK_CONTACT_EPSILON : separation <= tolerated && grown > tolerated) events.push({ km: round2(ctx.segment.to_km), type: "breakaway_unchased", params: { group_id: breakaway.id } });
    }
    // #6804 P6.1 (KUN s5_profiles_v3, etapeloeb, foer finalen): klassementsjagten kontrollerer
    // paa snoren i stedet for at hente. Reaktionernes ekstra lukning bringer forspringet ned
    // til det de reagerende hold tolererer for truslen i DETTE udbrud, aldrig under; resten af
    // feltets jagt (fx etapeinteressen) virker som foer. En brudt snor (for kort) henter.
    // #7258: reagerer holdene kun paa fremskrevne trusler (svagere ryttere der kun vinder loebet med
    // forspringet), holdes snoren ogsaa i finalen og brydes aldrig: udbruddet maa vinde etapen, men
    // ikke klassementet (gcBreakawayLeash7258.ts).
    const p6Decisions = p6Control && reactions && reactions.size > 0
      ? (gcSetup?.decisions ?? []).filter((d) => d.plan.intensity > 0 && d.threat.chase_group_id === chaseGroup.id && inBreak(d))
      : [];
    const p6Projected = p6Decisions.length > 0 && p6Decisions.every((d) => d.threat.leash_projected === true);
    const p6Target = p6Projected
      ? s5V3ProjectedControlTargetSeconds(p6Decisions.map((d) => d.threat.tolerated_lead_seconds))
      : p6Decisions.length > 0 && !s5V3InControlFinale(ctx.route.distance_km, ctx.segment.to_km)
        ? s5V3ControlTargetSeconds(p6Decisions.map((d) => d.threat.tolerated_lead_seconds))
        : null;
    let chaseClosingSeconds = p6Target !== null
      ? s5V3ControlledClosing({ fullClosing: netClosingSeconds, baseClosing: closingOf(advantageOf(chasePlanWith(false)), false), gapSeconds: grown, targetSeconds: p6Target })
      : netClosingSeconds;
    // #6804 P2.4 (KUN s5_profiles_v3, etapeloeb, stigning efter lad-gaa-fasen): klatre-jagten.
    // Hold med effektiv interesse holder forspringet paa snoren med deres klatrere (aldrig under,
    // aldrig oveni den almindelige lukning); de betaler arbejdet. Uden ryttere at jage med
    // klemmes intet, og filmen faar aarsagen (uden interesse dækker P2's haendelse ovenfor).
    const climbChaseLeash = flatLead && p2Interest && chaseKm > 0
      ? s5V3RealisticLeadCeilingSeconds(ctx.route.profile_type, p2Interest.teamIds.length > 0)
      : p2Interest && s5V3ClimbChaseApplies({ p2Lead, segmentKind: ctx.segment.kind, letGoKm, chaseKm })
        ? s5V3ClimbChaseLeashSeconds(ctx.route.profile_type) : null;
    // Forspringet ved segmentets start (foer terraenets bevaegelse), saa "krydser snoren" kan ses.
    const entrySeparation = (groupId: string): number => {
      const entry = ctx.sharedGroupTime?.entryGroups;
      const e = entry?.find((g) => g.id === groupId);
      const b = entry?.find((g) => g.id === breakaway.id);
      return e && b ? e.gap_seconds - b.gap_seconds : separation;
    };
    // #6912: forspringet til netop disse ryttere, hvor stykket begynder. Er udbruddet koert i stykket, lige efter det koerte.
    const entryGap6912 = (riderIds: readonly string[]): number => gapToRiders6912([ctx.sharedGroupTime?.entryGroups, state.groups], breakaway.rider_ids, riderIds) ?? separation;
    if (p2Interest && climbChaseLeash !== null) {
      const leash = climbChaseLeash;
      const climbers = climbChaseClimbers({ teamIds: p2Interest.teamIds, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders, ...sparing, ...(flatLead ? { demandKeys: CHASE_ENGINE_KEYS } : {}) });
      if (climbers.size > 0) {
        const { closing, extra } = s5V3ClimbChaseClosing({ grownSeconds: grown, baseClosingSeconds: chaseClosingSeconds, leashSeconds: leash });
        chaseClosingSeconds = closing;
        if (extra > 0) {
          const intensity = s5V3ClimbChaseIntensity({ extraClosingSeconds: extra, chaseKm: chaseKm - floorKm, closingSecondsPerKmPerUnit: BREAKAWAY_EXTRA_TUNING.closingSecondsPerKmPerUnit, fullOrderForce: BREAKAWAY_CHASE_V3_TUNING.teamSignalWeight * TEAM_CHASE.maxTeamSignal, teams: climbers.size });
          const climbWork = new Map<string, number>();
          for (const ids of climbers.values()) for (const id of ids) climbWork.set(id, helperCostMultiplier(ctx.entrants[id].effort) * intensity);
          const entry = workByChaseGroup.get(chaseGroup.id);
          if (entry) workByChaseGroup.set(chaseGroup.id, { ...entry, plan: { ...entry.plan, chaserWork: mergeWork(entry.plan.chaserWork, climbWork) } });
          const own = planByBreakaway.get(pursuitKey(breakaway.id, chaseGroup.id));
          if (own) planByBreakaway.set(pursuitKey(breakaway.id, chaseGroup.id), { ...own, chaserWork: mergeWork(own.chaserWork, climbWork) });
        }
      } else if (p2Interest.teamIds.length > 0 && entrySeparation(chaseGroup.id) <= leash && grown - chaseClosingSeconds > leash) {
        events.push({ km: round2(ctx.segment.to_km), type: "breakaway_unchased", params: { group_id: breakaway.id, reason: "no_riders" } });
      }
    }
    // #6912 (KUN kontakten): efter toppen sigter de interesserede hold mod kurvens maal.
    const curveSteer = curveControl && p2Interest && p6Target === null && chaseKm > 0
      ? {
          target: curveTargetSeconds({ route: ctx.route, km: ctx.segment.to_km, topKm: curveTop, peakSeconds: curvePeak }) * oneDayScale,
          chasers: climbChaseClimbers({ teamIds: p2Interest.teamIds, chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders, ...sparing, ...(ctx.segment.kind === "climb" ? {} : { demandKeys: CHASE_ENGINE_KEYS }) }),
        }
      : null;
    // De jagende hold betaler den lukning de selv baerer, oven i deres jagt (sum: begge bidrag i segmentet).
    const bookCurveWork = (chasers: Map<string, string[]>, extra: number, km: number) => {
      const intensity = s5V3ClimbChaseIntensity({ extraClosingSeconds: extra, chaseKm: km, closingSecondsPerKmPerUnit: BREAKAWAY_EXTRA_TUNING.closingSecondsPerKmPerUnit, fullOrderForce: BREAKAWAY_CHASE_V3_TUNING.teamSignalWeight * TEAM_CHASE.maxTeamSignal, teams: chasers.size });
      const entry = workByChaseGroup.get(chaseGroup.id);
      // Prisen betales over planens bogfoerte km; arbejdet gaelder kun intervallet `km` (Codex P2).
      const curveWork = curveChaseWork({ chasers, workOf: (id) => helperCostMultiplier(ctx.entrants[id].effort), intensity, km, bookedKm: entry?.km ?? 0 });
      if (entry) workByChaseGroup.set(chaseGroup.id, { ...entry, plan: { ...entry.plan, chaserWork: addWork(entry.plan.chaserWork, curveWork) } });
      const own = planByBreakaway.get(pursuitKey(breakaway.id, chaseGroup.id));
      if (own) planByBreakaway.set(pursuitKey(breakaway.id, chaseGroup.id), { ...own, chaserWork: addWork(own.chaserWork, curveWork) });
    };
    if (curveSteer && chaseKm - floorKm > 0) {
      // Kun flad/rullende-klassen har overgraensen; paa bjerg lukker holdene selv.
      const upperBounded = curveUpperBoundApplies(ctx.route.profile_type) && !(reactions && reactions.size > 0) && ctx.mountainSelectionPhase !== "final";
      // En spillers jag-ordre virker altid: kun den automatiske jagt (hold uden ordre: rollens
      // eller AI'ens standard-stance og P2's interesse) begraenses af kurven.
      const isPlayerChase = (o: BreakawayTeamOrder) => o.breakaway_stance === "chase" && o.manager_set === true;
      const orderSeconds = upperBounded && parsedOrders.some(isPlayerChase)
        ? Math.max(0, netClosingSeconds - closingOf(advantageOf(teamChasePlan({ orders: parsedOrders.map((o) => (isPlayerChase(o) ? { ...o, breakaway_stance: "neutral" as const } : o)), chaseGroupRiderIds: chaseGroup.rider_ids, entrants: ctx.entrants, riders: state.riders, fieldRiderIds, ...(ownAheadTeamIds ? { ownRiderAheadTeamIds: ownAheadTeamIds } : {}), ...(chaseV3 ? { withTeamSignals: true as const } : {}), ...sparing })), false))
        : 0;
      const controlled = curveControlledClosing({
        existingSeconds: chaseClosingSeconds,
        grownSeconds: grown,
        targetSeconds: curveSteer.target,
        capSeconds: curveClosingCapSeconds(chaseKm - floorKm),
        hasChasers: curveSteer.chasers.size > 0,
        upperBounded,
        orderSeconds,
      });
      chaseClosingSeconds = controlled.closing;
      if (controlled.extra > 0) bookCurveWork(curveSteer.chasers, controlled.extra, chaseKm - floorKm);
    }
    // #6912 (ejer 28/12): er jagten i gang, staar dens kraft over for udbruddets.
    const breakPower = late6912 ? late6912.power.breakForceOf(breakaway) : 1;
    if (late6912 && chaseClosingSeconds > 0 && ctx.segment.from_km >= lateCatchStartKm(ctx.route, late6912.tuning) - 1e-6) chaseClosingSeconds /= breakPower;
    const beforeFloor = Math.max(0, grown - chaseClosingSeconds);
    // Jagt-gulvet: dagens maal er én lodtraekning pr. ETAPE (rngForStage, ikke
    // den segment-noeglede stream): "kommer sprinterholdene for sent i dag" er
    // en beslutning om etapen, og den maa ikke skifte med segmentinddelingen.
    // Streamen genskabes pr. kald, saa lodtraekningen er den samme paa hvert
    // segment i vinduet.
    // #7730 (KUN kontakten): dommen erstatter lodtraekningen; holdene der arbejder afgoer maalet.
    const floorVerdict = floorKm > 0 && ctx.teamChase7730 === true
      ? judgeFloorChase7730({ work: workPlan.chaserWork, teamOf: (id) => teamIdOf(ctx.entrants[id]), engineOf: (id) => collectiveAbility([id], ctx.entrants, CHASE_ENGINE_KEYS), riders: state.riders, breakEngine: collectiveAbility(breakaway.rider_ids, ctx.entrants, CHASE_ENGINE_KEYS), onTimeSeconds: chaseFloorTargetGapSeconds(ctx.route, 1, chaseV3), lateSeconds: BREAKAWAY_EXTRA_TUNING.chaseFloorLateTargetGapSeconds, wanted: floorChaseWanted7730(p2Interest, parsedOrders) })
      : null;
    if (floorVerdict?.short && isLastSegment && !events.some((e) => e.type === "breakaway_chase_short" && e.params.group_id === breakaway.id)) events.push({ km: round2(ctx.segment.to_km), type: "breakaway_chase_short", params: { group_id: breakaway.id, reason: floorVerdict.reason, team_ids: floorVerdict.teamIds } });
    const floorClosingSeconds = Math.min(floorKm > 0
      ? chaseFloorClosingSeconds({
          separationSeconds: beforeFloor,
          floorKm,
          kmToFinish: ctx.route.distance_km - (ctx.segment.to_km - floorKm),
          targetGapSeconds: floorVerdict ? floorVerdict.targetSeconds : chaseFloorTargetGapSeconds(ctx.route, ctx.rngForStage("breakaway_chase_floor")(), chaseV3),
        })
      : 0, late6912 && floorVerdict ? floorCap({ pull: floorVerdict.pull, floorKm, profile: ctx.route.profile_type, breakForce: breakPower }, late6912.tuning) : Infinity);
    // #6912 (KUN kontakten): i jagt-gulvets vindue lukker de jagende hold selv ned mod kurvens maal,
    // saa fangsten sker i finalen og ikke foerst paa stregen. Aldrig mindre end gulvet.
    const curveFloorExtra = curveSteer
      ? curveFloorExtraSeconds({ beforeFloorSeconds: beforeFloor, floorClosingSeconds, targetSeconds: curveSteer.target, floorKm, hasChasers: curveSteer.chasers.size > 0 })
      : 0;
    if (curveSteer && curveFloorExtra > 0) bookCurveWork(curveSteer.chasers, curveFloorExtra, floorKm);

    // Let-go growth advances the escape; active closing advances the pursuer.
    // Multiple targets share one pursuing group's movement instead of stacking it.
    const growthSeconds = grown - separation;
    const newBreakawayGap = (flatLead ? currentBreakaway.gap_seconds : breakaway.gap_seconds) - growthSeconds;
    // #6199/#6200 (review af #6223, KUN orders_gc_v3): paa en nedkoersel mod maal deler
    // jagten loftet med regrupperingen, M3-angrebene og finalen (bogen, mechanics/timeModel.ts).
    // #6200 (KUN official_times_v3): nedkoerslen mod maal kan efterfoelges af et kort
    // stykke uden stigning (finishDescentIndexFor). Loftet gaelder da fra toppen til
    // stregen, ogsaa paa nedkoerslen selv og paa stykket bagefter.
    const v3DescentBook = (((ordersGcV3 || ctx.sharedGroupTime !== undefined) && isLastSegment && ctx.segment.kind === "descent") || finishDescentCapKm !== null)
      ? (state.finish_descent_regroup ?? {}) : null;
    const closingSeconds = Math.min(v3DescentBook ? finishDescentRemainingCapSeconds(separation, finishDescentCapKm ?? segmentLengthKm, v3DescentBook[chaseGroup.id]) : Infinity, chaseClosingSeconds + floorClosingSeconds + curveFloorExtra);
    const newChaseGap = Math.min(currentChase.gap_seconds, Math.max(newBreakawayGap, chaseGroup.gap_seconds - closingSeconds));
    const v3Booked = v3DescentBook ? bookFinishDescentClosure(state.finish_descent_regroup, chaseGroup.id, chaseGroup.gap_seconds, currentChase.gap_seconds - newChaseGap) : undefined;
    if (v3Booked && v3Booked !== state.finish_descent_regroup) state = { ...state, finish_descent_regroup: v3Booked };
    groups = groups.map((g) => g.id === breakaway.id ? { ...g, gap_seconds: newBreakawayGap } : g.id === chaseGroup.id ? { ...g, gap_seconds: newChaseGap } : g);
    changed = true;
    pursuitByBreakaway.set(breakaway.id, [...(pursuitByBreakaway.get(breakaway.id) ?? []), chaseGroup.id]);
    // #6804 P2.4: ligger feltet bag en mellemliggende jagtgruppe (fx en solo-angriber), holder
    // feltets interesserede hold ogsaa SIT hul til udbruddet paa snoren. Feltet kommer aldrig
    // foran jagtgruppen og henter aldrig; samme pris og samme "ingen ryttere"-aarsag som ovenfor.
    if (!flatLead && p2Interest && climbChaseLeash !== null) {
      const field = climbChaseFieldBehind(groups, breakaway.id, chaseGroup.id, newChaseGap);
      if (field) {
        const sep = field.gap_seconds - newBreakawayGap;
        // Feltets egen interesse (ikke den mellemliggende jagtgruppes): de hold der har ryttere i feltet.
        // #6912 (KUN kontakten): heller ikke her et hold, hvis ordre staar stille for en rytter foran feltet.
        const excludedTeamIds = new Set([...(idle6912 ?? ownAheadTeamIds ?? racingTeamIdsIn(breakaway, state.riders, ctx.entrants)), ...stoppedBehind(field)]);
        // Ejer 23/12 ("nej, aldrig"): heller ikke med en egen rytter i en gruppe mellem udbruddet og feltet.
        if (late6912) for (const teamId of teamsWithRiderAhead6912({ moments: [{ groups, frontGap: newBreakawayGap, fieldGap: field.gap_seconds }], state, ctx, seconds: 0 }).any) excludedTeamIds.add(teamId);
        const fieldInterest = realisticLeadInterest({ chaseGroup: field, breakaway, chasePlan, fieldRiderIds, excludedTeamIds, ctx, finaleWeightScale: p1FinaleWeightScale });
        const climbers = climbChaseClimbers({ teamIds: fieldInterest.teamIds, chaseGroupRiderIds: field.rider_ids, entrants: ctx.entrants, riders: state.riders, ...sparing });
        if (climbers.size > 0 && sep > climbChaseLeash) {
          const target = Math.max(newChaseGap, newBreakawayGap + climbChaseLeash);
          if (target < field.gap_seconds) {
            const extra = field.gap_seconds - target;
            groups = groups.map((g) => (g.id === field.id ? { ...g, gap_seconds: target } : g));
            const intensity = s5V3ClimbChaseIntensity({ extraClosingSeconds: extra, chaseKm: chaseKm - floorKm, closingSecondsPerKmPerUnit: BREAKAWAY_EXTRA_TUNING.closingSecondsPerKmPerUnit, fullOrderForce: BREAKAWAY_CHASE_V3_TUNING.teamSignalWeight * TEAM_CHASE.maxTeamSignal, teams: climbers.size });
            const climbWork = new Map<string, number>();
            for (const ids of climbers.values()) for (const id of ids) climbWork.set(id, helperCostMultiplier(ctx.entrants[id].effort) * intensity);
            const prior = workByChaseGroup.get(field.id);
            workByChaseGroup.set(field.id, prior
              ? { ...prior, plan: { ...prior.plan, chaserWork: mergeWork(prior.plan.chaserWork, climbWork) }, km: Math.max(prior.km, chaseKm) }
              : { plan: { ...chasePlan, chaserWork: climbWork }, km: chaseKm });
          }
        } else if (climbers.size === 0 && fieldInterest.teamIds.length > 0 && sep > climbChaseLeash && entrySeparation(field.id) <= climbChaseLeash) {
          events.push({ km: round2(ctx.segment.to_km), type: "breakaway_unchased", params: { group_id: breakaway.id, reason: "no_riders" } });
        }
      }
    }
    // #6912 (KUN kontakten): jagten der er gaaet i staa, og holdet der holder afstanden.
    if (rules6912?.assess) state = { ...state, breakaway_hold_6912: noteChases6912({ state: state.breakaway_hold_6912, orders: parsedOrders, groupId: breakaway.id, chaseKm, toKm: ctx.segment.to_km, gapBefore: grown, gapAfter: newChaseGap - newBreakawayGap }) };
    // #6912 (KUN kontakten): holdet der koerer forrest og henter paa udbruddet, oven i den almindelige jagt.
    let ownWork: FrontWork6912 | null = null, ownClosed = 0, chasingTeamIds: string[] = [];
    if (chase6912 && breakaway.id === break6912?.id) {
      const own = ownChase6912({ ...chase6912, groups, breakaway, fromKm: chaseFromKm6912, descentFinish: v3DescentBook !== null, scale: oneDayScale, closingScale: smallPace?.closingScale ?? 1, grownSeconds: grown - separation });
      groups = own.groups;
      ownWork = own.work;
      ownClosed = own.closed;
      chasingTeamIds = own.teamIds;
    }
    let heldWork: FrontWork6912 | null = null;
    if (rules6912?.hold && breakaway.id === break6912?.id) {
      const held = holdDistance6912({
        groups, breakaway, harmless: harmless6912, formationKm, entryGapOf: entryGap6912, descentFinish: v3DescentBook !== null, segment: ctx.segment, entrants: ctx.entrants, riders: state.riders,
        favourites: dayFavourites, interestByTeam: stageInterest6912,
        ownAheadTeamIds: ownAhead6912, letGoTeamIds: letGoOrderTeams, grownSeconds: grown - separation - ownClosed, workOf,
        engineOf: (id) => collectiveAbility([id], ctx.entrants, CHASE_ENGINE_KEYS), fieldEngine: collectiveAbility(fieldRiderIds, ctx.entrants, CHASE_ENGINE_KEYS),
        state: state.breakaway_hold_6912,
      }, holdTuning6912(rules6912));
      groups = held.groups;
      events.push(...held.events);
      if (held.state !== state.breakaway_hold_6912) state = { ...state, breakaway_hold_6912: held.state };
      if (held.work && held.work.km > 0) heldWork = held.work;
    }
    const work6912 = mergeFrontWork6912(ownWork, heldWork);
    holdWork.push(...work6912);
    if (work6912.length > 0) front6912 = { breakawayId: breakaway.id, groupId: work6912[0].groupId, chasingTeamIds, work: work6912, fromKm: chaseFromKm6912, gapBeforeOf: (riderIds) => entryGap6912(riderIds) + grown - separation };
    if (late6912) {
      const fromKm = Math.max(ctx.segment.from_km, formationKm);
      moves6912.set(pursuitKey(breakaway.id, chaseGroup.id), { breakId: breakaway.id, chaseId: chaseGroup.id, moves: {
        fromKm, toKm: ctx.segment.to_km, entryGap: fromKm > ctx.segment.from_km ? separation : entryGap6912(chaseGroup.rider_ids), ownPaceGap: separation,
        letGoKm, growth: grown - separation, closing: chaseClosingSeconds + floorClosingSeconds + curveFloorExtra + ownClosed, hold: null,
      } });
    }
    // #6199 (KUN official_times_v2): where this chase meets the break (exactPlace.ts).
    else if (ctx.sharedGroupTime !== undefined && ordersGcV3) {
      const contactKm = pursuitContactKm({ toKm: ctx.segment.to_km, chaseKm, floorKm, netClosingSeconds: chaseClosingSeconds, floorClosingSeconds: floorClosingSeconds + curveFloorExtra, closingSeconds, separationSeconds: grown });
      if (contactKm !== null) contactKmByBreakaway.set(pursuitKey(breakaway.id, chaseGroup.id), Math.max(ctx.segment.from_km, contactKm));
    }
  }

  // #6912 (KUN kontakten): foer jagten begynder, holder feltet udbruddet paa afstand.
  let kmAtFront6912: ReadonlyMap<string, number> = new Map();
  if (late6912) {
    const field = favouriteGroup6912(state.groups, dayFavourites());
    const step = holdUntilChase6912({
      tuning: lateCatchForRace(late6912.tuning, normalizedGc && "race_gc_stages" in normalizedGc ? normalizedGc.race_gc_stages?.length : undefined), power: late6912.power,
      state, ctx, groups, formationKm, gc: normalizedGc, gcAbilityOf, favourites: dayFavourites, teamOrders, letGoOrderTeams, fieldRiderIds, sparing, workOf,
      descentFinish: finishDescentCapKm !== null || (ctx.segmentIndex === ctx.route.segments.length - 1 && ctx.segment.kind === "descent"),
      holdWork, front: front6912, tellFront: rules6912 !== undefined,
    });
    if (step) {
      groups = step.groups;
      front6912 = step.front;
      kmAtFront6912 = step.kmAtFront;
      holdWork.splice(0, holdWork.length, ...step.holdWork);
      const paid = workByChaseGroup.get(step.fieldId);
      if (paid && step.paid < 1) workByChaseGroup.set(step.fieldId, { ...paid, km: paid.km * step.paid });
    }
    const entry = ctx.sharedGroupTime?.entryGroups ?? state.groups;
    if (field) groups = followField({ before: state.groups, after: groups, entry, fieldId: field.id, eased: step?.eased ?? 0 });
    groups = capClosing({ before: state.groups, after: groups, entry, km: Math.max(0, ctx.segment.to_km - ctx.segment.from_km) }, late6912.tuning);
    for (const [key, m] of moves6912) {
      if (step && m.chaseId === step.fieldId) m.moves = { ...m.moves, hold: m.breakId === step.frontId ? step.hold : null, closing: m.moves.closing + step.gcClosed };
      contactKmByBreakaway.set(key, catchPlaceKm(m.moves, late6912.tuning));
    }
    // I sidste stykke er det feltets jagt, afslutningen koerer videre paa, ogsaa naar en anden gruppe laa imellem.
    if (field && ctx.segmentIndex === ctx.route.segments.length - 1) for (const breakId of pursuitByBreakaway.keys()) {
      const gapIn = (list: readonly RaceGroup[]) => { const b = list.find((g) => g.id === breakId), f = groupOf(list, field.rider_ids); return b && f ? f.gap_seconds - b.gap_seconds : null; };
      const own = moves6912.get(pursuitKey(breakId, field.id))?.moves, ownPaceGap = gapIn(state.groups), fromKm = Math.max(ctx.segment.from_km, formationKm);
      if (own ?? ownPaceGap !== null) finishMoves6912.set(breakId, { chasers: field.rider_ids, ...(own ?? { fromKm, toKm: ctx.segment.to_km, entryGap: gapIn(entry) ?? ownPaceGap!, ownPaceGap: ownPaceGap!, letGoKm: 0, growth: 0, closing: 0, hold: null }) });
    }
  }

  // All targets share the final advance. Only these final positions decide outcomes.
  for (const [breakawayId, chaseIds] of pursuitByBreakaway) {
    const breakaway = groups.find(group => group.id === breakawayId);
    const hasContact = (g: RaceGroup): boolean => Boolean(breakaway && (ctx.sharedGroupTime
      ? g.gap_seconds - breakaway.gap_seconds <= GROUP_CLOCK_CONTACT_EPSILON
      : g.gap_seconds - breakaway.gap_seconds < ctx.tuning.groups.mergeThresholdSeconds));
    const chase = groups.filter(group => chaseIds.includes(group.id))
      .sort((a, b) => {
        if (hasContact(a) && hasContact(b)) {
          // A real catch wins over a regroup inside the break; otherwise the earliest
          // measured contact owns the actor, work and exact place in the film.
          const pieceOrder = ordersGcV3 ? Number(isBreakawayPiece(a)) - Number(isBreakawayPiece(b)) : 0;
          if (pieceOrder) return pieceOrder;
          const contactOrder = (contactKmByBreakaway.get(pursuitKey(breakawayId, a.id)) ?? ctx.segment.to_km)
            - (contactKmByBreakaway.get(pursuitKey(breakawayId, b.id)) ?? ctx.segment.to_km);
          if (contactOrder) return contactOrder;
        }
        return a.gap_seconds - b.gap_seconds || b.rider_ids.length - a.rider_ids.length || compareIds(a.id, b.id);
      })[0];
    if (!breakaway || !chase) continue;
    const chaseId = chase.id;
    const key = pursuitKey(breakawayId, chaseId);
    const newGap = chase.gap_seconds - breakaway.gap_seconds;
    const caught = ctx.sharedGroupTime ? newGap <= GROUP_CLOCK_CONTACT_EPSILON : newGap < ctx.tuning.groups.mergeThresholdSeconds;
    // #6234 (KUN orders_gc_v3): et afsat stykke af udbruddet der lukker hullet, er kommet tilbage, ikke en indhentning.
    if (caught && ordersGcV3 && isBreakawayPiece(chase)) {
      groups = rejoinBreakawayPiece(groups, chase.id, breakawayId);
      events.push({ km: round2(ctx.segment.to_km), type: "group_merged", params: { group_id: chase.id, into_group_id: breakawayId, rider_ids: [...chase.rider_ids],
        ...(contactKmByBreakaway.has(key) ? { exact_km: contactKmByBreakaway.get(key) } : {}) } });
    } else if (caught) {
      groups = groups.map(group => group.id === breakawayId ? { ...group, gap_seconds: Math.min(group.gap_seconds, chase.gap_seconds) } : group);
      events.push({
        km: round2(ctx.segment.to_km),
        type: "breakaway_caught",
        // #6050 (ADDITIV, kun fortaelling): hvem hentede udbruddet. chasing_team_ids =
        // de hold der havde ryttere i jagt-arbejde i det segment hvor hullet lukkede.
        // #6187 (KUN orders_gc_v3): planen for netop DETTE udbrud, saa et hold der
        // ikke jagede det (egen mand foran) aldrig staar som den der hentede det.
        params: { group_id: breakaway.id, rider_ids: [...breakaway.rider_ids], ...catchActorParams(chase, (ordersGcV3 ? planByBreakaway.get(key) : workByChaseGroup.get(chaseId)?.plan)?.chaserWork, ctx.entrants, front6912?.breakawayId === breakawayId && front6912.groupId === chaseId ? front6912.chasingTeamIds : []),
          ...(contactKmByBreakaway.has(key) ? { exact_km: contactKmByBreakaway.get(key) } : {}) },
      });
    } else if (isLastSegment) {
      events.push({
        km: round2(ctx.segment.to_km),
        type: "breakaway_survived",
        params: { group_id: breakaway.id, rider_ids: [...breakaway.rider_ids], gap_seconds: round2(newGap) },
      });
      // #6912 (KUN kontakten): naar feltet dem foerst i afslutningen, regnes stedet dér med den samme jagt.
      const moves = finishMoves6912.get(breakawayId);
      if (moves) state = { ...state, finish_catch_6912: { ...state.finish_catch_6912, [breakawayId]: moves } };
    }
  }

  // #5570: jagten koster. Kun naar der faktisk var et udbrud foran at jage
  // (wiring-guarden ovenfor), og kun én gang pr. segment uanset antal udbrud.
  // #5812: kun for de km der faktisk jages — i lad-gaa-fasen jager ingen.
  let updatedRiders = state.riders;
  for (const { plan, km } of workByChaseGroup.values()) {
    const share = ctx.route.distance_km > 0 ? clamp(km / ctx.route.distance_km, 0, 1) : 0;
    updatedRiders = applyChaseCost(updatedRiders, plan.chaserWork, share) ?? updatedRiders;
  }
  // #6912: holdet der holder afstanden, betaler for det som for en jagt. Kun det der mangler: det
  // rytteren allerede betalte ovenfor (alle udbrud flettet), traekkes fra, uanset udbruddenes raekkefoelge.
  for (const { groupId, byRider, km } of holdWork) {
    const booked = workByChaseGroup.get(groupId);
    const owed = new Map([...byRider].map(([id, w]) => [id, Math.max(0, w - ((booked?.plan.chaserWork.get(id) ?? 0) * (booked?.km ?? 0)) / km)]));
    updatedRiders = applyChaseCost(updatedRiders, owed, ctx.route.distance_km > 0 ? clamp(km / ctx.route.distance_km, 0, 1) : 0) ?? updatedRiders;
  }
  // #5955: bremsen er arbejde — de bremsende betaler for de bremsede lad-gaa-km,
  // aldrig for km der allerede er betalt som jagt-km i samme segment.
  for (const [chaseId, { work, km }] of brakeByChaseGroup) {
    const brakeKm = Math.min(km, Math.max(0, segmentLengthKm - (workByChaseGroup.get(chaseId)?.km ?? 0)));
    const share = ctx.route.distance_km > 0 ? clamp(brakeKm / ctx.route.distance_km, 0, 1) : 0;
    updatedRiders = applyChaseCost(updatedRiders, work, share) ?? updatedRiders;
  }
  // #6201: faa deler foeringerne i et lille udbrud, og de betaler for det.
  for (const w of smallBreakWork.values()) updatedRiders = applySmallBreakPullCost(updatedRiders, w.riderIds, w.pace, ctx.route.distance_km > 0 ? w.km / ctx.route.distance_km : 0) ?? updatedRiders;
  const riders = updatedRiders === state.riders ? null : updatedRiders;

  // #5978: bogfoer det faktiske reaktionsarbejde og kvitter tilstandsskift.
  let teamReactions: Record<string, TeamReactionState> | null = null;
  if (gcSetup) {
    const finished = finishGcReactions({ setup: gcSetup, before: state.riders, after: updatedRiders, prior: state.team_reactions, km: round2(ctx.segment.to_km), lastSegment: isLastSegment });
    events.push(...finished.events);
    teamReactions = finished.teamReactions;
  }

  // #6187: paa-hjul-linjen (efter reaktion/jagt-ordre, saa én grund pr. hold).
  for (const w of onWheel) announce(w.team_id, w.group_id, w.rider_ids, "on_wheel", w.protected_rider_id);
  events.push(...ownAheadEvents);
  const ownAheadTeams = ownAheadEvents.length > 0 ? [...announcedTeams].sort((a, b) => compareIds(a, b)) : null;

  // #6912: hvem der koerte forrest i stykket, og forspringet, som det endte.
  if (front6912 || frontOpen6912(state.breakaway_hold_6912)) {
    const at = (id: string) => groups.find((g) => g.id === id)?.gap_seconds ?? 0;
    const noted = noteFrontWork6912({
      state: state.breakaway_hold_6912 ?? { span: null, tired_team_ids: [] }, toKm: ctx.segment.to_km, teamOf: (id) => ctx.entrants[id]?.team_id ?? null,
      front: front6912 && { ...front6912, gapAfter: Math.max(0, at(front6912.groupId) - at(front6912.breakawayId)) },
    });
    if (noted.state !== state.breakaway_hold_6912) state = { ...state, breakaway_hold_6912: noted.state };
    events.push(...noted.events);
  }
  // #6912: etapen er slut, eller det sidste af dagens udbrud er hentet.
  if (rules6912 && frontOpen6912(state.breakaway_hold_6912) && (isLastSegment || !groups.some((g) => g.kind === "breakaway" && g.origin === "breakaway" && !events.some((e) => e.type === "breakaway_caught" && e.params.group_id === g.id)))) {
    const closed = closeHold6912(state.breakaway_hold_6912);
    state = { ...state, breakaway_hold_6912: closed.state };
    events.push(...closed.events);
  }
  // #6912 (ejer 30/12: "Ja, på alle etaper", ejer 31/12: "Ja, samme pris"): dagen efter betaler hjaelperne for hver kilometer, de
  // jagede, ogsaa for hold uden ordre. Paa bjerg skriver haendelserne de fleste af dem; her staar kun resten. En rytter i fri
  // rolle koerer for sig selv.
  if (late6912) {
    const maxKm = Math.max(0, ctx.segment.to_km - Math.max(ctx.segment.from_km, formationKm));
    const chasedKm = [...workByChaseGroup.values()].map(({ plan, km }) => {
      const ids = [...plan.chaserWork].filter(([, w]) => w > 0).map(([id]) => id);
      return rules6912 ? kmLeft6912({ riderIds: ids, km: Math.min(km, maxKm), before: entryState, after: state, events }) : new Map(ids.map((id) => [id, km]));
    });
    const jagKm = bookJagKm6912({ km: state.jag_front_km_6912, parts: [...(rules6912 ? [] : [kmAtFront6912]), ...chasedKm], maxKm, pays: (id) => ctx.entrants[id]?.role !== "free_role" });
    if (jagKm !== state.jag_front_km_6912) state = { ...state, jag_front_km_6912: jagKm };
  }

  if (!changed && !riders && !teamReactions && !ownAheadTeams) return { state, events };
  const frontGap = Math.min(...groups.map((group) => group.gap_seconds));
  const rebasedGroups = !ctx.sharedGroupTime && frontGap < 0 ? groups.map((group) => ({ ...group, gap_seconds: group.gap_seconds - frontGap })) : groups;
  return {
    state: {
      ...state, groups: rebasedGroups, ...(riders ? { riders } : {}), ...(teamReactions ? { team_reactions: teamReactions } : {}),
      ...(ownAheadTeams ? { own_rider_ahead_teams: ownAheadTeams } : {}),
    },
    events,
  };
}

/**
 * M5-hook: udbrud v2 (jagt-interesse + T3-ordrer). Kaldes paa HVERT segment
 * (se filens toppe-kommentar punkt 2 for wiring-behov) — formation forsoeges
 * kun paa FORMATION_SEGMENT_INDEX, jagt-fremdrift evalueres paa alle
 * efterfoelgende segmenter mens en udbruds-gruppe eksisterer. REN: intet input
 * muteres, samme (state, ctx) -> samme output.
 */
export const breakawayHook: BreakawayHook = (state: EngineState, ctx: BreakawayHookContext): SegmentHookResult => {
  const result = breakawayHookCore(state, ctx);
  // #6185 del 2 (KUN orders_gc_v3): motoren melder selv "sat af fra udbruddet" (chaseGroup.ts).
  const reported = ctx.ordersGcV3 === true ? withBreakawayDrops(result, round2(ctx.segment.to_km)) : result;
  // #6368 (KUN s5_profiles_v1): det sene soloangreb som motoradfaerd (mechanics/lateAttack.ts).
  if (ctx.s5ProfilesV1 !== true || ctx.intermediateDescent8828) return reported;
  const attack = lateAttack(reported.state, ctx);
  return attack.events.length === 0 ? reported : { state: attack.state, events: [...reported.events, ...attack.events] };
};

/**
 * #6912 + #7884 (KUN kontakterne, ejer 28/12): hold paa managerens Jag og hold med en grund jager den, der angriber fra
 * et valgt sted. Grunden er en rytter, der kan vinde paa dagens afslutning, eller en truet samlet placering. Aldrig et
 * hold med en egen rytter foran, medmindre han er sat af og naesten hentet, og manageren har valgt Jag. Kraft mod kraft som i jagten paa udbruddet, og det koster hjaelperne.
 */
function chaseLongAttack7884(entry: EngineState, result: SegmentHookResult, ctx: BreakawayHookContext): SegmentHookResult {
  const t = ctx.lateCatch6912;
  if (!t) return result;
  const { state } = result, { attackChase: chase } = t, km = Math.max(0, ctx.segment.to_km - ctx.segment.from_km);
  const gc = ctx.s5ProfilesV2 === true ? normalizeGcContext(ctx.gcContext) : null, abilityOf = gc ? raceGcAbilityModel(gc) : null;
  const field = favouriteGroup6912(state.groups, favourites6912({ gc, entrants: ctx.entrants, abilityOf: abilityOf ?? ((e) => e.abilities.climbing ?? 0) }));
  if (!field || !(km > 0) || ctx.segment.kind === "descent") return result;
  const ahead = state.groups.filter((g) => g.id !== field.id && g.gap_seconds < field.gap_seconds), attackers = ahead.filter((g) => attackGroup6912(g, state));
  if (attackers.length === 0) return result;

  const nearest = Math.min(...attackers.map((g) => g.gap_seconds)), entryField = groupOf(entry.groups, field.rider_ids)?.gap_seconds ?? field.gap_seconds;
  const own = teamsWithRiderAhead6912({ moments: [{ groups: entry.groups, frontGap: nearest, fieldGap: entryField }, { groups: state.groups, frontGap: nearest, fieldGap: field.gap_seconds }], state, ctx, seconds: t.nearlyCaughtSeconds });
  const orders = parseBreakawayOrders(ctx.orders), letGo = letGoOrderTeamIds(orders);
  const jag = orders.filter((o) => o.breakaway_stance === "chase" && o.own_stance_6912 === true && !own.far.has(o.team_id)).map((o) => o.team_id);
  const finals = projectedFinalGaps({ gc, entrants: ctx.entrants, racingRiderIds: new Set(Object.keys(state.riders).filter((id) => state.riders[id].status === "racing")), abilityOf: (e) => (e ? abilityOf?.(e) ?? 0 : 0) });
  const room = breakRoomSeconds(finals, attackers.flatMap((g) => g.rider_ids));
  const winners = stageWinChaseForceV3({ chaseGroupRiderIds: field.rider_ids, entrants: ctx.entrants, finaleType: ctx.route.finale_type, abilityScale: 1, profileType: ctx.route.profile_type, teamSignals: new Map() }).interestByTeam;
  const withReason = [...winners.keys(), ...(room !== null && room < t.capSeconds ? leadingTeams6912(finals, field, ctx.entrants) : [])].filter((x) => x !== "" && !own.any.has(x) && !letGo.has(x));
  const teamIds = [...new Set([...jag, ...withReason])];
  const able = field.rider_ids.filter((id) => state.riders[id]?.status === "racing" && !savesHimself6912(ctx.entrants[id]) && ctx.entrants[id]?.role !== "free_role");
  const crews = climbChaseClimbers({ teamIds, chaseGroupRiderIds: able, entrants: ctx.entrants, riders: state.riders, ...(ctx.segment.kind === "climb" ? {} : { demandKeys: CHASE_ENGINE_KEYS }) });

  const power = chasePower6912(state, ctx, field.rider_ids, null, t), workOf = (id: string) => helperCostMultiplier(ctx.entrants[id].effort);
  const force = crewForce6912({ crews, workOf, riders: state.riders, power, tuning: t }) / breakForce(attackers.flatMap((g) => g.rider_ids).map(power.engineOf), power.fieldEngine, t), effort = Math.min(1, force / chase.fullForce);
  const most = chase.secondsPerKm * (ctx.segment.kind === "climb" ? chase.climbShare : 1) * effort * km; // paa en stigning er der faa hjaelpere tilbage og ingen lae
  const floor = Math.max(nearest, ...ahead.filter((g) => !attackers.includes(g)).map((g) => g.gap_seconds));
  const closed = field.gap_seconds - Math.max(field.gap_seconds - most, floor);
  if (!(closed > 0) || !(most > 0)) return result;
  const work = new Map([...crews.values()].flat().map((id) => [id, workOf(id) * (closed / most) * effort]));
  const riders = applyChaseCost(state.riders, work, ctx.route.distance_km > 0 ? clamp(km / ctx.route.distance_km, 0, 1) : 0) ?? state.riders;
  // Dagen efter: hjaelperne betaler ogsaa for de km, med og uden ordre, men kun for dem, de ikke allerede koerte forrest i stykket.
  const left = kmLeft6912({ riderIds: [...crews.values()].flat(), km, before: entry, after: state, events: result.events });
  const jagKm = bookJagKm6912({ km: state.jag_front_km_6912, parts: [left], maxKm: km, pays: () => true });
  return { ...result, state: { ...state, ...(jagKm ? { jag_front_km_6912: jagKm } : {}), riders, groups: state.groups.map((g) => (g.gap_seconds >= field.gap_seconds ? { ...g, gap_seconds: g.gap_seconds - closed } : g)) } };
}

/** Hvem har et angreb fra et valgt sted i gang (KUN kontakterne)? Regnes, foer jagten koerer. */
function withAttacks6912(state: EngineState, ctx: BreakawayHookContext): EngineState {
  if (!ctx.lateCatch6912) return state;
  const known = state.long_attacks_6912, attacks = trackAttacks6912(known, state.groups, ctx.sharedGroupTime?.entryGroups, () => {
    const gc = ctx.s5ProfilesV2 === true ? normalizeGcContext(ctx.gcContext) : null;
    return favouriteGroup6912(state.groups, favourites6912({ gc, entrants: ctx.entrants, abilityOf: (gc ? raceGcAbilityModel(gc) : null) ?? ((e) => e.abilities.climbing ?? 0) }));
  }, new Set(state.s5_last_break_rider_ids ?? []));
  return attacks === known ? state : { ...state, long_attacks_6912: attacks };
}

const breakawayHookCore: BreakawayHook = (state: EngineState, ctx: BreakawayHookContext): SegmentHookResult => {
  if (ctx.segmentIndex === FORMATION_SEGMENT_INDEX && findBreakawayGroups(state.groups).length === 0) {
    // #5955: regel-revisionen vaelger dannelses-politikken. Legacy (default,
    // fixtures og alle loeb bundet foer orders_gc_v1) er uaendret.
    const formationResult = ctx.rulesRevision === "orders_gc_v1"
      ? attemptOrderedFormation(state, ctx)
      : attemptFormation(state, ctx, flattenTryBreakRiderIds(parseBreakawayOrders(ctx.orders)));
    // #5812: dannede vi et udbrud i DETTE segment, koerer resten af segmentet
    // (fra dannelses-km) gennem samme lad-gaa/jagt-opdeling som alle andre
    // segmenter. Paa et kort foerste segment er det ren lad-gaa-fase; paa et
    // langt (legacy-rute) naar jagten ogsaa at begynde. Foer (#4615) fik
    // formations-segmentet ingen fremdrift, fordi en fuld segment-laengdes
    // jagt ellers udslettede hovedstarten.
    const progressed = progressChase(formationResult.state, ctx);
    const formed = { state: progressed.state, events: [...gcContextEvents(ctx), ...formationResult.events, ...progressed.events] };
    if (ctx.s5ProfilesV1 !== true) return formed;
    // #6369: husk udbruddet allerede her; det kan hentes i samme (lange) segment.
    const formedIds = findBreakawayGroups(formationResult.state.groups).filter((g) => g.origin === "breakaway").flatMap((g) => g.rider_ids).sort();
    return withS5Reformation(formedIds.length ? { ...formed, state: { ...formed.state, s5_last_break_rider_ids: formedIds } } : formed, ctx);
  }
  const entry = withAttacks6912(state, ctx), progressed = chaseLongAttack7884(entry, progressChase(entry, ctx), ctx);
  // #6369 (KUN s5_profiles_v1): nyt udbrud efter en tidlig indhentning.
  return ctx.s5ProfilesV1 === true ? withS5Reformation(progressed, ctx) : progressed;
};
