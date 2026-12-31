import { GROUP_CLOCK_CONTACT_EPSILON, physicalLineSeconds, pointDelaysSince, remainingClosureSeconds } from "./groupClock.ts";
// backend/lib/engine/v4/finale.ts
// Race Engine v4 F2 (#4030): M4 - punch-finale + placerings-opgoer i frontgruppen.
// SSOT: docs/superpowers/specs/2026-08-21-race-engine-v4-f2-core-design.md §4
// ("Finalen (M4)"). Mor-spec: 2026-08-20-race-engine-v4-intra-stage-design.md
// §3.2 (gruppe-tid-princip) + §4 M4 (ejer-godkendt scope).
//
// Fixer #3965 strukturelt ("foerste mand over toppen vinder naesten aldrig"):
// forspringet en rytter/gruppe baerer over etapens sidste segment (carriedGapSeconds
// = gruppens gap_seconds ved hook-kald, allerede akkumuleret af segmentLoop's
// generiske tempo-/gap-bogfoering over HELE finale-segmentet) staar ved magt
// MEDMINDRE en eksplicit, maalbar jagt-mekanik (chasePower/reserve > leadDefend/
// reserve, skaleret over rest-km) lukker den. Reserven (W') taeller eksplicit med
// paa begge sider — en forspringsrytter der stadig har krudt tilbage er sværere
// at indhente end en der er koert traet.
//
// REN — ingen import fra oevrigt backend, ingen IO/Date/Math.random. rng bruges
// KUN via ctx.rngFor (seedet, per-rytter-hash). Muterer aldrig input-state.

import type {
  AbilityKey,
  EffortLevel,
  Entrant,
  EngineState,
  FinaleHook,
  FinaleType,
  ProfileType,
  RaceGroup,
  RiderState,
  Segment,
  SegmentHookContext,
  SegmentKind,
  SegmentHookResult,
  TimelineEvent,
} from "./types.ts";
import { EFFORT_GAIN_EXTRA_TUNING, FINALE_EXTRA_TUNING, LEADOUT_EXTRA_TUNING } from "./tuning.ts";
import { captainSprintJudge9895 } from "./mechanics/captainSprint9895.ts"; // #9895
import { applyLeadoutDeliveryCost, applyLeadoutScoreBonuses, parseLeadoutOrders } from "./mechanics/leadout.ts";
import { cobbledFinaleDemandVector } from "./mechanics/cobbles.ts";
import { GC_CAPTAIN_ROLE, gcCaptainRollInApplies, rollInGcCaptainsOnBunchSprint } from "./mechanics/pointsJersey2757.ts";
import { classifyRoadWinType } from "./winType.ts";
import { isRetiredGroup, mergedPhysicalGroup, mergedSharedCohorts } from "./groups.ts";
import type { GroupMerge } from "./groups.ts";
import { climbTimeSeconds, finishDescentIndexFor, finishDescentRemainingCapSeconds, TIME_MODEL_V3_TUNING, timeModelTuningFor } from "./mechanics/timeModel.ts";
import { s5FinaleDemandVector } from "./s5Profiles.ts";
import { finishCatchPlaces6912 } from "./mechanics/lateCatch6912.ts"; // #6912
import { hillyFinish8189Demand } from "./mechanics/hillyFinish8189.ts"; // #8189
import { dayForm6649FinaleScale } from "./mechanics/dayForm6649.ts"; // #6649
import { S5_PROFILES_TUNING } from "./tuning.ts";
import { compareIds } from "../../compareIds.ts";

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Ability-vaerdier er 0-99 (abilityRegistry-skala) — samme normalisering som
// physiology.ts's normAbility (dupliceret lokalt: physiology.ts eksporterer den
// ikke, og finale.ts maa ikke aendre physiology.ts for at faa den eksponeret).
function normAbility(v: number | undefined): number {
  return clamp(Number(v) || 0, 0, 99) / 99;
}

// Fallback-demandvektor naar route.finale_type er null/ukendt (§4-tabellen i
// tuning.ts daekker de kendte FinaleType-vaerdier; finale.ts skal stadig kunne
// afgoere en placering paa en etape uden finale_type-klassifikation).
const DEFAULT_DEMAND_VECTOR: Partial<Record<AbilityKey, number>> = {
  tempo: 0.3,
  endurance: 0.3,
  tactics: 0.2,
  positioning: 0.2,
};

// ── Massefinale-klassifikation (#4615) ────────────────────────────────────────
// Finaler hvor hele den ankomne pulje krydser stregen sammen og derfor deler
// vindertiden. De oevrige finale-typer (long_climb, punch, descent, breakaway,
// solo_tt) er selektive: dér er tidsforskellene inden for frontpuljen ægte.
// #6363 (S5): flad spurt og stigende spurt er samlede feltopgoer. De to navne
// findes kun under s5_profiles_v1 (aeldre revisioner ser de gamle, s5Profiles.ts).
const MASS_FINISH_FINALE_TYPES: ReadonlySet<FinaleType> = new Set(["bunch_sprint", "reduced_sprint", "flat_sprint", "uphill_sprint"]);
// Fallback naar etapen ikke er finale-klassificeret: en flad/kuperet etape
// ankommer stadig samlet. Bevidst konservativ — alt andet regnes som selektivt.
const MASS_FINISH_PROFILE_TYPES: ReadonlySet<ProfileType> = new Set(["flat", "rolling"]);

/** Er dagens finale et samlet feltopgoer? Eksporteret for direkte kontrakt-tests. */
export function isMassFinishRoute(route: { finale_type: FinaleType | null; profile_type: ProfileType }): boolean {
  if (route.finale_type) return MASS_FINISH_FINALE_TYPES.has(route.finale_type);
  return MASS_FINISH_PROFILE_TYPES.has(route.profile_type);
}

/**
 * #6648 (KUN s5_profiles_v1): varigheden (s) af den afgoerende indsats paa
 * finalesegmentet: segmentet i referencefart, paa en stigning stigningens egen fart
 * (mechanics/timeModel.ts climbTimeSeconds, samme fart som klatre-selektionen bruger),
 * hoejst `maxEffortSeconds` (en mur eller bakke er kort). Eksporteret for kontrakt-tests.
 */
export function finishEffortSeconds(
  segment: Segment,
  baseSpeedKmh: Readonly<Record<SegmentKind, number>>,
  maxEffortSeconds = Infinity,
): number {
  const km = Math.max(0, (Number(segment.to_km) || 0) - (Number(segment.from_km) || 0));
  const speed = baseSpeedKmh[segment.kind];
  const seconds = segment.kind === "climb"
    ? climbTimeSeconds(segment.avg_gradient, km)
    : speed > 0 ? (km / speed) * 3600 : 0;
  const cap = Number.isFinite(maxEffortSeconds) ? Math.max(0, maxEffortSeconds) : Infinity;
  return Math.min(seconds, cap);
}

/**
 * #6648 (KUN s5_profiles_v1): en rytters tidstab (s) til vinderen i maal: score-afstanden
 * x det relative fartab pr. score-enhed x den afgoerende indsats' varighed. 0 ved 0
 * afstand og monotont ikke-faldende i afstanden og indsatsen, saa en hoejere score aldrig
 * giver et stoerre tab (raekkefoelgen er scorens). Intet fast trin, ingen jitter: hele
 * spredningen kommer af evneforskellen paa dagen og hvor lang den afgoerende indsats er.
 */
export function s5FinishGapSeconds(scoreDeficit: number, effortSeconds: number, lossPerScoreUnit: number): number {
  const deficit = Number.isFinite(scoreDeficit) ? Math.max(0, scoreDeficit) : 0;
  const effort = Number.isFinite(effortSeconds) ? Math.max(0, effortSeconds) : 0;
  const loss = Number.isFinite(lossPerScoreUnit) ? Math.max(0, lossPerScoreUnit) : 0;
  return round2(deficit * loss * effort);
}

/**
 * Ruter hvor feltets ANTAL taeller i finale-jagten (#4914): en massefinale paa
 * flad/rullende profil. Lae konverterer antal til fart netop dér (samme
 * terraen-logik som GROUP_DRAFT_EXTRA_TUNING paa segment-fart-siden), og det er
 * dér felt-sammenhaengs-ankeret maales. En massespurt paa kuperet/brosten
 * (`hilly/reduced_sprint`, `cobbles/reduced_sprint`) er bevidst UDE: dér er
 * selektionen ægte, og både brosten- og kuperet-ankrene er kalibreret paa den
 * rene evne-baserede jagt.
 */
const BUNCH_CATCH_PROFILE_TYPES: ReadonlySet<ProfileType> = new Set(["flat", "rolling"]);

