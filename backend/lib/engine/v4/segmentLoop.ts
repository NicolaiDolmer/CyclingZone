// backend/lib/engine/v4/segmentLoop.ts
// Race Engine v4 F2 (#4030): event-drevet segment-loop (designdoc §3 modul-
// layout, §4 segment-loop-beskrivelsen). Fase A leverer et FLAT-ONLY-verificeret
// skelet: loopet er GENERISK for alle segment-kinds (kalder climb/descent/finale-
// hooks paa de rigtige segmenter), men M2/M3/M4's REELLE mekanik-logik er Fase
// B-scope — her er hooks tomme default-implementeringer (DEFAULT_MECHANIC_HOOKS)
// der ingenting goer.
//
// REN — ingen import fra oevrigt backend. Alt tilstand er immutable (nyt
// objekt/array pr. skridt) saa determinisme-tests kan sammenligne deep-equal.
//
// Krav-tempo/hastigheds-model (segmentLoop-specifik implementeringsdetalje,
// IKKE en del af SS2's frosne kerne-kontrakt): pr. gruppe pr. segment beregnes
// en "kollektiv CP" fra de staerkeste (tuning.work.frontFraction) ryttere i
// gruppen (§4 punkt 1: "front-tempo afledes af ... stærkeste motorer i
// gruppen"). Kollektiv-CP'en styrer segmentets krydsningstid (tuning.terrain)
// og dermed hvor meget grupper trækker fra hinanden. De samme "front"-ryttere
// betaler tuning.work.frontWorkFactor i fysiologi-tick'et, resten betaler
// tuning.work.draftFactor (§4 punkt 1).
//
// #4030 (natboelge 21/8, fixture-fund): fysiologi-tick'et er SUB-DELT
// (physiology.tickPhysiologyOverSegment) i stedet for ét Euler-skridt over
// hele segmentets dtSeconds — se tuning.ts's PHYSIOLOGY_SUBTICK_TUNING-
// kommentar og physiology.ts's tickPhysiologyOverSegment-docblock for
// begrundelsen (eksponentiel genopladnings-ODE var naer-binaer ved ét stort
// skridt). cp/demand/rechargeRate forbliver konstante for hele segmentet
// (kun sub-tick-skridtstoerrelsen aendres) — segmentets krav-tempo/hastighed
// genberegnes fortsat kun pr. segment, ikke pr. sub-tick.

import type {
  ChaseEvidence8824,
  Entrant,
  EngineState,
  EngineTuning,
  MechanicHooks,
  RaceGroup,
  RiderState,
  Segment,
  SegmentHookContext,
  SegmentHookResult,
  SegmentGroupSnapshot,
  SegmentKind,
  StageInput,
  TeamOrder,
  RulesRevision,
  TimelineEvent,
  Weather,
} from "./types.ts";
import { boundRngFor, segmentRngFor } from "./rng.ts";
import { chaseEvidence8824 } from "./mechanics/chaseEvidence8824.ts";
import type { ValleyChase7645 } from "./mechanics/timeModel.ts";
import { reconcileDescentCrossings } from "./mechanics/descentCrossing.ts";
import { beginGroupClock, replaceTraversal, projectGroupClock, projectRelativeArrivals, pointDelaysSince, GROUP_CLOCK_CONTACT_EPSILON } from "./groupClock.ts";
import { planSharedDescentTravel, regroupSharedStart8828 } from "./mechanics/sharedGroupTime.ts";
import {
  deriveCp,
  deriveRechargeRate,
  tickPhysiologyOverSegment,
  wprimeDepletionCpMultiplier,
} from "./physiology.ts";
import {
  applyGroupTimes,
  buildGroupSnapshot,
  initGroups,
  initRiderStates,
  mergeGroupsDetailed,
  mergeTailGroupsDetailed,
  mergedSharedCohorts,
} from "./groups.ts";
import type { FinaleGroupTrace, GroupMerge } from "./groups.ts";
import { carrySplitsWithSourceAdvance, isRetiredGroup, segmentSplitsFromEvents } from "./groups.ts"; // #6440, #7639
import {
  GROUP_DRAFT_EXTRA_TUNING,
  GROUP_TEMPO_EFFORT_EXTRA_TUNING,
  STRENGTH_SPEED_EXTRA_TUNING,
  TAIL_GRUPETTO_EXTRA_TUNING,
  WEATHER_EXTRA_TUNING,
} from "./tuning.ts";
import type { GroupTempoModel } from "./tuning.ts";
import { applyDistanceFatigueToCp } from "./mechanics/distanceFatigue.ts";
import { applyEffortToDemand, effortCostTuningFor, type EffortCostTuning } from "./mechanics/effortCost.ts";
import { grupettoAllowedDtSeconds, grupettoPaceFloorFactor } from "./mechanics/grupettoPace.ts";
import { timeLimitFactorFor, timeLimitTuningFor } from "./mechanics/timeLimit.ts";
import {
  addIncidentChaseLoss,
  incidentChaseDtSeconds,
  incidentChaseHoldsPace,
  incidentChaseTargetGroup,
  isIncidentChasePacedSegment,
  resolveIncidentChasers,
} from "./mechanics/incidents.ts";
import { weatherCpMultiplier, weatherCpPenalty, weatherTechniqueProxy } from "./mechanics/weather.ts";
import { isLetGoChaseGroup, ownRidersOnWheelRaw } from "./mechanics/breakaway.ts";
import { isOfficialTimesV4OrLater, isOrdersGcRulesRevision, isOrdersGcV2OrLater, isOrdersGcV3OrLater, isS5ProfilesV1OrLater, isS5ProfilesV2OrLater, isS5ProfilesV3OrLater, sharedTimeModelGeneration, usesSharedGroupTime } from "../../raceEngineRulesRevision.ts";
import { findChaseGroup, isMorningRegroupCatch, noteFormationRiders, teamChase7730On } from "./mechanics/chaseGroup.ts";
import { annotateExactPlaces } from "./exactPlace.ts";
import { finalClimbStartIndex, mountainSelectionKnobsFor, mountainSelectionPhaseFor, phaseClimbNeutralShare } from "./mechanics/mountainSelection.ts";
import { finishDescentIndexFor, runInOpenOnlyTempo, timeModelTuningFor, valleyRegroupTempoV3, valleySelection7645For, valleySelectionTempo7645 } from "./mechanics/timeModel.ts";
import { rollingBreakawayV2For } from "./mechanics/rollingBreakaway.ts";
import { compareIds } from "../../compareIds.ts";
import { queenStageGap7236On } from "./mechanics/queenStageGap7236.ts"; // #7236
import { descentRegroupCap7644On, descentRegroupTempo6486, descentRegroupTuning7236 } from "./mechanics/descentRegroup6486.ts"; // #6486, #7236, #7644
import { advanceStagePlan, advanceStagePlanAtFinish, createStagePlanRuntime, descentFinale8828, stagePlanCurrentTasks, stagePlanEntrants, stagePlanFinalEfforts, stagePlanHuntTasks7855, stagePlanHuntWindows7855, stagePlanLoadEfforts, stagePlanLaunch8828, stagePlanLongAttackStart7884, stagePlanLongAttackers7884 } from "../../stagePlanEngine.ts"; // #7003, #7380, #7855, #8828
import { carryDescentBook8828, limitDescentClosure8828, launchPlan8828 } from "./mechanics/attackLaunch8828.ts";
import { chaseWithFollower8828 } from "./mechanics/followWheel8828.ts";
import { applyHits8828, finishDescent8828, transferTeamWork8828, type DescentPlan8828 } from "./mechanics/descentFinale8828.ts";
import { STAGE_PLAN_FINAL_KM, TASK_EFFORT } from "../../stagePlan.ts";
import { inRacePassageWaypoints } from "./mechanics/bonusSeconds.ts";
import { attackEffort7884, attackField7884, attackEnergyOf, longAttackStep7884 } from "./mechanics/longAttack7884.ts"; // #8828 (slukket)
import { applyDayForm6649, dayForm6649Events, dayForm6649On } from "./mechanics/dayForm6649.ts"; // #6649
import { breakawayCurve6912On } from "./mechanics/breakawayCurve6912.ts"; // #6912
import { lateCatchOf, oneDayLeash6912For } from "./mechanics/lateCatch6912.ts"; // #6912
import { breakawayHold6912For } from "./mechanics/breakawayHold6912.ts"; // #6912
import { captainBunchSprint9895On } from "./mechanics/captainSprint9895.ts"; // #9895
import { advanceOwnRace5574, createOwnRace5574, finishOwnRace5574, noteBeforeIncidents5574, ownRaceEfforts5574, ownRaceEntrants5574, ownRaceOrders5574, ownRacePaused5574, ownRaceTasks5574 } from "./mechanics/helperOwnRace5574.ts"; // #5574
import { hillyFinish8189On } from "./mechanics/hillyFinish8189.ts"; // #8189
import { finalKmTerrainPiece7383, isFinalKmBoundary7383, routeWithFinalKmBoundary7383 } from "./adapters/finalKmBoundary7383.ts"; // #7383

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pushEvent(list: TimelineEvent[], km: number, type: TimelineEvent["type"], params: Record<string, unknown>): void {
  list.push({ km: round2(km), type, params });
}

// ── Default mekanik-hooks (Fase A no-op) ──────────────────────────────────────
// Identitets-funktion: samme state tilbage, ingen events. Fase B (climbSelection.ts/
// descent.ts/finale.ts) erstatter disse med de rigtige M2/M3/M4-implementeringer,
// bag SAMME (state, ctx) -> { state, events }-kontrakt.
function noopHook(state: EngineState, _ctx: SegmentHookContext): SegmentHookResult {
  return { state, events: [] };
}

// Samme kontaktregel ved uheld, indlagt spurt og afsæt. Kaldet skriver intet til løbsloggen.
function groupsAtDescentPoint8828(state: EngineState, seconds: number, km: number) {
  const projection = projectRelativeArrivals(state.groups, seconds);
  const merged = mergeGroupsDetailed(projection.groups, GROUP_CLOCK_CONTACT_EPSILON);
  const atPassage: EngineState = {
    ...state, km, groups: merged.groups,
    riders: applyGroupTimes(merged.groups, state.riders, projection.frontTimeSeconds),
    shared_grupetto_groups: mergedSharedCohorts(state.shared_grupetto_groups, projection.groups, merged.merges),
  };
  // En rytter, der er kommet tilbage, må ikke tage bilernes læ med i et nyt angreb.
  if (atPassage.incident_chasers) {
    atPassage.incident_chasers = resolveIncidentChasers(merged.groups, atPassage.riders, atPassage.incident_chasers).chasers;
  }
  return { projection, merged, atPassage };
}

export const DEFAULT_MECHANIC_HOOKS: MechanicHooks = {
  climbSelection: noopHook,
  descent: noopHook,
  finale: noopHook,
  breakaway: noopHook,
  incidents: noopHook,
  cobbles: noopHook,
  teamPlay: noopHook,
  passages: noopHook,
};

// ── Kollektiv-CP + hastighed ───────────────────────────────────────────────────

export type GroupTempo = {
  collectiveCp: number;
  frontRiderIds: Set<string>;
  cpByRider: Map<string, number>;
  dtSeconds: number;
  // #4914: gruppens indsats-led (1 i default-modellen). Ganges paa baade
  // farten (groupStrengthSpeedFactor) og gruppens krav (tickGroupRiders): en
  // gruppe der koerer langsommere, kraever ogsaa mindre af rytterne.
  effortTempoFactor: number;
};

// M7-wiring (#4885, 6/9): distance-slid + dag-til-dag-slid ganges paa base-CP'en
// EFTER deriveCp og FOER dayform laegges til — praecis det punkt
// mechanics/distanceFatigue.ts's egen wiring-note udpeger. `segment.from_km` er
// km tilbagelagt ved segmentets INDGANG og er identisk med loopets `state.km`
// paa dette tidspunkt (cursoren saettes til forrige segments `to_km` naar
// segmentet lukkes), men laeses lokalt fra segmentet saa funktionen forbliver
// ren og state-fri.
//
// Multiplikatoren er svagt STIGENDE i endurance og i condition (se
// distanceFatigue.ts), saa den kan aldrig vende to rytteres indbyrdes CP-orden:
// invariant 3 (styrke straffes aldrig) holder per konstruktion, ikke per
// kalibrering. Ingen rng — sliddet er en deterministisk funktion af
// km/evne/condition.
//
// Eksporteret for testbarhed af netop KOBLINGEN — samme praecedens som
// `groupDraftSpeedGain` nedenfor. En ende-til-ende-test kan ikke skelne "M7 er
// koblet fra" fra "M7 er koblet til og flyttede ingenting"; en direkte test paa
// denne funktion kan (segmentLoop.distanceFatigue.test.ts).
export function riderCpForSegment(
  entrant: Entrant,
  riderState: RiderState,
  segment: Segment,
  tuning: EngineTuning,
  weather: Weather,
): number {
  const baseCp = deriveCp(entrant.abilities, segment.kind, tuning.physiology.cpWeights);
  const worn = applyDistanceFatigueToCp(baseCp, {
    kmSoFar: segment.from_km,
    enduranceAbility: entrant.abilities.endurance,
    condition: entrant.condition,
  });
  // To proportionale CP-faktorer ganges paa den slidte CP FOER dayform laegges
  // til. Begge sidder samme sted som M7's slid, og af samme grund: dayform er
  // et absolut dagsudsving oven paa dagens faktiske troeskel, ikke noget de
  // skal skalere. Begge er PR. RYTTER PROPORTIONALE (aldrig absolutte
  // fradrag), saa invariant 3 holder per konstruktion — hverken holdrollen
  // eller vejret kan vende to rytteres indbyrdes CP-orden.
  //
  // M16-wiring (#4246): holdarbejdets pris/kaptajnens lae. Faktoren er
  // akkumuleret af mechanics/teamPlay.ts i det FORRIGE segment: prisen betales
  // FREMAD, praecis som i virkeligheden, hvor en tur i vinden koster resten af
  // dagen og ikke det stykke man allerede har koert. To ryttere med samme
  // holdrolle beholder deres indbyrdes CP-orden, praecis som i v3, hvor
  // work_cost er den samme score-delta for alle hjaelpere paa profilen.
  //
  // M11-wiring (#3855): vejrets pris. Multiplikatoren er <= 1 og IKKE-FALDENDE
  // i evne, saa vejret hverken kan haeve en CP eller straffe den staerkeste
  // haardest.
  //
  // #4885-wiring (7/9): UDMATTELSEN. Samme plads og samme form som de tre
  // andre — en proportional faktor paa dagens troeskel FOER dagsformen. Den
  // laeser rytterens EGEN reserve-andel (`wprime/wprimeMax`) og har ingen
  // evne-akse, saa to ryttere med samme udtoemning rammes identisk og
  // invariant 3 holder per konstruktion. Se physiology.ts's
  // wprimeDepletionCpMultiplier for hvorfor en toemt reserve SKAL koste
  // troeskel: uden dette led gjorde W' ingen rytter langsommere, kun mindre,
  // og feltet havde derfor ingen hale.
  const teamFactor = Number.isFinite(riderState.team_cp_factor) ? (riderState.team_cp_factor as number) : 1;
  const weatherFactor = riderWeatherCpMultiplier(entrant, segment, weather);
  const fatigueFactor = wprimeDepletionCpMultiplier(riderState.wprime, riderState.wprimeMax);
  return Math.max(0, worn * teamFactor * weatherFactor * fatigueFactor + riderState.dayform);
}

