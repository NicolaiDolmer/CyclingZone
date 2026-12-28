/**
 * #3514 fase 1-rest: motor-wiring for mandat-modellen.
 * =================================================
 * Spec: docs/superpowers/specs/2026-08-07-board-mandate-rework-design.md §3.1-3.3
 * Addendum (A2/A7): docs/superpowers/specs/2026-09-01-board-mandate-addendum-personer-med-stemme.md
 *
 * WIRET BAG KILL-SWITCH (fase 1-rest, 1/9). `applyWeekendSync`/`applySeasonEndSync`/
 * `unlockExtraordinaryRequestForTeam` er de tre indgange `boardWeekendFinalization.js`,
 * `economyEngine.js` og `boardMidSeason.js` kalder. Alle tre tjekker kill-switchen
 * (`board_mandate_model_enabled`) FØRST og returnerer `null` med det samme når den
 * er 'off' — ingen anden læsning eller skrivning sker. OFF er stadig bit-for-bit
 * nuværende adfærd: board_profiles forbliver den flade spilleren ser, disse
 * funktioner skriver KUN til skyggemodellens egne tabeller (board_relations,
 * board_vision_milestones, board_satisfaction_events.mandate_id/milestone_id).
 *
 * #4839: alle SKRIVE-indgange her sender `engineWrite: true` til flag-tjekket, så
 * 'beta' skriver skyggedata for ALLE hold (motoren har ingen viewer at spørge
 * "er du beta-tester" om). `loadRelation` er den eneste LÆSE-indgang i filen og
 * bliver derfor ved med at være ren `isBetaTester`-gatet. 'off' stopper begge.
 *
 * De fire ting motoren gør (spec §3):
 *   1. Weekend-opdatering → ÉT confidence-tal (ikke tre).
 *   2. Milepæls-evaluering: forfaldne i mål-sæsonen (engangs-tillidsslag +
 *      formandsbeat) OG tidligt nåede (A7: "fejr straks + fyld op").
 *   3. Mid-season check-in låser 1 ekstraordinær samtale op.
 *   4. Årsmødets tillids-trappe tildeles ved forhandlingens start (ren,
 *      `allocateNegotiationPower` — wires ind i årsmøde-API'et, som ikke er en
 *      del af denne PR, jf. GRÆNSER).
 *
 * Alt regnestykke ligger i boardMandate.js (ren). Denne fil er I/O + rækkefølge.
 */

import {
  adjustmentsAllowedFor,
  buildCategoryScores,
  computeMilestoneHitReward,
  computeMilestoneMissPenalty,
  getTrustTier,
} from "./boardMandate.js";
import { buildGoalKey, evaluateGoalProgress, generateBoardGoals } from "./boardGoals.js";
import { clamp, clampSatisfaction } from "./boardUtils.js";
import { WEEKEND_SATISFACTION_CLAMP, WEEKEND_SATISFACTION_CLAMP_UP } from "./boardConstants.js";
import { isBoardMandateModelEnabled } from "./boardMandateFlag.js";
import { readReputationStage, isReputationReadEnabled } from "./reputationFlag.js";
import { resolveThresholds } from "./boardNegotiationThresholds.js";
import { findNextSeason } from "./seasonLookup.js";
import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { fetchAllRows } from "./supabasePagination.js";
import { captureException } from "./sentry.js";
import { generateBoardMemberNames } from "./boardMandateNames.js";
import { boardFullRiderSelectFor, resolveBoardFullRiderSelect } from "./boardProfileAbilities9545.js";
import { buildGoalBasis } from "./boardGoalBasis.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function ensureSupabase(supabase) {
  if (!supabase?.from) throw new Error("Supabase client is required");
}

// ---------------------------------------------------------------------------
// 1. Milepæls-evaluering (ren)
// ---------------------------------------------------------------------------
/**
 * Er milepælens mål opfyldt LIGE NU, uanset om vi er i mål-sæsonen?
 *
 * Genbruger `evaluateGoalProgress`s `met`-felt (boardGoals.js) i stedet for
 * `evaluateGoal` direkte: det er den samme "fuldt nået"-regel BoardPage allerede
 * bruger til afkrydsning, og den ene der korrekt håndterer kumulative
 * stage_wins/gc_wins-mål (som `evaluateGoal` selv returnerer `null` for,
 * uanset `isFinalSeason` — de tælles kun via `cumulativeStats`, #4377-klassen).
 * At bruge to forskellige "er den nået"-regler i mandat-motoren og på
 * BoardPage ville genskabe præcis den slags kontekst-drift reworket findes
 * for at fjerne.
 */
function isMilestoneGoalMet(milestone, { standing, team, context = {} } = {}) {
  const goal = milestone?.goal ?? {};
  return evaluateGoalProgress(goal, standing, team, { ...context, isFinalSeason: true }).met === true;
}

/**
 * #7964 · Mangler sponsor_growth-målet sit målegrundlag? Samme betingelse som
 * evaluateGoalProgress' awaiting_data-gren for sponsor_growth (boardGoals.js):
 * intet afsluttet plan-år med sponsortal at sammenligne med, eller ingen måling
 * af indeværende sæson. Kun sponsor_growth; øvrige måltyper er uændrede.
 */
function isSponsorGrowthUnmeasurable(goal, context = {}) {
  if (goal?.type !== "sponsor_growth") return false;
  const baseline = context?.sponsorGrowthBaselineIncome;
  const current = context?.sponsorGrowthCurrentIncome;
  return !(Number(baseline) > 0) || current == null;
}

/**
 * Fælles kvitterings-form for BÅDE rettidig og tidlig milepæls-afgørelse
 * (spec §3.1 punkt 4 / addendum A7). `isEarly` afgør kun `achieved_early` +
 * `slot_open` + hvilken beat-nøgle formanden taler med — regnestykket
 * (belønning/straf, loft på 15) er identisk.
 */
function buildMilestoneOutcome(milestone, { met, isEarly, weight }) {
  const goal = milestone?.goal ?? {};
  const delta = met
    ? computeMilestoneHitReward(goal, weight)
    : -computeMilestoneMissPenalty(goal, weight);

  return {
    milestone_id: milestone?.id ?? null,
    milestone_key: milestone?.milestone_key ?? null,
    status: met ? "achieved" : "missed",
    // A7 (ejer-valg 1/9): en visions-milepæl nået FØR sin mål-sæson lukkes MED
    // DET SAMME i stedet for at vente — "fejr straks + fyld op". Et tomt slot
    // åbnes på tidslinjen; næste årsmøde foreslår en erstatning (fase 2-UI,
    // ikke bygget her — kun data-krogen).
    achieved_early: Boolean(isEarly && met),
    slot_open: Boolean(isEarly && met),
    confidence_delta: delta,
    goal_type: goal?.type ?? null,
    goal_label: goal?.label ?? null,
    is_headline: Boolean(milestone?.is_headline),
    // Formandens beat hentes i fase 2 ud fra denne kode + medlemmets arketype;
    // motoren opfinder ikke tekst.
    chairman_beat_key: met
      ? (isEarly ? "mandate.milestone.achieved_early" : "mandate.milestone.achieved")
      : "mandate.milestone.missed",
  };
}

/**
 * Hvilke milepæle forfalder i denne sæson, og hvad koster/giver de?
 *
 * Ejer-beslutning 3 (7/8): en misset milepæl giver ÉT synligt engangs-tillidsslag
 * skaleret efter vægt. Visionen fortsætter uforstyrret, der er ingen kaskade ind
 * i næste mandat, og en misset milepæl ændrer ikke de øvrige milepæles mål-sæsoner.
 */
export function evaluateDueMilestones({
  milestones = [],
  seasonNumber,
  standing,
  team,
  context = {},
} = {}) {
  const season = Number(seasonNumber);
  if (!Number.isFinite(season)) return [];

  return (milestones || [])
    .filter((milestone) => milestone?.status === "pending"
      && Number(milestone?.target_season_number) === season)
    // #7964 (ejer 12/11): "kan ikke måles" er ikke "fejlet". En sponsor-vækst-
    // milepæl uden målegrundlag får ingen afgørelse (ingen status, intet
    // tillidsslag) i stedet for at blive dømt misset.
    .filter((milestone) => !isSponsorGrowthUnmeasurable(milestone?.goal, context))
    .map((milestone) => buildMilestoneOutcome(milestone, {
      met: isMilestoneGoalMet(milestone, { standing, team, context }),
      isEarly: false,
      weight: Number(milestone?.weight ?? 1),
    }));
}

/**
 * A7 (addendum, ejer-valg 1/9): hvilke ENDNU IKKE forfaldne milepæle er
 * allerede opfyldt? "Milepæl nået FØR mål-sæsonen" — evidensen (død bestyrelse
 * = klage nr. 1) er stærkere end da §3.1's "evalueres i mål-sæsonen"-linje blev
 * låst 7/8, så dette er en bevidst, afgrænset genåbning for netop den
 * situation. En misset milepæl rammes ALDRIG her (kun i sin egen mål-sæson,
 * via `evaluateDueMilestones`) — kun tidlig SUCCES fejres tidligt.
 */