/** Taeller feltets antal i finale-jagten paa denne rute? Eksporteret for kontrakt-tests. */
export function isBunchCatchRoute(route: { finale_type: FinaleType | null; profile_type: ProfileType }): boolean {
  return isMassFinishRoute(route) && BUNCH_CATCH_PROFILE_TYPES.has(route.profile_type);
}

/**
 * Antals-skaleret opsamlings-vindue (#4914): hvor stort et forspring feltet kan
 * hente i finalen, givet hvor mange flere de er end gruppen foran. Logaritmisk
 * optrapning til `bunchCatchMaxSeconds` ved `bunchCatchNumbersReferenceRatio`
 * gange saa mange jagende som flygtende; 0 naar jagtgruppen ikke er stoerre end
 * fronten (et lige stort felt har ingen antals-fordel at haente).
 *
 * Eksporteret for direkte enheds-test af monotonien (flere jagende => aldrig et
 * mindre vindue) — den er selve garantien for at leddet ikke straffer styrke:
 * det giver feltet dets antal, det traekker aldrig fra udbruddets evne.
 */
export function bunchCatchWindowSeconds(
  chaseCount: number,
  defenderCount: number,
  maxSeconds: number,
  referenceRatio: number,
): number {
  if (chaseCount <= 0 || defenderCount <= 0) return 0;
  if (referenceRatio <= 1) return 0;
  const ratio = chaseCount / defenderCount;
  if (ratio <= 1) return 0;
  const advantage = clamp(Math.log2(ratio) / Math.log2(referenceRatio), 0, 1);
  return Math.max(0, maxSeconds) * advantage;
}

/**
 * Er denne jagtgruppe "feltet" (#4914, code-review-fund CodeRabbit)? Antals-
 * vinduet ovenfor bygger paa at en STOR klump kan skifte foering hele vejen
 * ind; en lille gruppe kan matematisk naa referenceforholdet mod en endnu
 * mindre forsvarer uden at have den fordel overhovedet.
 *
 * Gaten er STOERRELSE, ikke `group.kind`: `splitKindFor` (climbSelection.ts,
 * cobbles.ts) doeber ethvert fler-rytter-split fra en peloton "gruppetto"
 * uanset stoerrelse, saa navnet siger intet om hvorvidt gruppen er feltet — en
 * 113-mands "gruppetto" er feltet, en 6-mands "peloton" er det ikke (maalt 7/9,
 * se tuning.ts's bunchCatch-kommentar). Formen er M15's:
 * `max(minRiders, minFieldFraction * fieldSize)`, saa et lille felt ikke goer
 * enhver klump til feltet. Eksporteret for direkte enheds-test.
 */
export function isBunchSizedChaseGroup(
  chaseCount: number,
  fieldSize: number,
  minFieldFraction: number,
  minRiders: number,
): boolean {
  if (chaseCount <= 0 || fieldSize <= 0) return false;
  return chaseCount >= Math.max(minRiders, minFieldFraction * fieldSize);
}

/**
 * #6073: hvilken finale feltet BAG et udbrud koerer paa en etape med
 * finale_type "breakaway". Udbrudsfinalens demand (aggression, tempo,
 * udholdenhed, taktik) beskriver flugten, ikke hvordan feltet afgoer de
 * oevrige placeringer: det spurter, puncher eller klatrer paa terraenet.
 * Profil -> terraenets afgoerende evne foelger korrelationsankerets kort
 * (replay5957.mjs RELEVANT_ABILITY): rullende og kuperet = punch. null =
 * etapen er ikke en udbrudsfinale, eller profilen har ingen feltfinale.
 */
const FIELD_FINALE_BY_PROFILE: Partial<Record<ProfileType, FinaleType>> = {
  flat: "bunch_sprint",
  rolling: "punch",
  hilly: "punch",
  // #6363: mellembjerg naar aldrig hertil (s5Profiles.ts koerer det i terraen-bucketen); raekken er defensiv.
  medium_mountain: "punch",
  classic: "punch",
  mountain: "long_climb",
  high_mountain: "long_climb",
  cobbles: "reduced_sprint",
  gravel: "reduced_sprint",
};

export function fieldFinaleTypeBehindBreakaway(route: { finale_type: FinaleType | null; profile_type: ProfileType }): FinaleType | null {
  if (route.finale_type !== "breakaway") return null;
  return FIELD_FINALE_BY_PROFILE[route.profile_type] ?? null;
}

/** #6073: dagens udbrud ved finalen (samme definition som groups.ts's escapeGroupOf). */
export function isEscapeGroup(group: Pick<RaceGroup, "kind" | "origin">): boolean {
  return group.origin === "breakaway" && (group.kind === "breakaway" || group.kind === "solo");
}

// Kollektiv "flugt"-evne: staying-power til at forsvare et forspring.
const FLIGHT_KEYS: AbilityKey[] = ["tempo", "endurance", "durability"];
// Kollektiv "jagt"-evne: villighed/kapacitet til at lukke et hul.
const CHASE_KEYS: AbilityKey[] = ["tempo", "endurance", "aggression"];

/**
 * Ren evne-vaegtet placerings-score for ÉN rytter (eksporteret for property-
 * testbarhed, jf. designdoc §4's monotoni-krav): summen af demandVector[key] *
 * normAbility(abilities[key]) for alle noegler i vektoren, plus en vaegtet bonus
 * for egen W'-reserve. Alle vaegte i demandVector/wprimeReserveWeight er >= 0
 * (tuning.ts), saa scoren er per konstruktion monotont ikke-faldende i enhver
 * enkelt evne/reserve isoleret betragtet — det er selve monotoni-garantien,
 * ikke en efterfoelgende guard.
 */
export function computeFinaleAbilityScore(
  abilities: Record<AbilityKey, number>,
  wprimeReserveFraction: number,
  demandVector: Partial<Record<AbilityKey, number>>,
  wprimeReserveWeight: number,
  effort: EffortLevel | undefined = undefined,
  dayform = 0,
  dayformScoreWeight = 0,
  dayformScoreClamp = 0.1,
  modifierScale = 1,
): number {
  const sum = finaleAbilityTerm(abilities, demandVector);
  const reserve = clamp(wprimeReserveFraction, 0, 1);
  const formBound = Number.isFinite(dayformScoreClamp) ? Math.max(0, dayformScoreClamp) : 0;
  const form = Number.isFinite(dayform) ? clamp(dayform, -formBound, formBound) : 0;
  const formWeight = Number.isFinite(dayformScoreWeight) ? Math.max(0, dayformScoreWeight) : 0;
  // Samme forskydning for alle koerende ryttere bevarer deres indbyrdes
  // dagsform-forskelle. Grupetto faar hverken forskydningen eller dagsformen.
  const formTerm = effort === "grupetto" ? 0 : formWeight * (form + formBound);
  // #5957: reserve, dagsform og indsats er dagens MODIFIKATORER af rytterens
  // finale-evne, ikke en evne i sig selv: de virker som et praestations-
  // tillaeg oven paa evnen, og en rytter uden finale-evne har intet at gange
  // det paa. `modifierScale` (0-1) skalerer dem derfor med rytterens evne-led
  // relativt til puljens bedste (se finaleHook). 1 = det gamle, rene additive
  // opgoer (default, saa ITT-kaldet og alle direkte kald er bit-uaendrede).
  const scale = Number.isFinite(modifierScale) ? clamp(modifierScale, 0, 1) : 1;
  return sum + scale * (wprimeReserveWeight * reserve + formTerm + effortFinaleTerm(effort, reserve));
}

/** Det rene evne-led i finale-scoren: summen af demand-vaegt x normaliseret evne. */
export function finaleAbilityTerm(
  abilities: Record<AbilityKey, number>,
  demandVector: Partial<Record<AbilityKey, number>>,
): number {
  let sum = 0;
  for (const key of Object.keys(demandVector) as AbilityKey[]) {
    const weight = demandVector[key] ?? 0;
    sum += weight * normAbility(abilities[key]);
  }
  return sum;
}

/**
 * #5957: hvor stor en del af dagens modifikatorer (reserve, dagsform, indsats)
 * en rytter faar i finalen: hans evne-led delt med en reference, clampet til
 * [0, 1]. Referencen er `fullShare` x puljens bedste evne-led: alle reelle
 * kandidater over den andel faar modifikatorerne fuldt ud, saa favorit-
 * opgoeret er uaendret; under den falder udsvinget proportionalt med evnen.
 * Foer var udsvinget det samme absolutte tal for alle, saa en frisk
 * hjaelperytter uden spurt kunne slaa en spurter paa friskhed og dagsform
 * alene. `floor` er et gulv under referencen, saa en pulje af meget svage
 * ryttere ikke goer skalaen uendelig stejl (monotoni-kontrakten i evnen).
 */