/**
 * Feltets REFERENCE-CP pr. terraen-type: den kollektive CP en gruppe bestaaende
 * af HELE startlisten ville have (samme top-`work.frontFraction`-regel som
 * `computeGroupTempo`), regnet paa den friske `deriveCp` uden slid, vejr eller
 * dagsform.
 *
 * #4885: dette er nulpunktet fart-modellen manglede. `computeSegmentSpeedKmh`
 * maalte foer gruppens CP mod `terrain.baseDemand[kind]` — en ABSOLUT konstant
 * kalibreret for et midt-skala felt — hvilket gjorde hele fart-spaendet til
 * `strengthSpeedGain x (feltets CP-spaend)`, altsaa ~4 % mod den aegte
 * population. Med feltets egen reference er en gruppe der matcher fronten per
 * definition paa basishastigheden, uanset aargangens niveau.
 *
 * Bevidst STAGE-KONSTANT (regnet én gang, paa den friske CP): var referencen
 * regnet paa dagens slidte CP, ville hele feltets slid forsvinde ud af
 * fart-modellen — alle blev lige meget slidte, altsaa lige hurtige — og M7's
 * distance-slid ville ikke laengere kunne saenke etapens tempo.
 *
 * Eksporteret for testbarhed af netop denne definition, samme praecedens som
 * `groupDraftSpeedGain`.
 */
export function referenceCpByKind(
  startlist: readonly Entrant[],
  tuning: EngineTuning,
): Record<SegmentKind, number> {
  const kinds: SegmentKind[] = ["flat", "rolling", "climb", "descent", "cobbles"];
  const out = {} as Record<SegmentKind, number>;
  for (const kind of kinds) {
    const cps = startlist
      .map((e) => deriveCp(e.abilities, kind, tuning.physiology.cpWeights))
      .sort((a, b) => b - a);
    const frontCount = Math.max(1, Math.ceil(cps.length * tuning.work.frontFraction));
    const slice = cps.slice(0, frontCount);
    out[kind] = slice.length > 0 ? slice.reduce((s, v) => s + v, 0) / slice.length : 0;
  }
  return out;
}

/**
 * Styrke-leddet i fart-multiplikatoren (#4885): gruppens kollektive CP maalt
 * RELATIVT til feltets reference-CP paa terraenet, terraen-vaegtet, med en
 * eksponent > 1 paa underskuds-grenen.
 *
 * Eksporteret for property-testbarhed. Tre egenskaber testene laaser:
 *   1. `collectiveCp === referenceCp` giver praecis 0 (basishastighed).
 *   2. Monotont IKKE-FALDENDE i `collectiveCp` — en staerkere gruppe kan aldrig
 *      koere langsommere (§3 invariant 3, "styrke straffes aldrig").
 *   3. Terraen-rangordenen climb > cobbles > rolling > flat > descent, samme
 *      fysiske grund som work.draftFactor's egen ordning.
 *
 * Ren aritmetik: ingen RNG, ingen state.
 */
export function groupStrengthSpeedFactor(
  collectiveCp: number,
  referenceCp: number,
  kind: SegmentKind,
  tuning: EngineTuning,
  // #4914 (grupetto-tempo, EJER-VALG): gruppens indsats-led, 0 < faktor <= 1.
  // Default 1 = ingen indsats-term (model "cp_only", uaendret adfaerd). Kun
  // `groupEffortTempo` nedenfor saetter den under 1, og kun naar kontakten i
  // GROUP_TEMPO_EFFORT_EXTRA_TUNING staar paa "effort_weighted". Faktoren
  // ganges paa CP'en FOER sammenligningen med referencen, saa begge grene
  // fortsat er stigende i collectiveCp (egenskab 2 ovenfor holder).
  effortTempoFactor = 1,
): number {
  if (!(referenceCp > 0)) return 0;
  const effort = Number.isFinite(effortTempoFactor) && effortTempoFactor > 0 ? Math.min(1, effortTempoFactor) : 1;
  const relative = (collectiveCp * effort) / referenceCp - 1;
  const exponent = STRENGTH_SPEED_EXTRA_TUNING.deficitExponent;
  // Overskud er lineaert og daempet (`surplusWeight`), saa fronten beholder
  // #4604's kalibrering af bjerg-top-10-spredningen; underskud er konvekst, saa
  // de sidste procent under referencen koster mest. Begge grene er stigende i
  // collectiveCp, saa styrke aldrig straffes (§3 invariant 3).
  const shaped =
    relative >= 0
      ? STRENGTH_SPEED_EXTRA_TUNING.surplusWeight * relative
      : -STRENGTH_SPEED_EXTRA_TUNING.deficitWeight * Math.pow(-relative, exponent);
  return tuning.terrain.strengthSpeedGain * STRENGTH_SPEED_EXTRA_TUNING.terrainWeight[kind] * shaped;
}

// M11-wiring (#3855, 6/9): vejrets CP-multiplikator for ÉN rytter paa ÉT
// segment. Ganges paa den slidte CP i `riderCpForSegment` ovenfor — samme
// sted og samme form som M7's distance-slid, jf. weather.ts's belastnings-blok
// (hvorfor CP og ikke kraftkravet er en MAALT konklusion, se dér).
//
// Vejr-teknikken er en PROXY (vaegtet descending+durability) indtil den rigtige
// evne fødes; se weather.ts's weatherTechniqueProxy-docblock. Ingen rng: vejrets
// pris er en deterministisk funktion af (vejr, terraen, evne), saa determinisme-
// invarianten er uberoert og der er intet segment-index-hash-spoergsmaal (#4886).
//
// Eksporteret af samme grund som `riderCpForSegment` og `groupDraftSpeedGain`:
// en ende-til-ende-test kan se AT en regnetape er anderledes, men ikke at netop
// denne kobling er den der goer det.
export function riderWeatherCpMultiplier(entrant: Entrant, segment: Segment, weather: Weather): number {
  const technique = weatherTechniqueProxy(entrant.abilities, WEATHER_EXTRA_TUNING.weatherTechniqueProxyWeights);
  return weatherCpMultiplier(weather, segment.kind, technique, WEATHER_EXTRA_TUNING);
}

/**
 * Gruppe-lae-fart-gevinst (M1, #4604): den relative fart en gruppe paa
 * `riderCount` holder UD OVER en solo-rytter med samme kollektive CP.
 *
 * Eksporteret for property-testbarhed. Tre egenskaber testene laaser:
 *   1. `riderCount <= 1` giver praecis 0 — en solo-rytter faar aldrig laegevinst.
 *   2. Monotont ikke-faldende i `riderCount` (log-kurve, clampet til [0, 1]).
 *   3. Terraen-vaegten er `1 - draftFactor[kind]`, saa gevinsten er stoerst paa
 *      flad vej og mindst op ad bakke — samme rangorden som hjul-rabatten selv.
 *
 * Ren aritmetik: ingen RNG, ingen state. Paavirker KUN gruppe-tider (mellem
 * grupper), aldrig raekkefolgen inden for en gruppe — monotoni-invarianten
 * (SS2 §2 invariant 3) er derfor uberoert per konstruktion.
 */
export function groupDraftSpeedGain(riderCount: number, kind: SegmentKind, tuning: EngineTuning): number {
  if (!Number.isFinite(riderCount) || riderCount <= 1) return 0;
  const { maxSpeedGain, referenceSize } = GROUP_DRAFT_EXTRA_TUNING;
  const sizeFactor = clamp(Math.log(riderCount) / Math.log(referenceSize), 0, 1);
  const terrainShare = clamp(1 - tuning.work.draftFactor[kind], 0, 1);
  return maxSpeedGain * terrainShare * sizeFactor;
}

function computeSegmentSpeedKmh(
  collectiveCp: number,
  kind: SegmentKind,
  tuning: EngineTuning,
  riderCount: number,
  referenceCp: number,
  effortTempoFactor = 1,
): number {
  const baseSpeed = tuning.terrain.baseSpeedKmh[kind];
  const [lo, hi] = tuning.terrain.speedMultiplierBounds;
  // #4885: styrke-leddet er RELATIVT til feltets reference-CP, ikke en absolut
  // difference mod `terrain.baseDemand[kind]`. `baseDemand` beholder sin rolle
  // paa KRAV-siden (tickGroupRiders), hvor #4604 gjorde den relativ — den var
  // aldrig et fart-nulpunkt, den blev brugt som ét.
  const multiplier = clamp(
    1 + groupStrengthSpeedFactor(collectiveCp, referenceCp, kind, tuning, effortTempoFactor),
    lo,
    hi,
  );
  return baseSpeed * multiplier * (1 + groupDraftSpeedGain(riderCount, kind, tuning));
}

/**
 * #4914 (grupetto-tempo, EJER-VALG bag GROUP_TEMPO_EFFORT_EXTRA_TUNING.model):
 * rytterens bidrag til gruppens tempo som andel af hans CP. 1 for alle trin
 * undtagen grupetto, og ALTID 1 i default-modellen "cp_only" — saa
 * default-motoren er bit-identisk med main foer kontakten.
 *
 * Eksporteret for testbarhed af kontakten, samme praecedens som
 * `groupDraftSpeedGain`.
 */
export function riderTempoEffortFactor(
  effort: Entrant["effort"] | undefined,
  tempoTuning: { model: GroupTempoModel; grupettoTempoFactor: number } = GROUP_TEMPO_EFFORT_EXTRA_TUNING,
): number {
  if (tempoTuning.model !== "effort_weighted") return 1;
  if (effort !== "grupetto") return 1;
  const factor = tempoTuning.grupettoTempoFactor;
  // Forsvarsmaessigt: en faktor over 1 ville vaere en bonus over egen evne, en
  // faktor <= 0 ville stoppe gruppen. Begge falder tilbage paa "ingen term".
  return Number.isFinite(factor) && factor > 0 && factor <= 1 ? factor : 1;
}

/**
 * Hvem saetter gruppens tempo, og med hvor stor en del af deres CP (#4914).
 *
 * "cp_only" (default): de `frontFraction` staerkeste efter CP, indsats-led 1 —
 * praecis den regel computeGroupTempo altid har brugt.
 *
 * "effort_weighted": i en blandet gruppe er fronten de `frontFraction`
 * staerkeste af dem der KOERER — en grupetto-rytter er aldrig med (han sidder
 * paa hjul, de andre koerer), uanset hvor staerk han er. En gruppe der KUN er
 * grupetto-ryttere rangeres paa tempo-bidrag (CP x indsats-faktor), faar et
 * indsats-led under 1 og koerer grupetto-tempo.
 * `collectiveCp` er fortsat front-rytternes FYSISKE CP; indsats-leddet er
 * forholdet mellem deres tempo-bidrag og den CP.
 *
 * Eksporteret for testbarhed af kontakten (segmentLoop.groupTempo.test.ts).
 */
export function groupEffortTempo(
  cpByRider: ReadonlyMap<string, number>,
  effortByRider: (riderId: string) => Entrant["effort"] | undefined,
  frontFraction: number,
  tempoTuning: { model: GroupTempoModel; grupettoTempoFactor: number } = GROUP_TEMPO_EFFORT_EXTRA_TUNING,
  // #6187 (KUN orders_gc_v3): ryttere paa hjul er aldrig i fronten (som grupetto). Udeladt = uaendret.
  wheelSitterIds?: ReadonlySet<string>,
): { collectiveCp: number; frontRiderIds: Set<string>; effortTempoFactor: number } {
  const weighted = [...cpByRider.entries()].map(([id, cp]) => {
    const factor = riderTempoEffortFactor(effortByRider(id), tempoTuning);
    return { id, cp, tempoCp: cp * factor, slowed: factor < 1 };
  });
  // Sorteringen er identisk med den gamle (CP faldende, rider_id som
  // tie-break) naar alle faktorer er 1 — det er bit-identitets-garantien.
  weighted.sort((a, b) => b.tempoCp - a.tempoCp || compareIds(a.id, b.id));
  const frontCount = Math.max(1, Math.ceil(weighted.length * frontFraction));
  // En grupetto-rytter saetter ALDRIG tempoet i en gruppe hvor andre koerer
  // (CodeRabbit-fund: en faktor alene garanterer det ikke — en staerk
  // grupetto-rytter kan stadig have et hoejere tempo-bidrag end en svag
  // rytter der koerer). Kun en gruppe af udelukkende grupetto-ryttere bruger
  // den vaegtede raekkefoelge. I "cp_only" er ingen ryttere `slowed`, saa
  // kandidaterne er hele gruppen, praecis som foer.
  const racers = weighted.filter((r) => !r.slowed && !wheelSitterIds?.has(r.id));
  const frontCandidates = racers.length > 0 ? racers : weighted;
  const frontSlice = frontCandidates.slice(0, frontCount);
  const frontRiderIds = new Set(frontSlice.map((r) => r.id));
  if (frontSlice.length === 0) return { collectiveCp: 0, frontRiderIds, effortTempoFactor: 1 };
  const collectiveCp = frontSlice.reduce((s, r) => s + r.cp, 0) / frontSlice.length;
  const tempoCp = frontSlice.reduce((s, r) => s + r.tempoCp, 0) / frontSlice.length;
  const effortTempoFactor = collectiveCp > 0 ? Math.min(1, tempoCp / collectiveCp) : 1;
  return { collectiveCp, frontRiderIds, effortTempoFactor };
}