export function evaluateEarlyMilestones({
  milestones = [],
  seasonNumber,
  standing,
  team,
  context = {},
} = {}) {
  const season = Number(seasonNumber);
  if (!Number.isFinite(season)) return [];

  return (milestones || [])
    .filter((milestone) => milestone?.status === "pending"
      && Number(milestone?.target_season_number) > season
      && isMilestoneGoalMet(milestone, { standing, team, context }))
    .map((milestone) => buildMilestoneOutcome(milestone, {
      met: true,
      isEarly: true,
      weight: Number(milestone?.weight ?? 1),
    }));
}

// ---------------------------------------------------------------------------
// 2. Weekend-opdatering → ét confidence-tal (ren)
// ---------------------------------------------------------------------------

/**
 * #4578 · Maal-tilstande til kvitteringens `goal_states`-kolonne (se
 * database/2026-09-02-4578-board-satisfaction-events-goal-states.sql).
 * Ét element pr. `evaluation.goalEvaluations` (evaluateBoardSeason's rå
 * evaluateGoalProgress-resultater — se boardEvaluation.js) — samme kilde
 * `computeRelationUpdateFromEvaluation` allerede læser `goalsMet`/`goals`
 * fra. `goal_key` er `boardGoals.js::buildGoalKey(ev)` (indholdsbaseret,
 * IKKE et id — mål har aldrig haft id'er, prod-fund 2/9), SAMME nøgle
 * `boardRoom.js::deriveGoalMovements` slår op mod. Ingen evaluation eller
 * tom `goalEvaluations` → tomt array, aldrig et kast.
 */
function toNumberOrNull(value) {
  if (value == null) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function buildGoalStatesFromEvaluation(evaluation) {
  return (evaluation?.goalEvaluations || []).map((goalEvaluation) => ({
    goal_key: buildGoalKey(goalEvaluation),
    type: goalEvaluation?.type ?? null,
    status: goalEvaluation?.status ?? null,
    met: Boolean(goalEvaluation?.met),
    score_pct: toNumberOrNull(goalEvaluation?.score_pct),
    actual: toNumberOrNull(goalEvaluation?.actual),
    target: toNumberOrNull(goalEvaluation?.target),
  }));
}

// #7088 · Tilliden er ANKRET, ikke additiv.
// ---------------------------------------------------------------------------
// `evaluation.feedback.satisfaction_delta` er et MÅLNIVEAU i forhold til
// sæsonstart (hele sæsonens bevægelse indtil nu), ikke et skridt. Før #7088
// lagde hver løbsafslutning det oveni den løbende værdi igen, så tilliden
// mættede på 0 eller 100 (prod 23/10: langt de fleste hold på en af de to
// yderværdier). Nu genbruges board_profiles' model (boardWeekendUpdate.js):
//   target = sæsonens anker + satisfaction_delta,
//   weekend: bevæg mod target med samme asymmetriske loft pr. kørsel,
//   sæsonslut: lander på target (dommen), som processTeamSeasonEnd gør.
// Ankeret gemmes i `confidence_source.season_anchor` ({ season_id, confidence })
// — ingen ny kolonne. Mangler det, eller hører det til en anden sæson, ankres
// på den aktuelle værdi (selv-healende ved sæsonskifte, samme regel som
// board_profiles.season_start_satisfaction). `season_end_season_id` markerer
// at sæsonens dom er afsagt; en genkørsel (repair-stien) eller en sen
// weekend-kørsel for samme sæson lægger den derfor ikke på igen.

function readRelationSource(relation) {
  const source = relation?.confidence_source;
  return source && typeof source === "object" && !Array.isArray(source) ? source : {};
}

/**
 * Sæsonens anker for relationen. Gyldigt kun når det hører til `seasonId`;
 * ellers ankres på den aktuelle confidence (`reanchored: true`).
 */
export function resolveRelationSeasonAnchor(relation, seasonId = null) {
  const stored = readRelationSource(relation).season_anchor;
  const key = seasonId ?? null;
  if (stored && typeof stored === "object" && (stored.season_id ?? null) === key
    && stored.confidence !== null && stored.confidence !== undefined
    && Number.isFinite(Number(stored.confidence))) {
    return { anchor: clampSatisfaction(Number(stored.confidence)), reanchored: false };
  }
  return { anchor: clampSatisfaction(Number(relation?.confidence ?? 50)), reanchored: true };
}

/** Er sæsonens dom allerede afsagt for relationen? */
export function isRelationSeasonFinalized(relation, seasonId = null) {
  if (seasonId == null) return false;
  return readRelationSource(relation).season_end_season_id === seasonId;
}

/**
 * Ét skridt mod target med board_profiles' asymmetriske loft
 * (WEEKEND_SATISFACTION_CLAMP nedad, WEEKEND_SATISFACTION_CLAMP_UP opad).
 * Overskyder aldrig target: et kald der allerede står på target flytter intet.
 */
export function stepConfidenceTowardTarget(current, target) {
  const from = clampSatisfaction(Number(current ?? 50));
  const to = clampSatisfaction(Number(target ?? from));
  const step = clamp(to - from, -WEEKEND_SATISFACTION_CLAMP, WEEKEND_SATISFACTION_CLAMP_UP);
  return clampSatisfaction(from + step);
}

/**
 * Oversæt én sæson-evaluering til den nye relations-tilstand.
 *
 * `evaluateBoardSeason` (boardEvaluation.js) er UÆNDRET og bruges som i dag,
 * clamp-mekanikken og forventnings-baselinen genbruges (spec §3.1: "eksisterende
 * vægte og evaluerings-motor genbruges"). Det eneste nye er at resultatet lander
 * ét sted i stedet for tre, og at kvitteringen følger med tallet.
 *
 * #7088: ankret og idempotent (se blokken ovenfor). Samme evaluering kørt to
 * gange flytter højst ét loft-skridt mere mod det SAMME target, aldrig forbi.
 * `reasonCategory: "season_end"` lander på target og markerer sæsonen afsluttet.
 */
export function computeRelationUpdateFromEvaluation({
  relation,
  evaluation,
  reasonCategory = "weekend_update",
  raceId = null,
  raceName = null,
  seasonId = null,
} = {}) {
  const before = clampSatisfaction(Number(relation?.confidence ?? 50));
  const rawDelta = Number(evaluation?.feedback?.satisfaction_delta ?? 0);
  const seasonDelta = Number.isFinite(rawDelta) ? rawDelta : 0;
  const isSeasonEnd = reasonCategory === "season_end";
  const previousSource = readRelationSource(relation);
  const { anchor } = resolveRelationSeasonAnchor(relation, seasonId);
  const target = clampSatisfaction(anchor + seasonDelta);
  const finalized = isRelationSeasonFinalized(relation, seasonId);
  // En afsagt sæson-dom flyttes ikke af en sen weekend-kørsel eller en
  // genkørsel af sæsonslut for samme sæson.
  const after = finalized
    ? before
    : (isSeasonEnd ? target : stepConfidenceTowardTarget(before, target));

  const confidenceSource = {
    method: reasonCategory,
    delta: after - before,
    goals_met: evaluation?.goalsMet ?? 0,
    goals_total: Array.isArray(evaluation?.goals) ? evaluation.goals.length : 0,
    overall_score: evaluation?.overallScore ?? null,
    season_delta: seasonDelta,
    target,
    season_anchor: { season_id: seasonId ?? null, confidence: anchor },
  };
  const finalizedSeasonId = (isSeasonEnd && seasonId != null)
    ? seasonId
    : (previousSource.season_end_season_id ?? null);
  if (finalizedSeasonId != null) confidenceSource.season_end_season_id = finalizedSeasonId;

  return {
    confidence: after,
    finalized,
    category_scores: buildCategoryScores(evaluation?.scoreBreakdown?.categories),
    confidence_source: confidenceSource,
    // Kvittering i det FÆLLES feed (board_satisfaction_events), ikke i en ny strøm.
    receipt: {
      satisfaction_before: before,
      satisfaction_after: after,
      satisfaction_delta: after - before,
      goals_met: evaluation?.goalsMet ?? 0,
      goals_total: Array.isArray(evaluation?.goals) ? evaluation.goals.length : 0,
      reason_category: reasonCategory,
      race_id: raceId,
      race_name: raceName,
      // #4578 · Mål-for-mål-snapshot til boardRoom.js's Last movement/
      // stemning/ejer-stemme. persistConfidenceChange spreader `receipt` ind
      // i board_satisfaction_events-insertet, så kolonnen følger med
      // automatisk uden ændringer dér.
      goal_states: buildGoalStatesFromEvaluation(evaluation),
    },
  };
}

/**
 * Læg milepæls-udfald oveni en confidence-værdi. Rækkefølgen er bindende:
 * sæsonens almindelige evaluering FØRST, milepælene DEREFTER, ellers ville et
 * engangs-slag blive clampet væk af sæson-deltaet og kvitteringen ville vise et
 * tal spilleren aldrig så.
 */
export function applyMilestoneDeltas(confidenceBefore, outcomes = []) {
  let current = clampSatisfaction(Number(confidenceBefore ?? 50));
  const steps = [];
  for (const outcome of outcomes || []) {
    const before = current;
    current = clampSatisfaction(current + Number(outcome?.confidence_delta ?? 0));
    steps.push({
      ...outcome,
      confidence_before: before,
      confidence_after: current,
      // Det FAKTISKE slag efter clamp, det er dét spilleren ser, og dermed dét
      // kvitteringen skal vise. Et hold på 4 tillid kan ikke tabe 10.
      applied_delta: current - before,
    });
  }
  return { confidence: current, steps };
}

// ---------------------------------------------------------------------------
// 3. Tillids-trappen ved årsmødets start
// ---------------------------------------------------------------------------
/**
 * Tildel forhandlingsmagt ud fra confidence PÅ MØDETIDSPUNKTET og frys den.
 * Frysningen er ikke pynt: uden den ville en spiller der taber tillid midt i en
 * forhandling få trukket en justering væk under sig.
 */
export function allocateNegotiationPower(confidence) {
  const tier = getTrustTier(confidence);
  return {
    adjustments_allowed: adjustmentsAllowedFor(confidence),
    counteroffer_generosity: tier.counterofferGenerosity,
    trust_tier: tier.key,
    confidence_at_allocation: clampSatisfaction(Number(confidence ?? 50)),
  };
}

// ---------------------------------------------------------------------------
// 4. I/O: alle indgange er flag-gatede
// ---------------------------------------------------------------------------
/**
 * Hent holdets relation. Returnerer null hvis flaget er off, så en kalder der
 * glemmer at tjekke flaget ikke ved et uheld kan begynde at læse den nye model.
 *
 * #4839: LÆSE-indgang — INGEN `engineWrite`. I `beta` ser kun beta-testere/admin
 * skyggemodellen, selvom motoren skriver den for alle.
 */
export async function loadRelation(supabase, teamId, { isBetaTester = false } = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester })) return null;

  const { data, error } = await supabase
    .from("board_relations")
    .select("id, team_id, confidence, category_scores, confidence_source, last_event_at")
    .eq("team_id", teamId)
    .maybeSingle();

  if (error) throw new Error(`board_relations lookup failed: ${error.message}`);
  return data ?? null;
}