export function finaleModifierScale(abilityTerm: number, poolBestAbilityTerm: number, floor: number, fullShare = 1): number {
  const share = Number.isFinite(fullShare) && fullShare > 0 ? Math.min(1, fullShare) : 1;
  const ref = Math.max((Number.isFinite(poolBestAbilityTerm) ? poolBestAbilityTerm : 0) * share, Number.isFinite(floor) ? floor : 0);
  if (!(ref > 0)) return 1;
  return clamp((Number.isFinite(abilityTerm) ? abilityTerm : 0) / ref, 0, 1);
}

/**
 * #6049: hvor meget af dagens modifikatorer en hel finale-pulje faar, givet
 * puljens niveau: puljens bedste finale-evne delt med en reference, clampet til
 * [0, 1]. Modifikatorerne (reserve, dagsform, indsats, leadout) er absolutte
 * tal paa score-skalaen, men evne-leddet foelger feltets niveau. I et felt hvor
 * selv den bedste ligger langt under referencen, er hele evne-spredningen
 * lille, og et fast tillaeg ville afgoere raekkefoelgen alene. Med skalaen er
 * tillaeggets stoerrelse i forhold til evnen den samme i et svagt og et staerkt
 * felt. Ved og over referencen er opgoeret uaendret. `floor` holder skalaen
 * over 0 i en pulje helt uden finale-evne. Ugyldig reference = 1 (neutral).
 */
export function finaleLevelScale(poolBestAbilityTerm: number, reference: number, floor = 0): number {
  if (!(Number.isFinite(reference) && reference > 0)) return 1;
  const best = Number.isFinite(poolBestAbilityTerm) ? poolBestAbilityTerm : 0;
  return clamp(Math.max(best, Number.isFinite(floor) ? floor : 0) / reference, 0, 1);
}

/**
 * #6049: evne-referencen over hvilken en rytter er en reel kandidat og faar
 * dagens modifikatorer fuldt ud: den hoejeste af `fullShare` x puljens bedste
 * og den `candidateCount`-bedste rytters finale-evne. Andelen alene taeller i
 * et ensartet divisionsfelt halvdelen af feltet som kandidater, og saa ordner
 * dagsformen hele den halvdel tilfaeldigt. Rang-graensen holder kandidat-
 * gruppen paa samme stoerrelse uanset hvor ensartet feltet er. 0 = kun andelen.
 */
export function finaleCandidateReference(abilityTerms: readonly number[], fullShare: number, candidateCount: number): number {
  const valid = abilityTerms.filter((x) => Number.isFinite(x)).sort((a, b) => b - a);
  if (valid.length === 0) return 0;
  const share = Number.isFinite(fullShare) && fullShare > 0 ? Math.min(1, fullShare) : 1;
  const byShare = valid[0] * share;
  const k = Number.isFinite(candidateCount) ? Math.floor(candidateCount) : 0;
  if (k <= 0 || k > valid.length) return byShare;
  return Math.max(byShare, valid[k - 1]);
}

/**
 * #5580 (M1 punkt 2, indsatstrappen model 3): indsatsens led i placerings-
 * opgoeret inden for gruppen, vaegtet af rest-reserven:
 * `push[effort] x reserve - crack[effort] x (1 - reserve)`.
 *
 * `all_out` presser haardest med fuld reserve og taber mest med tom ("er
 * reserven tom, knaekker han og taber mere", ejer 23/9). `save` faar en del af
 * sin sparede reserve modregnet: han koerer inden for sig selv og presser ikke
 * i finalen. `normal` (og manglende effort) er praecis 0, saa ITT-kaldet og
 * alle fixtures er bit-uaendrede.
 *
 * Monotoni i reserven: d/d(reserve) af hele scoren er
 * `wprimeReserveWeight + push + crack`, som tuning-kontrakten holder >= 0
 * (laast af finale.test.ts). Leddet roerer ingen evne, saa monotonien i
 * enhver enkelt evne er uaendret.
 *
 * Eksporteret for property-testbarhed.
 */
export function effortFinaleTerm(
  effort: EffortLevel | undefined,
  reserve01: number,
  tuning: Pick<typeof EFFORT_GAIN_EXTRA_TUNING, "finalePush" | "finaleCrack"> = EFFORT_GAIN_EXTRA_TUNING,
): number {
  if (!effort) return 0;
  const push = tuning.finalePush[effort];
  const crack = tuning.finaleCrack[effort];
  if (!Number.isFinite(push) || !Number.isFinite(crack)) return 0;
  const reserve = Number.isFinite(reserve01) ? clamp(reserve01, 0, 1) : 0;
  return push * reserve - crack * (1 - reserve);
}