function computeGroupTempo(
  group: RaceGroup,
  riders: Record<string, RiderState>,
  entrantsById: Record<string, Entrant>,
  segment: Segment,
  tuning: EngineTuning,
  weather: Weather,
  referenceCp: number,
  wheelSitterIds?: ReadonlySet<string>, // #6187: kun orders_gc_v3
): GroupTempo {
  const cpByRider = new Map<string, number>();
  for (const riderId of group.rider_ids) {
    const entrant = entrantsById[riderId];
    const riderState = riders[riderId];
    if (!entrant || !riderState) continue;
    cpByRider.set(riderId, riderCpForSegment(entrant, riderState, segment, tuning, weather));
  }
  const { collectiveCp, frontRiderIds, effortTempoFactor } = groupEffortTempo(
    cpByRider,
    (riderId) => entrantsById[riderId]?.effort,
    tuning.work.frontFraction,
    undefined,
    wheelSitterIds,
  );
  const dtSeconds = groupDtSeconds(collectiveCp, segment, tuning, cpByRider.size, referenceCp, effortTempoFactor);
  return { collectiveCp, frontRiderIds, cpByRider, dtSeconds, effortTempoFactor };
}

/**
 * Gruppens krydsningstid paa segmentet ved et givet indsats-led (#5581: ogsaa
 * tidsgraense-gulvets tidsfunktion). Eksporteret for testbarhed, samme
 * praecedens som `groupDraftSpeedGain`.
 */
export function groupDtSeconds(
  collectiveCp: number,
  segment: Segment,
  tuning: EngineTuning,
  riderCount: number,
  referenceCp: number,
  effortTempoFactor: number,
): number {
  const speedKmh = computeSegmentSpeedKmh(collectiveCp, segment.kind, tuning, riderCount, referenceCp, effortTempoFactor);
  const distanceSegmentKm = Math.max(0, segment.to_km - segment.from_km);
  return speedKmh > 0 ? (distanceSegmentKm / speedKmh) * 3600 : 0;
}

/**
 * Etapens NOMINELLE tid, kumuleret pr. segment: hvert segments laengde ved
 * terraenets basishastighed. #5581: grupettoens forudsigelse af vindertiden
 * (mechanics/grupettoPace.ts punkt 1) maaler frontens tempo mod den, saa
 * etapens profil (stigningerne til sidst) er med i forudsigelsen.
 */
function nominalCumulativeSeconds(segments: readonly Segment[], tuning: EngineTuning): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const seg of segments) {
    const speed = tuning.terrain.baseSpeedKmh[seg.kind];
    const km = Math.max(0, seg.to_km - seg.from_km);
    acc += speed > 0 ? (km / speed) * 3600 : 0;
    out.push(acc);
  }
  return out;
}

function meanReserveFraction(riderIds: Iterable<string>, riders: Record<string, RiderState>): number {
  let total = 0;
  let n = 0;
  for (const id of riderIds) {
    const r = riders[id];
    if (!r) continue;
    total += r.wprimeMax > 0 ? clamp(r.wprime / r.wprimeMax, 0, 1) : 0;
    n += 1;
  }
  return n > 0 ? total / n : 0;
}

export type GrupettoPaceFloorInput = {
  groups: readonly RaceGroup[];
  tempoByGroup: ReadonlyMap<string, GroupTempo>;
  riders: Record<string, RiderState>;
  effortByRider: (riderId: string) => Entrant["effort"] | undefined;
  segment: Segment;
  tuning: EngineTuning;
  referenceCp: number;
  frontElapsedSeconds: number;
  nominalElapsedSeconds: number;
  nominalTotalSeconds: number;
  limitFactor: number;
};

/**
 * #5581 (ejer 23/9, #4914 valg 1b): tidsgraense-gulvet paa grupetto-tempoet.
 * Reglen bor i mechanics/grupettoPace.ts; her er kun koblingen til grupperne.
 *
 * Hvilke grupper: enhver gruppe der ikke er fronten og rummer mindst én
 * grupetto-rytter, i model "effort_weighted" (i "cp_only" er grupetto-leddet
 * 1, og der er intet grupetto-tempo at haeve).
 *   - En REN grupetto-gruppe koerer grupetto-tempo (groupEffortTempo); gulvet
 *     haever dens indsats-led, naar den ligger til at ryge ud.
 *   - En BLANDET gruppe koerer de koerendes tempo. Er det for langsomt til
 *     graensen (fx en grupetto-rytter der sidder paa hjul af en svag, sluppet
 *     rytter), gaar grupetto-rytterne selv frem og koerer grupetto-tempo med
 *     gulvet — de koerende sidder saa paa DERES hjul. Gruppen bliver aldrig
 *     langsommere end foer.
 * Alle andre grupper returneres uroerte, saa en etape uden grupetto er
 * bit-identisk. Det haevede indsats-led ganges ogsaa paa gruppens krav
 * (tickGroupRiders), saa et hurtigere grupetto-tempo koster af reserven.
 *
 * Eksporteret for testbarhed af netop koblingen (segmentLoop.grupettoPace.test.ts).
 */
export function applyGrupettoPaceFloor(input: GrupettoPaceFloorInput): Map<string, GroupTempo> {
  const out = new Map(input.tempoByGroup);
  const baseFactor = riderTempoEffortFactor("grupetto");
  if (!(baseFactor < 1) || input.groups.length === 0) return out;  const front = input.groups.reduce((min, g) => (g.gap_seconds < min.gap_seconds ? g : min), input.groups[0]);
  const frontTempo = input.tempoByGroup.get(front.id);
  if (!frontTempo) return out;
  for (const group of input.groups) {
    if (group.id === front.id) continue;
    const tempo = input.tempoByGroup.get(group.id);
    if (!tempo) continue;
    // Grupetto-rytterne der ville saette tempoet: de `frontFraction`
    // staerkeste af dem (CP faldende, rider_id som tie-break — samme regel
    // som groupEffortTempo, saa en ren gruppe faar praecis sin egen front).
    const grupettoRiders = [...tempo.cpByRider.entries()]
      .filter(([id]) => input.effortByRider(id) === "grupetto")
      .sort((a, b) => b[1] - a[1] || compareIds(a[0], b[0]));
    if (grupettoRiders.length === 0) continue;
    const allowedDtSeconds = grupettoAllowedDtSeconds({
      dtFrontSeconds: frontTempo.dtSeconds,
      frontElapsedSeconds: input.frontElapsedSeconds,
      nominalElapsedSeconds: input.nominalElapsedSeconds,
      nominalTotalSeconds: input.nominalTotalSeconds,
      gapSeconds: group.gap_seconds - front.gap_seconds,
      limitFactor: input.limitFactor,
    });
    if (allowedDtSeconds === null || !(tempo.dtSeconds > allowedDtSeconds)) continue;
    const pullCount = Math.max(1, Math.ceil(grupettoRiders.length * input.tuning.work.frontFraction));
    const pullers = grupettoRiders.slice(0, pullCount);
    const pullersCp = pullers.reduce((s, [, cp]) => s + cp, 0) / pullers.length;
    const dtAt = (factor: number) =>
      groupDtSeconds(pullersCp, input.segment, input.tuning, tempo.cpByRider.size, input.referenceCp, factor);
    const pullerIds = new Set(pullers.map(([id]) => id));
    const factor = grupettoPaceFloorFactor({
      baseFactor,
      dtAt,
      allowedDtSeconds,
      reserveFraction: meanReserveFraction(pullerIds, input.riders),
    });
    const dtSeconds = dtAt(factor);
    if (!(dtSeconds < tempo.dtSeconds)) continue;
    out.set(group.id, { ...tempo, collectiveCp: pullersCp, frontRiderIds: pullerIds, effortTempoFactor: factor, dtSeconds });
  }
  return out;
}

function tickGroupRiders(
  group: RaceGroup,
  riders: Record<string, RiderState>,
  entrantsById: Record<string, Entrant>,
  segment: Segment,
  tempo: GroupTempo,
  tuning: EngineTuning,
  recordPace = false,
  effortTuning?: EffortCostTuning, // #6641: indsatstrinnenes pris for loebets revision (udeladt = uaendret)
): Record<string, RiderState> {
  const next: Record<string, RiderState> = {};
  // #4604 (bjerg-anker): kravet er RELATIVT til gruppens kollektive CP — den
  // samme stoerrelse §4 punkt 1 allerede afleder front-tempoet af.
  //
  // FOER var `terrain.baseDemand[kind]` en ABSOLUT 0-1-vaerdi maalt mod en
  // evne-VAEGTET CP. Konstanterne blev valgt ud fra en antaget middel-evne
  // omkring midt-skala; den aegte S3-populations median-CP paa climb er 0,097
  // mod et krav paa 0,720. Maalt 2/9 over 5.938 ryttere: 100 % af feltet laa
  // over CP paa climb, 92 % paa flat, 89 % paa descent — altsaa ogsaa nedad.
  // Det er ikke en balance-praeference, det er en skala-fejl: uanset hvor
  // staerkt eller svagt et felt er, kan det ikke ligge over sit EGET tempo.
  // #4606's tidskonstant gjorde taeringen langsom nok til at vaere maalbar;
  // uden dette led taerer den stadig for ALLE, hele tiden.
  //
  // `baseDemand[kind]` beholder sin kalibrering, men laeses nu som "andel af
  // gruppens baeredygtige tempo dette terraen kraever". Terraenets indbyrdes
  // ordning (climb 0,8 > cobbles 0,65 > flat 0,55 > descent 0,3) er uaendret,
  // og fortolkningen er population-uafhaengig: en staerkere eller svagere
  // aargang giver samme selektions-dynamik i stedet for et kollaps.
  // #4914: indsats-leddet (1 i default-modellen "cp_only", saa uaendret dér).
  const groupDemand = tempo.collectiveCp * tempo.effortTempoFactor * tuning.terrain.baseDemand[segment.kind];
  const segmentLengthKm = Math.max(0, segment.to_km - segment.from_km);
  for (const riderId of group.rider_ids) {
    const entrant = entrantsById[riderId];
    const riderState = riders[riderId];
    if (!entrant || !riderState) continue;
    const cp = tempo.cpByRider.get(riderId) ?? 0;
    const positionFactor = tempo.frontRiderIds.has(riderId)
      ? tuning.work.frontWorkFactor[segment.kind]
      : tuning.work.draftFactor[segment.kind];
    // M12-wiring (#4632, ejer-beslutning 6/9, model C): rytterens EGET
    // indsatsvalg ganges paa KRAFTKRAVET — ikke paa CP'en, hvor M7's
    // distance-slid, M16's team_cp_factor og M11's vejr sidder. Skellet er
    // ikke kosmetisk: CP er hvad rytteren KAN baere i dag (evne, slid, vejr),
    // kravet er hvad han VAELGER at lave. `all_out` haever kravet over
    // gruppens tempo og braender dermed W' hurtigere (stoerre kollaps-risiko
    // sent paa etapen, hvor climbSelection/finale laeser reserven);
    // `grupetto` saenker det markant, saa rytteren overlever dagen i stedet
    // for at koere om noget. Havde valget i stedet ganget paa CP, ville
    // `save`/`grupetto` GRATIS have haevet dagens baeredygtige troeskel —
    // altsaa gjort rytteren staerkere af at spare — og `all_out` have gjort
    // ham svagere; begge dele er den modsatte fysiologi.
    //
    // Invariant 3 (styrke straffes aldrig) holder per konstruktion:
    // multiplikatoren er en ren funktion af rytterens EGET effort-trin, ikke
    // af hans evner, saa to ryttere paa SAMME trin beholder deres indbyrdes
    // orden praecis som foer wiringen. Determinismen er uberoert — intet rng.
    //
    // #4914 -> #5580 (M1 punkt 4): SEGMENTETS terraen foelger med, fordi
    // all_out-trinnet er terraen-afhaengigt (mechanics/effortCost.ts's hoved):
    // prisen foelger terraenet under hjulene, ikke etapens profil. De fire
    // andre trin er terraen-uafhaengige, saa det flytter kun all_out-ryttere.
    const demand = applyEffortToDemand(groupDemand * positionFactor, entrant.effort, effortTuning, segment.kind);
    const rechargeRate = deriveRechargeRate(entrant.abilities, tuning.physiology);
    // #4030 fixture-fund: sub-tick i stedet for ét Euler-skridt over hele
    // segmentet (tuning.ts's PHYSIOLOGY_SUBTICK_TUNING, physiology.ts's
    // tickPhysiologyOverSegment-kommentar) — genopladning bliver gradvis
    // i stedet for naer-binaer; taering er vaerdimaessigt uaendret.
    const tick = tickPhysiologyOverSegment({
      cp,
      wprimeMax: riderState.wprimeMax,
      wprime: riderState.wprime,
      demand,
      dtSeconds: tempo.dtSeconds,
      rechargeRate,
      segmentLengthKm,
    });
    next[riderId] = {
      ...riderState,
      cp,
      ...(recordPace ? {segment_pace: {cp, demand}} : {}),
      wprime: tick.wprime,
      seconds_over_cp: riderState.seconds_over_cp + tick.secondsOverCp,
      work_norm: riderState.work_norm + tick.workNorm,
    };
  }
  return next;
}

/**
 * #5812 (a): terraen hvor M5 alene ejer hullet mellem dagens udbrud og
 * jagtgruppen. Paa aabent terraen er forskellen mellem en lille gruppe og et
 * stort felt LAE (GROUP_DRAFT_EXTRA_TUNING) — og hvor meget feltet lader et
 * udbrud faa, er et valg feltet traeffer, ikke fysik. Det valg modellerer M5
 * ("lad gaa", saa jagt). Paa stigninger og brosten er det evnen der skiller,
 * saa dér beholder tempo-modellen sin drift.
 */
const BREAKAWAY_NEUTRAL_KINDS: ReadonlySet<SegmentKind> = new Set(["flat", "rolling", "descent"]);

/**
 * #5812 (a): nulstiller tempo-driften mellem dagens udbrud (M5's egen
 * oprindelse, `origin: "breakaway"`) og jagtgruppen FOER hooksene, saa M5's
 * lad-gaa/jagt-model er den eneste der flytter hullet imellem dem. Uden det
 * bogfoeres hullet to gange: tempo-modellen giver feltet mere lae end
 * udbruddet (det spiste hovedstarten paa faa segmenter), og M5 lukker oveni.
 *
 * Udbruddet koerer da gap-maessigt i jagtgruppens tempo: dets krydsningstid
 * saettes lig jagtgruppens. Fysiologi-tick'et er allerede koert paa gruppens
 * EGET tempo (udbruddet betaler stadig for at koere i vinden). Jagtgruppen er
 * M5's (`findChaseGroup` i breakaway.ts): stoerste gruppe der ikke er et
 * udbrud. Andre grupper (nedkoerselsangreb, splits, grupetto) er uroerte.
 *
 * Eksporteret for testbarhed af netop koblingen, samme praecedens som
 * `groupDraftSpeedGain`. Returnerer samme Map naar intet aendres.
 */
/** #6814: dagens udbrud (samme praedikat som neutralizeBreakawayTempoDrift). */
function isPursuedEscape(group: RaceGroup): boolean {
  return group.kind === "breakaway" && group.origin === "breakaway";
}