/**
 * Skriv en ny confidence + kvittering. Ét kald = ét tal + én kvittering, aldrig
 * det ene uden det andet, det er hele pointen med "kvittering for alt", og det
 * er grunden til at de to skrivninger ligger i samme funktion.
 */
export async function persistConfidenceChange(supabase, {
  relationId,
  teamId,
  seasonId,
  boardId = null,
  mandateId = null,
  milestoneId = null,
  confidence,
  categoryScores,
  confidenceSource,
  receipt,
} = {}) {
  ensureSupabase(supabase);

  const now = new Date().toISOString();
  const update = {
    confidence: clampSatisfaction(Number(confidence)),
    confidence_source: confidenceSource ?? {},
    last_event_at: now,
    updated_at: now,
  };
  if (categoryScores && Object.keys(categoryScores).length > 0) {
    update.category_scores = categoryScores;
  }

  const { error: relationError } = await supabase
    .from("board_relations")
    .update(update)
    .eq("id", relationId);
  if (relationError) throw new Error(`board_relations update failed: ${relationError.message}`);

  if (!receipt) return { confidence: update.confidence, receipt_written: false };

  const { error: eventError } = await supabase
    .from("board_satisfaction_events")
    .insert({
      board_id: boardId,
      team_id: teamId,
      season_id: seasonId,
      mandate_id: mandateId,
      milestone_id: milestoneId,
      ...receipt,
    });
  // En manglende kvittering er en RIGTIG fejl, ikke en logline: et tal der har
  // flyttet sig uden kvittering er præcis den tilstand reworket skal afskaffe.
  if (eventError) throw new Error(`board_satisfaction_events insert failed: ${eventError.message}`);

  return { confidence: update.confidence, receipt_written: true };
}

/**
 * Mid-season check-in låser 1 ekstraordinær samtale op (ejer-beslutning 5).
 * Idempotent: kalder man to gange i samme sæson, låses der ikke to op.
 */
export async function unlockExtraordinaryRequest(supabase, { mandateId } = {}) {
  ensureSupabase(supabase);
  const { data, error } = await supabase
    .from("board_mandates")
    .update({ extraordinary_request_unlocked: true, updated_at: new Date().toISOString() })
    .eq("id", mandateId)
    .eq("status", "active")
    .eq("extraordinary_request_unlocked", false)
    .select("id");

  if (error) throw new Error(`board_mandates unlock failed: ${error.message}`);
  return { unlocked: Array.isArray(data) ? data.length > 0 : Boolean(data) };
}

// ---------------------------------------------------------------------------
// 5. Produktions-indgange: de tre kald boardWeekendFinalization.js,
//    economyEngine.js og boardMidSeason.js foretager. Hver tjekker
//    kill-switchen FØRST og returnerer `null` med det samme når den er 'off'
//    — ingen anden læsning/skrivning sker, og kalderen behøver ikke selv
//    tjekke flaget (én kilde til "er dette wiret", ikke tre).
// ---------------------------------------------------------------------------

async function fetchRelationRow(supabase, teamId) {
  const { data, error } = await supabase
    .from("board_relations")
    .select("id, team_id, confidence, category_scores, confidence_source")
    .eq("team_id", teamId)
    .maybeSingle();
  if (error) throw new Error(`board_relations lookup failed: ${error.message}`);
  return data ?? null;
}

async function fetchActiveMandateRow(supabase, teamId, seasonId) {
  if (!seasonId) return null;
  const { data, error } = await supabase
    .from("board_mandates")
    .select("id, focus")
    .eq("team_id", teamId)
    .eq("season_id", seasonId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw new Error(`board_mandates lookup failed: ${error.message}`);
  return data ?? null;
}

async function fetchPendingMilestones(supabase, teamId) {
  const { data, error } = await supabase
    .from("board_vision_milestones")
    .select("id, milestone_key, goal, target_season_number, origin, weight, is_headline, status")
    .eq("team_id", teamId)
    .eq("status", "pending");
  if (error) throw new Error(`board_vision_milestones lookup failed: ${error.message}`);
  return data ?? [];
}

/**
 * Skriv ÉT milepæls-udfald: opdatér milepælen selv (status/achieved_early/
 * slot_open) OG confidence + kvittering i samme funktion, samme princip som
 * `persistConfidenceChange` — aldrig et tal uden sin kvittering.
 */
async function persistMilestoneOutcome(supabase, { teamId, seasonId, mandateId, relationId, step, confidenceSource = null }) {
  const now = new Date().toISOString();
  const { error: milestoneError } = await supabase
    .from("board_vision_milestones")
    .update({
      status: step.status,
      evaluated_at: now,
      confidence_delta: step.applied_delta,
      achieved_early: Boolean(step.achieved_early),
      slot_open: Boolean(step.slot_open),
      updated_at: now,
    })
    .eq("id", step.milestone_id);
  if (milestoneError) throw new Error(`board_vision_milestones update failed: ${milestoneError.message}`);

  await persistConfidenceChange(supabase, {
    relationId,
    teamId,
    seasonId,
    mandateId,
    milestoneId: step.milestone_id,
    confidence: step.confidence_after,
    confidenceSource,
    receipt: {
      satisfaction_before: step.confidence_before,
      satisfaction_after: step.confidence_after,
      satisfaction_delta: step.applied_delta,
      goals_met: step.status === "achieved" ? 1 : 0,
      goals_total: 1,
      reason_category: step.chairman_beat_key,
    },
  });
}

/**
 * Weekend-indgang (kaldes fra boardWeekendFinalization.js, én gang pr.
 * ikke-baseline 1yr-board pr. finaliseret løbsweekend).
 *
 * `evaluation` er FULDE returværdien af `evaluateBoardSeason` (boardEvaluation.js)
 * for holdets 1yr-board — den evaluering flag-off-stien allerede regner og
 * bruger til at opdatere `board_profiles.satisfaction`. Vi genbruger den 1:1
 * (spec §3.1: "eksisterende vægte og evalueringsmotor genbruges") i stedet for
 * at regne noget nyt.
 *
 * Returnerer `null` uden nogen læsning/skrivning når flaget er off ELLER holdet
 * ikke har en skyggerelation endnu (fx oprettet efter seneste skyggedata-
 * genopbygning — kendt afgrænsning, se scripts/rebuild-board-mandate-shadow-3514.mjs).
 */
export async function applyWeekendSync(supabase, {
  teamId,
  seasonId,
  evaluation,
  raceId = null,
  raceName = null,
  isBetaTester = false,
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite: true })) return null;
  if (!evaluation) return null;

  const relation = await fetchRelationRow(supabase, teamId);
  if (!relation) return { skipped: "no_shadow_relation" };

  // #7088: sæsonens dom er afsagt → en sen weekend-kørsel for samme sæson
  // flytter intet (og skriver ingen tom kvittering).
  if (isRelationSeasonFinalized(relation, seasonId)) return { skipped: "season_finalized" };

  const mandate = await fetchActiveMandateRow(supabase, teamId, seasonId);
  const update = computeRelationUpdateFromEvaluation({
    relation,
    evaluation,
    reasonCategory: "weekend_update",
    raceId,
    raceName,
    seasonId,
  });

  await persistConfidenceChange(supabase, {
    relationId: relation.id,
    teamId,
    seasonId,
    mandateId: mandate?.id ?? null,
    confidence: update.confidence,
    categoryScores: update.category_scores,
    confidenceSource: update.confidence_source,
    receipt: update.receipt,
  });

  return { confidence: update.confidence };
}