function wprimeReserveFraction(rider: RiderState | undefined): number {
  if (!rider || rider.wprimeMax <= 0) return 0;
  return clamp(rider.wprime / rider.wprimeMax, 0, 1);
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

// #5581: en grupetto-rytters W'-reserve taeller som 0 i HELE finalen, ogsaa i
// jagt-opgoeret — samme regel som placerings-opgoerets scoreOf nedenfor. Uden
// det kunne en frisk grupetto-rytter (han har sparet hele dagen) "jage" sig op
// i kontendent-puljen og i top 10, hvilket grupetto per ejer-trappen aldrig er.
function collectiveWprimeReserve(
  riderIds: string[],
  riders: Record<string, RiderState>,
  entrants: Readonly<Record<string, Entrant>>,
): number {
  if (riderIds.length === 0) return 0;
  let total = 0;
  let n = 0;
  for (const riderId of riderIds) {
    const rider = riders[riderId];
    if (!rider) continue;
    total += entrants[riderId]?.effort === "grupetto" ? 0 : wprimeReserveFraction(rider);
    n++;
  }
  return n > 0 ? total / n : 0;
}

/** #5581: grupetto-ryttere spurter ikke — de placeres efter alle andre kontendenter. */
function grupettoLast(riderId: string, entrants: Readonly<Record<string, Entrant>>): number {
  return entrants[riderId]?.effort === "grupetto" ? 1 : 0;
}

type ScoredRider = { riderId: string; score: number };

/**
 * M4 finale-hook (kaldes paa etapens sidste segment, jf. types.ts's FinaleHook-
 * kontrakt). To trin:
 *
 * 1. Carried-gap-opgoer (§4 "carriedGapSeconds"): grupper sorteret front-til-bag
 *    (mindste gap_seconds foerst). Fronten (alle grupper med gap_seconds === 0)
 *    danner start-kontendentpuljen. Hver bagvedliggende gruppe proeves mod puljen
 *    med en eksplicit, deterministisk jagt-vs-flugt-beregning (collectiveAbility
 *    over FLIGHT_KEYS/CHASE_KEYS + W'-reserve-differencen, skaleret over
 *    segmentets rest-km) — indhentes gruppen (resterende gap < tuning.groups.
 *    mergeThresholdSeconds, samme taerskel segmentLoop's EFTERFOELGENDE mergeGroups-
 *    kald selv bruger), smelter dens ryttere ind i kontendentpuljen (og styrker
 *    dermed fronten mod endnu laengere tilbageliggende grupper). Indhentes den
 *    IKKE, bevarer gruppen sin (evt. reducerede) reelle gap som en selvstaendig
 *    gruppe — "rytter med forspring OG W'-reserve vinder MEDMINDRE indhentet".
 *
 * 2. Placerings-opgoer i kontendentpuljen (§4 "punch-tungt ved finale_type:
 *    punch"): hver kontendent faar en evne-vaegtet score (demandVectorByFinaleType,
 *    fallback DEFAULT_DEMAND_VECTOR). Kun de bedst placerede
 *    (placementFullResolutionCount) faar EGEN placerings-tier; resten bunches i
 *    én haleklump. Hver tier er en NY, reel gruppe hvis gap-skridt til naboen
 *    ALTID overstiger tuning.groups.mergeThresholdSeconds (+ margin), saa
 *    segmentLoop's mergeGroups-kald (som koerer LIGE EFTER denne hook) ikke
 *    folder placeringerne sammen igen. Lige score => samme tier => samme gruppe/
 *    tid (gruppe-tids-princippet, mor-spec §3.2).
 */
export const finaleHook: FinaleHook = (state: EngineState, ctx: SegmentHookContext): SegmentHookResult => {
  // ETAPE-STABIL STREAM, BEVIDST (#4886): finalen er etapens ENE opgoer og
  // koerer pr. definition kun paa sidste segment — der findes ingen "naeste
  // segment" den kan genbruge sin lodtraekning paa. Placerings-jitteren hoerer
  // til maalstregen, ikke til et segment-indeks, og maa derfor ikke skifte
  // fordi rutens segmentinddeling aendres. Derfor `rngForStage`.
  const { segment, route, entrants, tuning, rngForStage: rngFor } = ctx;
  const events: TimelineEvent[] = [];
  const extra = FINALE_EXTRA_TUNING;

  if (state.groups.length === 0) return { state, events };

  const finishKm = round2(segment.to_km);
  const remainingKm = Math.max(0, segment.to_km - segment.from_km);
  const mergeThreshold = tuning.groups.mergeThresholdSeconds;

  // #4914: paa en massefinale paa flad/rullende profil taeller feltets ANTAL i
  // jagten (se bunchCatchWindowSeconds + tuning.ts's bunchCatch*-kommentar).
  // #6199 (KUN orders_gc_v3): ikke paa en afslutning opad. Feltets antal giver
  // ingen fart op ad en stigning, saa de huller stigningen skabte, staar.
  // #6200: heller ikke paa en nedkoersel mod maal, hvor antals-vinduet ellers
  // kunne folde en gruppe ind forbi loftet (hoejst halvdelen af hullet).
  // #6200 (KUN official_times_v3): et kort stykke uden stigning efter nedkoerslen
  // mod maal hoerer til samme loft (bogen fra toppen), maalt fra toppen til stregen.
  const v3FinishDescentIndex = ctx.sharedGroupTime?.timeModelGeneration === 3 ? finishDescentIndexFor(route, timeModelTuningFor(ctx)) : -1;
  const v3RunIn = v3FinishDescentIndex >= 0 && ctx.segmentIndex > v3FinishDescentIndex;
  const v3FinishDescent = ((ctx.ordersGcV3 === true || ctx.sharedGroupTime !== undefined) && segment.kind === "descent") || v3RunIn;
  const descentCapKm = v3RunIn ? Math.max(0, segment.to_km - route.segments[v3FinishDescentIndex].from_km) : remainingKm;
  const bunchCatch = isBunchCatchRoute(route) && !((ctx.ordersGcV3 === true || ctx.sharedGroupTime !== undefined) && (segment.kind === "climb" || segment.kind === "descent")) && !v3RunIn;
  // Feltet = alle ryttere der stadig er i en gruppe ved finalen. Andelen (ikke
  // et absolut rytterantal) er gaten, saa leddet skalerer med feltstoerrelsen.
  const fieldSize = state.groups.reduce((n, g) => n + g.rider_ids.length, 0);
  const sharedNumbersClosing = bunchCatch && ctx.sharedGroupTime !== undefined && ctx.ordersGcV3 === true;

  const sorted = [...state.groups].sort((a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id));
  const frontPool = sorted.filter((g) => g.gap_seconds === 0);
  const chaseCandidates = sorted.filter((g) => g.gap_seconds > 0);

  let contenderIds: string[] = frontPool.flatMap((g) => g.rider_ids);
  let defenderIds: string[] = [...contenderIds];
  const survivingGroups: RaceGroup[] = [];
  let bestSurvivingGap = Infinity;
  let bestSurvivingGroupForEvent: RaceGroup | null = null;
  // #7639 (KUN s5_profiles_v3): en udgaaet rytters solo-gruppe er ude af loebet
  // i finalens events. Aeldre revisioner er frosne og uaendrede.
  const retiredLeaveTimeline = ctx.s5ProfilesV3 === true;
  const inRaceForEvent = (g: RaceGroup): boolean => !(retiredLeaveTimeline && isRetiredGroup(g, state.riders));

  // #5812: naar FELTET henter et udbrud i finalen paa en massefinale (antals-
  // vinduet nedenfor), kommer den samlede gruppe i maal paa frontens tid, og
  // det forspring feltet selv havde paa grupperne bag sig, flytter med. Uden
  // det blev en gruppe der hang 20 s efter feltet maalt mod et udbrud der laa
  // minutter foran, og blev staaende som en separat gruppe, selvom feltet
  // foran den netop havde hentet udbruddet. Kun paa massefinale-ruter (samme
  // gate som antals-vinduet), saa selektive finaler er uroerte.
  let caughtBunchShiftSeconds = 0;
  let firstChase = 0, firstCatch = 0; // #6912: kraften hos den foerste bag udbruddet, og hos den foerste, der naar fronten
  const caughtGroups: RaceGroup[] = [];
  const entryGapByRider = ctx.sharedGroupTime
    ? new Map(ctx.sharedGroupTime.entryGroups.flatMap(group => group.rider_ids.map(id => [id,group.gap_seconds] as const)))
    : null;
  // #6199: punktforsinkelser efter indgangen bogfoeres separat, saa allerede
  // brugt bevaegelse ikke kan genopstaa som lukningskredit efter et tidstab.
  const pointDelays = ctx.sharedGroupTime
    ? pointDelaysSince(state.stage_incidents, ctx.sharedGroupTime.incidentCursor ?? 0)
    : new Map<string, number>();
  const entryGap = (ids: readonly string[]): number => {
    if (!entryGapByRider) throw new Error("shared finale: missing entry lineage");
    return physicalLineSeconds(ids, entryGapByRider, pointDelays);
  };

  for (const group of chaseCandidates) {
    const carriedGapSeconds = Math.max(0, group.gap_seconds - caughtBunchShiftSeconds);
    const leadDefend = collectiveAbility(defenderIds, entrants, FLIGHT_KEYS);
    const leadReserve = collectiveWprimeReserve(defenderIds, state.riders, entrants);
    const chasePower = collectiveAbility(group.rider_ids, entrants, CHASE_KEYS);
    const chaseReserve = collectiveWprimeReserve(group.rider_ids, state.riders, entrants);

    const netClosingPower = Math.max(
      0,
      chasePower - leadDefend + extra.chaseWprimeWeight * (chaseReserve - leadReserve),
    );
    // #5581: en gruppe af udelukkende grupetto-ryttere jager ikke (ude af
    // finalen, ejer-trappen 23/9). En blandet gruppe jager paa de koerendes ben.
    const onlyGrupetto = group.rider_ids.every((id) => entrants[id]?.effort === "grupetto");
    // #6200 (KUN orders_gc_v3): paa en nedkoersel mod maal deler jagten loftet
    // med regrupperingen paa samme segment: tilsammen hoejst ca. 1,5 s pr. km og
    // hoejst halvdelen af hullet ved toppen (mechanics/timeModel.ts).
    const descentCap = v3FinishDescent
      ? finishDescentRemainingCapSeconds(carriedGapSeconds, descentCapKm, state.finish_descent_regroup?.[group.id])
      : Infinity;
    const estimate = netClosingPower * remainingKm * extra.chaseClosingSecondsPerKmPerUnit;
    const remainingEstimate = ctx.sharedGroupTime
      ? remainingClosureSeconds(Math.max(0,entryGap(group.rider_ids)-entryGap(defenderIds)),carriedGapSeconds,estimate)
      : estimate;
    // #6199 (KUN official_times_v2): feltets antals-fordel paa en massefinale er
    // fart, ikke et opsamlings-vindue. Den bliver til lukning paa finalens egne km
    // (hoejst loftet pr. km), og fangsten kraever stadig fysisk kontakt.
    const numbersClosing = sharedNumbersClosing && isBunchSizedChaseGroup(group.rider_ids.length, fieldSize, extra.bunchCatchMinFieldFraction, extra.bunchCatchMinRiders)
      ? Math.min(
          bunchCatchWindowSeconds(group.rider_ids.length, defenderIds.length, extra.bunchCatchMaxSeconds, extra.bunchCatchNumbersReferenceRatio),
          timeModelTuningFor(ctx).bunchClosingMaxSecondsPerKm * remainingKm,
        )
      : 0;
    const closingSeconds = onlyGrupetto ? 0 : Math.min(descentCap, remainingEstimate + numbersClosing);
    const newGap = Math.max(0, carriedGapSeconds - closingSeconds);
    // Opsamlings-taerskel: normalt segmentLoop's egen merge-taerskel (saa
    // placeringerne ikke foldes sammen igen af det EFTERFOELGENDE mergeGroups-
    // kald). Paa en massefinale paa fladt/rullende laegges feltets antals-
    // fordel oveni (#4914) — den er ALDRIG mindre end merge-taersklen, saa
    // ingen eksisterende gren kan blive strengere af dette led. Kun grupper
    // der SELV er feltet faar bonussen (isBunchSizedChaseGroup): en lille
    // "chase"/"solo"-split kan matematisk naa referenceforholdet mod en endnu
    // mindre forsvarer uden at have antals-fordelen (code-review-fund,
    // CodeRabbit). Gaten er stoerrelse, ikke `kind` — se funktionens egen
    // kommentar for hvorfor navnet ikke duer.
    const bunchSized = bunchCatch
      && isBunchSizedChaseGroup(
        group.rider_ids.length,
        fieldSize,
        extra.bunchCatchMinFieldFraction,
        extra.bunchCatchMinRiders,
      );
    const catchThreshold = bunchSized
      ? Math.max(
          mergeThreshold,
          bunchCatchWindowSeconds(
            group.rider_ids.length,
            defenderIds.length,
            extra.bunchCatchMaxSeconds,
            extra.bunchCatchNumbersReferenceRatio,
          ),
        )
      : mergeThreshold;
    const caught = ctx.sharedGroupTime ? newGap <= GROUP_CLOCK_CONTACT_EPSILON : newGap < catchThreshold;
    // Forskydningen gaelder kun naar feltet henter et UDBRUD (en front der ikke
    // selv er felt-stor). Har feltet allerede samlet fronten, er fronten feltet,
    // og en gruppe bagved maales mod den som altid — ellers ville hver hentet
    // klump kreditere den naeste med sin egen lukning.
    const frontIsEscape = !isBunchSizedChaseGroup(
      defenderIds.length,
      fieldSize,
      extra.bunchCatchMinFieldFraction,
      extra.bunchCatchMinRiders,
    );

    if (firstChase === 0 && group.origin !== "breakaway") firstChase = closingSeconds;
    if (caught) {
      if (firstCatch === 0 && group.origin !== "breakaway") firstCatch = closingSeconds;
      caughtGroups.push(group);
      contenderIds = [...contenderIds, ...group.rider_ids];
      defenderIds = [...defenderIds, ...group.rider_ids];
      if (!ctx.sharedGroupTime && bunchSized && frontIsEscape) caughtBunchShiftSeconds += carriedGapSeconds;
    } else {
      const survivor: RaceGroup = { ...group, gap_seconds: newGap, rider_ids: [...group.rider_ids] };
      survivingGroups.push(survivor);
      // #7639: en udgaaet rytters solo-gruppe "overlever" ikke et hul i
      // tidslinjen; han er ude af loebet (kun eventet, ingen tid aendres).
      if (newGap < bestSurvivingGap && inRaceForEvent(survivor)) {
        bestSurvivingGap = newGap;
        bestSurvivingGroupForEvent = survivor;
      }
    }
  }

  // #6912 (KUN kontakten): hvor feltet naaede udbruddet. Jagten og afslutningen henter paa de samme kilometer.
  // Alle dele af udbruddet faar et sted; det bruges kun for dem, der blev hentet (groups.settleBreakawaySurvivedEvents).
  const catchPlaces = finishCatchPlaces6912(state.finish_catch_6912, state.groups, firstCatch || firstChase, ctx.lateCatch6912);

  // #6199 (KUN official_times_v1): fysisk kontakt afklares FOER klassifikations-
  // puljen og finish_order. En gruppe der i finalen naar en gruppe foran sig,
  // kan ikke passere den uden kontakt: de samles ved checkpointet (samme regel
  // som #6327: den samlede linje har indhenterens tid og id), og kohortelinjen
  // foelger med. Naar linjen fronten, er alle grupper den passerede med.
  let finaleCohorts = state.shared_grupetto_groups;
  if (ctx.sharedGroupTime && survivingGroups.length > 0) {
    const caughtIds = new Set(caughtGroups.map(group => group.id));
    const survivorById = new Map(survivingGroups.map(group => [group.id, group]));
    const stack: RaceGroup[] = [];
    const caughtLines: RaceGroup[] = [];
    const contactMerges: GroupMerge[] = [];
    for (const group of chaseCandidates) {
      let line = caughtIds.has(group.id) ? {...group, rider_ids: [...group.rider_ids], gap_seconds: 0} : survivorById.get(group.id);
      if (!line) continue;
      while (stack.length > 0 && line.gap_seconds <= stack[stack.length-1].gap_seconds + GROUP_CLOCK_CONTACT_EPSILON) {
        const passed = stack.pop()!;
        contactMerges.push({absorbed_group_id: passed.id, into_group_id: line.id, rider_ids: [...passed.rider_ids]});
        finaleCohorts = mergedSharedCohorts(finaleCohorts, [line, passed],
          [{absorbed_group_id: passed.id, into_group_id: line.id, rider_ids: [...passed.rider_ids]}]);
        line = mergedPhysicalGroup(line, passed, Math.min(line.gap_seconds, passed.gap_seconds));
      }
      if (caughtIds.has(group.id) || line.gap_seconds <= GROUP_CLOCK_CONTACT_EPSILON) caughtLines.push(line);
      else stack.push(line);
    }
    for (const merge of contactMerges) {
      events.push({km: finishKm, type: "group_merged", params: {group_id: merge.absorbed_group_id,
        into_group_id: merge.into_group_id, rider_ids: [...merge.rider_ids]}});
    }
    caughtGroups.splice(0, caughtGroups.length, ...caughtLines);
    survivingGroups.splice(0, survivingGroups.length, ...stack);
    contenderIds = [...frontPool.flatMap(g => g.rider_ids), ...caughtLines.flatMap(g => g.rider_ids)];
    bestSurvivingGroupForEvent = stack.find(inRaceForEvent) ?? null; // #7639
  }

  // Hvis fronten selv IKKE er en ren peloton (dvs. et forspring der overlevede
  // hele finale-segmentet uindhentet uden nogen kontendent bagved overhovedet,
  // eller frontgruppens art er breakaway/solo/chase) markeres det som et
  // finale_attack: forspringet blev baaret helt i maal.
  // #7639: en udgaaet rytters solo-gruppe bag fronten taeller ikke som en
  // gruppe der stadig er med; den skjuler ikke et baaret forspring.
  const frontKindsHoldGap = frontPool.some((g) => g.kind !== "peloton")
    && !survivingGroups.some(inRaceForEvent)
    ? frontPool.find((g) => g.kind !== "peloton")
    : null;
  if (frontKindsHoldGap) {
    events.push({
      km: finishKm,
      type: "finale_attack",
      params: { kind: "carried_gap_held", group_id: frontKindsHoldGap.id, rider_ids: [...frontKindsHoldGap.rider_ids] },
    });
  } else if (bestSurvivingGroupForEvent) {
    events.push({
      km: finishKm,
      type: "finale_attack",
      params: {
        kind: "gap_survived",
        group_id: bestSurvivingGroupForEvent.id,
        gap_seconds: round2(bestSurvivingGroupForEvent.gap_seconds),
      },
    });
  }

  // ── Placerings-opgoer i kontendentpuljen ────────────────────────────────────
  // #6046: paa brosten/grus under orders_gc_v1 taeller brostensevnen med (se mechanics/cobbles.ts).
  // #6200 (KUN orders_gc_v3): klatring taeller med i placeringen i en nedkoerselsfinale.
  const v3DescentDemand = (ctx.ordersGcV3 === true || ctx.sharedGroupTime !== undefined) && route.finale_type === "descent" ? TIME_MODEL_V3_TUNING.descentFinaleDemand : null;
  // #6363 (KUN s5_profiles_v1): mur, bakke og stigende spurt = grundsaet + hybrid
  // efter etapens haardhed (s5Profiles.ts). Aeldre revisioner laeser intet herfra.
  // #8189 (KUN kontakten hilly_selection_8799, slukket = null): flad spurt paa kuperet/boelget som reduceret spurt efter dagens haardhed.
  const hilly8189Demand = ctx.hillyFinish8189 === true && route.finale_type ? hillyFinish8189Demand(true, route, tuning.finale.demandVectorByFinaleType[route.finale_type]) : null;
  const s5Demand = ctx.s5ProfilesV1 === true ? (hilly8189Demand ?? s5FinaleDemandVector(route)) : null;
  const demandVector = cobbledFinaleDemandVector(
    v3DescentDemand ?? s5Demand ?? ((route.finale_type && tuning.finale.demandVectorByFinaleType[route.finale_type]) || DEFAULT_DEMAND_VECTOR),
    ctx,
  );
  // #6073: paa en udbrudsfinale gaelder udbrudsdemand kun for udbruddet selv;
  // resten af feltet afgoer sine placeringer paa terraenets egen finale.
  const fieldFinaleType = fieldFinaleTypeBehindBreakaway(route);
  const fieldDemandVector = fieldFinaleType
    ? cobbledFinaleDemandVector(tuning.finale.demandVectorByFinaleType[fieldFinaleType] || DEFAULT_DEMAND_VECTOR, ctx)
    : demandVector;
  const escapeRiderIds = new Set(state.groups.filter(isEscapeGroup).flatMap((g) => g.rider_ids));
  const demandVectorOf = (riderId: string): Partial<Record<AbilityKey, number>> =>
    escapeRiderIds.has(riderId) ? demandVector : fieldDemandVector;

  // #5957: puljens bedste rene finale-evne er referencen for hvor meget af
  // dagens modifikatorer hver rytter faar (finaleModifierScale). Én reference
  // for alle ryttere i finalen (front + overlevende grupper), saa den samme
  // rytter altid faar samme skala uanset hvilken maalpulje han ender i.
  const finaleIds = [...contenderIds, ...survivingGroups.flatMap((group) => group.rider_ids)];
  const abilityTermOf = (riderId: string): number => {
    const abilities = entrants[riderId]?.abilities;
    return abilities ? finaleAbilityTerm(abilities, demandVectorOf(riderId)) : 0;
  };
  const poolBestAbilityTerm = finaleIds.reduce((best, id) => Math.max(best, abilityTermOf(id)), 0);
  // #6049: modifikatorerne er absolutte score-enheder, men evne-leddet foelger
  // feltets niveau. I et svagt felt er hele evne-spredningen lille, og saa
  // overtrumfer et fast tillaeg den. Skalaen foelger derfor ogsaa puljens niveau.
  const levelScale = finaleLevelScale(poolBestAbilityTerm, extra.modifierReferenceAbilityTerm, extra.modifierScaleFloor);
  const candidateRef = finaleCandidateReference(finaleIds.map(abilityTermOf), extra.modifierFullScaleShare, extra.modifierCandidateCount);
  const modifierScaleOf = (riderId: string): number =>
    levelScale * finaleModifierScale(abilityTermOf(riderId), candidateRef, extra.modifierScaleFloor, 1);

  const scoreOf = (riderId: string, dayformWeight = extra.dayformScoreWeight): number | null => {
    const entrant = entrants[riderId];
    if (!entrant) return null;
    // M12-wiring (#4632, ejer-beslutning 6/9): en rytter i grupettoen spurter
    // ikke. Hans W'-reserve taeller derfor som 0 i placerings-opgoeret.
    //
    // Det er ikke en straf, men den ANDEN halvdel af grupetto-kontrakten. Det
    // saenkede kraftkrav (segmentLoop.ts's M12-blok) efterlader ham friskere
    // end feltet, og W'-reserven er netop den stoerrelse finalen belonner —
    // uden dette led ville "jeg opgiver dagen" vaere den billigste vej til en
    // god placering. Ejer-reglen bag femtrins-skalaen er den modsatte:
    // grupetto maa ALDRIG vaere en resultat-fordel (samme begrundelse som
    // tuning.ts's teamPlay.effortCostMultiplier.grupetto-kommentar).
    // Sammen med climbSelection.ts's tilsvarende led er det de eneste to
    // steder i motoren hvor en W'-reserve bliver til et resultat.
    const reserve = entrant.effort === "grupetto" ? 0 : wprimeReserveFraction(state.riders[riderId]);
    // #5580: indsatsens led (gevinst med reserve, knaek uden) — se effortFinaleTerm.
    return computeFinaleAbilityScore(
      entrant.abilities,
      reserve,
      demandVectorOf(riderId),
      extra.wprimeReserveWeight,
      entrant.effort,
      entrant.effort === "grupetto" ? 0 : (state.riders[riderId]?.dayform ?? 0) * dayForm6649FinaleScale(ctx.dayForm6649 === true && isMassFinishRoute(route)), // #6649
      dayformWeight,
      extra.dayformScoreClamp,
      modifierScaleOf(riderId),
    );
  };

  // Dagsform er individuel, men det NYE direkte led maa ikke vende den gamle
  // score-orden mellem ellers identiske profiler. Basisscoren med samme W'-
  // reserve og indsats, men uden det direkte dagsformled, bestemmer ordenen.
  // Dermed kan en reel reservefordel stadig slaa en hoejere condition, mens
  // dagsformleddet ikke alene kan goere det omvendte. Frontens kontendere og
  // hver overlevende gruppe er selvstaendige maalpuljer; en rytter i den ene
  // maa aldrig loefte scoren hos en rytter i den anden.
  const allIds = [...new Set([...contenderIds, ...survivingGroups.flatMap((group) => group.rider_ids)])];
  const baselineScores = new Map(allIds.map((id) => [id, scoreOf(id, 0) ?? -Infinity]));
  const adjustWithinPool = (riderIds: string[]): ScoredRider[] => {
    const pool = riderIds
      .map((riderId): ScoredRider | null => {
        const score = scoreOf(riderId);
        return score === null ? null : { riderId, score };
      })
      .filter((s): s is ScoredRider => s !== null);
    const sameProfile = new Map<string, ScoredRider[]>();
    for (const rider of pool) {
      const entrant = entrants[rider.riderId];
      const profile = JSON.stringify([
        Object.keys(entrant.abilities).sort().map((key) => [key, entrant.abilities[key as AbilityKey]]),
        entrant.role,
        entrant.effort,
        entrant.team_id ?? null,
        state.riders[rider.riderId]?.team_cp_factor ?? null,
      ]);
      const peers = sameProfile.get(profile) ?? [];
      peers.push(rider);
      sameProfile.set(profile, peers);
    }
    for (const peers of sameProfile.values()) {
      if (peers.length < 2) continue;
      const ordered = [...peers].sort((a, b) =>
        (baselineScores.get(a.riderId) ?? -Infinity) - (baselineScores.get(b.riderId) ?? -Infinity) ||
        entrants[a.riderId].condition - entrants[b.riderId].condition,
      );
      let lowerScore = -Infinity;
      for (let i = 0; i < ordered.length;) {
        const baseline = baselineScores.get(ordered[i].riderId);
        const condition = entrants[ordered[i].riderId].condition;
        const level: ScoredRider[] = [];
        while (i < ordered.length && baselineScores.get(ordered[i].riderId) === baseline && entrants[ordered[i].riderId].condition === condition) {
          level.push(ordered[i++]);
        }
        for (const rider of level) rider.score = Math.max(rider.score, lowerScore);
        lowerScore = Math.max(lowerScore, ...level.map((r) => r.score));
      }
    }
    return pool;
  };
  const baseScored = adjustWithinPool(contenderIds);
  const adjustedScores = new Map([
    ...baseScored,
    ...survivingGroups.flatMap((group) => adjustWithinPool(group.rider_ids)),
  ].map((r) => [r.riderId, r.score]));
  // Én lexikografisk orden for alle lige scores. En betinget comparator for
  // kun samme profil ville vaere ikke-transitiv med en tredje profil imellem.
  const baselineTieBreak = (a: string, b: string): number =>
    (baselineScores.get(b) ?? -Infinity) - (baselineScores.get(a) ?? -Infinity) ||
    (entrants[b]?.condition ?? 0) - (entrants[a]?.condition ?? 0) ||
    compareIds(a, b);

  // M6 (#4615): sprint-toget loefter kaptajnens placerings-score BOUNDED, FOER
  // sorteringen — en leadout skal kunne flytte en placering, aldrig
  // efterrationalisere en allerede afgjort raekkefolge. Ingen ordre = ingen
  // aendring (T4-defaultet: passivitet straffes ikke).
  const contenderIdSet = new Set(contenderIds);
  const leadoutOrders = parseLeadoutOrders(ctx.orders);
  // #6937 (KUN s5_profiles_v3): lead-outen saetter sig op naar kaptajnen er afleveret
  // (mechanics/leadout.ts applyLeadoutDeliveryCost). Prisen foelger puljens niveau.
  const deliveredScored = ctx.s5ProfilesV3 === true
    ? applyLeadoutDeliveryCost(baseScored, leadoutOrders, contenderIdSet, LEADOUT_EXTRA_TUNING.deliveryScoreCostV3 * levelScale)
    : baseScored;
  const scored: ScoredRider[] = applyLeadoutScoreBonuses(
    deliveredScored,
    leadoutOrders,
    contenderIdSet,
    entrants,
    state.riders,
    LEADOUT_EXTRA_TUNING,
  ).sort(
    (a, b) =>
      grupettoLast(a.riderId, entrants) - grupettoLast(b.riderId, entrants) ||
      b.score - a.score ||
      baselineTieBreak(a.riderId, b.riderId),
  );
  // #2757 G18 (KUN s5_profiles_v3, etapeloeb): klassementskaptajnen spurter ikke i feltets flade massespurt.
  // #9895 (KUN kontakten): spillerens ordre, holdets Sprinter, sprinterprofil og en chance afgoer, om han alligevel spurter.
  const sprints9895 = ctx.captainBunchSprint9895
    ? captainSprintJudge9895({ tasks: ctx.captainBunchSprint9895.tasks, orders: ctx.orders, entrants, gc: ctx.gcContext, finaleIds, finaleAbilityOf: abilityTermOf })
    : null;
  const rollIn2757 = <T extends { riderId: string }>(pool: T[]): T[] =>
    gcCaptainRollInApplies(ctx) && isBunchSizedChaseGroup(pool.length, fieldSize, extra.bunchCatchMinFieldFraction, extra.bunchCatchMinRiders)
      ? rollInGcCaptainsOnBunchSprint(pool, { finaleType: fieldFinaleType ?? route.finale_type, roleOf: (id) => (sprints9895 && entrants[id]?.role === GC_CAPTAIN_ROLE && sprints9895(id, pool.map((r) => r.riderId)) ? null : entrants[id]?.role), jitter: (id) => rngFor("gc_captain_roll_in_2757", id)() })
      : pool;
  if (gcCaptainRollInApplies(ctx)) scored.splice(0, scored.length, ...rollIn2757(scored));

  // Kontendere uden entrant-raekke (data-drift opstroems) faar ingen score og
  // ville ellers falde helt ud af opgoerelsen — og dermed ud af feltet. De
  // haenges bagerst paa, saa feltstoerrelsen er bevaret per konstruktion
  // (#4615-invarianten: lige saa mange i maal som paa startlisten).
  const scoredIds = new Set(scored.map((s) => s.riderId));
  const unscoredContenderIds = contenderIds.filter((id) => !scoredIds.has(id));

  const placementGroups: RaceGroup[] = [];
  let seq = 0;
  let cumulativeGap = 0;
  let prevScore: number | null = null;
  let tailStarted = false;
  // #6363 + #6648 (KUN s5_profiles_v1): tiden i maal kommer af loebet (S5_PROFILES_TUNING.
  // finishGaps, se s5FinishGapSeconds). En stigende spurt er en massefinale i alt andet
  // end tiden: de forreste deler tid naar de er taet. Aeldre revisioner: alt som foer.
  const s5FinishGaps = ctx.s5ProfilesV1 === true ? S5_PROFILES_TUNING.finishGaps : undefined;
  const s5OwnGap = s5FinishGaps && route.finale_type ? s5FinishGaps[route.finale_type] : undefined;
  const massPlacement = isMassFinishRoute(route) && !s5OwnGap;
  const s5Gap = s5FinishGaps && !massPlacement ? s5OwnGap ?? s5FinishGaps.default : undefined;
  const gapScoreScale = extra.placementGapScoreScale;
  const tieEpsilon = ctx.ordersGcV3 === true ? TIME_MODEL_V3_TUNING.finaleTieScoreEpsilon : null;
  // #6199 (KUN official_times_v2): paa en selektiv finale er tids-tiers et fysisk
  // tidstab paa sidste stykke, ikke kun en placering i en faelles pulje. Kun en
  // massefinale deler én tid. En tier kommer aldrig bag en overlevende gruppe:
  // den kan ikke passere den uden kontakt (samme regel som kontakt-stakken).
  const sharedPhysicalTiers = ctx.sharedGroupTime !== undefined && ctx.ordersGcV3 === true && !massPlacement;
  const survivorFloor = survivingGroups.reduce((m, g) => Math.min(m, g.gap_seconds), Infinity);
  const tierCap = sharedPhysicalTiers && Number.isFinite(survivorFloor) ? Math.max(0, survivorFloor - mergeThreshold - extra.placementGapMarginSeconds) : Infinity;
  let tierTopScore = -Infinity;

  // ── Massefinale (#4615, felt-sammenhaengs-ankeret) ──────────────────────────
  // En massespurt afgoeres paa PLACERING, ikke paa tid: hele den ankomne pulje
  // faar vinderens tid (gruppe-tids-princippet, mor-spec §3.2), og
  // raekkefolgen baeres af `finish_order`. FOER gav opgoerelsen hver af de 20
  // bedste sin egen tids-tier, saa naesten ingen delte vindertiden paa flade
  // etaper — en mekanisk konsekvens af at raekkefolgen kun kunne udtrykkes
  // gennem tiden, ikke en modelleret hale af afhaegtede ryttere.
  //
  // Selektive finaler (bjerg, punch, nedkoersel, udbrud, ITT) beholder de
  // individuelle tids-tiers: dér ER tidsforskellene virkelige.
  if (massPlacement || (ctx.sharedGroupTime && !sharedPhysicalTiers)) {
    placementGroups.push({
      id: "finale-bunch-0",
      kind: scored.length + unscoredContenderIds.length > 1 ? "peloton" : "solo",
      rider_ids: [...scored.map((s) => s.riderId), ...unscoredContenderIds],
      gap_seconds: 0,
      cohesion: 1,
    });
  } else if (s5Gap) {
    // #6648 (KUN s5_profiles_v1): hver rytters tid er hans eget tidstab til vinderen
    // (score-afstand x den afgoerende indsats, s5FinishGapSeconds), aldrig et fast trin
    // pr. placering. Gap-reglen: inden for gruppe-taersklen (+ margin, saa segmentLoop's
    // mergeGroups ikke folder to tiers sammen) af tierens foerste rytter deler han dens
    // tid; ellers starter han en ny tier paa sin egen tid. Aldrig bag en overlevende
    // gruppe (tierCap). Fra placementFullResolutionCount er resten én haleklump.
    const effortSeconds = finishEffortSeconds(segment, tuning.terrain.baseSpeedKmh, s5Gap.maxEffortSeconds);
    const sameTimeSeconds = mergeThreshold + extra.placementGapMarginSeconds;
    const topScore = scored[0]?.score ?? 0;
    let tierGap = 0;
    scored.forEach((entry, rank) => {
      const last = placementGroups[placementGroups.length - 1];
      if (tailStarted) {
        last.rider_ids.push(entry.riderId);
        last.kind = "peloton";
        return;
      }
      const inTailZone = rank >= extra.placementFullResolutionCount;
      const own = Math.min(s5FinishGapSeconds(topScore - entry.score, effortSeconds, s5Gap.lossPerScoreUnit), Math.max(tierGap, tierCap));
      if (!last || own - tierGap >= sameTimeSeconds) {
        tierGap = last ? own : 0;
        placementGroups.push({
          id: inTailZone ? `finale-tail-${seq++}` : tierGap === 0 ? `finale-winner-${seq++}` : `finale-tier-${seq++}`,
          kind: inTailZone ? "peloton" : "solo",
          rider_ids: [entry.riderId],
          gap_seconds: tierGap,
          cohesion: 1,
        });
      } else {
        last.rider_ids.push(entry.riderId);
        last.kind = "peloton";
      }
      if (inTailZone) tailStarted = true;
    });
  } else scored.forEach((entry, rank) => {
    const inTailZone = rank >= extra.placementFullResolutionCount;
    if (inTailZone) {
      if (!tailStarted) {
        // Haleklump: ét gap-skridt bag sidste oploeste tier, resten deler tid.
        // Review af #6223 (KUN orders_gc_v3): fra den forrige tiers foerste rytter (se tier-grenen).
        const tailReference = tieEpsilon === null || !Number.isFinite(tierTopScore) ? prevScore : tierTopScore;
        const scoreDelta = tailReference !== null ? Math.max(0, tailReference - entry.score) : 0;
        const jitter = rngFor("finale_placement_gap", entry.riderId)() * extra.placementGapJitterMaxSeconds;
        const step = mergeThreshold + extra.placementGapMarginSeconds + gapScoreScale * scoreDelta + jitter;
        cumulativeGap = Math.min(cumulativeGap + step, Math.max(cumulativeGap, tierCap));
        placementGroups.push({
          id: `finale-tail-${seq++}`,
          kind: "peloton",
          rider_ids: [entry.riderId],
          gap_seconds: cumulativeGap,
          cohesion: 1,
        });
        tailStarted = true;
      } else {
        placementGroups[placementGroups.length - 1].rider_ids.push(entry.riderId);
      }
      prevScore = entry.score;
      return;
    }

    // #6199 (KUN orders_gc_v3): taet score giver samme tid. En ny tier kun naar
    // scoren ligger mindst `finaleTieScoreEpsilon` under tierens foerste rytter.
    const newTier = prevScore === null
      || (tieEpsilon === null ? entry.score < prevScore : tierTopScore - entry.score >= tieEpsilon);
    if (newTier) {
      // Review af #6223 (KUN orders_gc_v3): skridtet regnes fra den forrige tiers
      // FOERSTE rytter, saa en rytters tid stadig foelger hans score-afstand til
      // vinderen; samme tid i en tier maa ikke goere ryttere bag den hurtigere.
      const tierReference = tieEpsilon === null ? prevScore : tierTopScore;
      tierTopScore = entry.score;
      if (prevScore !== null && tierReference !== null) {
        const scoreDelta = tierReference - entry.score;
        const jitter = rngFor("finale_placement_gap", entry.riderId)() * extra.placementGapJitterMaxSeconds;
        const step = mergeThreshold + extra.placementGapMarginSeconds + gapScoreScale * scoreDelta + jitter;
        cumulativeGap = Math.min(cumulativeGap + step, Math.max(cumulativeGap, tierCap));
      }
      placementGroups.push({
        id: cumulativeGap === 0 ? `finale-winner-${seq++}` : `finale-tier-${seq++}`,
        kind: "solo",
        rider_ids: [entry.riderId],
        gap_seconds: cumulativeGap,
        cohesion: 1,
      });
    } else {
      const last = placementGroups[placementGroups.length - 1];
      last.rider_ids.push(entry.riderId);
      if (last.rider_ids.length > 1) last.kind = "peloton";
    }
    prevScore = entry.score;
  });

  if (!massPlacement && (!ctx.sharedGroupTime || sharedPhysicalTiers) && unscoredContenderIds.length > 0) {
    // Samme feltbevarelses-hensyn som i massefinale-grenen: bagerst i den
    // sidste eksisterende klump, ellers som en klump for sig.
    const last = placementGroups[placementGroups.length - 1];
    if (last) {
      last.rider_ids.push(...unscoredContenderIds);
      if (last.rider_ids.length > 1) last.kind = "peloton";
    } else {
      placementGroups.push({
        id: `finale-tail-${seq++}`,
        kind: unscoredContenderIds.length > 1 ? "peloton" : "solo",
        rider_ids: [...unscoredContenderIds],
        gap_seconds: 0,
        cohesion: 1,
      });
    }
  }

  // #5812 (invariant #4971): frontens grupper og de grupper finalen HENTER,
  // gaar op i placerings-grupperne. Det er et reelt gruppeskift og skal staa i
  // tidslinjen, ellers kan et split paa samme (sidste) segment paastaa en
  // gruppe rytteren aldrig ender i. Foer skete det naesten aldrig (udbrud og
  // splits blev hentet foer finalen); med lad-gaa-fasen sker det oftere.
  for (const caughtGroup of [...frontPool, ...caughtGroups]) {
    const members = new Set(caughtGroup.rider_ids);
    for (const placement of placementGroups) {
      const riderIds = placement.rider_ids.filter((id) => members.has(id));
      if (riderIds.length === 0 || placement.id === caughtGroup.id) continue;
      events.push({
        km: finishKm,
        type: "group_merged",
        params: { group_id: caughtGroup.id, into_group_id: placement.id, rider_ids: riderIds },
      });
    }
  }

  if (placementGroups.length > 1) {
    const winner = placementGroups[0];
    const runnerUpGap = placementGroups[1].gap_seconds;
    events.push({
      km: finishKm,
      type: "finale_attack",
      params: { kind: "placement_gap", group_id: winner.id, gap_seconds: round2(runnerUpGap - winner.gap_seconds) },
    });
  }

  // ── Sejrstypen (#5577, spec M2) ──────────────────────────────────────────
  // Finalen ved hvordan etapen blev afgjort: hvor mange der kaempede om sejren,
  // hvor stort feltet var, og om puljen kun var et udbrud. Klassifikationen bor
  // i winType.ts; her afgoeres den ÉN gang og baeres af finalens eget
  // afgoerelses-event, som index.ts's buildFinishEvent laeser (én kilde, saa
  // finish-eventets win_type og finalens event aldrig kan vaere uenige).
  //
  // `sprint_decided` udsendes KUN ved en massespurt. Foer kom det for enhver
  // vinder, og filmen skrev "det bliver taet mellem X og forfoelgerne" efter en
  // solosejr. Ellers et `finale_attack` (kind "stage_decided"): med `rider_id`
  // naar vinderen koerte fra de andre (solo, eller en selektiv finale), saa
  // filmen viser "X angriber i finalen"; ved en reduceret spurt paa en
  // massefinale-rute hedder feltet `winner_rider_id`, saa filmen tier og
  // maallinjen ("vinder en taet finish") fortaeller det.
  const winnerGroup = placementGroups[0] ?? survivingGroups[0] ?? null;
  if (winnerGroup) {
    const winnerId = winnerGroup.rider_ids[0];
    const massFinish = isMassFinishRoute(route);
    const decidedInPool = placementGroups.length > 0;
    const frontPoolSize = frontPool.reduce((n, g) => n + g.rider_ids.length, 0);
    const winType = classifyRoadWinType({
      poolSize: decidedInPool ? contenderIds.length : winnerGroup.rider_ids.length,
      fieldSize,
      massFinish,
      escapeOnlyPool:
        !decidedInPool ||
        (contenderIds.length === frontPoolSize && frontPool.every((g) => g.kind === "breakaway" || g.kind === "solo")),
      bunchMinFieldFraction: extra.bunchCatchMinFieldFraction,
      bunchMinRiders: extra.bunchCatchMinRiders,
    });
    if (winType === "sprint_win") {
      events.push({
        km: finishKm,
        type: "sprint_decided",
        params: {
          winner_rider_id: winnerId,
          group_id: winnerGroup.id,
          finale_type: route.finale_type,
          win_type: winType,
        },
      });
    } else {
      // Kun naar vinderen kom ALENE over stregen: paa en selektiv finale deler
      // ryttere med lige score tier (samme gruppe), og saa har ingen koert fra
      // de andre (CodeRabbit-fund).
      const riderGotClear = winnerGroup.rider_ids.length === 1 && (winType === "solo_win" || !massFinish);
      events.push({
        km: finishKm,
        type: "finale_attack",
        params: {
          kind: "stage_decided",
          ...(riderGotClear ? { rider_id: winnerId } : { winner_rider_id: winnerId }),
          group_id: winnerGroup.id,
          finale_type: route.finale_type,
          win_type: winType,
        },
      });
    }
  }

  const newGroups: RaceGroup[] = [...placementGroups, ...survivingGroups];

  // Eksplicit maal-raekkefolge (#4615): placerings-tiers foerst (allerede i
  // score-orden), derefter de overlevende jagt-grupper sorteret paa gap. Inden
  // for hver overlevende gruppe ordnes rytterne paa samme finale-score, saa
  // raekkefolgen er evne-baseret og ikke alfabetisk. index.ts rangerer paa
  // (tid, denne raekkefolge, rider_id) — saa lige tid stadig giver en stabil,
  // meningsfuld placering i stedet for et alfabetisk opgoer.
  const orderedSurvivors = [...survivingGroups].sort(
    (a, b) => a.gap_seconds - b.gap_seconds || compareIds(a.id, b.id),
  );
  const finishOrder: string[] = [
    ...placementGroups.flatMap((g) => g.rider_ids),
    ...orderedSurvivors.flatMap((g) => {
      const byScore = [...g.rider_ids].sort((a, b) =>
        (adjustedScores.get(b) ?? -Infinity) - (adjustedScores.get(a) ?? -Infinity) ||
        baselineTieBreak(a, b),
      );
      // #2757 G18: ogsaa feltet bag et overlevende udbrud (samme gruppetid, kun raekkefoelgen).
      return gcCaptainRollInApplies(ctx) ? rollIn2757(byScore.map((riderId) => ({ riderId }))).map((s) => s.riderId) : byScore;
    }),
  ];

  // #6200: bogen fra nedkoerslens regruppering er brugt op her (types.ts).
  const base: EngineState = { ...state };
  delete base.finish_descent_regroup;
  delete base.finish_catch_6912;
  const nextState: EngineState = { ...base, groups: newGroups, finish_order: finishOrder,
    ...(finaleCohorts !== state.shared_grupetto_groups ? { shared_grupetto_groups: finaleCohorts } : {}), ...(catchPlaces ? { finish_catch_km_6912: catchPlaces } : {}) };
  return { state: nextState, events };
};