export function neutralizeBreakawayTempoDrift(
  groups: readonly RaceGroup[],
  tempoByGroup: Map<string, GroupTempo>,
  kind: SegmentKind,
  // #6084 (KUN orders_gc_v2): andel af driften der ogsaa nulstilles paa en
  // stigning foer finalestigningen (mechanics/mountainSelection.ts, forslag A).
  // 0 = uaendret (stigninger beholder driften), 1 = som paa aabent terraen.
  climbNeutralShare = 0,
  // #5578 (KUN official_times_v2): mindste jagtgruppe der er et felt (isLetGoChaseGroup).
  minChaseRiders?: number,
): Map<string, GroupTempo> {
  const climbShare = kind === "climb" ? climbNeutralShare : 0;
  if (!BREAKAWAY_NEUTRAL_KINDS.has(kind) && !(climbShare > 0)) return tempoByGroup;
  const escapes = groups.filter((g) => g.kind === "breakaway" && g.origin === "breakaway");
  if (escapes.length === 0) return tempoByGroup;
  let out: Map<string, GroupTempo> | null = null;
  for (const escape of escapes) {
    const chase = findChaseGroup(groups, escape);
    const chaseTempo = chase ? tempoByGroup.get(chase.id) : undefined;
    if (!chase || !chaseTempo || !isLetGoChaseGroup(chase.rider_ids.length, minChaseRiders)) continue;
    if (!(escape.gap_seconds <= chase.gap_seconds)) continue;
    const own = tempoByGroup.get(escape.id);
    if (!own || own.dtSeconds === chaseTempo.dtSeconds) continue;
    out ??= new Map(tempoByGroup);
    const dtSeconds = climbShare > 0 && climbShare < 1 ? own.dtSeconds + (chaseTempo.dtSeconds - own.dtSeconds) * climbShare : chaseTempo.dtSeconds;
    out.set(escape.id, { ...own, dtSeconds });
  }
  return out ?? tempoByGroup;
}

/**
 * #5813: terraen hvor afhaengte halegrupper finder sammen til én grupetto.
 * Paa en stigning koerer hver rytter sit eget tempo; paa nedkoerslen og i dalen
 * samles halen. Brosten er med vilje udeladt: sektorerne splitter, de samler ikke.
 */
const TAIL_GRUPETTO_KINDS: ReadonlySet<SegmentKind> = new Set(["flat", "rolling", "descent"]);

/**
 * #5813: segmentLoop's kobling til groups.mergeTailGroupsDetailed. Koerer kun
 * paa aabent terraen og ALDRIG paa finale-segmentet: dér har finalen bygget
 * sine placeringsgrupper, og de maa ikke foldes sammen efter opgoeret.
 * "Afhaengt" = mindst en andel af det koerende felt ligger foran gruppen
 * (TAIL_GRUPETTO_EXTRA_TUNING), saa loebet om placeringerne foran er uroert.
 *
 * Eksporteret for testbarhed af netop koblingen, samme praecedens som
 * `groupDraftSpeedGain`.
 */
export function tailGrupettoMerge(
  groups: RaceGroup[],
  kind: SegmentKind,
  isLastSegment: boolean,
  extra: { windowSeconds: number; minRidersAheadFraction: number; minRidersAheadFloor: number } = TAIL_GRUPETTO_EXTRA_TUNING,
): { groups: RaceGroup[]; merges: GroupMerge[] } {
  if (isLastSegment || !TAIL_GRUPETTO_KINDS.has(kind)) return { groups, merges: [] };
  const fieldCount = groups.reduce((s, g) => s + g.rider_ids.length, 0);
  const minRidersAhead = Math.max(extra.minRidersAheadFloor, Math.ceil(fieldCount * extra.minRidersAheadFraction));
  return mergeTailGroupsDetailed(groups, extra.windowSeconds, minRidersAhead);
}

/** Rebaseliner grupper saa den mindste gap_seconds altid er praecis 0 (fronten). */
function rebaselineGroups(groups: RaceGroup[]): RaceGroup[] {
  if (groups.length === 0) return groups;
  const minGap = groups.reduce((m, g) => Math.min(m, g.gap_seconds), groups[0].gap_seconds);
  if (minGap === 0) return groups;
  return groups.map((g) => ({ ...g, gap_seconds: Math.max(0, g.gap_seconds - minGap) }));
}

export type SegmentLoopResult = {
  state: EngineState;
  timeline: TimelineEvent[];
  // Kun den lokale prøve. Fravær = ingen dokumentation, tom liste = ingen udførte dalføringer.
  chaseEvidence8824?: ChaseEvidence8824[];
  groupSnapshots: SegmentGroupSnapshot[];
  // #5578 (ADDITIVT): gruppe-billedet omkring finalen, til udbrudsankeret
  // (groups.isBreakawayWin). Intern: indgaar ikke i StageOutput. null naar
  // ruten ikke har segmenter.
  finaleTrace: FinaleGroupTrace | null;
  // #8737 (ADDITIVT, kun observation): frontens race-tid (s siden start) ved hvert
  // groupSnapshots-element, samme indeks. Intern: indgaar ikke i StageOutput, kun i
  // tracen ved siden af, saa positionssporet kan placere grupperne. Roerer aldrig tilstanden.
  snapshotFrontSeconds: number[];
};

/**
 * #5955: StageInput.rules_revision -> den revision hooksene ser. Udeladt/null =
 * "legacy". En ukendt vaerdi kaster: motoren maa aldrig gaette sig til nyeste
 * regler (eller tavst koere legacy) for et loeb der er bundet til noget andet.
 * Eksporteret for direkte kontrakt-tests.
 */
export function normalizeRulesRevision(raw: unknown): RulesRevision {
  if (raw === undefined || raw === null || raw === "legacy") return "legacy";
  if (raw === "orders_gc_v1") return "orders_gc_v1";
  if (raw === "orders_gc_v2") return "orders_gc_v2";
  if (raw === "orders_gc_v3") return "orders_gc_v3";
  if (raw === "official_times_v1") return "official_times_v1";
  if (raw === "official_times_v2") return "official_times_v2";
  if (raw === "official_times_v3") return "official_times_v3";
  if (raw === "official_times_v4") return "official_times_v4";
  if (raw === "s5_profiles_v1") return "s5_profiles_v1"; // #6369: tom, slukket (= official_times_v4)
  if (raw === "official_times_v5") return "official_times_v5"; // #6462: = official_times_v4 i motoren (togreglen bor i ordre-adapteren)
  if (raw === "s5_profiles_v2") return "s5_profiles_v2"; // #6156: slukket; = s5_profiles_v1 i motoren (formtoppen bor i broen)
  if (raw === "s5_profiles_v3") return "s5_profiles_v3"; // #6804: slukket; = s5_profiles_v2 + udbrudspakken trin 2 (isS5ProfilesV3OrLater)
  throw new Error(`race engine v4: ukendt rules_revision ${JSON.stringify(raw)}`);
}

/**
 * Koerer hele segment-listen for én etape og returnerer sluttilstand + tidslinje
 * + gruppe-snapshots. `simulateStageV4` (index.ts) bygger StageOutput oven paa
 * dette (results/loads afledes af sluttilstanden, finish-eventet tilfoejes der).
 */