/**
 * Sæson-slut-indgang (kaldes fra economyEngine.js's processTeamSeasonEnd, ÉN
 * gang pr. hold, EFTER at alle holdets board_profiles-planer er behandlet).
 *
 * Rækkefølgen indeni er bindende (se applyMilestoneDeltas-kommentaren):
 *   1. Sæsonens ordinære 1yr-evaluering (mandateEvaluation) FØRST.
 *   2. Milepælene (forfaldne + tidligt nåede, A7) DEREFTER, oven på det
 *      allerede opdaterede tal.
 *
 * `milestoneContexts` er én { planType: '3yr'|'5yr', context } pr. langsigtet
 * board holdet har, med den SAMME `context` som `economyEngine.js` allerede
 * byggede til at evaluere DET boards egen `evaluateBoardSeason`-kald — en
 * milepæl skal evalueres med den kontekst (cumulative stats, planStart*-felter)
 * den plan den kom fra faktisk havde, ikke en gættet fælles kontekst.
 */
export async function applySeasonEndSync(supabase, {
  teamId,
  seasonId,
  seasonNumber,
  standing,
  team,
  mandateEvaluation = null,
  milestoneContexts = [],
  isBetaTester = false,
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite: true })) return null;

  const relation = await fetchRelationRow(supabase, teamId);
  if (!relation) return { skipped: "no_shadow_relation" };

  const mandate = await fetchActiveMandateRow(supabase, teamId, seasonId);
  let confidence = clampSatisfaction(Number(relation.confidence ?? 50));
  // #7088: kilden føres videre gennem milepæls-skrivningerne, så ankeret og
  // "dommen er afsagt"-mærket ikke slettes af dem.
  let confidenceSource = readRelationSource(relation);

  // #7088: dommen lander på sæsonens anker + delta (ikke oveni den løbende
  // værdi), og kun én gang pr. sæson (genkørsel via repair-stien = no-op).
  if (mandateEvaluation && !isRelationSeasonFinalized(relation, seasonId)) {
    const update = computeRelationUpdateFromEvaluation({
      relation,
      evaluation: mandateEvaluation,
      reasonCategory: "season_end",
      seasonId,
    });
    confidence = update.confidence;
    confidenceSource = update.confidence_source;

    await persistConfidenceChange(supabase, {
      relationId: relation.id,
      teamId,
      seasonId,
      mandateId: mandate?.id ?? null,
      confidence: update.confidence,
      categoryScores: update.category_scores,
      confidenceSource: update.confidence_source,
      receipt: update.receipt,
    });
  }

  const milestones = milestoneContexts.length ? await fetchPendingMilestones(supabase, teamId) : [];
  const outcomes = [];
  const seen = new Set();
  for (const { planType, context } of milestoneContexts) {
    const originMilestones = milestones.filter((m) => m.origin === planType);
    const due = evaluateDueMilestones({ milestones: originMilestones, seasonNumber, standing, team, context });
    const early = evaluateEarlyMilestones({ milestones: originMilestones, seasonNumber, standing, team, context });
    for (const outcome of [...due, ...early]) {
      if (outcome?.milestone_id && !seen.has(outcome.milestone_id)) {
        seen.add(outcome.milestone_id);
        outcomes.push(outcome);
      }
    }
  }

  if (outcomes.length) {
    const applied = applyMilestoneDeltas(confidence, outcomes);
    for (const step of applied.steps) {
      confidenceSource = { ...confidenceSource, method: step.chairman_beat_key, delta: step.applied_delta };
      await persistMilestoneOutcome(supabase, {
        teamId, seasonId, mandateId: mandate?.id ?? null, relationId: relation.id, step, confidenceSource,
      });
    }
    confidence = applied.confidence;
  }

  return { confidence, milestones_evaluated: outcomes.length };
}

/**
 * Mid-season-indgang (kaldes fra boardMidSeason.js for ALLE hold der når
 * midpoint-checkpointet, uanset om selve check-in-banneren udløses).
 * Ejer-beslutning 5: check-in'et låser 1 ekstraordinær samtale op — idempotent
 * via `unlockExtraordinaryRequest`s `extraordinary_request_unlocked = false`-filter.
 */
export async function unlockExtraordinaryRequestForTeam(supabase, {
  teamId,
  seasonId,
  isBetaTester = false,
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite: true })) return null;

  const mandate = await fetchActiveMandateRow(supabase, teamId, seasonId);
  if (!mandate) return { unlocked: false, reason: "no_active_mandate" };
  return unlockExtraordinaryRequest(supabase, { mandateId: mandate.id });
}

// ---------------------------------------------------------------------------
// 6. Årsmødet: proposeNextMandate (spec §4.1, #4557 S-M2c)
// ---------------------------------------------------------------------------

/**
 * Marker holdets AKTIVE mandat for `seasonId` completed. Kaldes ved
 * sæson-slut, FØR næste sæsons mandat foreslås (spec §4.1 punkt 1) — det
 * aktive mandats kvittering (season_end) er allerede skrevet af
 * `applySeasonEndSync`, denne funktion rører kun status-feltet.
 */
export async function completeActiveMandate(supabase, { teamId, seasonId } = {}) {
  ensureSupabase(supabase);
  if (!seasonId) return { updated: false };
  const { data, error } = await supabase
    .from("board_mandates")
    .update({ status: "completed", updated_at: new Date().toISOString() })
    .eq("team_id", teamId)
    .eq("season_id", seasonId)
    .eq("status", "active")
    .select("id");
  if (error) throw new Error(`board_mandates complete failed: ${error.message}`);
  return { updated: Array.isArray(data) ? data.length > 0 : Boolean(data) };
}

// ---------------------------------------------------------------------------
// 6a. #6773 · Mandater for en afsluttet sæson
// ---------------------------------------------------------------------------
//
// Fund (generalprøven #6751): mandater foreslået sidst i en sæson (ny-holds-
// stien foreslår for den NUVÆRENDE sæson) blev underskrevet efter sæsonens
// slut, fordi sæsonskiftet kun lukkede `active` for netop den afsluttede
// sæsons id. De stod derefter `active` side om side med næste sæsons mandat,
// og læsere uden sæsonfilter (Boardroom, bonusmål) kunne vælge det gamle.
//
// Tre regler herfra:
//   1. Læsere vælger mandatet for den AKTUELLE sæson
//      (`queryCurrentSeasonActiveMandate`).
//   2. Sæsonskiftet lukker ALT for afsluttede sæsoner, ikke kun den der slutter
//      nu (`closeEndedSeasonMandates`): active → completed, proposed → lapsed.
//      Det samler også rækker op der blev underskrevet efter et tidligere skifte.
//   3. Et mandat for en afsluttet sæson kan ikke underskrives
//      (`isMandateSeasonEnded`, brugt af `signMandate` og auto-accept-cronen).
//   4. (#6773, 2/11) Livscyklussen følger sæsonen, ikke holdets tilstand: skiftet
//      lukker afsluttede sæsoners mandater for ALLE hold i ét sæt-baseret trin
//      (`closeEndedSeasonMandatesForAllTeams`), også parkerede og frosne, som
//      hold-løkken springer over. Et hold der vender tilbage får sit mandat med
//      det samme (`ensureMandateForReturningTeam`). Databasen tillader højst ét
//      aktivt mandat pr. hold (database/2026-11-02-6773-one-active-mandate.sql).

/**
 * Holdets aktive mandat for den aktuelle sæson, som én `{ data, error }`-
 * query (samme form som det tidligere opslag, så kalderne kan blive i deres
 * `Promise.all`). Med et kendt sæsonnummer filtreres der på det; uden (fx
 * mellem to sæsoner, hvor ingen er 'active') vælges nyeste sæson, derefter
 * nyeste underskrift.
 */
export function queryCurrentSeasonActiveMandate(supabase, { teamId, seasonNumber = null, select = "*" } = {}) {
  ensureSupabase(supabase);
  let query = supabase
    .from("board_mandates")
    .select(select)
    .eq("team_id", teamId)
    .eq("status", "active");
  const number = seasonNumber == null ? NaN : Number(seasonNumber);
  if (Number.isFinite(number)) {
    query = query.eq("season_number", number);
  } else {
    query = query.order("season_number", { ascending: false, nullsFirst: false });
  }
  return query.order("signed_at", { ascending: false }).limit(1).maybeSingle();
}

/**
 * Ren udvælgelse over allerede hentede rækker (scripts og tests): mandatet for
 * `currentSeason` (id eller nummer), ellers `null`. Uden aktuel sæson: nyeste
 * sæson, derefter nyeste underskrift.
 */
export function selectCurrentSeasonMandate(rows, currentSeason = null) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (list.length === 0) return null;
  const signedMs = (row) => {
    const ms = row?.signed_at ? new Date(row.signed_at).getTime() : NaN;
    return Number.isFinite(ms) ? ms : -Infinity;
  };
  const seasonOf = (row) => {
    const n = row?.season_number == null ? NaN : Number(row.season_number);
    return Number.isFinite(n) ? n : -Infinity;
  };
  const sorted = [...list].sort((a, b) => (seasonOf(b) - seasonOf(a)) || (signedMs(b) - signedMs(a)));

  const currentId = currentSeason?.id ?? null;
  const currentNumber = currentSeason?.number == null ? NaN : Number(currentSeason.number);
  if (!currentId && !Number.isFinite(currentNumber)) return sorted[0];
  return sorted.find((row) => (
    (currentId && row.season_id ? row.season_id === currentId : false)
    || (Number.isFinite(currentNumber) && Number(row.season_number) === currentNumber)
  )) ?? null;
}

/**
 * Er mandatets sæson afsluttet (`seasons.status = 'completed'`)? Slår op på
 * `season_id`, ellers `season_number`. En sæson der ikke kan findes tæller
 * ikke som afsluttet (samme forsigtighed som før: ingen gættet blokering).
 * Kaster ved I/O-fejl, kalderen er en skrive-sti.
 */
export async function isMandateSeasonEnded(supabase, mandate) {
  ensureSupabase(supabase);
  if (!mandate) return false;
  let query = supabase.from("seasons").select("id, number, status");
  if (mandate.season_id) {
    query = query.eq("id", mandate.season_id);
  } else if (mandate.season_number != null && Number.isFinite(Number(mandate.season_number))) {
    query = query.eq("number", Number(mandate.season_number));
  } else {
    return false;
  }
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(`seasons lookup failed: ${error.message}`);
  return data?.status === "completed";
}

/**
 * Luk holdets mandater for alle sæsoner til og med `endedSeasonNumber`:
 * `active` → `completed`, `proposed` → `lapsed` (forslaget udløb uden
 * underskrift, jf. skemaets status-kommentar). Rører aldrig næste sæsons
 * mandat og aldrig rækker uden `season_number`. Idempotent: en anden kørsel
 * finder intet. Skriver kun status/updated_at, ingen tillid eller kvittering
 * (sæsonens vurdering er allerede skrevet af `applySeasonEndSync`).
 */
export async function closeEndedSeasonMandates(supabase, { teamId, endedSeasonNumber, now = new Date() } = {}) {
  ensureSupabase(supabase);
  const ended = endedSeasonNumber == null ? NaN : Number(endedSeasonNumber);
  if (!teamId || !Number.isFinite(ended)) return { completed: 0, lapsed: 0 };
  const nowIso = now.toISOString();

  const closeStatus = async (fromStatus, toStatus) => {
    const { data, error } = await supabase
      .from("board_mandates")
      .update({ status: toStatus, updated_at: nowIso })
      .eq("team_id", teamId)
      .eq("status", fromStatus)
      .lte("season_number", ended)
      .select("id");
    if (error) throw new Error(`board_mandates close (${fromStatus}→${toStatus}) failed: ${error.message}`);
    return Array.isArray(data) ? data.length : 0;
  };

  // Forslag lukkes FOER aktive (Codex #6780): underskrives et forslag midt i
  // oprydningen, er det enten allerede lapsed (underskriften rammer intet) eller
  // blevet active foer andet trin, som saa fanger det. Omvendt raekkefoelge kunne
  // efterlade et active mandat fra en afsluttet saeson.
  const lapsed = await closeStatus("proposed", "lapsed");
  const completed = await closeStatus("active", "completed");
  return { completed, lapsed };
}

/**
 * #6773 · Samme lukning som `closeEndedSeasonMandates`, men for ALLE hold i to
 * sæt-baserede opdateringer (uafhængigt af antal hold). Fanger de parkerede og
 * frosne hold, som sæsonskiftets hold-løkke springer over. Samme vagt som
 * `advanceMandateAtSeasonEnd` (#4838): findes næste sæson ikke, røres intet.
 *
 * @param {any} supabase
 * @param {any} [args] { endedSeasonNumber, now }
 */
export async function closeEndedSeasonMandatesForAllTeams(supabase, { endedSeasonNumber, now = new Date() } = {}) {
  ensureSupabase(supabase);
  const ended = endedSeasonNumber == null ? NaN : Number(endedSeasonNumber);
  if (!Number.isFinite(ended) || ended <= 0) return { skipped: "invalid_season_number", completed: 0, lapsed: 0 };
  const nextSeason = await findNextSeason({ supabase, currentNumber: ended });
  if (!nextSeason.found) return { skipped: "target_season_not_found", completed: 0, lapsed: 0 };
  const nowIso = now.toISOString();

  /** @param {string} fromStatus @param {string} toStatus */
  const closeStatus = async (fromStatus, toStatus) => {
    const { data, error } = await supabase
      .from("board_mandates")
      .update({ status: toStatus, updated_at: nowIso })
      .eq("status", fromStatus)
      .lte("season_number", ended)
      .select("id");
    if (error) throw new Error(`board_mandates close all (${fromStatus}→${toStatus}) failed: ${error.message}`);
    return Array.isArray(data) ? data.length : 0;
  };

  // Samme rækkefølge som pr. hold (Codex #6780): forslag før aktive.
  const lapsed = await closeStatus("proposed", "lapsed");
  const completed = await closeStatus("active", "completed");
  return { completed, lapsed };
}

/**
 * #6773 · Vagt (READ-ONLY): antal aktive mandater for en sæson før den aktive.
 * Skal altid være 0 efter et skifte; alt andet betyder at en lukkevej er
 * sprunget over. Reparerer intet, kalderen alarmerer.
 *
 * @param {any} supabase
 */
export async function countStaleActiveMandates(supabase) {
  ensureSupabase(supabase);
  const active = await loadSingleActiveSeason(supabase, { select: "id, number", tag: "board-mandate-stale-watch" });
  const number = Number(/** @type {any} */ (active)?.number);
  if (!(Number.isFinite(number) && number > 0)) return { skipped: "no_active_season", stale: 0 };
  const { count, error } = await supabase
    .from("board_mandates")
    .select("id", { count: "exact", head: true })
    .eq("status", "active")
    .lt("season_number", number);
  if (error) throw new Error(`board_mandates stale-watch failed: ${error.message}`);
  return { seasonNumber: number, stale: count ?? 0 };
}

/**
 * #6773 · Et hold der vender tilbage (genindplacering ved skiftet, comeback,
 * admin-optøning) får et mandat for den sæson det nu spiller: gamle mandater
 * lukkes, og et nyt foreslås via samme vej som et nyt hold (idempotent pr. hold
 * og sæson). Uden `seasonNumber` bruges den aktive sæson. Kaster aldrig: et
 * fejlende mandat må ikke vælte tilbagevenden.
 *
 * @param {any} supabase
 * @param {any} [args] { teamId, seasonNumber, abilitiesOn, now, captureExceptionFn }.
 *   `abilitiesOn`: kontakten fra #9545, når kalderen allerede har læst den (sæsonskiftet).
 */
export async function ensureMandateForReturningTeam(supabase, {
  teamId,
  seasonNumber = null,
  abilitiesOn,
  now = new Date(),
  captureExceptionFn = captureException,
} = {}) {
  try {
    ensureSupabase(supabase);
    if (!teamId) return { skipped: "missing_team_id" };
    let number = Number(seasonNumber);
    if (!(Number.isFinite(number) && number > 0)) {
      const active = await loadSingleActiveSeason(supabase, {
        select: "id, number",
        tag: "board-mandate-returning-team",
      });
      number = Number(/** @type {any} */ (active)?.number);
    }
    if (!(Number.isFinite(number) && number > 0)) return { skipped: "no_active_season" };
    // Samme vagt som #4838 (Codex #7494): findes sæsonen ikke endnu, lukkes intet,
    // så holdet aldrig står uden mandat.
    const target = await findNextSeason({ supabase, currentNumber: number - 1 });
    if (!target.found) return { skipped: "target_season_not_found", season_number: number };

    const closed = await closeEndedSeasonMandates(supabase, /** @type {any} */ ({ teamId, endedSeasonNumber: number - 1, now }));
    const proposal = await ensureMandateForTeamFormation(supabase, /** @type {any} */ ({ teamId, seasonNumber: number, abilitiesOn, now, captureExceptionFn }));
    return { closed, proposal };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`⚠️  [mandate] mandat ved tilbagevenden fejlede for team ${teamId}: ${message}`);
    try {
      captureExceptionFn(error, {
        tags: { flow: "board-returning-team", stage: "mandate" },
        extra: { teamId },
      });
    } catch { /* best-effort */ }
    return { skipped: "error", reason: message };
  }
}