export function runSegmentLoop(input: StageInput, hooks: MechanicHooks = DEFAULT_MECHANIC_HOOKS): SegmentLoopResult {
  const { startlist, seed, tuning } = input;
  const route = routeWithFinalKmBoundary7383(input.route, input.rules_revision); // #7383 (slukket): samme objekt
  // T4 (tactics-orders-specen): kernen kraever ALDRIG ordrer — en manglende
  // eller tom liste er den neutrale default.
  const orders: readonly TeamOrder[] = input.orders ?? [];
  const rulesRevision = normalizeRulesRevision(input.rules_revision);
  // #6084: orders_gc_v2 = hele orders_gc_v1-pakken + bjergselektionen. Hooksene
  // ser v1 (alle v1-grene uaendrede) og faar fasen separat.
  const hookRevision: RulesRevision = isOrdersGcRulesRevision(rulesRevision) ? "orders_gc_v1" : rulesRevision;
  // #6187: orders_gc_v3 = hele v2 (fase + rullende balance ser "orders_gc_v2") + flaget ordersGcV3.
  const v2Revision: RulesRevision = isOrdersGcV2OrLater(rulesRevision) ? "orders_gc_v2" : rulesRevision;
  const ordersGcV3 = isOrdersGcV3OrLater(rulesRevision);
  const descentCrossings = usesSharedGroupTime(rulesRevision);
  const sharedGroupTime = usesSharedGroupTime(rulesRevision);
  // #6329: praecist kontaktsted kun paa den samlede Tour-revision (official_times_v2).
  const preciseContact = sharedGroupTime && ordersGcV3;
  // #6199: official_times_v2 laeser sin kalibrerede tidsmodel (dalens B-lukning).
  // #6200: official_times_v3 = official_times_v2 + nedkoerselsfinalen (timeModelGeneration 3).
  const timeModelV3 = sharedGroupTime && ordersGcV3 && sharedTimeModelGeneration(rulesRevision) === 3;
  // #6464 (KUN official_times_v4, slukket): v3-modellen + bjergets tidsgab i feltets egen evne-spredning.
  const mountainGapsV4 = timeModelV3 && isOfficialTimesV4OrLater(rulesRevision);
  const loopTimeModel = timeModelTuningFor({ ...(ordersGcV3 ? { ordersGcV3: true as const } : {}), ...(sharedGroupTime ? { sharedGroupTime: timeModelV3 ? { timeModelGeneration: 3 as const, ...(mountainGapsV4 ? { mountainGapsV4: true as const } : {}) } : true } : {}) });
  // #6200 (KUN official_times_v3): nedkoerslen mod maal kan efterfoelges af et
  // kort stykke uden stigning (finishDescentIndexFor). Ellers etapens sidste segment.
  const finishDescentIndex = timeModelV3 ? finishDescentIndexFor(route, loopTimeModel) : route.segments.length - 1;
  const finalClimbStart = finalClimbStartIndex(route.segments);
  // #7645 (KUN kontakten hilly_selection_8799, slukket): dalens selektion paa kuperet og mellembjerg.
  const valleySelection7645 = valleySelection7645For(input, route.profile_type);
  const evidence: ChaseEvidence8824[] | undefined = valleySelection7645 && input.chase_evidence_8824 === true ? [] : undefined;
  let entrantsById: Record<string, Entrant> = {};
  for (const entrant of startlist) entrantsById[entrant.rider_id] = entrant;
  // #7003 (KUN s5_profiles_v3, slukket): etapeplanen langs ruten (lib/stagePlanEngine.ts). Uden plan: null, loopet uroert.
  const baseEntrantsById = entrantsById, lateCatch6912 = lateCatchOf(input);
  const stagePlan = isS5ProfilesV3OrLater(rulesRevision) ? createStagePlanRuntime(orders, route, baseEntrantsById, { ...(input.stage_plan_dropped_front_7635 === true ? { droppedFront7635: true } : {}), ...(input.jersey_hunt_7855 === true ? { jerseyHunt7855: true } : {}), ...(input.long_attack_7884 === true ? { longAttack7884: true, launch: launchPlan8828(input) } : {}) }) : null; // #7635, #7855, #8828 (slukket)

  // #5574 (KUN s5_profiles_v3 + kontakten, SLUKKET): hjaelpere, der koerer deres eget loeb, naar kaptajnen er sat. null = loopet uroert.
  const ownRace = input.helper_if_captain_dropped_5574 === true && isS5ProfilesV3OrLater(rulesRevision) ? createOwnRace5574(orders, route, baseEntrantsById) : null;
  const plannedTasks = (follower?: string) => {
    const tasks = stagePlan ? stagePlanCurrentTasks(stagePlan, follower) : undefined;
    return ownRace ? ownRaceTasks5574(ownRace, tasks) : tasks;
  };
  const stagePlanTasksFor = (follower?: string) => {
    const tasks = plannedTasks(follower);
    return tasks ? { stagePlanTasks: tasks } : {};
  };
  const withOwnRace = (entrants: Record<string, Entrant>) => (ownRace ? ownRaceEntrants5574(ownRace, entrants) : entrants);

  const rngForFn = boundRngFor(seed);
  // #4885: feltets reference-CP pr. terraen — fart-modellens nulpunkt. Regnet
  // ÉN gang pr. etape af hele startlisten (se referenceCpByKind).
  const referenceCp = referenceCpByKind(startlist, tuning);
  const virtualGc: Record<string, number> = {};
  for (const entrant of startlist) virtualGc[entrant.rider_id] = 0;

  let state: EngineState = {
    km: 0,
    groups: initGroups(startlist),
    riders: applyDayForm6649(initRiderStates(startlist, tuning, seed), startlist, route, seed, dayForm6649On(input)), // #6649 (KUN s5_profiles_v3)
    virtual_gc: virtualGc,
  };

  const timeline: TimelineEvent[] = [];
  const groupSnapshots: SegmentGroupSnapshot[] = [];
  const snapshotFrontSeconds: number[] = []; // #8737: kun observation, se SegmentLoopResult
  const lastEmittedGap = new Map<string, number>();
  // #6814 (KUN s5_profiles_v3, slukket): udbruddets afstand til den gruppe der
  // faktisk jager det, paa `gap_update` (chase_group_id + separation_seconds),
  // saa loebsfilmens gab-kurve har noget at tegne. Kun tidslinje-events.
  const pursuitSamples = isS5ProfilesV3OrLater(rulesRevision);
  const lastEmittedSeparation = new Map<string, { sep: number; chaseId: string }>();
  // #7639 (KUN s5_profiles_v3): en udgaaet rytter forlader tidslinjen ved
  // uheldet. Aeldre revisioner er frosne og beholder deres tidslinje uaendret.
  const retiredLeaveTimeline = isS5ProfilesV3OrLater(rulesRevision);
  const hiddenFromTimeline = (g: Pick<RaceGroup, "rider_ids">): boolean => retiredLeaveTimeline && isRetiredGroup(g, state.riders);
  let frontElapsedSeconds = 0;

  pushEvent(timeline, 0, "stage_start", {
    field_count: startlist.length,
    profile_type: route.profile_type,
    distance_km: route.distance_km,
  });

  // M11 (#3855-wiring 6/9): vejr-eventet emitteres ÉN gang, paa det foerste
  // segment hvor vejret faktisk koster noget. For regn er det km 0 (regn
  // rammer hele etapen); for vind er det det foerste EKSPONEREDE segment, saa
  // en bjergetape i vind foerst melder vinden naar feltet kommer ud paa det
  // aabne — "vind fra km 80", ikke "vind fra km 0". Sol/overskyet melder
  // ingenting: der er intet at fortaelle spilleren, og etapen skal vaere
  // byte-identisk med en etape uden vejr-lag.
  //
  // Fog-gate (§3 invariant 5, ejer 6/9): params baerer KUN vejrtypen. Ingen
  // wind_exposure, ingen multiplikator, ingen straf — spilleren ser "regn",
  // ikke hvad regn koster.
  let weatherAnnounced = false;
  let finaleTrace: FinaleGroupTrace | null = null;
  let lastSegmentEntryGroups: RaceGroup[] = [];

  const segments = route.segments;
  // #5581: grupettoens tidsgraense-regnestykke (applyGrupettoPaceFloor).
  const nominalCumSeconds = nominalCumulativeSeconds(segments, tuning);
  const limitFactor = timeLimitFactorFor(route.profile_type, timeLimitTuningFor(input.squad));
  // #6199 (KUN official_times_v2): riders of the day's breakaway (a catch between
  // only them is a regroup, chaseGroup.isMorningRegroupCatch) and the exact place
  // of every event (exactPlace.ts). Both touch events only, never times/groups.
  const morningRiderIds = new Set<string>();
  // En fysisk strækning for alle grupper. Uheld og afsæt kan afgrænse en
  // strækning i samme terrænsegment. Ingen hooks eller lodtrækninger her.
  function travel(state: EngineState, frontElapsedSeconds: number, segment: Segment, segmentIndex: number,
    follower?: string, summit?: readonly RaceGroup[], sharedStart = false, summitCursor = 0) {
    const runInAfterFinishDescent = timeModelV3 && finishDescentIndex >= 0 && segmentIndex > finishDescentIndex;
    const whole = segments[segmentIndex];
    const travelRoute = segment === whole ? route : { ...route, segments: segments.with(segmentIndex, segment) };
    const workBefore = state.valley_work_km_7645;
    let valleyChases: readonly ValleyChase7645[] | undefined;

    // 1+2: krav-tempo + fysiologi-tick, pr. gruppe (baseret paa gruppe-strukturen
    // ved segmentets indgang).
    let tempoByGroup = new Map<string, GroupTempo>();
    // #6187 (KUN orders_gc_v3): egne udbrydere paa hjul foerer ikke (mechanics/breakaway.ts).
    // #5978: hooket faar samme saet (ctx.ownRidersOnWheel), ikke et nyt fra hook-tidspunktet.
    const onWheelAtStart = ordersGcV3 ? ownRidersOnWheelRaw({ groups: state.groups, riders: state.riders, entrants: entrantsById, gcContext: input.gc_context ?? null, route, km: segment.from_km, tuning, ...(sharedGroupTime ? { sharedGroupTime: true as const } : {}), ...(isS5ProfilesV3OrLater(rulesRevision) ? { s5ProfilesV3: true as const } : {}) }) : undefined;
    const wheelSitterIds = onWheelAtStart || follower ? new Set(onWheelAtStart?.flatMap(w => w.rider_ids)) : undefined;
    if (follower) wheelSitterIds?.add(follower);
    for (const group of state.groups) {
      const tempo = computeGroupTempo(
        group,
        state.riders,
        entrantsById,
        segment,
        tuning,
        route.weather,
        referenceCp[segment.kind],
        wheelSitterIds,
      );
      tempoByGroup.set(group.id, tempo);
    }
    // #8828 (KUN et loeb stemplet til long_attack_7884, kun ryttere med et aktivt "Angrib paa"): farten
    // over egen evne betales af reserven (mechanics/longAttack7884.longAttackStep7884). Tillaegget
    // ganges paa hans CP for segmentet (samme plads som holdets faktor), og prisen traekkes efter
    // tick'et. Ingen angriber = ingen aendring.
    const longAttackCost7884 = new Map<string, number>(), resting7884 = new Set<string>();
    for (const riderId of stagePlanLongAttackers7884(stagePlan)) {
      const rs = state.riders[riderId];
      const group = state.groups.find((g) => g.rider_ids.includes(riderId));
      const tempo = group ? tempoByGroup.get(group.id) : undefined;
      if (!rs || rs.status !== "racing" || !group || !tempo) continue;
      const energy = input.gc_context?.status === "one_day" ? null : attackEnergyOf(input), teamCp = Number.isFinite(rs.team_cp_factor) ? (rs.team_cp_factor as number) : 1;
      const tempoAt = (m: number) => computeGroupTempo(group, m === 1 ? state.riders : { ...state.riders, [riderId]: { ...rs, team_cp_factor: teamCp * m } }, entrantsById, segment, tuning, route.weather, referenceCp[segment.kind], wheelSitterIds);
      if (energy) {
        // Ejer 28/12: prisen foelger hans niveau, feltets fart og de kraefter, han har tilbage. Feltet er den stoerste gruppe,
        // der ikke er foran ham. Alene for fuld kraft henter han ikke kraefter igen paa stykket.
        resting7884.add(riderId);
        const field = attackField7884(state.groups, group);
        const pace = field ? tempoByGroup.get(field.id) : undefined;
        if (!pace) continue;
        const effort = attackEffort7884({ cp: tempo.cpByRider.get(riderId) ?? 0, reserve: rs.wprime, fieldSeconds: pace.dtSeconds, secondsAt: (m) => tempoAt(m).dtSeconds }, energy);
        if (effort.multiplier > 1) { tempoByGroup.set(group.id, tempoAt(effort.multiplier)); longAttackCost7884.set(riderId, effort.cost); }
        continue;
      }
      const step = longAttackStep7884({ wprime: rs.wprime, wprimeMax: rs.wprimeMax, dtSeconds: tempo.dtSeconds });
      if (!(step.cpMultiplier > 1)) continue;
      const teamFactor = Number.isFinite(rs.team_cp_factor) ? (rs.team_cp_factor as number) : 1;
      const boosted = { ...state.riders, [riderId]: { ...rs, team_cp_factor: teamFactor * step.cpMultiplier } };
      tempoByGroup.set(group.id, computeGroupTempo(group, boosted, entrantsById, segment, tuning, route.weather, referenceCp[segment.kind], wheelSitterIds));
      longAttackCost7884.set(riderId, Math.max(0, rs.wprime - step.wprimeAfter));
    }
    // #5581: grupettoen regner paa tidsgraensen (applyGrupettoPaceFloor). Skal
    // ske FOER tick'et, saa et haevet grupetto-tempo ogsaa koster af reserven.
    // Tempo-beregningen laeser kun state.riders fra segmentets indgang, saa
    // opdelingen i to loekker er bit-identisk med den gamle ene loekke.
    tempoByGroup = applyGrupettoPaceFloor({
      groups: state.groups,
      tempoByGroup,
      riders: state.riders,
      effortByRider: (riderId) => entrantsById[riderId]?.effort,
      segment,
      tuning,
      referenceCp: referenceCp[segment.kind],
      frontElapsedSeconds,
      nominalElapsedSeconds: segment.to_km === whole.to_km ? nominalCumSeconds[segmentIndex]
        : nominalCumulativeSeconds(segments.with(segmentIndex, { ...whole, to_km: segment.to_km }), tuning)[segmentIndex],
      nominalTotalSeconds: nominalCumSeconds[nominalCumSeconds.length - 1] ?? 0,
      limitFactor,
    });
    if (sharedGroupTime) {
      const phase = mountainSelectionPhaseFor(v2Revision, route.profile_type, segmentIndex, finalClimbStart);
      tempoByGroup = neutralizeBreakawayTempoDrift(state.groups, tempoByGroup, segment.kind,
        phaseClimbNeutralShare(phase, mountainSelectionKnobsFor(route.profile_type).preFinalBreakawayDriftNeutralShare),
        loopTimeModel.letGoMinChaseRiders ?? undefined); // #5578: official_times_v2's egen felt-graense

      // #6200 (KUN official_times_v3): ingen dal paa stykket efter nedkoerslen mod maal (se nedenfor).
      if (!runInAfterFinishDescent && valleySelection7645 && ordersGcV3) {
        // #7645 (KUN kontakten, slukket): raekkevidden mod forgruppen + jagten med en aarsag.
        const valley = valleySelectionTempo7645({ groups: state.groups, tempoByGroup, segments, segmentIndex, incidentChasers: state.incident_chasers, entrants: entrantsById, riders: state.riders, finaleType: route.finale_type, profileType: route.profile_type, workKm: workBefore, t: loopTimeModel, collectEvidence: !!evidence });
        if (evidence && valley.chases.length) valleyChases = valley.chases;
        tempoByGroup = valley.tempo;
        if (valley.workKm !== state.valley_work_km_7645 && valley.workKm !== undefined) state = { ...state, valley_work_km_7645: valley.workKm };
      } else if (!runInAfterFinishDescent) tempoByGroup = valleyRegroupTempoV3(state.groups, tempoByGroup, segments, segmentIndex, state.incident_chasers, loopTimeModel);
      if (segment.kind === "descent") {
        const lengthKm = Math.max(0, segment.to_km-segment.from_km);
        const minimumDurations = new Map(state.groups.map(group => {
          const maximumSpeed = tuning.terrain.baseSpeedKmh.descent*tuning.terrain.speedMultiplierBounds[1]
            *(1+groupDraftSpeedGain(group.rider_ids.length,"descent",tuning));
          return [group.id, maximumSpeed > 0 ? lengthKm/maximumSpeed*3600 : 0] as const;
        }));
        const durations = planSharedDescentTravel({groups:state.groups,
          durations:new Map([...tempoByGroup].map(([id,tempo])=>[id,tempo.dtSeconds])),minimumDurations,
          entrants:entrantsById,lengthKm,technicality:segment.technicality,
          isFinish:segmentIndex===finishDescentIndex,incidentChasers:state.incident_chasers,
          sharedStart8828: sharedStart });
        if (summit && segmentIndex === finishDescentIndex) {
          limitDescentClosure8828(durations, summit, state.groups, whole.to_km - whole.from_km,
            pointDelaysSince(state.stage_incidents, summitCursor), state.finish_descent_regroup);
        }
        tempoByGroup = new Map([...tempoByGroup].map(([id,tempo])=>[id,{...tempo,dtSeconds:durations.get(id)??tempo.dtSeconds}]));
      }
    }
    const workedAtFront = valleyChases ? new Map<string, string>() : undefined;
    let nextRiders: Record<string, RiderState> = { ...state.riders };
    for (const group of state.groups) {
      const tempo = tempoByGroup.get(group.id);
      if (!tempo) continue;
      const patch = tickGroupRiders(group, state.riders, entrantsById, segment, tempo, tuning, sharedGroupTime, effortCostTuningFor(rulesRevision));
      // #8824: både en ny bogføring og et gennemført tick i front i den rigtige gruppe.
      if (workedAtFront) {
        for (const id of tempo.frontRiderIds) {
          if (patch[id]?.status === "racing" && (state.valley_work_km_7645?.[id] ?? 0) > (workBefore?.[id] ?? 0)) {
            workedAtFront.set(id, group.id);
          }
        }
      }
      nextRiders = { ...nextRiders, ...patch };
    }
    // #8828: reservens pris for tillaegget (kun ryttere med et aktivt "Angrib paa"). Tom reserve = 0.
    for (const id of resting7884) if (nextRiders[id] && nextRiders[id].wprime > state.riders[id].wprime) nextRiders = { ...nextRiders, [id]: { ...nextRiders[id], wprime: state.riders[id].wprime } };
    for (const [riderId, cost] of longAttackCost7884) {
      const r = nextRiders[riderId];
      if (r && cost > 0) nextRiders = { ...nextRiders, [riderId]: { ...r, wprime: Math.max(0, r.wprime - cost) } };
    }
    const ridersBeforeTick = state.riders; // #5582: jagtens om-tick starter herfra
    state = { ...state, riders: nextRiders };

    // #5582: et uheldsoffer koerer tilbage bag foelgebilerne. Kun jagtgrupper
    // (grupper hvor alle koerende er i state.incident_chasers, sat af uheldets
    // split) roeres; alle andre grupper er uroerte, og en etape uden et uheld
    // med tidstab springer blokken helt over (bit-identisk). Reglen bor i
    // mechanics/incidents.ts's jagt-blok. Her sker kun de to ting der kraever
    // segment-loopets egne tempo-/tick-funktioner:
    //   1. Er maalgruppen hurtigere end ham alene, tikkes han om paa
    //      maalgruppens tempo (paa hjul bag bilerne, front-arbejde op ad
    //      bakke) fra sin reserve ved segmentets start.
    //   2. Holder han tempoet (incidentChaseHoldsPace), faar gruppen
    //      maalgruppens krydsningstid. Braender han ud paa en stigning, staar
    //      hans eget solo-tick ved magt, og han taber tid (loftet i
    //      incidentChaseDtSeconds).
    //   3. Tiden han taber ud over maalgruppen bogfoeres til juryen
    //      (state.incident_chase_loss).
    if (state.incident_chasers && Object.keys(state.incident_chasers).length > 0) {
      const chase = resolveIncidentChasers(state.groups, ridersBeforeTick, state.incident_chasers);
      state = { ...state, incident_chasers: chase.chasers };
      for (const group of state.groups) {
        const mode = chase.modeByGroupId.get(group.id);
        const own = tempoByGroup.get(group.id);
        const target = incidentChaseTargetGroup(group, state.groups, chase.modeByGroupId, sharedStart ? tempoByGroup : undefined);
        const targetTempo = target ? tempoByGroup.get(target.id) : undefined;
        if (!mode || !own || !target || !targetTempo) continue;
        const targetFaster = targetTempo.dtSeconds < own.dtSeconds;
        if (!targetFaster && mode === "alone") continue;
        let holdsPace = true;
        if (targetFaster) {
          // Paa hjul i maalgruppen: dens krav, rytterens egen CP, lae-faktoren.
          const chaseTempo: GroupTempo = { ...targetTempo, cpByRider: own.cpByRider, frontRiderIds: new Set<string>() };
          const patch = tickGroupRiders(
            group,
            ridersBeforeTick,
            entrantsById,
            segment,
            chaseTempo,
            tuning,
            sharedGroupTime,
            effortCostTuningFor(rulesRevision),
          );
          const wprimeAfter = group.rider_ids.filter((id) => patch[id]).map((id) => patch[id].wprime);
          holdsPace = incidentChaseHoldsPace(isIncidentChasePacedSegment(segment.kind), wprimeAfter);
          // Braendt ud: hans eget solo-tick (herover) staar ved magt.
          if (holdsPace) {
            state = { ...state, riders: { ...state.riders, ...patch } };
            // Om-tick på hjul erstatter det første tick, også i observationen.
            if (workedAtFront) for (const id of Object.keys(patch)) workedAtFront.delete(id);
          }
        }
        const dtSeconds = incidentChaseDtSeconds({
          mode,
          ownDtSeconds: own.dtSeconds,
          targetDtSeconds: targetTempo.dtSeconds,
          holeSeconds: group.gap_seconds - target.gap_seconds,
          segment,
          holdsPace,
        });
        tempoByGroup.set(group.id, { ...own, dtSeconds });
        const chaseLoss = addIncidentChaseLoss(
          state.incident_chase_loss,
          group.rider_ids.filter((id) => chase.chasers[id] !== undefined),
          dtSeconds - targetTempo.dtSeconds,
        );
        if (chaseLoss !== state.incident_chase_loss) state = { ...state, incident_chase_loss: { ...chaseLoss } };
      }
    }

    // #5812 (a): M5 ejer hullet mellem dagens udbrud og jagtgruppen paa aabent
    // terraen. Se neutralizeBreakawayTempoDrift.
    const mountainPhase = mountainSelectionPhaseFor(v2Revision, route.profile_type, segmentIndex, finalClimbStart);
    if (!sharedGroupTime) tempoByGroup = neutralizeBreakawayTempoDrift(state.groups, tempoByGroup, segment.kind, phaseClimbNeutralShare(mountainPhase, mountainSelectionKnobsFor(route.profile_type).preFinalBreakawayDriftNeutralShare));
    // #6199 (KUN orders_gc_v3): i dalen efter en top kan et hul ikke vokse (mechanics/timeModel.ts).
    // #6200 (KUN official_times_v3): paa stykket efter nedkoerslen mod maal lukkes
    // intet ved tempo (loftet gaelder fra toppen til stregen); ellers dalen.
    if (runInAfterFinishDescent) tempoByGroup = runInOpenOnlyTempo(state.groups, tempoByGroup, state.incident_chasers);
    // #7645 (KUN kontakten): dalen er allerede afgjort foer tick'et (ovenfor); kaeden koeres ikke igen.
    else if (ordersGcV3 && !(sharedGroupTime && valleySelection7645)) tempoByGroup = valleyRegroupTempoV3(state.groups, tempoByGroup, segments, segmentIndex, state.incident_chasers, loopTimeModel);
    // #6486 (KUN s5_profiles_v3, slukket): grupper samler sig efter sidste top paa bjerg uden topankomst.
    // #7236 (KUN kontakten): greb topgabets loft (kort vej fra sidste top til maal), regrupperer de lidt staerkere.
    if (isS5ProfilesV3OrLater(rulesRevision)) {
      const regroup = (groups: readonly RaceGroup[]) => descentRegroupTempo6486(groups, tempoByGroup, travelRoute, segmentIndex,
        state.incident_chasers, descentRegroupTuning7236(state.queen_cap_7236 === true && queenStageGap7236On(input), route),
        descentRegroupCap7644On(input));
      tempoByGroup = sharedStart
        ? regroupSharedStart8828(state.groups, tempoByGroup, regroup, state.incident_chasers)
        : regroup(state.groups);
    }
    // #6486 må lukke ud over #6200. M3 og jagten arver den faktiske lukning.

    // 4a. Gap-bogfoering: fronten (mindste gap_seconds) er referencen; andre
    // gruppers gap opdateres med (dtGruppe - dtFront), floor 0.
    const frontGroup = state.groups.reduce((min, g) => (g.gap_seconds < min.gap_seconds ? g : min), state.groups[0]);
    const dtFront = tempoByGroup.get(frontGroup.id)?.dtSeconds ?? 0;
    // #6200 (KUN orders_gc_v3): paa nedkoerslen mod maal (sidste segment, samme
    // definition som descent.ts/breakaway.ts/finale.ts) kan tempo-tikket aabne et
    // hul, men aldrig lukke det. Al lukning gaar gennem de kappede hooks (bogen i
    // mechanics/timeModel.ts), saa loftet maales fra hullet ved toppen.
    const descentOpenOnly = ordersGcV3 && segment.kind === "descent" && segmentIndex === segments.length - 1;
    const groupsBeforeTempo = state.groups;
    // #6329 (KUN official_times_v2): kontaktstedet beregnes inde i segmentets
    // bevaegelsesinterval ud fra samme gruppeklokke (mechanics/descentCrossing.ts).
    const contactInterval = preciseContact ? { fromKm: segment.from_km, entryGroups: groupsBeforeTempo } : undefined;
    let groups: RaceGroup[];
    if (sharedGroupTime) {
      let clock = beginGroupClock({groups: state.groups, frontTimeSeconds: frontElapsedSeconds,
        fromKm: segment.from_km, toKm: segment.to_km});
      for (const group of state.groups) {
        clock = replaceTraversal(clock, group.id, tempoByGroup.get(group.id)?.dtSeconds ?? dtFront);
      }
      const projected = projectGroupClock(clock);
      groups = projected.groups;
      frontElapsedSeconds = projected.frontTimeSeconds;
    } else {
      groups = state.groups.map((g) => {
        if (g.id === frontGroup.id) return g;
        const dtGroup = tempoByGroup.get(g.id)?.dtSeconds ?? dtFront;
        const delta = descentOpenOnly ? Math.max(0, dtGroup - dtFront) : dtGroup - dtFront;
        return { ...g, gap_seconds: Math.max(0, g.gap_seconds + delta) };
      });
      groups = rebaselineGroups(groups);
    }
    state = { ...state, groups };
    const contact = descentCrossings
      ? reconcileDescentCrossings(groupsBeforeTempo, state, segment.to_km, [], sharedGroupTime, contactInterval)
      : { state, events: [] };
    return { ...contact, frontElapsedSeconds, dtFront, mountainPhase, onWheelAtStart, contactInterval,
      ...(workedAtFront ? { valleyWork8824: { chases: valleyChases!, workedAtFront, ridersBeforeTick } } : {}) };
  }

  let terrainHeadEntrants7383: Record<string, Entrant> | null = null; // #7383 (slukket)
  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
    const segment = segments[segmentIndex];
    // #7003: opgaveskift ved segmentets start (forrige segments udgang), og segmentets indsats.
    let follower: string | undefined;
    if (ownRace) {
      timeline.push(...advanceOwnRace5574(ownRace, { state, segment, segmentIndex }));
      if (stagePlan) stagePlan.paused = ownRacePaused5574(ownRace);
      entrantsById = withOwnRace(baseEntrantsById);
    }
    if (stagePlan) {
      timeline.push(...advanceStagePlan(stagePlan, { state, segment, segmentIndex, isLastSegment: segmentIndex === segments.length - 1, entrants: baseEntrantsById }));
      // #8828 (KUN et loeb stemplet til long_attack_7884): "Angrib paa" saetter af ved foden, fra hans egen gruppe.
      if (stagePlan.longAttack7884?.launch) {
        const launch = stagePlanLaunch8828(stagePlan, state, baseEntrantsById, segmentIndex, segment.from_km, frontElapsedSeconds);
        if (launch.groups !== state.groups) {
          state = { ...state, groups: launch.groups, riders: applyGroupTimes(launch.groups, state.riders, frontElapsedSeconds) };
        }
        timeline.push(...launch.events);
        follower = launch.follower;
      } else if (stagePlan.longAttack7884) state = { ...state, groups: stagePlanLongAttackStart7884(stagePlan, state.groups, segmentIndex) };
      entrantsById = withOwnRace(stagePlanEntrants(stagePlan, baseEntrantsById));
      if (follower) entrantsById[follower] = { ...entrantsById[follower], effort: TASK_EFFORT.follow_moves };
    }
    if (segmentIndex === segments.length - 1) lastSegmentEntryGroups = state.groups;
    let segmentEventStart = segmentIndex === 0 ? 0 : timeline.length;
    let entryFrontSeconds = frontElapsedSeconds;
    let entryGroupsForPlace = state.groups;
    const regroupCatches = new Set<TimelineEvent>();
    const noteSegmentEvents = (events: readonly TimelineEvent[]) => {
      if (!preciseContact) return;
      // #6748: et nyt udbrud med separate_formation (KUN s5_profiles_v2) nulstiller saettet.
      for (const event of events) noteFormationRiders(morningRiderIds, event);
      for (const event of events) if (isMorningRegroupCatch(event, state.groups, morningRiderIds)) regroupCatches.add(event);
    };

    if (!weatherAnnounced && weatherCpPenalty(route.weather, segment.kind, WEATHER_EXTRA_TUNING) > 0) {
      pushEvent(timeline, segment.from_km, "weather", { kind: route.weather.kind });
      weatherAnnounced = true;
    }

    const placeEvents = (fromKm: number, toKm: number, mergedGroups: RaceGroup[]) => {
      if (!preciseContact) return;
      const segmentEvents = timeline.slice(segmentEventStart).filter((event) => !regroupCatches.has(event));
      const entryTime = new Map(entryGroupsForPlace.flatMap((g) => g.rider_ids.map((id) => [id, entryFrontSeconds + g.gap_seconds] as const)));
      const exitTime = new Map(mergedGroups.flatMap((g) => g.rider_ids.map((id) => [id, frontElapsedSeconds + g.gap_seconds] as const)));
      timeline.splice(segmentEventStart, timeline.length - segmentEventStart, ...annotateExactPlaces(segmentEvents, {
        fromKm, toKm, entryTime, exitTime,
        entryGroups: new Map(entryGroupsForPlace.map((g) => [g.id, g.rider_ids])),
        exitGroups: new Map(mergedGroups.map((g) => [g.id, g.rider_ids])),
        visibleGapSeconds: tuning.groups.mergeThresholdSeconds,
        ...(state.finish_catch_km_6912 ? { finishCatchKm: state.finish_catch_km_6912 } : {}),
      }));
    };

    const groupsBeforeTempo = state.groups;
    const summitCursor = state.stage_incidents?.length ?? 0;
    const hookContext = ({ mountainPhase, onWheelAtStart }: ReturnType<typeof travel>): SegmentHookContext => ({
      segment,
      segmentIndex,
      route,
      entrants: entrantsById,
      tuning,
      // #4886: hooksene får ALTID en segment-nøglet stream. Uden indpakningen
      // er en stream nøglet på (seed, mekanik, rider_id) alene, og enhver
      // mekanik der kaldes pr. segment genbruger sin første lodtrækning på
      // hvert segment. Se rng.ts's segmentRngFor for hele kontrakten.
      rngFor: segmentRngFor(rngForFn, segmentIndex),
      rngForStage: rngForFn,
      orders: ownRace ? ownRaceOrders5574(ownRace, orders) : orders, // #5574
      jerseyLeaders: input.jersey_leaders ?? null,
      rulesRevision: hookRevision,
      // #5978: GC-konteksten naar KUN hooksene under orders_gc_v1. Udeladt
      // under den revision = "missing" (aerlig diagnose i mechanics/breakaway.ts).
      ...(hookRevision === "orders_gc_v1" ? { gcContext: input.gc_context ?? null } : {}),
      ...(mountainPhase ? { mountainSelectionPhase: mountainPhase } : {}),
      ...(rollingBreakawayV2For(v2Revision, route.profile_type) ? { rollingBreakawayV2: true as const } : {}),
      ...(ordersGcV3 ? { ordersGcV3: true as const } : {}),
      ...(sharedGroupTime ? { sharedGroupTime: { entryGroups: groupsBeforeTempo, incidentCursor: summitCursor, ...(timeModelV3 ? { timeModelGeneration: 3 as const } : {}), ...(mountainGapsV4 ? { mountainGapsV4: true as const } : {}) } } : {}),
      ...(onWheelAtStart ? { ownRidersOnWheel: onWheelAtStart } : {}),
      // #6363 (KUN s5_profiles_v1, slukket): S5-motorens finaler og sene angreb.
      ...(isS5ProfilesV1OrLater(rulesRevision) ? { s5ProfilesV1: true as const } : {}),
      // #6748 (KUN s5_profiles_v2, slukket): udbrudsopfoelgningen (breakaway.ts).
      ...(isS5ProfilesV2OrLater(rulesRevision) ? { s5ProfilesV2: true as const } : {}),
      ...(queenStageGap7236On(input) ? { queenStageGap7236: true as const } : {}), // #7236 (slukket)
      ...(input.split_attack_cause_7640 === true && isS5ProfilesV3OrLater(rulesRevision) ? { splitAttackCause7640: true as const } : {}), // #7640 (slukket)
      // #6804 (KUN s5_profiles_v3, slukket): udbrudspakken trin 2 (breakawayV3_6804.ts).
      // #6938 (KUN s5_profiles_v3, slukket): styrt-udgang pr. terraen (mechanics/incidents.ts).
      // #6937 (KUN s5_profiles_v3, slukket): bjergpoint i favoritgruppen + lead-outens pris.
      ...(isS5ProfilesV3OrLater(rulesRevision) ? { s5ProfilesV3: true as const } : {}),
      ...(dayForm6649On(input) ? { dayForm6649: true as const } : {}), // #6649
      ...(breakawayCurve6912On(input) ? { breakawayCurve6912: true as const } : {}), // #6912
      ...(lateCatch6912 && isS5ProfilesV3OrLater(rulesRevision) && lateCatch6912.profiles.includes(route.profile_type) && input.gc_context?.status !== "one_day" ? { lateCatch6912 } : {}),
      ...oneDayLeash6912For(input), // #6912 (slukket = udeladt)
      ...breakawayHold6912For(input), // #6912 (slukket = udeladt)
      ...(teamChase7730On(input) ? { teamChase7730: true as const } : {}), // #7730
      ...(hillyFinish8189On(input) ? { hillyFinish8189: true as const } : {}), // #8189 (slukket)
      ...(stagePlan || ownRace ? stagePlanTasksFor(follower) : {}), // #7380: runtimens opgave ved segmentets start
      ...(stagePlan && stagePlanHuntWindows7855(stagePlan) ? { stagePlanHuntWindows7855: stagePlanHuntWindows7855(stagePlan)! } : {}), // #7855 (slukket = udeladt)
      ...(stagePlan && stagePlanHuntTasks7855(stagePlan) ? { stagePlanHuntTasks7855: stagePlanHuntTasks7855(stagePlan)! } : {}), // #7855 valg A (slukket = udeladt)
    });

    // #8828: hele feltet kører til samme passage. M3 og M10 beholder den
    // oprindelige segmentnøgle, længde og det fælles uheldsloft.
    const passage = descentFinale8828(stagePlan, segment);
    // Et uheld koster det samme med, uden og efter en afvist finaleordre.
    const lineKm = passage?.km ?? round2(route.distance_km - STAGE_PLAN_FINAL_KM);
    const observeDescent = segment.kind === "descent" && input.attack_launch_8828 === true &&
      input.long_attack_7884 === true && isS5ProfilesV3OrLater(rulesRevision) &&
      (lineKm >= segment.from_km || isFinalKmBoundary7383(segment.from_km, lineKm)) && lineKm < segment.to_km;
    const observePoints = observeDescent && lineKm > segment.from_km &&
      inRacePassageWaypoints(route.waypoints, segment.from_km, lineKm).length > 0;
    let earlyPoints: EngineState["stage_passages"];
    let remaining = segment;
    let plan: DescentPlan8828 | undefined;
    let unsplit: ReturnType<typeof travel> | undefined;
    let terrain: ReturnType<typeof hooks.descent> | undefined;
    let pursuitAtPassage = false;
    const summit = segmentIndex === finishDescentIndex ? groupsBeforeTempo : undefined;
    // Begge uheldskilder trækker én gang på den fysiske nedkørsel. Kun de
    // efterfølgende bevægelser bruger de kortere intervaller mellem uheld.
    const rideDescent = (part: Segment, hits: DescentPlan8828["hits"], afterLaunch: boolean) => {
      let current = state;
      let seconds = frontElapsedSeconds;
      let from = part.from_km;
      let chaseFrom = part.from_km;
      let chaseGroups = current.groups;
      let chaseCursor = current.stage_incidents?.length ?? 0;
      let last: ReturnType<typeof travel> | undefined;
      const events: TimelineEvent[] = [];
      const move = (to: number, beforeHit = false) => {
        if (to <= from) return;
        const piece = { ...part, from_km: from, to_km: to };
        const ride = travel(current, seconds, piece, segmentIndex, follower, groupsBeforeTempo, afterLaunch, summitCursor);
        last = ride;
        // Kontakt ved udgangen giver først læ på det næste stykke.
        const team = (hooks.teamPlay ?? noopHook)({ ...ride.state, groups: current.groups }, { ...hookContext(ride), segment: piece });
        const paid = transferTeamWork8828(ride.state, team.state);
        current = summit ? carryDescentBook8828(paid, summit) : paid;
        seconds = ride.frontElapsedSeconds;
        events.push(...ride.events, ...team.events);
        // Uheldet ændrer bemandingen. De ryttere, der kørte frem til
        // uheldet, skal nå at betale for deres egne føringer før ændringen.
        if (beforeHit && segmentIndex > 0 && current.groups.some(g => g.kind === "breakaway")) {
          const base = hookContext(ride);
          const partial: SegmentHookContext = {
            ...base, segment: { ...piece, from_km: chaseFrom }, intermediateDescent8828: true,
            sharedGroupTime: { ...base.sharedGroupTime, entryGroups: chaseGroups, incidentCursor: chaseCursor },
          };
          const chase = follower
            ? chaseWithFollower8828(hooks.breakaway, current, partial, follower)
            : hooks.breakaway(current, partial);
          const contact = reconcileDescentCrossings(current.groups, chase.state, to, chase.events, true, ride.contactInterval);
          const { projection, merged, atPassage } = groupsAtDescentPoint8828(contact.state, seconds, to);
          seconds = projection.frontTimeSeconds;
          current = atPassage;
          events.push(...chase.events, ...contact.events);
          for (const merge of merged.merges) {
            if (retiredLeaveTimeline && isRetiredGroup({ rider_ids: merge.rider_ids }, current.riders)) continue;
            pushEvent(events, to, "group_merged", {
              group_id: merge.absorbed_group_id, into_group_id: merge.into_group_id, rider_ids: [...merge.rider_ids], exact_km: to,
            });
          }
          chaseFrom = to;
        }
        from = to;
      };
      for (const hit of hits) {
        move(hit.km, true);
        const result = applyHits8828(current, [hit], entrantsById, false, summit);
        const projection = projectRelativeArrivals(result.state.groups, seconds);
        seconds = projection.frontTimeSeconds;
        current = { ...result.state, groups: projection.groups, riders: applyGroupTimes(projection.groups, result.state.riders, seconds) };
        events.push(...result.events);
        if (hit.km === chaseFrom) {
          chaseGroups = current.groups;
          chaseCursor = current.stage_incidents?.length ?? 0;
        }
      }
      move(part.to_km);
      return { last, state: current, frontElapsedSeconds: seconds, events, chaseFrom, chaseGroups, chaseCursor };
    };
    if ((passage || observeDescent) && segment.kind === "descent") {
      const head = { ...segment, to_km: Math.max(segment.from_km, lineKm) };
      unsplit = travel(state, frontElapsedSeconds, segment, segmentIndex, follower);
      const before = hookContext(unsplit);
      plan = { hits: [], attacks: [] };
      const full = { ...before, descentPlan8828: plan };
      if (segment.technicality >= tuning.descent.minTechnicalityForAttack) {
        // Udtagelse og risiko må ikke afhænge af en senere opdeling. M3 ser
        // samme udelte rejsetid og loft som uden ordre. Kun ét udfald bruges.
        terrain = hooks.descent(unsplit.state, full);
      }
      hooks.incidents?.(terrain?.state ?? unsplit.state, full);
      const early = plan.hits.filter(hit => hit.km <= lineKm).sort((a, b) => a.km - b.km);
      // En spurt læser sin egen passage uden at bogføre arbejde eller sende
      // hændelser. Kun uheld og faktiske afsæt deler den bogførte jagt.
      const projectTo = (km: number) => {
        const atLine = rideDescent({ ...head, to_km: km }, early.filter(hit => hit.km <= km), false);
        const base = atLine.last && hookContext(atLine.last);
        const pursuit = base && atLine.chaseFrom < km && segmentIndex > 0 && atLine.state.groups.some(g => g.kind === "breakaway")
          ? hooks.breakaway(atLine.state, {
            ...base, segment: { ...head, from_km: atLine.chaseFrom, to_km: km }, intermediateDescent8828: true,
            sharedGroupTime: { ...base.sharedGroupTime, entryGroups: atLine.chaseGroups, incidentCursor: atLine.chaseCursor },
          }) : null;
        const contact = pursuit
          ? reconcileDescentCrossings(atLine.state.groups, pursuit.state, km, pursuit.events, true, atLine.last?.contactInterval)
          : { state: atLine.state, events: [] };
        const { projection, merged, atPassage } = groupsAtDescentPoint8828(contact.state, atLine.frontElapsedSeconds, km);
        return { atLine, pursuit, contact, projection, merged, atPassage };
      };
      const { atLine, pursuit, contact, projection, merged, atPassage } = projectTo(head.to_km);
      if (observePoints && hooks.passages) {
        earlyPoints = state.stage_passages;
        const kms = new Set(inRacePassageWaypoints(route.waypoints, segment.from_km, lineKm).map(w => w.km));
        let from = segment.from_km;
        for (const km of kms) {
          const point = km === lineKm ? atPassage : projectTo(km).atPassage;
          earlyPoints = hooks.passages({ ...point, stage_passages: earlyPoints },
            { ...before, segment: { ...head, from_km: from, to_km: km } }).state.stage_passages;
          from = km;
        }
      }
      if (stagePlan && passage && passage.prepare(atPassage)) {
        pursuitAtPassage = !!pursuit || atLine.chaseFrom > segment.from_km;
        const launch = stagePlanLaunch8828(stagePlan, atPassage, baseEntrantsById, segmentIndex, passage.km, projection.frontTimeSeconds);
        frontElapsedSeconds = projection.frontTimeSeconds;
        state = { ...atPassage, groups: launch.groups, riders: applyGroupTimes(launch.groups, atPassage.riders, frontElapsedSeconds) };
        if (summit) state = carryDescentBook8828(state, summit);
        const events = [...atLine.events, ...(pursuit?.events ?? []), ...contact.events];
        timeline.push(...events);
        noteSegmentEvents(events);
        for (const merge of merged.merges) {
          lastEmittedGap.delete(merge.absorbed_group_id);
          if (hiddenFromTimeline({ rider_ids: merge.rider_ids })) continue;
          pushEvent(timeline, passage.km, "group_merged", {
            group_id: merge.absorbed_group_id, into_group_id: merge.into_group_id, rider_ids: [...merge.rider_ids],
          });
        }
        placeEvents(segment.from_km, passage.km, atPassage.groups);
        if (passage.km > segment.from_km) {
          groupSnapshots.push(buildGroupSnapshot(passage.km, atPassage.groups));
          snapshotFrontSeconds.push(frontElapsedSeconds);
        } else if (segmentIndex === segments.length - 1) lastSegmentEntryGroups = state.groups;
        timeline.push(...launch.events);
        segmentEventStart = timeline.length;
        entryFrontSeconds = frontElapsedSeconds;
        entryGroupsForPlace = state.groups;
        follower = launch.follower;
        entrantsById = withOwnRace(stagePlanEntrants(stagePlan, baseEntrantsById));
        if (follower) entrantsById[follower] = { ...entrantsById[follower], effort: TASK_EFFORT.follow_moves };
        remaining = { ...segment, from_km: passage.km };
      }
    }
    // Uden afsæt ændres hverken rutens grænser eller antallet af
    // målepunkter. Uheld afbryder stadig hjælpen på selve uheldsstedet.
    const tail = remaining !== segment && plan
      ? rideDescent(remaining, plan.hits.filter(hit => hit.km > remaining.from_km).sort((a, b) => a.km - b.km), true)
      : plan?.hits.length ? rideDescent(segment, [...plan.hits].sort((a, b) => a.km - b.km), false) : undefined;
    const ride = tail?.last ? { ...tail.last, ...tail } : unsplit ?? travel(state, frontElapsedSeconds, segment, segmentIndex, follower);
    const { dtFront, contactInterval } = ride;
    state = ride.state;
    frontElapsedSeconds = ride.frontElapsedSeconds;
    timeline.push(...ride.events);
    noteSegmentEvents(ride.events);

    const ctx = hookContext(ride);
    const partCtx = remaining === segment ? ctx : { ...ctx, segment: remaining,
      sharedGroupTime: { ...ctx.sharedGroupTime, entryGroups: entryGroupsForPlace, incidentCursor: state.stage_incidents?.length ?? 0 } };
    const acceptMovement = (result: {state: EngineState; events: TimelineEvent[]}) => {
      state = result.state;
      timeline.push(...result.events);
      noteSegmentEvents(result.events);
      if (sharedGroupTime) {
        const committed = projectRelativeArrivals(state.groups, frontElapsedSeconds);
        frontElapsedSeconds = committed.frontTimeSeconds;
        state = {...state, groups: committed.groups, riders: applyGroupTimes(committed.groups, state.riders, committed.frontTimeSeconds)};
      }
    };
    // M16 (#4246): holdspillet koeres FOERST blandt hooksene — umiddelbart
    // efter fysiologi-tick'et og gap-bogfoeringen, og FOER terraen-selektionen.
    // Raekkefoelgen er hele pointen: hjaelperen betaler for det arbejde der
    // lige er tikket, og klatre-/brostens-selektionen laeser derefter den
    // reserve holdarbejdet efterlod — praecis som i v3, hvor work-cost og
    // kaptajn-beskyttelse hoerer til SAMME etapes opgoer. Ikke kind-gated:
    // holdarbejde er ambient (som M10's uheld), en hjaelper traekker paa flad
    // vej saavel som op ad bakke.
    //
    // Hooket er VALGFRIT (types.ts): et hook-saet uden `teamPlay` koerer
    // etapen helt uden holdspil — den gamle F2-adfaerd, uaendret. Det samme
    // gaelder enhver startliste uden `team_id` (mechanics/teamPlay.ts's
    // hoved): mekanikken er da en eksakt no-op.
    if (!tail) {
      const result = (hooks.teamPlay ?? noopHook)(state, partCtx);
      acceptMovement(result);
    }

    let climbSplits: ReturnType<typeof segmentSplitsFromEvents> = []; // #6440
    // #7383 (slukket): en delt stigning/sektor er EEN selektion, ved halen, paa hele stykket og
    // med indsatsen fra den laengste del (adapters/finalKmBoundary7383.ts).
    const terrainPiece = finalKmTerrainPiece7383(segment);
    if (terrainPiece?.part === "head") terrainHeadEntrants7383 = entrantsById;
    const terrainCtx = terrainPiece?.part === "tail" ? { ...ctx, segment: terrainPiece.whole, entrants: terrainPiece.headLonger ? terrainHeadEntrants7383 ?? ctx.entrants : ctx.entrants } : ctx;
    if (terrainPiece?.part === "head") {
      // #7383: hovedet af en delt stigning/sektor (selektionen sker ved halen).
    } else if (segment.kind === "climb") {
      const result = hooks.climbSelection(state, terrainCtx);
      acceptMovement(result);
      if (timeModelV3) climbSplits = segmentSplitsFromEvents(result.events); // #6440: foelger kilden gennem M5
    } else if (segment.kind === "descent") {
      if (terrain && plan && tail) {
        acceptMovement(finishDescent8828(state, plan, groupsBeforeTempo, segment.from_km, segment.to_km, segmentIndex === finishDescentIndex));
      } else if (terrain) {
        acceptMovement({ ...terrain, state: transferTeamWork8828(terrain.state, state) });
      } else if (tail && summit) {
        // Den ikke-tekniske nedkørsel har allerede bogført alle delstræk.
        const result = hooks.descent(state, ctx);
        acceptMovement({ ...result, state: { ...result.state, finish_descent_regroup: state.finish_descent_regroup } });
      } else {
        acceptMovement(hooks.descent(state, ctx));
      }
    } else if (segment.kind === "cobbles") {
      // M8 (#3855-wiring): brosten-/grus-sektor. Samme plads i loopet som M2/M3
      // — dagens terraen-selektion sker FOER udbruds-hooket og finalen, saa et
      // brostens-split er med i det billede M5/M4 arbejder videre paa. Grus-
      // sektorer ER cobbles-segmenter (RACE_ENGINE_RULES §2b), saa denne gren
      // daekker begge underlag.
      const result = (hooks.cobbles ?? noopHook)(state, terrainCtx);
      acceptMovement(result);
    }

    // M5 (#4615): udbrud v2 koeres paa HVERT segment — formation paa det
    // foerste, jagt-fremdrift paa de oevrige. Placeret EFTER climb/descent (saa
    // selektionen paa dagens terraen allerede har fundet sted) og FOER finale-
    // hooket (saa M4 ser det korrekte frontgruppe-billede naar en overlevet
    // udbryder skal placeres) — praecis den raekkefolge breakaway.ts's egen
    // wiring-note foreskriver.
    {
      const groupsBeforePursuit = state.groups;
      const frontBeforePursuit = frontElapsedSeconds; // #6440
      const chaseCtx = tail && tail.chaseFrom > remaining.from_km
        ? { ...partCtx, segment: { ...remaining, from_km: tail.chaseFrom },
          sharedGroupTime: { ...partCtx.sharedGroupTime, entryGroups: tail.chaseGroups, incidentCursor: tail.chaseCursor } }
        : pursuitAtPassage ? partCtx : ctx;
      const result = follower
        ? chaseWithFollower8828(hooks.breakaway, state, chaseCtx, follower)
        : hooks.breakaway(state, chaseCtx);
      acceptMovement(result);
      // #6440 (KUN official_times_v3): de afsatte foelger kilde-gruppen, naar M5 flytter den frem (groups.carrySplitsWithSourceAdvance).
      if (climbSplits.length > 0) acceptMovement({ state: { ...state, groups: carrySplitsWithSourceAdvance({ before: groupsBeforePursuit, beforeFrontSeconds: frontBeforePursuit, after: state.groups, afterFrontSeconds: frontElapsedSeconds, splits: climbSplits }) }, events: [] });
      if (descentCrossings) {
        const contact = reconcileDescentCrossings(groupsBeforePursuit, state, segment.to_km, result.events, sharedGroupTime, contactInterval);
        state = contact.state;
        timeline.push(...contact.events);
        noteSegmentEvents(contact.events);
      }
    }

    if (ownRace && !plan) noteBeforeIncidents5574(ownRace, state); // #5574: hvem sad hos kaptajnen lige foer uheldene

    // M10 (#2944): incidents-trappen koeres paa HVERT segment — et uheld er
    // ambient og hoerer ikke til én terraen-type. Placeringen er bevidst:
    //   EFTER M2/M3/M5, saa dagens selektion og udbruddet allerede har formet
    //   grupperne (et uheld rammer den gruppe rytteren FAKTISK er i), og
    //   FOER M4/finale-hooket, saa et styrt paa sidste segment tager rytteren
    //   ud af frontgruppen INDEN spurten gøres op — praecis som i virkeligheden.
    //   FOER merge-trinnet, saa uheldets solo-gruppe gaar gennem samme
    //   merge-regel som alle andre splits i segmentet. Den smelter IKKE
    //   tilbage i sin egen gruppe samme segment: det mindst mulige tidstab i
    //   mechanics/incidents.ts (bunden af de tidstabs-intervaller
    //   INCIDENTS_EXTRA_TUNING giver, inkl. hjaelper-faktoren) ligger over
    //   `tuning.groups.mergeThresholdSeconds`. Den kan kun smelte sammen med
    //   en ANDEN gruppe, der i forvejen ligger inden for merge-graensen af
    //   dens nye tid (#5579 rettede en kommentar der paastod det modsatte).
    // Hooket er VALGFRIT (types.ts): et hook-saet uden `incidents` koerer
    // etapen helt uden uheld — det er den gamle F2-adfaerd, uaendret.
    if (plan) {
      if (!tail) acceptMovement(applyHits8828(state, plan.hits.filter(hit => !hit.descent), ctx.entrants, true));
    } else if (hooks.incidents) {
      const result = hooks.incidents(state, ctx);
      acceptMovement(result);
    }

    // M9 (#2770/#2413): passager (bjergtoppe + indlagte spurter). Kaldes paa
    // HVERT segment — et vejpunkt kan ligge paa et hvilket som helst terraen.
    // Placeringen er bevidst SIDST i segmentets mekanik-raekke, lige foer
    // finalen: passagen skal opgoeres paa det gruppe-billede dagens selektion,
    // udbruddet og uheldene rent faktisk har efterladt ved linjen. Hooket
    // roerer aldrig state.riders/state.groups — det tilfoejer kun passager, saa
    // det kan hverken flytte en tid eller en placering.
    {
      if (earlyPoints) state = { ...state, stage_passages: earlyPoints };
      const pointsCtx = observePoints ? { ...partCtx, segment: { ...segment, from_km: lineKm } } : partCtx;
      const result = (hooks.passages ?? noopHook)(state, pointsCtx);
      acceptMovement(result);
    }

    const isLastSegment = segmentIndex === segments.length - 1;
    if (isLastSegment) {
      // M3-angreb paa selve finale-segmentet giver angrebsgruppen negativt gap
      // (den rykker FORAN kildegruppens 0). Finale-opgoerets frontPool-filter
      // (gap_seconds === 0) kraever rebaseline FOER kaldet — ellers falder
      // angriberne ud af opgoerelsen (fundet af golden fixture 4, 21/8).
      if (sharedGroupTime && state.groups.length > 0) {
      frontElapsedSeconds += Math.min(...state.groups.map(group => group.gap_seconds));
    }
    state = { ...state, groups: rebaselineGroups(state.groups) };
      const preFinaleGroups = state.groups;
      const planFinale = stagePlan ? advanceStagePlanAtFinish(stagePlan, { state, segment, entrants: baseEntrantsById }) : null; // #7333
      if (planFinale) timeline.push(...planFinale.events);
      if (ownRace) timeline.push(...finishOwnRace5574(ownRace, state, segment.to_km)); // #5574
      // #9895 (slukket = udeladt): opgaverne EFTER finaleskiftet, ikke dem fra segmentets start.
      const captain9895 = captainBunchSprint9895On(input) ? { captainBunchSprint9895: { tasks: plannedTasks(follower) ?? {} } } : null;
      const result = hooks.finale(state, planFinale || captain9895 ? { ...ctx, ...(planFinale ? { entrants: withOwnRace(planFinale.entrants) } : {}), ...captain9895 } : ctx);
      acceptMovement(result);
      finaleTrace = { entryGroups: lastSegmentEntryGroups, preFinaleGroups, postFinaleGroups: state.groups };
    }
    if (sharedGroupTime && state.groups.length > 0) {
      frontElapsedSeconds += Math.min(...state.groups.map(group => group.gap_seconds));
    }
    state = { ...state, groups: rebaselineGroups(state.groups) };

    // 4b. Sammensmelt grupper der er kommet inden for merge-taerskel.
    const preMergeGroups = state.groups;
    const baseMerge = mergeGroupsDetailed(state.groups, sharedGroupTime ? GROUP_CLOCK_CONTACT_EPSILON : tuning.groups.mergeThresholdSeconds);
    // #5813: afhaengte halegrupper samles i én grupetto (se tailGrupettoMerge).
    const tailMerge = sharedGroupTime ? {groups:baseMerge.groups,merges:[] as GroupMerge[]} : tailGrupettoMerge(baseMerge.groups, segment.kind, isLastSegment);
    const mergedGroups = tailMerge.groups;
    // #4971: en kaede peger altid paa det id gruppen FAKTISK baerer i
    // snapshottet. Blev en gruppe, som den almindelige merge lige har samlet,
    // selv opslugt af grupettoen, peger dens merges videre til grupettoen.
    const tailInto = new Map(tailMerge.merges.map((m) => [m.absorbed_group_id, m.into_group_id]));
    const merges = [
      ...baseMerge.merges.map((m) => (tailInto.has(m.into_group_id) ? { ...m, into_group_id: tailInto.get(m.into_group_id)! } : m)),
      ...tailMerge.merges,
    ];
    // #6199: kohortelinjen foelger den samlede linjes id gennem det generiske merge.
    const cohortsAfterMerge = sharedGroupTime ? mergedSharedCohorts(state.shared_grupetto_groups, state.groups, merges) : state.shared_grupetto_groups;
    state = { ...state, groups: mergedGroups, km: segment.to_km, ...(sharedGroupTime ? {riders:applyGroupTimes(mergedGroups,state.riders,frontElapsedSeconds)} : {}),
      ...(cohortsAfterMerge !== state.shared_grupetto_groups ? {shared_grupetto_groups: cohortsAfterMerge} : {}) };
    if (tail && state.incident_chasers) {
      state = { ...state, incident_chasers: resolveIncidentChasers(mergedGroups, state.riders, state.incident_chasers).chasers };
    }
    if (!sharedGroupTime) frontElapsedSeconds += dtFront;

    // 4c (#4971). Merget er et REELT gruppeskift, og indtil nu var det TAVST:
    // en mekanik kunne emittere `peloton_splits` til fx `chase-1000`, hvorefter
    // merge-trinnet i SAMME segment foldede den gruppe tilbage i `peloton-0` —
    // og tidslinjens sidste udsagn om de ryttere pegede derefter paa et
    // gruppe-id der aldrig optraeder i noget snapshot (CodeRabbit paa PR #4971,
    // golden fixture bjerg-selektion km 65: r04/r05). Snapshots er sandheden om
    // segment-state; eventet er nu tvunget til at foelge med.
    //
    // `breakaway_caught` (M5, mechanics/breakaway.ts) daekker det SPECIFIKKE
    // tilfaelde "jagten lukkede hullet til et udbrud" og emitteres FOER merget
    // paa jagt-modellens egne praemisser. `group_merged` er den generelle,
    // state-afledte kvittering: den siger kun HVEM der endte HVOR, uden
    // aarsag — aarsagen ejes af den mekanik der flyttede gappet.
    //
    // #7639 (KUN s5_profiles_v3): en udgaaet rytters solo-gruppe (isRetiredGroup) er ude af loebet.
    // Den bliver i motorens state og snapshots (uaendret resultat), men
    // tidslinjen naevner ham ikke efter uheldet: intet gap_update, intet merge
    // og aldrig som jagtgruppe. Kun tidslinje-events; ingen tid eller gruppe
    // aendres.
    for (const merge of merges) {
      lastEmittedGap.delete(merge.absorbed_group_id);
      if (hiddenFromTimeline({ rider_ids: merge.rider_ids })) continue;
      pushEvent(timeline, segment.to_km, "group_merged", {
        group_id: merge.absorbed_group_id,
        into_group_id: merge.into_group_id,
        rider_ids: [...merge.rider_ids],
      });
    }

    const timelineGroups = mergedGroups.filter((g) => !hiddenFromTimeline(g));
    for (const g of timelineGroups) {
      if (pursuitSamples && isPursuedEscape(g)) {
        const chase = findChaseGroup(timelineGroups, g);
        if (chase) {
          const sep = round2(chase.gap_seconds - g.gap_seconds);
          const prev = lastEmittedSeparation.get(g.id);
          if (!prev || prev.chaseId !== chase.id || Math.abs(sep - prev.sep) >= tuning.groups.gapUpdateThresholdSeconds) {
            pushEvent(timeline, segment.to_km, "gap_update", { group_id: g.id, gap_seconds: round2(g.gap_seconds), chase_group_id: chase.id, separation_seconds: sep });
            lastEmittedSeparation.set(g.id, { sep, chaseId: chase.id });
            lastEmittedGap.set(g.id, g.gap_seconds);
            continue;
          }
        }
      }
      if (g.gap_seconds === 0) continue;
      const last = lastEmittedGap.get(g.id);
      if (last === undefined || Math.abs(g.gap_seconds - last) >= tuning.groups.gapUpdateThresholdSeconds) {
        pushEvent(timeline, segment.to_km, "gap_update", { group_id: g.id, gap_seconds: round2(g.gap_seconds) });
        lastEmittedGap.set(g.id, g.gap_seconds);
      }
    }
    // #6814: et hentet udbrud findes ikke laengere efter merget, saa dets sidste
    // jagt-punkt kommer fra motorens egen indhentning i segmentet: samme
    // jagtgruppe som breakaway_caught og afstand 0 (hullet er lukket). Kun for et
    // udbrud der allerede har jagt-punkter. Gab til fronten = jagtgruppens.
    if (pursuitSamples) {
      for (const caught of timeline.slice(segmentEventStart)) {
        if (caught.type !== "breakaway_caught") continue;
        const escapeId = caught.params?.group_id;
        const chaseId = caught.params?.chase_group_id;
        if (typeof escapeId !== "string" || typeof chaseId !== "string" || !lastEmittedSeparation.has(escapeId)) continue;
        if (mergedGroups.some((g) => g.id === escapeId && isPursuedEscape(g))) continue; // stadig et udbrud: punktet ovenfor gaelder
        const chase = mergedGroups.find((g) => g.id === chaseId) ?? preMergeGroups.find((g) => g.id === chaseId);
        if (chase) pushEvent(timeline, segment.to_km, "gap_update", { group_id: escapeId, gap_seconds: round2(chase.gap_seconds), chase_group_id: chaseId, separation_seconds: 0 });
        lastEmittedSeparation.delete(escapeId);
      }
      // Udbrud der er forsvundet uden indhentning (fx slaaet sammen med et andet udbrud).
      for (const id of [...lastEmittedSeparation.keys()]) {
        if (!mergedGroups.some((g) => g.id === id && isPursuedEscape(g))) lastEmittedSeparation.delete(id);
      }
    }

    // #6199 (KUN official_times_v2): a regroup inside the break is not a catch,
    // and every event of the segment gets its exact place (exactPlace.ts).
    placeEvents(remaining.from_km, segment.to_km, mergedGroups);

    // 5. Snapshot pr. segment (beslutning 20).
    groupSnapshots.push(buildGroupSnapshot(segment.to_km, mergedGroups));
    snapshotFrontSeconds.push(frontElapsedSeconds); // #8737: tal laeses, intet skrives
    // #8824: dalens arbejde sker kun på flade og let kuperede stykker. De deles aldrig, så stykket har én kørsel.
    if (evidence && ride.valleyWork8824) {
      const { chases, workedAtFront, ridersBeforeTick } = ride.valleyWork8824;
      const observation = chaseEvidence8824({
        segment, segmentIndex, chases, workedAtFront, entrants: entrantsById,
        entry: { groups: entryGroupsForPlace.filter(g => !isRetiredGroup(g, ridersBeforeTick)), frontSeconds: entryFrontSeconds },
        exit: { groups: timelineGroups, frontSeconds: frontElapsedSeconds },
      });
      if (observation) evidence.push(observation);
    }
  }

  // Tid-tildeling: rent gruppe-princip (mor-spec SS3.2).
  state = { ...state, riders: applyGroupTimes(state.groups, state.riders, frontElapsedSeconds) };
  if (stagePlan) state = { ...state, stage_plan_efforts: stagePlanFinalEfforts(stagePlan), stage_plan_load_efforts: stagePlanLoadEfforts(stagePlan) }; // #7003: juryen + traetheden
  if (ownRace) { // #5574
    const efforts = ownRaceEfforts5574(ownRace, baseEntrantsById, { final: state.stage_plan_efforts, load: state.stage_plan_load_efforts });
    if (efforts) state = { ...state, stage_plan_efforts: efforts.final, stage_plan_load_efforts: efforts.load };
  }
  if (dayForm6649On(input)) timeline.push(...dayForm6649Events(startlist, route, seed, tuning)); // #6649: "havde en daarlig dag", ved maal

  return { state, timeline, groupSnapshots, finaleTrace, snapshotFrontSeconds, ...(evidence ? { chaseEvidence8824: evidence } : {}) };
}