/**
 * Sikrer at holdet har en `board_relations`-række (confidence 50, neutral
 * kvittering) — nødvendig for nye hold (spec §4.1 punkt 2: "confidence =
 * relationens start (50)"), som ellers ikke har en skyggerelation før
 * `mandateShadowRebuild3514.mjs` har kørt for dem. Idempotent: rører ALDRIG
 * en eksisterende række.
 */
export async function ensureRelationForTeam(supabase, teamId) {
  ensureSupabase(supabase);
  const existing = await fetchRelationRow(supabase, teamId);
  if (existing) return existing;

  const { data, error } = await supabase
    .from("board_relations")
    .insert({
      team_id: teamId,
      confidence: 50,
      category_scores: {},
      confidence_source: { method: "team_formation" },
    })
    .select("id, team_id, confidence, category_scores, confidence_source")
    .single();
  if (error) throw new Error(`board_relations insert failed: ${error.message}`);
  return data;
}

/**
 * Foreslå ét mandat for `targetSeasonNumber` (spec §4.1): status 'proposed',
 * mål via `generateBoardGoals`, tillids-trappen (`allocateNegotiationPower`)
 * frosset i `source.negotiation_power`, deadline fra `resolveThresholds`
 * (ejer-svar 2/9 spørgsmål 3: A — 5/10 kalenderdage, SAMME regel som den
 * gamle `board_profiles`-auto-accept-cron, delt via
 * `boardNegotiationThresholds.js`). Kaldt BÅDE af årsmøde-hooket ved
 * sæson-slut (`advanceMandateAtSeasonEnd`) og direkte ved ny-holdformation
 * (`proposeMandateForNewTeam`) — se de to kaldere for hvordan
 * `targetSeasonNumber` afgøres i hvert tilfælde (næste sæson vs. nuværende).
 *
 * Skriver INTET og returnerer `{ skipped: <reason> }` når:
 *  - flaget er off
 *  - sæson-rækken for `targetSeasonNumber` ikke findes endnu (kalenderen er
 *    ikke materialiseret så langt frem — ingen gættet FK; en manglende
 *    reference er ikke bedre end en forkert, samme princip som #3494)
 *  - der allerede findes et mandat for (team, den sæson) — idempotent no-op,
 *    så funktionen trygt kan kaldes flere gange (retry, dry-run efterfulgt
 *    af en rigtig kørsel)
 */
export async function proposeNextMandate(supabase, {
  teamId,
  targetSeasonNumber,
  confidence,
  previousFocus = null,
  team = null,
  riders = [],
  standing = null,
  assignedMembers = null,
  lastSeenSource = null,
  now = new Date(),
  isBetaTester = false,
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite: true })) return null;
  if (!teamId) throw new Error("teamId is required");

  const seasonNumber = Number(targetSeasonNumber);
  if (!Number.isFinite(seasonNumber)) return { skipped: "invalid_season_number" };

  const { data: targetSeason, error: seasonError } = await supabase
    .from("seasons")
    .select("id, number")
    .eq("number", seasonNumber)
    .maybeSingle();
  if (seasonError) throw new Error(`seasons lookup failed: ${seasonError.message}`);
  if (!targetSeason?.id) {
    return { skipped: "target_season_not_found", season_number: seasonNumber };
  }

  const { data: existingMandate, error: existingError } = await supabase
    .from("board_mandates")
    .select("id, status")
    .eq("team_id", teamId)
    .eq("season_id", targetSeason.id)
    .maybeSingle();
  if (existingError) throw new Error(`board_mandates lookup failed: ${existingError.message}`);
  if (existingMandate) {
    return { skipped: "already_exists", mandate_id: existingMandate.id, status: existingMandate.status };
  }

  const focus = previousFocus || "balanced";
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));
  const goals = generateBoardGoals({ focus, planType: "1yr", team, riders, standing, assignedMembers, reputationEnabled });
  const negotiationPower = allocateNegotiationPower(confidence);
  const thresholds = resolveThresholds(lastSeenSource, now);
  const deadline = new Date(now.getTime() + thresholds.AUTO_ACCEPT * DAY_MS);

  const row = {
    team_id: teamId,
    season_id: targetSeason.id,
    season_number: seasonNumber,
    status: "proposed",
    focus,
    goals,
    adjustments_allowed: negotiationPower.adjustments_allowed,
    adjustments_used: 0,
    request_used: false,
    extraordinary_request_unlocked: false,
    extraordinary_request_used: false,
    proposed_at: now.toISOString(),
    auto_accept_deadline: deadline.toISOString(),
    source: {
      method: "annual_meeting",
      negotiation_power: negotiationPower,
      // #9950 · årsmødet regner målene om på samme placering og division.
      goal_basis: buildGoalBasis({ team, standing }),
    },
  };

  const { data: inserted, error: insertError } = await supabase
    .from("board_mandates")
    .insert(row)
    .select("id")
    .single();
  if (insertError) throw new Error(`board_mandates insert failed: ${insertError.message}`);

  return {
    mandate_id: inserted.id,
    season_number: seasonNumber,
    goal_count: goals.length,
    adjustments_allowed: negotiationPower.adjustments_allowed,
    auto_accept_deadline: row.auto_accept_deadline,
  };
}

/**
 * Sæson-slut-hooket (spec §4.1 punkt 1): kaldes fra economyEngine.js's
 * `processTeamSeasonEnd`, EFTER `applySeasonEndSync` (rækkefølgen er
 * bindende — confidence skal være sæsonens FÆRDIGE tal, før tillids-trappen
 * for NÆSTE mandat allokeres). Fuldstændig no-op (ingen læsning/skrivning)
 * når flaget er off eller holdet ikke har en skyggerelation endnu (samme
 * "no_shadow_relation"-afgrænsning som applySeasonEndSync/applyWeekendSync).
 *
 * #4838 · NÆSTE-SÆSON-GUARDEN LIGGER FØR `completeActiveMandate`. Rækkefølgen
 * er ikke kosmetik: `proposeNextMandate` springer over med
 * `{ skipped: "target_season_not_found" }` når sæson-rækken for næste sæson
 * ikke er materialiseret endnu (kalenderen er ikke bygget så langt frem).
 * Lukkede vi det aktive mandat FØRST, ville hvert hold ende med et `completed`
 * mandat og INTET nyt — og `boardRoom.js` læser kun `status = 'active'`, så
 * mandatkortet ville være tomt for ALLE hold indtil nogen opdagede det. Målt
 * 5/9 mod prod: sæson 4 findes ikke, så sæsonskiftet 27/9 ville have ramt 237
 * hold. Guarden gør skiftet til en ren no-op i stedet: det aktive mandat står
 * urørt, og næste kørsel (efter sæson 4 er oprettet, #4270) samler op.
 *
 * #5752 · ÅRSMØDET INDKALDES I SAMME MINUT. Når et NYT `proposed`-mandat er
 * skrevet, sendes åbnings-notifikationen ("The board has called the annual
 * meeting") straks via `notifyUser` (default: samme Discord-spejlede board-
 * notifier som cronen bruger). Før kom den fra auto-accept-cronen op til et
 * døgn senere, og bestyrelsen var tavs i selve skifte-øjeblikket. Cronens
 * `sendOpeningNotice` er stadig fallback og springer over når notitsen findes.
 * Fail-safe: en fejl i notifikationen vælter ALDRIG sæsonskiftet, mandatet er
 * skrevet og returneres uanset (`opening_notice.sent === false`).
 */
export async function advanceMandateAtSeasonEnd(supabase, {
  teamId = /** @type {string | undefined} */ (undefined),
  seasonId = /** @type {string | undefined} */ (undefined),
  currentSeasonNumber = /** @type {number | undefined} */ (undefined),
  team = null,
  riders = [],
  standing = null,
  assignedMembers = null,
  lastSeenSource = null,
  now = new Date(),
  isBetaTester = false,
  notifyUser = null,
  captureExceptionFn = captureException,
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite: true })) return null;

  const relation = await fetchRelationRow(supabase, teamId);
  if (!relation) return { skipped: "no_shadow_relation" };

  const targetSeasonNumber = Number(currentSeasonNumber) + 1;
  const nextSeason = await findNextSeason({ supabase, currentNumber: Number(currentSeasonNumber) });
  if (!nextSeason.found) {
    console.warn(
      `⚠️  [mandate] sæsonskifte afbrudt for team ${teamId}: sæson ${targetSeasonNumber} findes ikke i 'seasons' — `
      + "det aktive mandat er IKKE lukket (#4838). Opret næste sæson (#4270) og kør sæsonskiftet igen.",
    );
    return { skipped: "target_season_not_found", season_number: targetSeasonNumber };
  }

  const activeMandate = await fetchActiveMandateRow(supabase, teamId, seasonId);
  if (activeMandate) {
    await completeActiveMandate(supabase, { teamId, seasonId });
  }
  // #6773 · Luk også alt andet for afsluttede sæsoner: et forslag for denne
  // sæson der stadig står åbent (ville ellers blive aktivt efter skiftet), og
  // aktive mandater for TIDLIGERE sæsoner der blev underskrevet efter deres
  // eget skifte. Efter guarden ovenfor, så en manglende næste sæson stadig
  // lader alt stå urørt (#4838).
  const closedStale = await closeEndedSeasonMandates(supabase, {
    teamId,
    endedSeasonNumber: currentSeasonNumber,
    now,
  });

  const proposal = await proposeNextMandate(supabase, {
    teamId,
    targetSeasonNumber,
    confidence: relation.confidence,
    previousFocus: activeMandate?.focus ?? null,
    team,
    riders,
    standing,
    assignedMembers,
    lastSeenSource,
    now,
    isBetaTester,
  });

  const openingNotice = await sendOpeningNoticeSafely(supabase, {
    teamId,
    proposal,
    now,
    notifyUser,
    captureExceptionFn,
  });

  return {
    completed_active: Boolean(activeMandate),
    closed_ended_seasons: closedStale,
    proposal,
    opening_notice: openingNotice,
  };
}

// ---------------------------------------------------------------------------
// 6b. #5752 · Årsmødets åbnings-notits (delt af sæsonskiftet og cron-fallbacken)
// ---------------------------------------------------------------------------

export const MANDATE_OPENED_TITLE_CODE = "notif.boardMandateOpened.title";
export const MANDATE_OPENED_MESSAGE_CODES = Object.freeze({
  withChairman: "notif.boardMandateOpened.messageWithChairman",
  noChairman: "notif.boardMandateOpened.messageNoChairman",
});

/**
 * Dage til bestyrelsen selv skriver under, rundet OP (4,2 dage er "5 dage"
 * for spilleren, ellers ville beskeden love mindre tid end han har). Aldrig
 * under 1. `null` når deadlinen ikke kan læses.
 */
export function daysUntilAutoAccept(autoAcceptDeadline, now = new Date()) {
  if (!autoAcceptDeadline) return null;
  const deadlineMs = new Date(autoAcceptDeadline).getTime();
  if (!Number.isFinite(deadlineMs)) return null;
  return Math.max(1, Math.ceil((deadlineMs - now.getTime()) / DAY_MS));
}

/**
 * Formandens fulde navn, med SAMME navnelogik som Boardroom (`boardRoom.js`):
 * hele bestyrelsen navngives i ét `generateBoardMemberNames`-kald (navnene er
 * unikke pr. hold, så formandens navn afhænger af de andre), formanden er
 * `is_chairman`, ellers første medlem. `null` når holdet ingen bestyrelse har.
 */
export function resolveChairmanName({ teamId, members = [], dnaKey = null } = {}) {
  const list = (members || []).filter((m) => m?.archetype_key);
  if (!teamId || list.length === 0) return null;
  const chairmanKey = list.find((m) => m.is_chairman)?.archetype_key ?? list[0].archetype_key;
  const named = generateBoardMemberNames({ teamId, members: list, dnaKey });
  return named.find((m) => m.archetype_key === chairmanKey)?.full_name ?? null;
}

/**
 * Ren payload-bygger. EN-teksten er fallback + dedup-nøgle; frontend rendrer
 * `metadata.titleCode/messageCode` i modtagerens sprog (#666). Returnerer
 * `null` når sæson eller dage mangler — hellere ingen notits end en halv.
 */
export function buildMandateOpeningNotice({ chairmanName = null, seasonNumber, days } = {}) {
  const season = Number(seasonNumber);
  const dayCount = Number(days);
  if (!Number.isFinite(season) || season <= 0 || !Number.isFinite(dayCount) || dayCount <= 0) return null;

  const hasChairman = typeof chairmanName === "string" && chairmanName.trim().length > 0;
  const tail = `You have ${dayCount} days before the board signs on its own.`;
  const message = hasChairman
    ? `${chairmanName} has proposed your season ${season} mandate. ${tail}`
    : `Your board has proposed your season ${season} mandate. ${tail}`;

  const messageParams = { season, days: dayCount };
  if (hasChairman) messageParams.chairman = chairmanName;

  return {
    title: "The board has called the annual meeting",
    message,
    metadata: {
      titleCode: MANDATE_OPENED_TITLE_CODE,
      messageCode: hasChairman ? MANDATE_OPENED_MESSAGE_CODES.withChairman : MANDATE_OPENED_MESSAGE_CODES.noChairman,
      messageParams,
    },
  };
}

/**
 * Send åbnings-notitsen for ét mandat. Henter selv det den mangler (manager,
 * klub-DNA, bestyrelse) og kalder `notifyUser` med type `board_update` og
 * `relatedId = mandateId`, så cronens fallback kan se at den er sendt.
 * KASTER ved I/O-fejl; kalderen ejer fejl-disciplinen.
 *
 * @returns {Promise<object>} notifyUser-resultatet, eller `{ delivered: false, reason }`.
 */
export async function notifyMandateOpened(supabase, {
  teamId,
  mandateId,
  seasonNumber,
  days,
  userId = undefined,
  dnaKey = undefined,
  notifyUser,
  now = new Date(),
} = {}) {
  ensureSupabase(supabase);
  if (typeof notifyUser !== "function") throw new Error("notifyUser is required");
  if (!teamId || !mandateId) return { delivered: false, reason: "missing_ids" };

  let recipient = userId;
  let clubDna = dnaKey;
  if (recipient === undefined || clubDna === undefined) {
    const { data: teamRow, error: teamError } = await supabase
      .from("teams")
      .select("id, user_id, team_dna_key")
      .eq("id", teamId)
      .maybeSingle();
    if (teamError) throw new Error(`teams lookup failed: ${teamError.message}`);
    if (recipient === undefined) recipient = teamRow?.user_id ?? null;
    if (clubDna === undefined) clubDna = teamRow?.team_dna_key ?? null;
  }
  // AI-hold og hold uden manager får ingen notits (samme regel som cronen).
  if (!recipient) return { delivered: false, reason: "no_manager" };

  // Samme select som Boardroom, så navnelisten (og dermed formandens navn) er ens.
  const { data: members, error: membersError } = await supabase
    .from("team_board_members")
    .select("archetype_key, selection_kind, alignment_score, is_chairman")
    .eq("team_id", teamId);
  if (membersError) throw new Error(`team_board_members lookup failed: ${membersError.message}`);

  const chairmanName = resolveChairmanName({ teamId, members: members ?? [], dnaKey: clubDna });
  const payload = buildMandateOpeningNotice({ chairmanName, seasonNumber, days });
  if (!payload) return { delivered: false, reason: "incomplete_notice" };

  return notifyUser({
    userId: recipient,
    type: "board_update",
    ...payload,
    relatedId: mandateId,
    now,
  });
}

/**
 * Default-notifier for sæsonskiftet: SAMME Discord-spejlede board-notifier som
 * cronen (`makeBoardDmNotifier`), så en in-app-notits og en Discord-DM følges
 * ad og DM'en kun sendes når in-app-rækken er ny. Lazy import: discordNotifier
 * opretter en Supabase-klient ved import, det skal ikke ske i hver test der
 * importerer motoren. `cronRun: false` fordi sæsonskiftet er admin-request-
 * scopet, ikke en cron-kørsel (#2571-rate-guarden tæller kun cron-strømme).
 */
async function buildDefaultBoardNotifier(supabase) {
  const [{ notifyUser }, { notifyBoardUpdateDM }, { makeBoardDmNotifier }] = await Promise.all([
    import("./notificationService.js"),
    import("./discordNotifier.js"),
    import("./boardDmMirror.js"),
  ]);
  return makeBoardDmNotifier({
    notifyUser,
    notifyBoardUpdateDM: (args) => notifyBoardUpdateDM({ ...args, cronRun: false }),
    supabase,
  });
}

/**
 * Sæsonskiftets indpakning: kun for et NYSKREVET mandat (et `skipped`-resultat,
 * fx `already_exists` ved retry, sender intet — cronen/den første kørsel har
 * allerede dækket det). Kaster ALDRIG: notitsen er pynt oven på et mandat der
 * allerede er skrevet, samme try/catch-disciplin som economyEngine.js omkring
 * hele årsmøde-hooket.
 */
async function sendOpeningNoticeSafely(supabase, { teamId, proposal, now, notifyUser, captureExceptionFn }) {
  // NB: `{ skipped: "already_exists" }` bærer OGSÅ `mandate_id` (det
  // eksisterende), så `skipped` skal tjekkes eksplicit.
  if (!proposal?.mandate_id || proposal.skipped) return { sent: false, reason: "no_new_mandate" };
  try {
    // Default-notifieren bygges først når der faktisk er en modtager (AI-hold
    // og hold uden manager når aldrig så langt).
    const notify = notifyUser ?? (async (args) => (await buildDefaultBoardNotifier(supabase))(args));
    const result = await notifyMandateOpened(supabase, {
      teamId,
      mandateId: proposal.mandate_id,
      seasonNumber: proposal.season_number,
      days: daysUntilAutoAccept(proposal.auto_accept_deadline, now),
      notifyUser: notify,
      now,
    });
    // #6946 (Codex P1): stempl mandatet her, hvor beskeden faktisk leveres. Ellers
    // var stemplet kun sat, hvis cronen naaede at finde notits-raekken, foer
    // spilleren slettede den, og saa sendte cronen beskeden (og DM'en) igen.
    if (result?.delivered || result?.deduped) await stampOpeningNotice(supabase, proposal.mandate_id, now);
    return { sent: Boolean(result?.delivered), reason: result?.reason ?? (result?.deduped ? "deduped" : null) };
  } catch (error) {
    console.warn(`⚠️  [mandate] opening notice failed for team ${teamId} (mandate is written, the cron picks it up): ${error.message}`);
    try {
      captureExceptionFn?.(error, {
        tags: { flow: "season-transition", stage: "mandate-opening-notice" },
        extra: { teamId, mandateId: proposal.mandate_id },
      });
    } catch { /* best-effort: en fejlende alarm må aldrig vælte sæsonskiftet */ }
    return { sent: false, reason: "error" };
  }
}

/**
 * #6946 · Åbnings-stemplet (`board_mandates.opened_notified_at`, samme kolonne som
 * MANDATE_NOTICE_STAMPS.opened i boardMandateAutoAccept.js; ikke importeret for at
 * undgå en import-cirkel). Kun hvis det stadig er NULL. Fejl (fx kolonnen findes
 * ikke endnu i migrations-vinduet) vælter intet: beskeden ER sendt, og cronen
 * stempler ud fra notits-rækken som før.
 */
async function stampOpeningNotice(supabase, mandateId, now) {
  try {
    const { error } = await supabase
      .from("board_mandates")
      .update({ opened_notified_at: now.toISOString() })
      .eq("id", mandateId)
      .is("opened_notified_at", null);
    if (error) console.warn(`⚠️  [mandate] opened_notified_at stamp failed for ${mandateId}: ${error.message}`);
  } catch (error) { // best-effort: beskeden er sendt; cronen stempler ud fra notits-raekken
    console.warn(`⚠️  [mandate] opened_notified_at stamp failed for ${mandateId}: ${error.message}`);
  }
}

/**
 * Ny-holds-hooket (spec §4.1 punkt 2): kaldes ved holddannelse/DNA-valg for
 * S2+-hold (kill-switch-gated, samme som alle andre indgange). Confidence =
 * 50 (relationens start), og mandatet foreslås for HOLDETS NUVÆRENDE sæson
 * (ikke "næste") — et nyt hold skal kunne se sit første mandat med det
 * samme, ikke vente til et årsmøde der aldrig kommer for dem alene (de har
 * ingen "forrige sæson" at afslutte).
 */
export async function proposeMandateForNewTeam(supabase, {
  teamId,
  currentSeasonNumber,
  team = null,
  riders = [],
  standing = null,
  assignedMembers = null,
  now = new Date(),
  isBetaTester = false,
} = {}) {
  ensureSupabase(supabase);
  if (!await isBoardMandateModelEnabled(supabase, { isBetaTester, engineWrite: true })) return null;

  const relation = await ensureRelationForTeam(supabase, teamId);

  return proposeNextMandate(supabase, {
    teamId,
    targetSeasonNumber: currentSeasonNumber,
    confidence: relation.confidence ?? 50,
    previousFocus: null,
    team,
    riders,
    standing,
    assignedMembers,
    now,
    isBetaTester,
  });
}

// ---------------------------------------------------------------------------
// 7. Holddannelsens indgang til ny-holds-hooket (#4837)
// ---------------------------------------------------------------------------

/**
 * Kontekst til `generateBoardGoals` for et NYT hold. Samme felter som
 * `boardMandateMeeting.js::loadMeetingContext` henter til årsmødet — mål-
 * genereringen skal se holdets division og trup, ellers får nye hold statiske
 * default-mål mens alle andre hold får dynamiske.
 *
 * Best-effort pr. felt: en fejlende delforespørgsel degraderer til null/[]
 * (færre stempler på målene), den vælter ikke holddannelsen.
 *
 * @param {any} supabase
 * @param {string} teamId
 * @param {boolean} [abilitiesOn] kontakten, når kalderen allerede har læst den
 */
async function loadTeamFormationContext(supabase, teamId, abilitiesOn) {
  // #9545 · Samme rytterdata som årsmødet: evnerne følger kun med, når kontakten er tændt.
  const riderSelect = abilitiesOn === undefined ? await resolveBoardFullRiderSelect(supabase) : boardFullRiderSelectFor(abilitiesOn);
  const [teamRes, riders, membersRes] = await Promise.all([
    supabase.from("teams")
      .select("id, name, division, balance, sponsor_income, team_dna_key")
      .eq("id", teamId).maybeSingle(),
    // #3331: `riders` er deny-listed for ubundne selects (PostgREST capper
    // tavst ved 1000 rækker). En trup er i praksis langt under, men vi
    // paginerer alligevel — en "provably bounded"-antagelse er præcis dét der
    // brast to gange før.
    fetchAllRows(() => supabase.from("riders").select(riderSelect).eq("team_id", teamId).order("id")),
    supabase.from("team_board_members")
      .select("archetype_key, selection_kind, alignment_score, is_chairman")
      .eq("team_id", teamId),
  ]);
  return {
    team: teamRes.error ? null : (teamRes.data ?? null),
    riders,
    assignedMembers: membersRes.error || !membersRes.data?.length ? null : membersRes.data,
  };
}

/**
 * #4837 · Holddannelsens ENE indgang til mandat-modellen.
 *
 * Baggrund: `proposeMandateForNewTeam`/`ensureRelationForTeam` var skrevet,
 * testet og eksporteret, men INGEN produktionssti kaldte dem. Alle 237
 * relationer i prod stammede fra engangs-scriptet `mandateShadowRebuild3514`
 * (1/9) — hold oprettet efter den dato fik 5 bestyrelsesmedlemmer og en
 * board_profile, men 0 relation, 0 mandat, 0 milepæle, og deres mandatkort
 * ville stå tomt for altid.
 *
 * Kaldes fra de to steder et nyt menneskehold får sine bestyrelsesmedlemmer:
 * `boardMembers.js::chooseDnaForTeam` (spillerens eget DNA-valg) og
 * `boardAutoAccept.js::autoAcceptPendingPlan` (cron'ens auto-valg for hold der
 * aldrig svarede).
 *
 * KASTER ALDRIG. Skyggedata må ikke kunne vælte holddannelsen — hele kroppen
 * ligger i try/catch, præcis som `economyEngine.js` isolerer skygge-syncet ved
 * sæson-slut. Idempotent: en eksisterende `board_relations`-række røres aldrig
 * (`ensureRelationForTeam`), og et eksisterende mandat for (hold, sæson) giver
 * `{ skipped: "already_exists" }`.
 *
 * Skrive-gaten (#4839): `proposeMandateForNewTeam` sender selv `engineWrite:
 * true` som alle andre skrive-indgange her, så et nyt hold får relation +
 * mandat i stage 'beta' uanset om manageren selv er beta-tester (ejer-go 6/9)
 * — se `featureStage.js::evaluateFlagStage`.
 *
 * @returns {Promise<object|null>} resultatet fra `proposeMandateForNewTeam`,
 *   `{ skipped: <reason> }` for de tilstande der ikke er en fejl, eller `null`
 *   når kill-switchen er off.
 */
export async function ensureMandateForTeamFormation(supabase, {
  teamId,
  seasonNumber = null,
  abilitiesOn = /** @type {boolean | undefined} */ (undefined),
  now = new Date(),
  captureExceptionFn = captureException,
} = {}) {
  try {
    ensureSupabase(supabase);
    if (!teamId) return { skipped: "missing_team_id" };

    // NB: `Number(null)` er 0, ikke NaN — derfor den eksplicitte gyldigheds-
    // test i stedet for et bart `Number.isFinite`. Et sæsonnummer 0 findes
    // ikke, og et gæt her ville binde mandatet til den forkerte sæson.
    const isSeasonNumber = (value) => Number.isFinite(value) && value > 0;

    let number = Number(seasonNumber);
    if (!isSeasonNumber(number)) {
      const active = await loadSingleActiveSeason(supabase, {
        select: "id, number",
        tag: "board-mandate-team-formation",
      });
      number = Number(active?.number);
    }
    if (!isSeasonNumber(number)) return { skipped: "no_active_season" };

    const { team, riders, assignedMembers } = await loadTeamFormationContext(supabase, teamId, abilitiesOn);

    return await proposeMandateForNewTeam(supabase, {
      teamId,
      currentSeasonNumber: number,
      team,
      riders,
      assignedMembers,
      now,
    });
  } catch (error) {
    console.warn(`⚠️  [mandate] ny-holds-mandat fejlede for team ${teamId}: ${error.message}`);
    try {
      captureExceptionFn(error, {
        tags: { flow: "board-team-formation", stage: "mandate-shadow" },
        extra: { teamId },
      });
    } catch { /* best-effort: en fejlende alarm må aldrig dræbe holddannelsen */ }
    return { skipped: "error", reason: error.message };
  }
}
