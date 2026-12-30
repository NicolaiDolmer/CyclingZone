// Race Engine light-motor (#1102), slice 2 — raceRunner: broen mellem den rene
// single-stage simulator (raceSimulator.js) og den UÆNDREDE resultat-pipeline
// (raceResultsEngine.applyRaceResults).
//
// Ansvar:
//   1. Hent etape-profiler (race_stage_profiles) + startfelt (race_entries, med
//      per-hold autopick for hold UDEN entries — F1=B-strategi udvidet i #1307;
//      hold med manager-udtagne entries røres ikke).
//   2. Simulér hver etape (seed = stableSeed(raceSeedInput(race.id, stage)) —
//      server-side saltet via raceSeedSalt.js, usaltet når env ikke er sat, #2351).
//   3. Aggregér på tværs af etaper: GC efter kumulativ tid (F3=B), + point/bjerg/
//      ungdom/hold-klassementer. Emission (superset af pcmResultsImport.js — #2081
//      udvidede mellem-etaperne fra rank-1-trøjeholdere til FULDE klassementer;
//      rank 2+ har ingen race_points-rækker → points_earned 0, payout uændret):
//        single        → gc + team
//        mellem-etape  → stage + fulde leader/points_day/mountain_day/young_day
//        slut-etape    → stage + fulde gc/points/mountain/young + team
//      #2072: stage-by-stage-stien (simulateStageByIndex) simulerer KUN dagens
//      etape og AKKUMULERER klassementerne fra de persisterede race_results-
//      etaperækker (buildStageRowsAccumulated) — kørte etaper re-simuleres ALDRIG,
//      så slut-GC kan ikke modsige de publicerede etape-gaps (Vuelta Burgalesa).
//   4. Idempotent delete-then-insert pr. (race_id, stage_number) → applyRaceResults
//      (UÆNDRET) → standings/prize. + recomputeSeasonRaceDays + status=completed
//      + import_log (paritet med PCM-stien, undgår #804-regression).
//   5. persistRun → race_simulation_runs (F4=C: seed + entrant-snapshot pr. run;
//      per-rytter dekomponering returneres in-memory, ikke persisteret).
//
// points_earned/prize_money UDLEDES af (result_type, rank) via den delte
// buildRacePointsLookup — motoren opfinder ALDRIG point. finish_time er display-
// only (gc-RANK driver points); standings/schema er uændret.

import { randomUUID } from "node:crypto";
import { invalidateNamespace } from "./responseCache.js"; // #6514
import { isAiTeamRetireEnabled } from './aiTeamRetireFlag.js';
import {
  applyRaceResults as applyRaceResultsShared,
  buildRacePointsLookup,
  prizeMoneyForPoints,
} from "./raceResultsEngine.js";
// #4148: rene måle-hjælpere (ingen adfærdsændring) — se finalizeInstrumentation.ts.
import { wrapSupabaseWithCallCounter, formatPhaseLogLine } from "./finalizeInstrumentation.ts";
// #4147: trin-markering der gør afslutningen genoptagelig efter en afbrydelse.
import { isAtomicStageResumeEnabled, isRaceFinalizeResumableEnabled } from "./raceFinalizeResumableFlag.ts";
import {
  applicableSteps as finalizeApplicableSteps,
  buildFinalizeState,
  isAttemptOnceStep,
  normalizeFinalizeState,
  readFinalizeState,
  writeFinalizeState,
} from "./raceFinalizeState.js";
import { recomputeSeasonRaceDays } from "./seasonRaceDays.js";
import { processBoardWeekendFinalization as processBoardWeekendFinalizationShared } from "./boardWeekendFinalization.js";
import { simulateStage, stableSeed, ENGINE_VERSION, ENGINE_VERSION_V3, ABILITY_KEYS, deriveBreakawayStatus } from "./raceSimulator.js";
import { isRaceEngineV3ScoringEnabled, isRaceStageTimelineEnabled, isRaceEngineV4Enabled, isRaceFormPeaksEnabled } from "./raceEngineFlag.js";
import { isDayForm6649Enabled } from "./dayForm6649Flag.js"; // #6649
import { isDayWords7725Enabled } from "./dayWords7725Flag.js"; // #7725
import { isQueenStageGap7236Enabled } from "./queenStageGap7236Flag.js"; // #7236
import { isStagePlanDroppedFront7635Enabled } from "./stagePlanDroppedFront7635Flag.js"; // #7635
import { bindDescentRegroupCap7644, isDescentRegroupCap7644Enabled } from "./descentRegroupCap7644Flag.js"; // #7644
import { isSplitAttackCause7640Enabled } from "./splitAttackCause7640Flag.js"; // #7640
import { bindLetGoOrder7557, isLetGoOrder7557Enabled } from "./letGoOrder7557Flag.js"; // #7557
import { bindHillySelection8799, isHillySelection8799Enabled } from "./hillySelection8799Flag.js"; // #8799
import { bindBreakawayHold6912, isBreakawayHold6912Enabled } from "./breakawayHold6912Flag.js"; // #6912
import { captainBunchSprint9895Rule } from "./captainBunchSprint9895Flag.js"; // #9895
import { helperIfCaptainDropped5574Rule } from "./helperIfCaptainDropped5574Flag.js"; // #5574
import { bindLongAttack7884, isLongAttack7884Enabled } from "./longAttack7884Flag.js"; // #8828
import { bindIttNoDayRoll7726, isIttNoDayRoll7726Enabled } from "./ittNoDayRoll7726Flag.js"; // #7726
import { resolveTeamClassPerStage9357 } from "./teamClassPerStage9357Flag.js"; // #9357
import { bindStartedFieldLock7733, isStartedFieldLock7733Enabled, raceHasStartedFieldLock7733 } from "./startedFieldLock7733Flag.js"; // #7733
import { bindTeamChase7730, isTeamChase7730Enabled } from "./teamChase7730Flag.js"; // #7730
import { resolvePeakLeadupAllRows8180 } from "./peakLeadupAllRows8180Flag.js"; // #8180
import { bindJerseyHunt7855, isJerseyHunt7855Enabled } from "./jerseyHunt7855Flag.js"; // #7855
import { bindRaceTimeLimitFatigue7715, isTimeLimitFatigue7715Enabled, raceBoundToTimeLimitFatigue7715 } from "./timeLimitFatigue7715.js"; // #7715
// #5462: skadens varighed i LOEBSDAGE naar loebsdagen er tick-enheden.
import { isTrainingTickPerRaceDayEnabled } from "./trainingTickRaceDayFlag.js";
import { isTrainingConditionPerDateEnabled } from './trainingDateConditionFlag.js';
import { injuryEndGameDay, injuryRaceDaysAfterRun, resolveInjuryEndDates, resolveIncidentInjuryEndDate } from "./injuryRaceDays.js";
// Løbsmotor v4 (#3855/#4707) — flip-infrastruktur. Broen indlæser v4-kernen
// DYNAMISK (se raceEngineV4Bridge.js designvalg 2), så flag-off ikke loader ét
// eneste v4-modul og "flag off ⇒ ingen v4-import" er en hård, testbar garanti.
// Er flaget off er `v4Engine` null og ALT herunder er uændret v3.
import { ENGINE_VERSION_V4, loadRaceEngineV4, loadTeamOrderRows, riderTrackOf } from "./raceEngineV4Bridge.js";
import { isMissingRiderTrackColumn, isRiderTrack8737Enabled } from "./riderTrack8737Flag.js"; // #8737
// #5955 (#5984 Task 2): immutable taktisk regel-revision pr. løb.
import {
  CURRENT_RACE_RULES_REVISION,
  LEGACY_RULES_REVISION,
  isMissingRulesRevisionColumnError,
  raceHasStarted,
  resolveRaceRulesRevision,
  isOrdersGcRulesRevision,
  isS5ProfilesV2OrLater,
  isS5ProfilesV3OrLater,
} from "./raceEngineRulesRevision.ts";
// #2410 (event-log S1): deterministisk etape-tidslinje-generator — REN funktion,
// samme build-trin som moments/passages (data er i memory). Bag flag
// `race_stage_timeline` (raceEngineFlag.js) — se buildRaceResults/
// buildStageRowsAccumulated's `timeline`-parameter nedenfor.
import { buildStageTimeline, buildStageTimelineV4 } from "./raceTimeline.js";
import { raceSeedInput, activeSaltVersion } from "./raceSeedSalt.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { applyRaceFatigue, attachConditionWork, conditionWorkForRun, raceConditionLoads, stageConditionWork, stageEnteringFatigues, loadSeasonRaceDaysByRider, applySameDateEnteringFatigueV2, applyGrandTourRestDayFatigue as applyGrandTourRestDayFatigueShared } from "./raceFatigue.js";
import { fatigueByRiderNow, firstStageNumber, loadStageStartAt } from "./riderFatigueNow.js"; // #7801, #7737
import { isConditionModelV2Enabled } from "./conditionModelV2Flag.js";
import { applyMedicalToStageOutputs, loadMedicalBonusByTeam, loadMedicalBonusForRiders } from "./medicalEffects.js";
import {
  loadStageRoleOverrides,
  resolveStageEntrants,
  effortsSequenceForRider,
  effortByRiderForStage,
  serializeStageRoleOverrides,
  orderEffortByRiderForStage,
  resolvedEffortByRiderForStage,
} from "./raceStageRoles.js";
import { autopickTeamSelection, selectionSizeForRace, MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { seasonReferenceYear, isU25ForReferenceYear } from "./riderSeasonAge.js";
// S5 (#2224): form-peaks — I/O-loadere (peak-planer + stage-datoer) +
// traeningskvalitet-seam. KUN kaldt når v3=true (flag-off skal forblive bit-
// identisk); peak-inputs går ind på entrants/stages via de samme v3-gates som S3.
import {
  loadPeakPlans,
  loadStageDayOrdinals,
  resolvePeakTrainingQualities,
  serializePeakInputs,
} from "./racePeakPlans.js";
// S4 (#1176): styrt/mekaniske uheld + DNF — abandon-state (cross-invokation) +
// persistens co-locates i raceIncidents.js (ren roll-logik + DB-loader).
import { loadAbandonedRiderIds, persistInjuryWithdrawals } from "./raceIncidents.js";
import { applyFrozenAiEntrantState, dropFrozenAiInjuryRows, isAiTeamFrozenStateEnabled, refreezeAiEntrantsAfterStageStart } from "./aiTeamFrozenState8614.js"; // #8614
// S6 (#2355): why-rapport + story-tags — ren afledning af de samme komponenter
// (ranked[].components) der allerede persisteres til race_simulation_rider_scores.
import { extractStageMoments } from "./raceNarrative.js";
// #3398 (Maiden Win Engine): career-firsts-detektion (maiden win/første podium/
// første klassifikationstrøje/klub-milepæle) — UAFHÆNGIG af v3-flaget (læser
// kun result_type/rank/rider_id/team_id, som ALLE løb altid skriver).
import { detectCareerFirsts } from "./careerFirsts.js";
// #1099 (omdømme-motor): hændelsesbog + rytter-omdømme. Flag-gated INDE i selve
// hook'en (rider_reputation_enabled, default off → øjeblikkeligt no-op), og
// UAFHÆNGIG af v3 af samme grund som career-firsts: den læser kun
// result_type/rank/rider_id/team_id, som ALLE løb altid skriver.
import { runReputationDetectionSafe } from "./reputationHook.js";
import { applyStageResultAtomic } from "./stageResultRpc.js";
import { POOL_TARGET_SIZE } from "./economyConstants.js";
import { loadWithdrawnTeamIds, releaseTeamsThatDidNotStart, reconcileDidNotStartReleases } from "./raceWithdrawal.js";
import { loadClearedTeamIds } from "./raceEntryClears.js";
import { floorAwareRescueCap, loadSameDaySiblingNeeds } from "./raceDayFloorPlan.js"; // #7339
import { recoverInstantTrainingBeforeStage } from "./trainNowInstantRecovery7737.ts";
import { cancelEmptyRaceAtStart } from "./raceCancellation.js"; // #9205
import { checkStageDateOpen, cancelRaceMissedDateAtStart, holdRaceForSettledDate, isSettledDateLoadError, isStageReleasedForDate, loadRaceSettledRiderIds, releasedStageMayRun, settlementPendingError } from "./raceSettledDate9231.js"; // #9231, #9248
import { loadRaceTrainNowLock, loadTrainNowInstantRiderIds } from "./trainNowLock.js"; // #6006/#6139, #7737
import { AUTO_FILL_SOURCES, writeRaceEntriesWithSource } from "./raceEntryAutoFillSource.js";
import { startRescueRows, effectiveStartRoles, firstStageIds, readStartRoles } from "./raceStartRescueRoles.js";
import { captureException } from "./sentry.js";
import { createEngineInputRecorder, runRecordedEngineCall, persistEngineInputSnapshots } from "./engineInputSnapshot1857.js"; // #1857
import { raceBindingWindow, isRiderDayInvariantViolation, isDrainingAiObligation, isRetiredAiRiderRejection, teamInRaceSquadPool, teamPoolIdForSquad } from "./raceBinding.js";
import { freezeEntrantsToStartField, excludeBoundRiders, filterEntriesToRaceDivision, filterTeamsBelowMinimumEntries, injuryShortTeamIds,
  addRidersByTeam, startDayOverlapRiderIds, teamStartsShortOnOverlap, overlapShortTeamIds, overlapRuleApplies, startDaySpentRiderIds } from "./raceFieldIntegrity.js"; // #6739
import { loadStartDaySpentRiderIds } from "./raceStartOutlook.js"; // #6739
import { applyRiderEligibilityFilter, applyInjuredFilter, filterOutInjuredEntries, partitionMissingByInjury, raceSquadOf, ANY_SQUAD, loadRaceSeasonNumber } from "./riderEligibility.js";
import { fetchAllRows, SUPABASE_IN_CHUNK_SIZE } from "./supabasePagination.js";
import { loadSpentRaceDays } from './raceSpentDays.js';
import { isMissingSquadColumnError } from "./racePoolCatalog.js";
// #5675 (Y7-opfølgning): ungdomsstillingen genberegnes samme sted som senior-
// stillingen, se hook-stedet i simulateStageByIndex nedenfor.
import { refreshYouthStandings as refreshYouthStandingsShared, isYouthSquad } from "./youthStandings.js";
import { loadEligibleEntries } from "./raceEntriesLoader.js";
import { flushDeferredTransfersForRace, filterEligibleEntriesKeepingParked } from "./stageRaceTransferDefer.js";
// #4423: flush udskudte akademi-optagelser ved løbs-finalisering (spejler #1995 ovenfor).
import { flushDeferredAcademySigningsForRace } from "./academySigningDefer.ts";
import { executePendingReleasesForRace } from "./deferredTransferHealSweep.js"; // #8153
import { requestRankingMatviewRefresh } from "./refreshRankingMatviews.js"; // #5911: gated + samlet
import { notifyTeamOwner as notifyTeamOwnerShared } from "./notificationService.js";
import { notifyAssistantFilledSquad } from "./assistantFilledSquadNotification.js";
import { notifyRaceInjuries, notifyTeamsDidNotStart } from "./raceAvailabilityNotifications.js"; // #6740
// #2072: klassements-kernen (ranking, tie-breaks, gap-parsing, akkumulering) er
// udtrukket til raceClassifications.js så helt-løb-stien og stage-by-stage-
// akkumuleringsstien deler PRÆCIS samme semantik.
import {
  classPointsForRank,
  CLIMB_PROFILES,
  formatGap,
  rankByCumTimeAsc,
  rankByCompDesc,
  teamClassification,
  teamClassificationTime,
  accumulateStageRows,
  filterCompletedEntrants,
  dailyTeamPlacesFromStageRows,
  teamGeneralClassification,
  jerseyLeadersFromComps,
  KOM_HUNTERS_TOP_N,
} from "./raceClassifications.js";
// #6937 B1 (KUN s5_profiles_v3): bjergjaegerne foer etapen (raceClassifications.jerseyLeadersFromComps).
const komHunterOpts = (rev) => (isS5ProfilesV3OrLater(rev) ? { komHunters: KOM_HUNTERS_TOP_N } : undefined);
// Sub-2 (#2770): passage-lag — ren efterbehandling af simulateStage-output
// (mellemsprint/KOM-konkurrencer + bonussekunder). Kaldes med SAMME seed som
// simulateStage; motoren selv læser aldrig rutefelterne (bit-identisk).
import { computePassages } from "./racePassages.js";
import { loadOptedOutKeys, optOutKey } from "./youthRaceOptOut.ts";
import { recordFirstRaceWithOwnSquadInBackground } from "./posthogServer.ts"; // #6278
import { applyRouteProfileHills } from "./routeProfileHillsFlag.js"; // #7290

// #1995: flush parkerede holdskifter (pending_team_id → team_id) når et etapeløb
// er finaliseret. Idempotent → sikker ved recovery-genkørsel (bevidst UDEN
// finalizationPending-guard). Fejl sluges: løbet ER færdigt — en flush-fejl må
// ikke vælte afviklingen (parkeringen står urørt og kan flushes manuelt/ved retry).
async function flushDeferredTransfersSafe({ supabase, race }) {
  try {
    const notifyTeamOwner = (teamId, type, title, message, relatedId = null, metadata = null) =>
      notifyTeamOwnerShared({ supabase, teamId, type, title, message, relatedId, metadata });
    const { ridersFlushed } = await flushDeferredTransfersForRace(supabase, race, { notifyTeamOwner });
    if (ridersFlushed > 0) {
      console.log(`  🔁 ${ridersFlushed} parkeret holdskifte(r) flushet efter ${race.name || race.id} (#1995)`);
    }
  } catch (err) {
    console.error(`  ⚠️  deferred-transfer flush fejlede for race ${race.id} (#1995, ikke-fatal):`, err.message);
  }
}

// #8153: udfoer ventende frigivelser for loebet (bestilt midt i loebet, gebyret er
// allerede betalt). Samme sted og samme robusthed som flushen ovenfor: idempotent,
// uden kontakt (en bestilling skal altid udfoeres), og en fejl vaelter ikke
// finaliseringen; heal-sweepet tager bestillingen ved naeste koersel.
async function executePendingReleasesSafe({ supabase, race }) {
  try {
    const notifyTeamOwner = (teamId, type, title, message, relatedId = null, metadata = null) =>
      notifyTeamOwnerShared({ supabase, teamId, type, title, message, relatedId, metadata });
    const { executed, failed } = await executePendingReleasesForRace(supabase, race, { notifyTeamOwner });
    if (executed > 0) console.log(`  👋 ${executed} ventende frigivelse(r) udført efter ${race.name || race.id} (#8153)`);
    if (failed > 0) captureException(new Error(`pending releases failed for race ${race.id}: ${failed}`), { tags: { flow: "race-run", stage: "pending-release-8153" }, raceId: race.id });
  } catch (err) {
    console.error(`  ⚠️  ventende frigivelser fejlede for race ${race.id} (#8153, ikke-fatal):`, err.message);
    captureException(err, { tags: { flow: "race-run", stage: "pending-release-8153" }, raceId: race.id });
  }
}

// #4423: flush udskudte akademi-optagelser (pending_academy_signing → is_academy=true)
// når et etapeløb er finaliseret. Samme mønster/robusthed som #1995's flush
// ovenfor (idempotent, ingen finalizationPending-guard, fejl sluges).
async function flushDeferredAcademySigningsSafe({ supabase, race }) {
  try {
    const notifyTeamOwner = (teamId, type, title, message, relatedId = null, metadata = null) =>
      notifyTeamOwnerShared({ supabase, teamId, type, title, message, relatedId, metadata });
    const { ridersFlushed } = await flushDeferredAcademySigningsForRace(supabase, race, { notifyTeamOwner });
    if (ridersFlushed > 0) {
      console.log(`  🎓 ${ridersFlushed} udskudt akademi-optagelse(r) flushet efter ${race.name || race.id} (#4423)`);
    }
  } catch (err) {
    // Fejlen må ikke vælte finaliseringen, men den må heller ikke forsvinde:
    // en fejlet flush efterlader rytteren permanent i pending-limbo.
    console.error(`  ⚠️  deferred-academy-signing flush fejlede for race ${race.id} (#4423, ikke-fatal):`, err.message);
    captureException(err, { tags: { flow: "race-run", stage: "deferred-academy-signing-flush" }, raceId: race.id });
  }
}

// Fælles race_results-række-byggere — definerer rækkens form ét sted (deles af
// buildRaceResults og buildStageRowsAccumulated). points_earned/prize_money
// udledes ALTID af (result_type, rank) via pointsLookup — motoren opfinder aldrig point.
// #1499: in_breakaway/breakaway_caught er DESKRIPTIVE udbruds-etiketter (ren read
// af motorens egne tal — påvirker IKKE rang/point/finish_time). Default false, så
// alle ikke-etape-rækker (gc/points/trøjer/team) bærer dem som false.
function makeResultRowPushers({ race, byId, teamNameByTeam, pointsLookup, resultRows }) {
  const pushIndiv = ({
    result_type, rank, rider_id, stage_number, finish_time = null, in_breakaway = false, breakaway_caught = false,
    breakaway_dropped = null, // #6185: tredje udbrudstilstand; null = ikke vurderet
    // Sub-2 (#2770): passage-lag-aggregater — NULL (default) = legacy/ingen rutedata.
    // Etape-niveau-gate (kald-stedets ansvar): når passage-laget er aktivt for en
    // etape bærer ALLE dens 'stage'-rækker numeriske værdier (0 for ikke-scorere),
    // aldrig null — se buildRaceResults/buildStageRowsAccumulated.
    sprint_points = null, kom_points = null, bonus_seconds = null,
    // #5956: false = ingen praemiepoint (trojepraemie uden at rytteren har scoret i konkurrencen).
    awardPrize = true,
  }) => {
    const e = byId.get(rider_id);
    const pts = !awardPrize ? 0 : pointsLookup[`${result_type}__${rank}`] || 0;
    resultRows.push({
      race_id: race.id,
      stage_number,
      result_type,
      rank,
      rider_id,
      rider_name: e?.rider_name ?? null,
      team_id: e?.team_id ?? null,
      team_name: e?.team_name ?? null,
      finish_time,
      points_earned: pts,
      prize_money: prizeMoneyForPoints(pts, race),
      in_breakaway,
      breakaway_caught,
      breakaway_dropped,
      sprint_points,
      kom_points,
      bonus_seconds,
    });
  };
  const pushTeam = ({ rank, team_id, stage_number, result_type = "team" }) => {
    const pts = pointsLookup[`${result_type}__${rank}`] || 0;
    resultRows.push({
      race_id: race.id,
      stage_number,
      result_type,
      rank,
      rider_id: null,
      rider_name: null,
      team_id,
      team_name: teamNameByTeam.get(team_id) ?? null,
      finish_time: null,
      points_earned: pts,
      prize_money: prizeMoneyForPoints(pts, race),
      in_breakaway: false,
      breakaway_caught: false,
    });
  };
  return { pushIndiv, pushTeam };
}

/**
 * Løbsmotor v4 (#3855/#4707): oversæt kill-switchen til en motor.
 *
 * Flag OFF (default) → { v4Engine: null, teamOrderRows: [] }: INGEN dynamisk
 * import, INGEN ekstra DB-kald, og buildRaceResults/buildStageRowsAccumulated
 * er bit-identiske med i dag.
 *
 * Flag ON → v4-kernen indlæses dynamisk + løbets race_team_orders hentes én
 * gang. Fejler ét af de to, larmer vi højt og falder tilbage til v3: en etape
 * må ALDRIG blokere fordi den nye motor ikke kunne loades — v3 er den låste
 * fallback, og det er hele pointen med at have en kill-switch.
 *
 * Læses ÉN gang pr. afvikling (whole-race) / pr. etape-invokation
 * (stage-by-stage), som v3- og timeline-flagene. Slukkes flaget mens et
 * etapeløb kører, ser NÆSTE etapes invokation den nye værdi og kører v3.
 */
export async function resolveRaceEngineV4({
  supabase, race, checkV4Enabled,
  loadEngine = loadRaceEngineV4,
  loadOrders = loadTeamOrderRows,
  checkFormPeaksEnabled = isRaceFormPeaksEnabled,
  checkDayForm6649Enabled = isDayForm6649Enabled,
  checkQueenStageGap7236Enabled = isQueenStageGap7236Enabled,
  checkStagePlanDroppedFront7635Enabled = isStagePlanDroppedFront7635Enabled,
  checkDescentRegroupCap7644Enabled = isDescentRegroupCap7644Enabled,
  checkSplitAttackCause7640Enabled = isSplitAttackCause7640Enabled,
  checkLetGoOrder7557Enabled = isLetGoOrder7557Enabled,
  checkDayWords7725Enabled = isDayWords7725Enabled,
  checkIttNoDayRoll7726Enabled = isIttNoDayRoll7726Enabled,
  checkTeamChase7730Enabled = isTeamChase7730Enabled,
  checkTimeLimitFatigue7715Enabled = isTimeLimitFatigue7715Enabled,
  checkJerseyHunt7855Enabled = isJerseyHunt7855Enabled, // #7855
  checkHillySelection8799Enabled = isHillySelection8799Enabled, // #8799
  checkLongAttack7884Enabled = isLongAttack7884Enabled, // #8828
  checkBreakawayHold6912Enabled = isBreakawayHold6912Enabled, // #6912
  checkCaptainBunchSprint9895Enabled = captainBunchSprint9895Rule.isEnabled, // #9895
  checkHelperIfCaptainDropped5574Enabled = helperIfCaptainDropped5574Rule.isEnabled, // #5574
}) {
  const enabled = await checkV4Enabled(supabase);
  if (!enabled) return { v4Engine: null, teamOrderRows: [] };
  try {
    const [engine, teamOrderRows, formPeaks, dayForm6649, queenStageGap7236, stagePlanDroppedFront7635, descentRegroupCap7644, splitAttackCause7640, letGoOrder7557, dayWords7725, ittNoDayRoll7726, teamChase7730, timeLimitFatigue7715] = await Promise.all([
      loadEngine(),
      loadOrders({ supabase, raceId: race.id }),
      // #6156 (ejer 19/10): fail closed, en fejl i flag-opslaget = ingen formtoppe.
      Promise.resolve().then(() => checkFormPeaksEnabled(supabase)).catch(() => false),
      // #6649 (ejer 27/10): fail closed, kun app_config day_form_6649 = "on" taender.
      Promise.resolve().then(() => checkDayForm6649Enabled(supabase)).catch(() => false),
      // #7236 (ejer 4/11): fail closed, kun app_config queen_stage_gap_7236 = "on" taender.
      Promise.resolve().then(() => checkQueenStageGap7236Enabled(supabase)).catch(() => false),
      // #7635 (ejer 4/11): fail closed, kun app_config stage_plan_dropped_front_7635 = "on" taender.
      Promise.resolve().then(() => checkStagePlanDroppedFront7635Enabled(supabase)).catch(() => false),
      // #7644 (ejer-valg B 4/11): fail closed, kun app_config descent_regroup_cap_7644 = "on" taender.
      Promise.resolve().then(() => checkDescentRegroupCap7644Enabled(supabase)).catch(() => false),
      // #7640 (ejer-go 4/11): fail closed, kun app_config split_attack_cause_7640 = "on" taender.
      Promise.resolve().then(() => checkSplitAttackCause7640Enabled(supabase)).catch(() => false),
      // #7557: fail closed, kun app_config let_go_order_7557 = "on" taender.
      Promise.resolve().then(() => checkLetGoOrder7557Enabled(supabase)).catch(() => false),
      // #7725: fail closed, kun app_config day_words_7725 = "on" taender.
      Promise.resolve().then(() => checkDayWords7725Enabled(supabase)).catch(() => false),
      // #7726: fail closed, kun app_config itt_no_day_roll_7726 = "on" taender.
      Promise.resolve().then(() => checkIttNoDayRoll7726Enabled(supabase)).catch(() => false),
      // #7730: fail closed, kun app_config team_chase_7730 = "on" taender.
      Promise.resolve().then(() => checkTeamChase7730Enabled(supabase)).catch(() => false),
      // #7715: fail closed, kun app_config time_limit_fatigue_7715 = "on" taender.
      Promise.resolve().then(() => checkTimeLimitFatigue7715Enabled(supabase)).catch(() => false),
    ]);
    // Flaget laeses een gang pr. afvikling, som motorflaget; adapteren faar vaerdien med.
    const peaksEngine = formPeaks === true ? engine : {
      ...engine,
      formPeaks: false, // #6156: med i run-identiteten (input_checksum), se buildRaceResults
      simulateStage: (args) => engine.simulateStage({ ...args, formPeaks: false }),
    };
    // #6649: taendt = markering paa motoren; v4DayForm6649Arg laegger den i motor-argumenterne
    // (saa #1857-genafspilningen genskaber den) og i input_checksum. Slukket = samme objekt som foer.
    const dayFormEngine = dayForm6649 === true ? { ...peaksEngine, dayForm6649: true } : peaksEngine;
    // #7236: samme moenster (v4QueenStageGap7236Arg). Slukket = samme objekt som foer.
    const queenEngine = queenStageGap7236 === true ? { ...dayFormEngine, queenStageGap7236: true } : dayFormEngine;
    // #7635: samme moenster (v4StagePlanDroppedFront7635Arg). Slukket = samme objekt som foer.
    const planEngine = stagePlanDroppedFront7635 === true ? { ...queenEngine, stagePlanDroppedFront7635: true } : queenEngine;
    // #7644: samme moenster (v4DescentRegroupCap7644Arg). Slukket = samme objekt som foer.
    const regroupEngine = descentRegroupCap7644 === true ? { ...planEngine, descentRegroupCap7644: true } : planEngine;
    // #7640: samme moenster (v4SplitAttackCause7640Arg). Slukket = samme objekt som foer.
    const attackEngine = splitAttackCause7640 === true ? { ...regroupEngine, splitAttackCause7640: true } : regroupEngine;
    // #7557: samme moenster (v4LetGoOrder7557Arg). Slukket = samme objekt som foer.
    const letGoEngine = letGoOrder7557 === true ? { ...attackEngine, letGoOrder7557: true } : attackEngine;
    // #7725: samme moenster (v4DayWords7725Arg). Slukket = samme objekt som foer.
    const dayWordsEngine = dayWords7725 === true ? { ...letGoEngine, dayWords7725: true } : letGoEngine;
    // #7726: samme moenster (v4IttNoDayRoll7726Arg), men markeringen er kun et forslag:
    // bindIttNoDayRoll7726 fjerner den igen, hvis loebet ikke er bundet til kontakten.
    const ittEngine = ittNoDayRoll7726 === true ? { ...dayWordsEngine, ittNoDayRoll7726: true } : dayWordsEngine;
    // #7730: samme moenster; bindTeamChase7730 afgoer om loebet er omfattet.
    const chaseEngine = teamChase7730 === true ? { ...ittEngine, teamChase7730: true } : ittEngine;
    // #7715: kun et tilbud. withRaceTimeLimitFatigue7715 afgoer om netop dette loeb har reglen. Slukket = samme objekt som foer.
    const v4Engine = timeLimitFatigue7715 === true ? { ...chaseEngine, timeLimitFatigue7715Offered: true } : chaseEngine;
    // #7855: samme moenster som #7730 (laest for sig, fail closed); bindJerseyHunt7855 afgoer om loebet er omfattet.
    const jerseyHunt7855 = await Promise.resolve().then(() => checkJerseyHunt7855Enabled(supabase)).catch(() => false);
    const huntEngine = jerseyHunt7855 === true ? { ...v4Engine, jerseyHunt7855: true } : v4Engine;
    // #8799: samme moenster (laest for sig, fail closed); bindHillySelection8799 afgoer om loebet er omfattet.
    const hillySelection8799 = await Promise.resolve().then(() => checkHillySelection8799Enabled(supabase)).catch(() => false);
    const selectionEngine = hillySelection8799 === true ? { ...huntEngine, hillySelection8799: true } : huntEngine;
    // #8828: samme moenster (laest for sig, fail closed); bindLongAttack7884 afgoer om loebet er omfattet (stemplet foerst).
    const longAttack7884 = await Promise.resolve().then(() => checkLongAttack7884Enabled(supabase)).catch(() => false);
    const longAttackEngine = longAttack7884 === true ? { ...selectionEngine, longAttack7884: true } : selectionEngine;
    // #6912: samme moenster (laest for sig, fail closed); bindBreakawayHold6912 afgoer om loebet er omfattet.
    const breakawayHold6912 = await Promise.resolve().then(() => checkBreakawayHold6912Enabled(supabase)).catch(() => false);
    const holdEngine = breakawayHold6912 === true ? { ...longAttackEngine, breakawayHold6912: true } : longAttackEngine;
    // #9895: samme moenster (laest for sig, fail closed); captainBunchSprint9895Rule.bind afgoer om loebet er omfattet.
    const captainSprint9895 = await Promise.resolve().then(() => checkCaptainBunchSprint9895Enabled(supabase)).catch(() => false);
    const captainEngine = captainSprint9895 === true ? { ...holdEngine, captainBunchSprint9895: true } : holdEngine;
    const ownRace5574 = await Promise.resolve().then(() => checkHelperIfCaptainDropped5574Enabled(supabase)).catch(() => false); // #5574, samme moenster
    return { v4Engine: ownRace5574 === true ? { ...captainEngine, helperIfCaptainDropped5574: true } : captainEngine, teamOrderRows };
  } catch (err) {
    console.error(`  ⚠️  race ${race.id}: loebsmotor v4 kunne ikke indlaeses (${err?.message}) - koerer v3 for denne afvikling`);
    captureException(err, {
      tags: { flow: "race-run", stage: "race-engine-v4-load" },
      fingerprint: ["race-engine-v4-load-failed"],
      raceId: race.id,
    });
    return { v4Engine: null, teamOrderRows: [] };
  }
}

/** v4-broens argument: legacy udelades, så legacy-kaldet er byte-identisk med før #5955. */
function v4RulesRevisionArg(rulesRevision) {
  return rulesRevision && rulesRevision !== LEGACY_RULES_REVISION ? { rulesRevision } : {};
}

/**
 * #6649: dagsformen (flag day_form_6649) KUN naar flaget var taendt ved afviklingens
 * start OG loebet er bundet til s5_profiles_v3 eller nyere. Ellers {} = motor-argumenter
 * og input_checksum er byte-identiske med foer kontakten.
 */
export function v4DayForm6649Arg(v4Engine, rulesRevision) {
  return v4Engine?.dayForm6649 === true && isS5ProfilesV3OrLater(rulesRevision) ? { dayForm6649: true } : {};
}

/**
 * #7236: dronningeetapernes topgab-loft (flag queen_stage_gap_7236) KUN naar flaget var
 * taendt ved afviklingens start OG loebet er bundet til s5_profiles_v3 eller nyere.
 * Ellers {} = motor-argumenter og input_checksum er byte-identiske med foer kontakten.
 */
export function v4QueenStageGap7236Arg(v4Engine, rulesRevision) {
  return v4Engine?.queenStageGap7236 === true && isS5ProfilesV3OrLater(rulesRevision) ? { queenStageGap7236: true } : {};
}

/** #7635: etapeplanens "sat"-regel (flag stage_plan_dropped_front_7635), samme betingelser som v4QueenStageGap7236Arg. */
export function v4StagePlanDroppedFront7635Arg(v4Engine, rulesRevision) {
  return v4Engine?.stagePlanDroppedFront7635 === true && isS5ProfilesV3OrLater(rulesRevision) ? { stagePlanDroppedFront7635: true } : {};
}

/**
 * #7644: loftet paa nedkoerslens samling pr. km (flag descent_regroup_cap_7644) KUN naar flaget
 * var taendt ved afviklingens start OG loebet er bundet til s5_profiles_v3 eller nyere.
 * Ellers {} = motor-argumenter og input_checksum er byte-identiske med foer kontakten.
 */
export function v4DescentRegroupCap7644Arg(v4Engine, rulesRevision) {
  return v4Engine?.descentRegroupCap7644 === true && isS5ProfilesV3OrLater(rulesRevision) ? { descentRegroupCap7644: true } : {};
}

/** #7640: angrebets split-aarsag (flag split_attack_cause_7640), samme betingelser som v4QueenStageGap7236Arg. */
export function v4SplitAttackCause7640Arg(v4Engine, rulesRevision) {
  return v4Engine?.splitAttackCause7640 === true && isS5ProfilesV3OrLater(rulesRevision) ? { splitAttackCause7640: true } : {};
}

/** #7557: spillerens gemte "lad gaa" vinder (flag let_go_order_7557), samme betingelser som v4QueenStageGap7236Arg. */
export function v4LetGoOrder7557Arg(v4Engine, rulesRevision) {
  return v4Engine?.letGoOrder7557 === true && isS5ProfilesV3OrLater(rulesRevision) ? { letGoOrder7557: true } : {};
}

/** #8799: selektion + afslutninger paa kuperet (flag hilly_selection_8799), kun et loeb stemplet ved sin foerste etape. */
export function v4HillySelection8799Arg(v4Engine, rulesRevision) {
  return v4Engine?.hillySelection8799 === true && isS5ProfilesV3OrLater(rulesRevision) ? { hillySelection8799: true } : {};
}

/** #6912: udbrudsreglerne i etapeloeb, og holdreglerne paa bjerg (flag breakaway_hold_6912), kun et loeb stemplet ved sin foerste etape. */
export function v4BreakawayHold6912Arg(v4Engine, rulesRevision) {
  return v4Engine?.breakawayHold6912 === true && isS5ProfilesV3OrLater(rulesRevision) ? { breakawayHold6912: true } : {};
}

/** #8828: "Angrib paa"-stederne i etapeplanen (flag long_attack_7884), kun et loeb stemplet ved sin foerste etape. */
export function v4LongAttack7884Arg(v4Engine, rulesRevision) {
  return v4Engine?.longAttack7884 === true && isS5ProfilesV3OrLater(rulesRevision) ? { longAttack7884: true } : {};
}

/** #7715: meget traette ryttere (flag time_limit_fatigue_7715), kun et loeb der fik reglen ved sin foerste etape. */
export function v4TimeLimitFatigue7715Arg(v4Engine, rulesRevision) {
  return v4Engine?.timeLimitFatigue7715 === true && isS5ProfilesV3OrLater(rulesRevision) ? { timeLimitFatigue7715: true } : {};
}

/**
 * #7715: kontakten gaelder kun loeb der ikke er startet. Med tilbud bindes loebet ved
 * foerste etape, og et startet loeb uden binding koerer videre paa de regler det startede
 * med. Uden tilbud laeses kun bindingen, saa et bundet loeb koerer faerdigt med reglen,
 * ogsaa hvis kontakten slukkes eller opslaget fejler. Kun noedstoppet fjerner den.
 */
export async function withRaceTimeLimitFatigue7715({ supabase, race, v4Engine, rulesRevision, firstStageClaim, dryRun = false, bind = bindRaceTimeLimitFatigue7715, readBound = raceBoundToTimeLimitFatigue7715 }) {
  if (!v4Engine || !isS5ProfilesV3OrLater(rulesRevision)) return v4Engine;
  const offered = v4Engine.timeLimitFatigue7715Offered === true;
  const bound = offered ? await bind({ supabase, race, firstStageClaim, dryRun }) : await readBound({ supabase, race });
  return bound === true ? { ...v4Engine, timeLimitFatigue7715: true } : v4Engine;
}

/** #7726: enkeltstart uden dagsudsving (flag itt_no_day_roll_7726), kun loeb bundet til kontakten ved foerste etape. */
export function v4IttNoDayRoll7726Arg(v4Engine, rulesRevision) {
  return v4Engine?.ittNoDayRoll7726 === true && isS5ProfilesV3OrLater(rulesRevision) ? { ittNoDayRoll7726: true } : {};
}

/** #7855: troejejagten i etapeplanen, kun loeb bundet til kontakten ved foerste etape. */
export function v4JerseyHunt7855Arg(v4Engine, rulesRevision) {
  return v4Engine?.jerseyHunt7855 === true && isS5ProfilesV3OrLater(rulesRevision) ? { jerseyHunt7855: true } : {};
}

/** #7730: jagten afgoeres af de hold der jager, kun loeb bundet til kontakten ved foerste etape. */
export function v4TeamChase7730Arg(v4Engine, rulesRevision) {
  return v4Engine?.teamChase7730 === true && isS5ProfilesV3OrLater(rulesRevision) ? { teamChase7730: true } : {};
}

/**
 * #7725: dagsformens ord (flag day_words_7725) KUN naar dagsformen selv koerte (#6649).
 * I motor-argumenterne, saa #1857-genafspilningen giver samme output. IKKE i input_checksum:
 * ordene aendrer kun tidslinjen, aldrig resultatet, saa run-identiteten er den samme.
 */
export function v4DayWords7725Arg(v4Engine, rulesRevision) {
  return v4Engine?.dayWords7725 === true && v4Engine?.dayForm6649 === true && isS5ProfilesV3OrLater(rulesRevision) ? { dayWords7725: true } : {};
}

/**
 * #5955 (#5984 Task 2): bind/læs løbets taktiske regel-revision.
 *
 * Kaldes KUN når v4-motoren kører etapen (v3 har ingen regel-revisioner, og
 * flag-off skal forblive bit-identisk uden ekstra DB-kald).
 *
 *  - Gemt revision → genbruges (retry/genstart/senere etaper). Ukendt værdi
 *    kaster (observerbar fejl, aldrig nyeste regler og aldrig v3-fallback).
 *  - Ingen gemt revision + løbets FØRSTE etape under en vundet claim → bind
 *    CURRENT_RACE_RULES_REVISION atomisk: én betinget UPDATE (kun hvis kolonnen
 *    stadig er NULL og stages_completed stadig er 0), derefter genlæsning, så
 *    to samtidige claims altid ender på samme gemte værdi.
 *  - Ellers (startet løb uden gemt revision) → legacy, intet skrives.
 *  - Kolonnen findes ikke (migrationen er ikke applied) → legacy, intet skrives.
 *  - dryRun skriver aldrig; et ikke-startet løb previewes på den aktuelle revision.
 *
 * @returns {Promise<import("./raceEngineRulesRevision.ts").RaceRulesRevision>}
 */
export async function bindRaceRulesRevision({ supabase, race, firstStageClaim, dryRun = false, currentRevision = CURRENT_RACE_RULES_REVISION }) {
  const readRow = async () => supabase
    .from("races")
    // schema-columns-ok: engine_rules_revision tilfoejes af database/2026-10-01-race-engine-rules-revision.sql;
    // foer den er applied, falder laesningen bevidst tilbage til legacy (isMissingRulesRevisionColumnError).
    .select("engine_rules_revision, stages_completed")
    .eq("id", race.id)
    .maybeSingle();
  const { data: row, error } = await readRow();
  if (error) {
    if (isMissingRulesRevisionColumnError(error)) return LEGACY_RULES_REVISION;
    throw new Error(`race ${race.id}: engine_rules_revision kunne ikke laeses (${error.message})`);
  }
  const raceRow = { id: race.id, stages_completed: row?.stages_completed ?? race.stages_completed ?? null };
  const stored = row?.engine_rules_revision ?? null;
  const canBind = firstStageClaim === true && stored === null && !raceHasStarted(raceRow);
  if (!canBind || dryRun) {
    return resolveRaceRulesRevision({ race: raceRow, firstStageClaim: canBind, storedRevision: stored, currentRevision });
  }
  // Validér FØR skrivning: en ukendt aktuel revision må aldrig gemmes.
  const target = resolveRaceRulesRevision({ race: raceRow, firstStageClaim: true, storedRevision: null, currentRevision });
  const { error: bindError } = await supabase
    .from("races")
    .update({ engine_rules_revision: target })
    .eq("id", race.id)
    .is("engine_rules_revision", null)
    .eq("stages_completed", 0);
  if (bindError) {
    if (isMissingRulesRevisionColumnError(bindError)) return LEGACY_RULES_REVISION;
    throw new Error(`race ${race.id}: engine_rules_revision kunne ikke bindes (${bindError.message})`);
  }
  const { data: after, error: rereadError } = await readRow();
  if (rereadError) throw new Error(`race ${race.id}: engine_rules_revision kunne ikke genlaeses (${rereadError.message})`);
  // Vandt en anden claim, eller er løbet startet imens, er det DEN gemte værdi
  // (eller legacy) der gælder — aldrig den vi selv ville skrive.
  return resolveRaceRulesRevision({
    race: { id: race.id, stages_completed: after?.stages_completed ?? null },
    firstStageClaim: false,
    storedRevision: after?.engine_rules_revision ?? null,
    currentRevision,
  });
}

/**
 * REN kerne: simulér et helt løb og byg race_results-kompatible rækker + run-metadata.
 * Ingen DB. Determinisk givet (race.id, stages, entrants).
 *
 * @param {{race, stages, entrants, pointsLookup, v3?:boolean, stageRoleOverrides?:Map}} args
 *   race: { id, race_type }  (race_type 'stage_race' ellers behandlet som endagsløb)
 *   stages: [{ stage_number, profile_type, demand_vector }]  (usorteret ok)
 *   entrants: [{ rider_id, team_id, rider_name?, is_u25?, abilities:{...10}, form?, fatigue?, race_role? }]
 *   pointsLookup: fra buildRacePointsLookup (result_type__rank → point)
 *   v3: Race v3 S1 (#2352, flag `race_engine_v3_scoring`) — default false =
 *     BIT-IDENTISK med i dag (samme engine_version, ingen riderScores på runs).
 *   stageRoleOverrides: S3 (#2034) — Map(stage_number → Map(rider_id → {race_role,
 *     effort})) fra raceStageRoles.loadStageRoleOverrides. KUN anvendt når v3=true
 *     (kald-stedets ansvar at udelade den når v3=false — flag-off skal forblive
 *     bit-identisk). undefined/tom Map = ingen overrides, ren fallback til
 *     entrant.race_role/'normal', bit-identisk med før S3.
 * @param {object|null} [v4Engine=null]  #3855/#4707 (flag `race_engine_v4`) —
 *   ikke-null = kør etapen på løbsmotor v4 i stedet for v3's simulateStage.
 *   Broen (raceEngineV4Bridge.js) oversætter v4's output til den SAMME
 *   `ranked`-form, så resultatrækkerne har præcis de samme kolonner. null
 *   (default) = uændret v3-sti, bit-identisk med før #3855.
 * @param {Array} [teamOrderRows=[]]  #3855 — race_team_orders-rækker for HELE
 *   løbet; kun læst når v4Engine er sat (hold uden række får T4-defaulten).
 * @returns {{ resultRows, passageRows, runs, finalFatigue, incidents, moments }}
 *   incidents: S4 (#1176) — flad liste af ALLE uheld på tværs af løbets etaper
 *   ({stage_number, rider_id, kind, outcome, time_loss_seconds, injury_days, u}).
 *   ALTID [] når v3=false OG v4Engine=null (dormant, samme mønster som
 *   riderScores). #4879: v4 bidrager med sin egen trappe (#2944, `severity`
 *   sat) + tidsgrænsen (#2582, kind='time_limit').
 *   moments: S6 (#2355) — flad liste af ALLE why-rapport-momenter/story-tags på
 *   tværs af løbets etaper ({stage_number, moment_key, params, significance,
 *   rider_ids, team_ids}), extractStageMoments (raceNarrative.js). ALTID [] når
 *   v3=false OG v4Engine=null. #4879: under v4 er listen Tier 0 alene (vinder,
 *   udfaldstype, udbrud, holddag, GC-skifte + uheld) — komponent-momenterne
 *   no-op'er af sig selv, fordi v4 ikke producerer score-komponenter.
 *   passageRows: Sub-2 (#2770) — flad liste af race_stage_passages-kompatible
 *   rækker (waypoint_kind/index/name/km, climb_category, rider_id/name, team_id,
 *   passage_rank, points, bonus_seconds) på tværs af løbets etaper. ALTID []
 *   når etapen ikke har rutedata (climbs/sprints/distance_km) — data-gated via
 *   computePassages (racePassages.js), ikke et v3-flag.
 *   timelines: #2410 (event-log S1) — flad liste af race_stage_timelines-
 *   kompatible rækker ({stage_number, timeline_version, events}) på tværs af
 *   løbets etaper. ALTID [] når `timeline`=false (flag `race_stage_timeline`,
 *   kald-stedets ansvar — samme mønster som v3/riderScores). UAFHÆNGIG af v3:
 *   timelinen degraderer gracefully (tyndere artefakt) når v3=false, men
 *   genereres stadig hvis flaget er ON. #4879: kørte v4 etapen, er rækken
 *   motorens EGEN tidslinje under `timeline_version` 2 (buildStageTimelineV4)
 *   — ikke v3's syntetiske version 1.
 */
// #5223: telemetri for de dublet-tilfælde `resolveStageEntrants` IKKE kan
// forklare med "etape-rollen slog basisrollen" — to etape-overrides på samme
// eksklusive rolle, eller to basisroller, på samme (hold, etape). Hverken
// gemme-guarden eller `uq_race_entries_*` tillader det, så en forekomst er rå
// data-drift og ikke almindelig taktik. Fast fingerprint: ÉT Sentry-issue
// uanset løb/hold/rytter (samme mønster som #2434's aggregerede alarmer), så
// den ikke splitter i hundredvis af enkelt-events.
function reportStageRoleConflicts({ raceId, stageNumber, conflicts, captureExceptionFn = captureException }) {
  for (const c of conflicts) {
    captureExceptionFn(
      new Error(`resolveStageEntrants: ambiguous ${c.role} on same team/stage`),
      {
        tags: { flow: "race-simulator", stage: "resolve-stage-roles" },
        fingerprint: ["race-stage-roles", "ambiguous-exclusive-role"],
        raceId,
        stageNumber,
        teamId: c.teamId,
        role: c.role,
        source: c.source,
        keptRiderId: c.keptRiderId,
        droppedRiderIds: c.droppedRiderIds,
      }
    );
  }
}

/**
 * #7031 (ejer 21/10): intet ungdomsklassement i U23- og juniorløb. Alle i feltet er
 * i forvejen unge, så klassementet blev en kopi af det samlede. Seniorløb er uændrede.
 * Afgøres af løbets trup (`raceSquadOf`, løst af `resolveRaceSquad` før resultaterne bygges).
 */
export function youthClassificationRanking({ race, classified, cumTime, posSum }) {
  if (isYouthSquad(raceSquadOf(race))) return [];
  return rankByCumTimeAsc(classified.filter((e) => e.is_u25), cumTime, posSum);
}

export function buildRaceResults({ race, stages = [], entrants = [], pointsLookup = {}, v3 = false, stageRoleOverrides, timeline = false, v4Engine = null, teamOrderRows = [], trainingOwnsRecovery = false, rulesRevision = "legacy", engineInputRecorder = null, teamClassPerStage = false }) {
  if (!race?.id) throw new Error("race.id required");
  if (!stages.length) throw new Error("no stage profiles");
  if (!entrants.length) throw new Error("no entrants");

  const isStageRace = race.race_type === "stage_race";
  const stagesSorted = [...stages].sort((a, b) => (a.stage_number || 1) - (b.stage_number || 1));

  const cumTime = new Map();
  const cumTimeRaw = new Map(); // #6338: uden bonussekunder (holdklassementet under official_times_v3)
  const posSum = new Map();   // sum af etapeplaceringer → GC-countback-tiebreaker
  const pointsComp = new Map();
  const komComp = new Map();
  const byId = new Map();
  // S4 (#1176): hvilke etaper hver rytter FAKTISK har en 'stage'-række på (dvs.
  // var i `ranked` — abandons udelades af simulateStage selv) + hvilke etaper er
  // behandlet indtil videre. filterCompletedEntrants (raceClassifications.js)
  // ekskluderer enhver rytter der mangler en etape fra ALLE klassementer —
  // v3=false: alle er altid med på alle etaper → classified === entrants
  // (indhold/orden uændret) → bit-identisk flag-off.
  const stagesByRider = new Map();
  const stageNumbersSoFar = new Set();
  const abandonedSet = new Set();
  const allIncidents = [];
  // S6 (#2355): why-rapport-momenter pr. etape — kun akkumuleret når v3=true
  // (extractStageMoments kaldes nedenfor med samme v3-gate som riderScores).
  // previousGcLeaderId spores på tværs af loop-iterationer til gc_takeover.
  const allMoments = [];
  let previousGcLeaderId = null;
  // #2410 (event-log S1): flad liste af tidslinje-rækker på tværs af etaper +
  // GC-tilstand FØR den etape der behandles (null på etape 1/endagsløb) —
  // UAFHÆNGIGT af v3 (genbruges af buildStageTimeline's virtual_leader-event,
  // som selv kun aktiveres når previousGc rent faktisk findes).
  const allTimelines = [];
  const allRiderTracks = []; // #8737: positionssporet holdes uden for tidslinje-objekterne
  let previousGcFull = null;
  // #1993: holdnavn-snapshot pr. team_id (fra de berigede entrants). Bruges til hold-
  // rækker (pushTeam), der ikke har en enkelt entrant at læse navnet fra.
  const teamNameByTeam = new Map();
  for (const e of entrants) {
    cumTime.set(e.rider_id, 0);
    posSum.set(e.rider_id, 0);
    pointsComp.set(e.rider_id, 0);
    komComp.set(e.rider_id, 0);
    byId.set(e.rider_id, e);
    if (e?.team_id != null && e?.team_name != null && !teamNameByTeam.has(e.team_id)) {
      teamNameByTeam.set(e.team_id, e.team_name);
    }
  }
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);

  const resultRows = [];
  const runs = [];
  // Sub-2 (#2770): passage-detalje-rækker (race_stage_passages) — én pr. rytter
  // pr. waypoint-passage på tværs af HELE løbet. Tom for løb uden rutedata.
  const passageRows = [];

  const { pushIndiv, pushTeam } = makeResultRowPushers({ race, byId, teamNameByTeam, pointsLookup, resultRows });

  // #1306-fix + #1307: form/fatigue/race_role SKAL med ind i simulatoren — det er
  // præcis condition-berigelsen og rollerne der adskiller prod-stien fra rå abilities.
  // #1021-hybrid: træthed AKKUMULERER mellem etaper (se entrantFatigueSequences).
  const fatigueSeqById = entrantFatigueSequences({ stagesSorted, entrants, v3, stageRoleOverrides, trainingOwnsRecovery, rulesRevision });

  const simEntrants = entrants.map((e) => ({
    rider_id: e.rider_id,
    team_id: e.team_id,
    abilities: e.abilities,
    ...(e.form != null ? { form: e.form } : {}),
    // fatigue sættes per etape i loopet (akkumulerende); start = etape 0's entering.
    fatigue: fatigueSeqById.get(e.rider_id)[0],
    ...(e.race_role ? { race_role: e.race_role } : {}),
    // S5 (#2224): peak-vinduer (CET-ordinaler) + traeningskvalitet — KUN når v3
    // OG rytteren har mindst ét vindue (flag-off / v3-uden-plan skal give
    // bit-identisk simEntrant-form). Konstant på tværs af etaper (vinduer/tq er
    // pre-race-værdier); simulateStage vælger fasen pr. etape via stage.peakDay.
    ...(v3 && e.peakWindows?.length
      ? { peakWindows: e.peakWindows }
      : {}),
    // #5571: AI-holdets markering følger KUN med ind i v4 (M14-taktikken);
    // v3-stien ser en uændret simEntrant-form.
    ...(v4Engine && e.team_is_ai === true ? { team_is_ai: true } : {}),
  }));

  // S5 (#2224): deterministisk peak-input-signatur til input_checksum — konstant
  // på tværs af etaper (kun peakDay varierer, tilføjes pr. etape nedenfor). Tom
  // når ingen entrant har et vindue → checksum-payloaden er bagudkompatibel med
  // v3-løb uden peaks (samme mønster som S3's stageRoles-nøgle).
  const peakInputs = v3 ? serializePeakInputs(simEntrants) : [];

  for (let i = 0; i < stagesSorted.length; i++) {
    const stage = stagesSorted[i];
    const stageNumber = stage.stage_number || 1;
    // S3 (#2034): denne etapes race_stage_roles-overrides — KUN opslået/anvendt
    // når v3=true. Resolution kører altid mod de ORIGINALE entrants (`entrants`,
    // ikke de mutérede simEntrants) så en etapes override aldrig lækker ind i
    // en senere etape uden sin egen override (hver etape resolves uafhængigt).
    // #5223: resolution sker på HOLD-niveau (resolveStageEntrants), ikke pr.
    // rytter — ellers kan basis-sprint_captain A + etape-override på B give to
    // sprint_captains i samme rollesæt. `resolved` er index-parallel med
    // `entrants` (og dermed med simEntrants, der er bygget som entrants.map).
    const overridesForStage = v3 ? stageRoleOverrides?.get(stageNumber) : undefined;
    // abandonedSet er abandons fra TIDLIGERE etaper i denne loop-instans. De
    // filtreres først fra nedenfor (stageEntrants), så resolutionen skal have dem
    // med: ellers kunne en udgået rytter vinde en rolle-konflikt, degradere den
    // aktive holdkammerat og derefter selv blive filtreret væk — holdet ville stå
    // uden lederen (CodeRabbit-fund, #5223).
    // #5580 (M1 punkt 6): kører v4, vinder race_team_orders' effort over
    // stage-rækkens (én kilde). v4Engine er null ved flag-off → uændret v3.
    const orderEffortByRider = v4Engine ? orderEffortByRiderForStage(teamOrderRows, stageNumber) : null;
    const stageResolved = v3
      ? resolveStageEntrants(entrants, overridesForStage, { ineligibleRiderIds: abandonedSet, orderEffortByRider })
      : null;
    if (stageResolved?.conflicts.length) {
      reportStageRoleConflicts({ raceId: race.id, stageNumber, conflicts: stageResolved.conflicts });
    }
    for (let idx = 0; idx < simEntrants.length; idx++) {
      const se = simEntrants[idx];
      // Akkumuleret træthed gående ind til DENNE etape (idx i).
      se.fatigue = fatigueSeqById.get(se.rider_id)[i];
      if (v3) {
        const resolved = stageResolved.entrants[idx];
        if (resolved.race_role) se.race_role = resolved.race_role;
        else delete se.race_role;
        se.effort = resolved.effort;
      }
    }
    const isFinal = i === stagesSorted.length - 1;
    // #3855/#4707: v3 seeder på HELTALLET, v4 på selve STRENGEN (kerne-
    // kontrakten tager `seed: string`). Begge kommer fra den samme saltede
    // raceSeedInput, så en etape har ét seed uanset motor.
    const seedInput = raceSeedInput(race.id, stageNumber);
    const seed = stableSeed(seedInput);
    // S4 (#1176): abandons fra en TIDLIGERE etape (denne loop-instans' egen
    // abandonedSet — whole-race-stien er ét kald, ingen DB-rundtur nødvendig)
    // udelukkes fra dagens felt, FØR simulateStage kaldes.
    const stageEntrants = abandonedSet.size
      ? simEntrants.filter((se) => !abandonedSet.has(se.rider_id))
      : simEntrants;
    // Motorvalget (#3855/#4707). `v4Engine` er non-null PRÆCIS når flaget
    // race_engine_v4 var ON da afviklingen startede; broen oversætter v4's
    // StageOutput til den samme `ranked`-form v3 returnerer, så ALT herunder
    // (pushIndiv, computePassages, akkumulering, klassementer) er uændret.
    // #5914: troejefoererne FOER denne etape (pointsComp/komComp holder
    // totalerne efter de foregaaende etaper i denne loop-instans).
    const jerseyLeaders = v4Engine && isStageRace ? jerseyLeadersFromComps(stageEntrants, pointsComp, komComp, komHunterOpts(rulesRevision)) : null;
    // #5978: klassementet FOER etapen, kun under orders_gc_v1 ([] = 1. etape); legacy-kaldet er uændret.
    const gcStandings = v4Engine && isStageRace && isOrdersGcRulesRevision(rulesRevision) ? (stageNumbersSoFar.size ? rankByCumTimeAsc(filterCompletedEntrants(entrants, stagesByRider, stageNumbersSoFar), cumTime, posSum) : []) : null;
    // #1857: runRecordedEngineCall = præcis call(args) når optageren er null (dryRun/tests).
    let v4StageResult = null; // #8737: kun til riderTrackOf, se nedenfor
    const { ranked, incidents, timeline: v4Timeline = null, passages: v4Passages = null, v4Output: v4StageOutput = null, efforts: v4StageEfforts = null } = runRecordedEngineCall(engineInputRecorder, { stageNumber, engine: v4Engine ? "v4" : "v3", engineVersion: v4Engine ? ENGINE_VERSION_V4 : (v3 ? ENGINE_VERSION_V3 : ENGINE_VERSION), rulesRevision, seedInput, formPeaksOff: v4Engine?.formPeaks === false }, v4Engine
      ? { entrants: stageEntrants, stageProfile: stage, seedString: seedInput, stageNumber, teamOrderRows, isStageRace, raceStages: stagesSorted, squad: raceSquadOf(race), jerseyLeaders, ...v4RulesRevisionArg(rulesRevision), ...(gcStandings ? { gcStandings } : {}), ...v4DayForm6649Arg(v4Engine, rulesRevision), ...v4DayWords7725Arg(v4Engine, rulesRevision), ...v4IttNoDayRoll7726Arg(v4Engine, rulesRevision), ...v4TeamChase7730Arg(v4Engine, rulesRevision), ...v4JerseyHunt7855Arg(v4Engine, rulesRevision), ...v4QueenStageGap7236Arg(v4Engine, rulesRevision), ...v4StagePlanDroppedFront7635Arg(v4Engine, rulesRevision), ...v4DescentRegroupCap7644Arg(v4Engine, rulesRevision), ...v4SplitAttackCause7640Arg(v4Engine, rulesRevision), ...v4LetGoOrder7557Arg(v4Engine, rulesRevision), ...v4TimeLimitFatigue7715Arg(v4Engine, rulesRevision), ...v4HillySelection8799Arg(v4Engine, rulesRevision), ...v4BreakawayHold6912Arg(v4Engine, rulesRevision), ...captainBunchSprint9895Rule.engineArg(v4Engine, rulesRevision), ...helperIfCaptainDropped5574Rule.engineArg(v4Engine, rulesRevision), ...v4LongAttack7884Arg(v4Engine, rulesRevision) }
      : { entrants: stageEntrants, stageProfile: stage, seed, v3 }, v4Engine ? (a) => (v4StageResult = v4Engine.simulateStage(a)) : simulateStage);
    const v4RiderTrack = riderTrackOf(v4StageResult); // #8737: positionssporet, aldrig i resultatet
    for (const inc of incidents) {
      allIncidents.push({ stage_number: stageNumber, ...inc });
      if (inc.outcome === "abandon") abandonedSet.add(inc.rider_id);
    }
    // #1499: deskriptive udbruds-etiketter for denne etapes finish-order (ren read).
    const breakawayStatus = deriveBreakawayStatus(ranked);
    const bwOf = (riderId) => breakawayStatus.get(riderId) || { in_breakaway: false, breakaway_caught: false };

    // Sub-2 (#2770): passage-lag — SAMME seed som simulateStage ovenfor (dedikerede
    // rng-strømme afledt heraf, jf. racePassages.js). stageEntrants = PRÆCIS de
    // entrants der blev sendt ind i simulateStage (abandons allerede udelukket).
    // Data-gated: computePassages returnerer tomt for endagsløb/rutedata-løse etaper.
    //
    // #2770/#2413 (ejer 6/9): kørte v4 etapen, ER motorens egen M9-mekanik
    // passage-laget, og dette lag springes over for netop den etape — ellers
    // ville rytterne få point og bonussekunder to gange. Broen returnerer null
    // når v4 ikke er kilden (endagsløb / række uden rutedata), og så er det
    // præcis den gamle sti der kører.
    const passage = v4Passages
      ?? computePassages({ ranked, stageProfile: stage, entrants: stageEntrants, seed, isStageRace });
    const passageActive = passage.passages.length > 0;
    const passageAgg = (riderId) => passage.perRider.get(riderId) || { sprint_points: 0, kom_points: 0, bonus_seconds: 0 };
    for (const wp of passage.passages) {
      for (const res of wp.results) {
        const e = byId.get(res.rider_id);
        passageRows.push({
          race_id: race.id,
          stage_number: stageNumber,
          waypoint_kind: wp.kind,
          waypoint_index: wp.index,
          waypoint_name: wp.name,
          waypoint_km: wp.km,
          climb_category: wp.category ?? null,
          rider_id: res.rider_id,
          rider_name: e?.rider_name ?? null,
          team_id: e?.team_id ?? null,
          passage_rank: res.passage_rank,
          points: res.points,
          bonus_seconds: res.bonus_seconds,
        });
      }
    }

    runs.push({
      stage_number: stageNumber,
      seed,
      salt_version: activeSaltVersion(),
      // 1 = light-motoren (#1102), 2 = v3-scoring (#2352), 4 = v4 (#3855).
      engine_version: v4Engine ? ENGINE_VERSION_V4 : (v3 ? ENGINE_VERSION_V3 : ENGINE_VERSION),
      entrant_snapshot: simEntrants.map((e) => e.rider_id).sort(),
      input_checksum: stableSeed(JSON.stringify({
        ids: simEntrants.map((e) => e.rider_id).sort(),
        roles: simEntrants.filter((e) => e.race_role).map((e) => [e.rider_id, e.race_role]).sort(),
        demand: stage.demand_vector,
        profile: stage.profile_type,
        // S3 (#2034): kun tilføjet når v3=true OG der findes overrides for løbet —
        // ellers uændret payload (bagudkompatible checksums, jf. determinisme-
        // guard-testen for flag-off). Flad repræsentation af HELE løbets overrides
        // (ikke kun denne etapes) — whole-race-fatigue-akkumuleringen gør at en
        // tidligere etapes override kan påvirke DENNE etapes entering-fatigue.
        ...(v3 && stageRoleOverrides?.size ? { stageRoles: serializeStageRoleOverrides(stageRoleOverrides) } : {}),
        // S5 (#2224): peak-inputs (vinduer/tq konstant + DENNE etapes peakDay) —
        // KUN når der faktisk findes peaks (bagudkompatibel checksum). peakDay
        // ændrer hvilken fase (peak/payback/none) etapen rammer → skal med for at
        // to identiske inputs giver identisk output (determinisme-garantien).
        ...(v3 && peakInputs.length ? { peaks: peakInputs, peakDay: stage.peakDay ?? null } : {}),
        // #6156: race_form_peaks slukket aendrer v4's input under s5_profiles_v2; kun da
        // med i identiteten (taendt/aeldre revisioner = uaendret checksum).
        ...(v3 && peakInputs.length && v4Engine?.formPeaks === false && isS5ProfilesV2OrLater(rulesRevision) ? { formPeaks: false } : {}),
        // #6649: dagsformen aendrer v4's input under s5_profiles_v3; kun da med (slukket = uaendret checksum).
        ...v4DayForm6649Arg(v4Engine, rulesRevision),
        // #7236: topgab-loftet aendrer v4's input under s5_profiles_v3; kun da med (slukket = uaendret checksum).
        ...v4QueenStageGap7236Arg(v4Engine, rulesRevision), ...v4StagePlanDroppedFront7635Arg(v4Engine, rulesRevision),
        ...v4DescentRegroupCap7644Arg(v4Engine, rulesRevision), // #7644 (slukket = uaendret checksum)
        ...v4SplitAttackCause7640Arg(v4Engine, rulesRevision), // #7640 (slukket = uaendret checksum)
        ...v4LetGoOrder7557Arg(v4Engine, rulesRevision), // #7557 (slukket = uaendret checksum)
        ...v4HillySelection8799Arg(v4Engine, rulesRevision), // #8799 (slukket = uaendret checksum)
        ...v4BreakawayHold6912Arg(v4Engine, rulesRevision), // #6912 (slukket = uaendret checksum)
        ...captainBunchSprint9895Rule.engineArg(v4Engine, rulesRevision), // #9895 (slukket = uaendret checksum)
        ...helperIfCaptainDropped5574Rule.engineArg(v4Engine, rulesRevision), // #5574 (slukket = uaendret checksum)
        ...v4IttNoDayRoll7726Arg(v4Engine, rulesRevision), // #7726 (slukket = uaendret checksum)
        ...v4TeamChase7730Arg(v4Engine, rulesRevision), // #7730 (slukket = uaendret checksum)
        ...v4JerseyHunt7855Arg(v4Engine, rulesRevision), // #7855 (slukket = uaendret checksum)
        ...v4LongAttack7884Arg(v4Engine, rulesRevision), // #8828 (slukket = uaendret checksum)
        ...v4TimeLimitFatigue7715Arg(v4Engine, rulesRevision), // #7715 (slukket = uaendret checksum)
        // #7290: profilens bakker aendrer v4-ruten; kun da med (slukket = uaendret checksum).
        ...(stage.routeProfileHills === true ? { profileHills: true } : {}),
        // #5914: troejefoererne styrer hvem der kaemper om passagerne -> input.
        // Kun naar en foerer faktisk sendes videre (bagudkompatibel checksum).
        ...(jerseyLeaders && (jerseyLeaders.points || jerseyLeaders.kom) ? { jerseyLeaders } : {}),
      })),
      // #2352 (Race v3 S1, spec §11.3): komponenter pr. rytter pr. etape — KUN
      // beregnet/vedhæftet når v3 er ON (why-laget/admin-formål). v3=false →
      // ingen riderScores-nøgle → runs-formen er UÆNDRET (determinisme-test-guard).
      // #3855: v4 producerer INGEN score-komponenter (broen sætter kun
      // components.breakaway, som er en gruppe-observation, ikke en score).
      // At skrive dem ind i race_simulation_rider_scores ville forgifte
      // balance-drift-vagtens datasæt med tomme rækker — derfor udelades de.
      ...(v3 && !v4Engine ? { riderScores: ranked.map((r) => ({ rider_id: r.rider_id, rank: r.rank, components: r.components })) } : {}),
    });
    // #5928: etapens reelle arbejde til trætheden (kun s5_profiles_v1; ellers no-op).
    attachConditionWork(runs[runs.length - 1], stageConditionWork({ rulesRevision, stageNumber, profileType: stage.profile_type, v4Result: v4Engine ? { v4Output: v4StageOutput, efforts: v4StageEfforts } : null }));

    stageNumbersSoFar.add(stageNumber);
    for (const r of ranked) {
      // Sub-2 (#2770): når passage-laget er aktivt for DENNE etape, brug de rigtige
      // sprint/kom-aggregater i stedet for den generiske classPointsForRank-
      // heuristik, og træk bonussekunder fra cumTime — spejler PRÆCIS
      // raceClassifications.accumulateStageRows' hasPassageCols-gren (Task 4),
      // så in-memory (whole-race) og persisteret (stage-by-stage) akkumulering
      // stemmer overens. Legacy (ingen rutedata): uændret adfærd (bit-identisk).
      const agg = passageActive ? passageAgg(r.rider_id) : null;
      add(cumTime, r.rider_id, r.stageGap - (agg ? agg.bonus_seconds : 0));
      add(cumTimeRaw, r.rider_id, r.stageGap);
      add(posSum, r.rider_id, r.rank);
      if (agg) {
        add(pointsComp, r.rider_id, agg.sprint_points);
        add(komComp, r.rider_id, agg.kom_points);
      } else {
        add(pointsComp, r.rider_id, classPointsForRank(r.rank));
        if (CLIMB_PROFILES.has(stage.profile_type)) add(komComp, r.rider_id, classPointsForRank(r.rank));
      }
      if (!stagesByRider.has(r.rider_id)) stagesByRider.set(r.rider_id, new Set());
      stagesByRider.get(r.rider_id).add(stageNumber);
    }

    // S4 (#1176): klassements-berettigede ryttere = dem der har fuldført ALLE
    // etaper behandlet indtil videre (samme funktion buildStageRowsAccumulated
    // allerede bruger). v3=false: ingen abandons nogensinde → classified har
    // SAMME indhold/orden som entrants → bit-identisk flag-off.
    const classified = filterCompletedEntrants(entrants, stagesByRider, stageNumbersSoFar);
    const gc = rankByCumTimeAsc(classified, cumTime, posSum);
    const leaderTime = gc.length ? gc[0].time : 0;
    const gcFinish = (entry) => formatGap(entry.time - leaderTime);

    // S6 (#2355): why-rapport-momenter — ren afledning af ranked[].components,
    // samme mønster som incidents ovenfor. KUN v3 (Tier1-momenterne kræver
    // komponenterne, som kun findes når v3=true — Tier0-dele holdes bag samme
    // gate for at holde v1-stien 100% urørt/uændret adfærd).
    // #2410: `stageMoments` hoistet til loop-scope (var i stedet for const inde i
    // if-blokken) — tidslinje-genereringen nedenfor genbruger dem, UAFHÆNGIGT af v3.
    // #3855/#4879: v4 → NEUTRAL, men IKKE tom fortælling. extractStageMoments'
    // Tier 1 (favorit-nedtur, dagsform, hjælper-ofring, indsats-tags) er
    // komponent-guardet hele vejen igennem og no-op'er derfor af sig selv når
    // ranked[].components er tomt, som den er under v4. Tier 0 — vinderen og
    // udfaldstypen (sprint/close/solo/itt/ttt afgjort på de FAKTISKE gaps fra
    // v4's finale), udbruddet, holddagen og GC-skiftet — er ren afledning af
    // resultatlisten og er lige så sand under v4 som under v3.
    // Vi sender bevidst TOMME form-/effort-/rolle-kort ind: v4 læser hverken
    // dagsform eller indsats endnu (M12 er paritets-scope), så et form_peak-
    // eller tag_gave_everything-moment ville påstå at et valg gjorde en
    // forskel motoren aldrig kiggede på.
    let stageMoments = [];
    if (v4Engine) {
      stageMoments = extractStageMoments({
        stageNumber, isFinal, isStageRace,
        profileType: stage.profile_type ?? null,
        ranked,
        breakawayStatus,
        incidentsForStage: incidents,
        gc: isStageRace ? gc : null,
        previousGcLeaderId,
      });
      for (const m of stageMoments) allMoments.push({ stage_number: stageNumber, ...m });
      if (isStageRace) previousGcLeaderId = gc[0]?.rider_id ?? previousGcLeaderId;
    } else if (v3) {
      const roleByRider = new Map(stageEntrants.map((e) => [e.rider_id, e.race_role]));
      const formByRider = new Map(stageEntrants.filter((e) => e.form != null).map((e) => [e.rider_id, e.form]));
      // #3115 gap 1b (D3 DEL 2): dagens resolved effort pr. rytter (S3
      // resolveStageEntrant, samme kilde som se.effort ovenfor) — kun til
      // tag_saved_effort/tag_gave_everything, se raceNarrative.js.
      const effortByRider = new Map(stageEntrants.filter((e) => e.effort != null).map((e) => [e.rider_id, e.effort]));
      stageMoments = extractStageMoments({
        stageNumber, isFinal, isStageRace,
        // #4373: etapens profil skal med, ellers kan narrativet ikke skelne en
        // enkeltstart fra en massespurt (den bar kun gap-sekunder ind før).
        profileType: stage.profile_type ?? null,
        ranked, roleByRider, formByRider, effortByRider, breakawayStatus,
        incidentsForStage: incidents,
        gc: isStageRace ? gc : null,
        previousGcLeaderId,
      });
      for (const m of stageMoments) allMoments.push({ stage_number: stageNumber, ...m });
      if (isStageRace) previousGcLeaderId = gc[0]?.rider_id ?? previousGcLeaderId;
    }

    // #2410 (event-log S1): tidslinje — SAMME build-trin som moments/passages
    // ovenfor (data er i memory). UAFHÆNGIGT af v3 (degraderer gracefully til et
    // tyndere artefakt når stageMoments/incidents er tomme). `race_role` genbruges
    // fra stageEntrants (roleByRider ovenfor er v3-scoped) — INGEN nye DB-kald.
    //
    // #4879: kørte v4 etapen, er dens EGEN tidslinje den ægte hændelsesrække —
    // se buildStageTimelineV4. Er den null (validator-brud, se broen), skrives
    // ingen tidslinje for etapen i stedet for et artefakt der bryder §2.3.
    if (timeline && v4Engine) {
      const timelineResult = buildStageTimelineV4({
        engineTimeline: v4Timeline,
        stageProfile: stage,
        passages: passage.passages,
        gc: isStageRace ? gc : null,
        previousGc: isStageRace ? previousGcFull : null,
        isStageRace,
      });
      // Tom = broens validator forkastede motorens tidslinje. Ingen række er
      // bedre end en tom eller inkonsistent film.
      if (timelineResult.events.length) {
        allTimelines.push({ stage_number: stageNumber, timeline_version: timelineResult.timeline_version, events: timelineResult.events });
        if (v4RiderTrack) allRiderTracks.push({ stage_number: stageNumber, rider_track: v4RiderTrack }); // #8737
      }
    } else if (timeline) {
      const roleByRiderForTimeline = new Map(
        stageEntrants.filter((e) => e.race_role).map((e) => [e.rider_id, e.race_role])
      );
      const rankedForTimeline = ranked.map((r) => ({ ...r, race_role: roleByRiderForTimeline.get(r.rider_id) ?? null }));
      const timelineResult = buildStageTimeline({
        ranked: rankedForTimeline,
        stageProfile: stage,
        moments: stageMoments,
        incidents,
        passages: passage.passages,
        breakawayStatus,
        gc: isStageRace ? gc : null,
        previousGc: isStageRace ? previousGcFull : null,
        seed,
        isStageRace,
      });
      allTimelines.push({ stage_number: stageNumber, timeline_version: timelineResult.timeline_version, events: timelineResult.events });
    }
    previousGcFull = gc;

    if (!isStageRace) {
      // ENDAGSLØB: gc(all) + team. Ingen 'stage' (= dobbelttælling, jf. PCM).
      // gc-finish-order = denne ene etapes finish-order → udbruds-etiketten gælder direkte.
      for (const g of gc) pushIndiv({ result_type: "gc", rank: g.rank, rider_id: g.rider_id, stage_number: 1, finish_time: gcFinish(g), ...bwOf(g.rider_id) });
      // #5952: lige tid brydes paa placeringssummen af holdets 3 taellende ryttere.
      const oneDayTiebreak = { mode: "stage", placeByRider: new Map(gc.map((g) => [g.rider_id, g.rank])) };
      for (const t of teamClassification(classified, cumTime, oneDayTiebreak)) pushTeam({ rank: t.rank, team_id: t.team_id, stage_number: 1 });
      break;
    }

    // ETAPELØB: stage-resultater hver etape.
    for (const r of ranked) {
      const agg = passageActive ? passageAgg(r.rider_id) : null;
      pushIndiv({
        result_type: "stage", rank: r.rank, rider_id: r.rider_id, stage_number: stageNumber,
        finish_time: formatGap(r.stageGap), ...bwOf(r.rider_id),
        ...(agg ? { sprint_points: agg.sprint_points, kom_points: agg.kom_points, bonus_seconds: agg.bonus_seconds } : {}),
      });
    }

    // #5952: det samlede holdklassements UCI-tiebreak — dagssejre i etapernes
    // holdklassement (af de etaperaekker der er skrevet indtil nu), derefter
    // holdets bedste rytter i GC.
    const overallTeamTiebreak = {
      mode: "overall",
      placeByRider: new Map(gc.map((g) => [g.rider_id, g.rank])),
      dailyPlacesByTeam: dailyTeamPlacesFromStageRows(resultRows.filter((r) => r.result_type === "stage")),
    };
    // #9357: et loeb stemplet ved sin foerste etape regner holdklassementet pr. etape (UCI 2.6.016);
    // alle andre loeb beholder den hidtidige regel, bit-identisk.
    const overallTeams = teamClassPerStage
      ? teamGeneralClassification({ stageRows: resultRows.filter((r) => r.result_type === "stage"), gc })
      : teamClassification(classified, teamClassificationTime({ cumTime, cumTimeRaw }, rulesRevision), overallTeamTiebreak);

    if (!isFinal) {
      // Mellem-etape (#2081): FULDE løbende klassementer under dag-typerne — rank 1
      // beholder "holder trøjen"-pointet (race_points har KUN rank 1 for dag-typerne);
      // rank 2+ har intet opslag → points_earned 0, også under rederiveSeasonRacePoints.
      // leader-rækker bærer GC-gap (display af løbende samlet stilling).
      const young = youthClassificationRanking({ race, classified, cumTime, posSum });
      const pointsCls = rankByCompDesc(classified, pointsComp);
      const komCls = rankByCompDesc(classified, komComp);
      for (const g of gc) pushIndiv({ result_type: "leader", rank: g.rank, rider_id: g.rider_id, stage_number: stageNumber, finish_time: gcFinish(g) });
      for (const p of pointsCls) pushIndiv({ result_type: "points_day", rank: p.rank, rider_id: p.rider_id, stage_number: stageNumber });
      for (const k of komCls) pushIndiv({ result_type: "mountain_day", rank: k.rank, rider_id: k.rider_id, stage_number: stageNumber, awardPrize: k.score > 0 });
      for (const y of young) pushIndiv({ result_type: "young_day", rank: y.rank, rider_id: y.rider_id, stage_number: stageNumber });
      for (const t of overallTeams) pushTeam({ rank: t.rank, team_id: t.team_id, stage_number: stageNumber, result_type: "team_day" });
    } else {
      // Slut-etape: hele klassementet udbetales.
      const young = youthClassificationRanking({ race, classified, cumTime, posSum });
      const pointsCls = rankByCompDesc(classified, pointsComp);
      const komCls = rankByCompDesc(classified, komComp);
      for (const g of gc) pushIndiv({ result_type: "gc", rank: g.rank, rider_id: g.rider_id, stage_number: stageNumber, finish_time: gcFinish(g) });
      for (const p of pointsCls) pushIndiv({ result_type: "points", rank: p.rank, rider_id: p.rider_id, stage_number: stageNumber });
      for (const k of komCls) pushIndiv({ result_type: "mountain", rank: k.rank, rider_id: k.rider_id, stage_number: stageNumber, awardPrize: k.score > 0 });
      for (const y of young) pushIndiv({ result_type: "young", rank: y.rank, rider_id: y.rider_id, stage_number: stageNumber });
      for (const t of overallTeams) pushTeam({ rank: t.rank, team_id: t.team_id, stage_number: stageNumber });
    }
  }

  // Træthed ved start af sidste etape pr. rytter (peak de reelt kørte på) — in-memory
  // observability + simulér-før-ship-verifikation. Persisteres ikke (intet DB-skema rørt).
  const lastIdx = stagesSorted.length - 1;
  const finalFatigue = Object.fromEntries(
    entrants.map((e) => [e.rider_id, fatigueSeqById.get(e.rider_id)[lastIdx]])
  );

  return { resultRows, passageRows, runs, finalFatigue, incidents: allIncidents, moments: allMoments, timelines: allTimelines, riderTracks: allRiderTracks };
}

// ── I/O: indlæsning ───────────────────────────────────────────────────────────

// PostgREST .in() encoder id-listen i URL'en — ved relaunch-skala (600-800 UUID'er)
// rammer det 414/proxy-grænser. Batch derfor alle id-opslag i bidder. (#1307-review)
const IN_CHUNK_SIZE = 200;
async function selectInChunks({ supabase, table, columns, inColumn, ids, extra = null, orderBy = null }) {
  const out = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK_SIZE) {
    const build = () => { let q = supabase.from(table).select(columns).in(inColumn, ids.slice(i, i + IN_CHUNK_SIZE)); return extra ? extra(q) : q; };
    let { data, error } = await build();
    if (error) return { data: null, error };
    // #8797: præcis loftet = afkortet bid → hent den igen side for side (stabil orden).
    // Under loftet er kald og rækkefølge uændret, så motorens input er bit-identisk.
    // Ordenen skal være UNIK: fallbacken rammer kun ikke-unikke inColumn (fx riders pr.
    // team_id), og range-sider over bånd kan springe rækker over eller dublere dem.
    // Default [inColumn, "id"]; tabeller uden id giver selv orderBy (som dbChunk.js).
    if ((data || []).length >= 1000) {
      const cols = orderBy || [inColumn, "id"];
      try { data = await fetchAllRows(() => cols.reduce((q, col) => q.order(col), build())); } catch (err) {
        return { data: null, error: err }; // catch-ok: fejlen returneres i {data, error}-kontrakten
      }
    }
    out.push(...(data || []));
  }
  return { data: out, error: null };
}

// Sub-2 (#2770): rutefelter tilføjet — computePassages (racePassages.js) læser
// dem til passage-lag/bonussekunder. v3-motoren (raceSimulator.js) læser dem ALDRIG.
// #5826: segments + weather er v4's gemte rute og vejr (routeAdapter.ts). Uden dem
// genopbygger v4 ruten fra climbs/sectors og trækker vejret fra en fælles fallback-
// nøgle, så alle etaper med samme profil og etapenummer får identisk vejr.
export const STAGE_PROFILE_COLUMNS =
  "stage_number, profile_type, finale_type, demand_vector, distance_km, elevation_gain_m, climbs, sprints, sectors, segments, weather";

async function loadStageProfiles(supabase, raceId) {
  const { data, error } = await supabase
    .from("race_stage_profiles")
    .select(STAGE_PROFILE_COLUMNS)
    .eq("race_id", raceId)
    .order("stage_number", { ascending: true });
  if (error) throw new Error(`race_stage_profiles: ${error.message}`);
  return data || [];
}

// #3470: stage_number → game_day for ét løb. game_day er den ROBUSTE kilde til GT-
// hviledags-huller (se raceCalendarLanePacker.js's Option A: hul i game_day, TÆT
// stage_number) — DEN faktiske binding-nøgle, uafhængig af IRL-komprimering
// (scheduled_at kan ikke bruges til det samme: flere game_day-slots deler ofte samme
// kalenderdato, jf. TIER_STAGE_SLOTS). Manglende/legacy schedule-data → tomt Map
// (kalderen degraderer til 0 hviledage, ikke en fejl — samme mønster som
// loadStageDayOrdinals i racePeakPlans.js).
async function loadStageGameDays(supabase, raceId) {
  const { data, error } = await supabase
    .from("race_stage_schedule")
    // pagination-safe: bundet til ÉT race_id — et løb har maks ~21 etaper
    // (GRAND_TOUR_MIN_STAGES-loftet), langt under PostgREST's 1000-rækkers-cap.
    .select("stage_number, game_day")
    .eq("race_id", raceId);
  if (error) throw new Error(`race_stage_schedule (GT hviledags-gab): ${error.message}`);
  const out = new Map();
  for (const row of data || []) if (row.game_day != null) out.set(row.stage_number, row.game_day);
  return out;
}

// #3470: antal GT-hviledage (game_day-hul) FØR hver etape i `stagesSorted` — parallelt
// array (index 0 er altid 0, ingen "før" første etape). REN, ingen DB — `stagesSorted`
// skal allerede bære `.game_day` (attacheret af kaldestedet, samme mønster som
// attachPeakContext's `.peakDay`-mutation). Manglende game_day-data for et par →
// 0 (degraderer til nuværende adfærd). Eksporteret til test (raceRunner.test.js).
export function restDaysBeforeEachStage(stagesSorted) {
  const gaps = new Array(stagesSorted.length).fill(0);
  for (let i = 1; i < stagesSorted.length; i++) {
    const prevGd = stagesSorted[i - 1]?.game_day;
    const curGd = stagesSorted[i]?.game_day;
    if (Number.isFinite(prevGd) && Number.isFinite(curGd)) {
      gaps[i] = Math.max(0, curGd - prevGd - 1);
    }
  }
  return gaps;
}

/**
 * #1021-hybrid (ejer-valgt 2026-06-17): træthed AKKUMULERER mellem etaper i et helt
 * løb — en 21-etapers tour bliver en udmattelseskamp. Hver rytters start-træthed
 * (rider_condition.fatigue, eller 0) + summen af tidligere etapers belastning, med
 * GT-hviledagenes restitution (#3470: game_day-hullet før hver etape, se
 * restDaysBeforeEachStage; alt 0 når .game_day mangler → no-op).
 * S3 (#2034): effort-sekvensen pr. rytter KUN når v3=true (flag-off bit-identisk);
 * effortsSequenceForRider giver null ved tomme overrides → stageEnteringFatigues'
 * enkelt-effort-flow.
 * REN. Eksporteret så #6362's motor-bench (scripts/dev/s5MotorBench.mjs) koerer
 * PRAECIS samme sekvens som buildRaceResults i stedet for en kopi.
 * @returns {Map<string, number[]>} rider_id → træthed gående ind til hver etape (index-parallel med stagesSorted)
 */
export function entrantFatigueSequences({ stagesSorted, entrants, v3 = false, stageRoleOverrides, trainingOwnsRecovery = false, rulesRevision = "legacy" }) {
  const stageProfiles = stagesSorted.map((s) => s.profile_type);
  const stageNumbers = stagesSorted.map((s) => s.stage_number || 1);
  const restDaysBefore = restDaysBeforeEachStage(stagesSorted);
  return new Map(
    entrants.map((e) => {
      const efforts = v3 ? effortsSequenceForRider(stageRoleOverrides, e.rider_id, stageNumbers) : null;
      return [e.rider_id, stageEnteringFatigues(e.fatigue, stageProfiles, {
        ...(efforts ? { efforts } : {}),
        restDaysBefore,
        trainingOwnsRecovery,
        recoveryAbility: e.abilities?.recovery,
        ...v4RulesRevisionArg(rulesRevision), // #6079: save-træthed pr. profil under orders_gc_v1
      })];
    })
  );
}

// #3470: hæft game_day på hver stage (mutation, samme livscyklus som attachPeakContext's
// peakDay) — UAFHÆNGIGT af v3-flaget (fatigue-restitution er ikke en v3-feature).
async function attachStageGameDays({ supabase, race, stages, loadStageGameDaysFn }) {
  const gameDayByStageNumber = await loadStageGameDaysFn(supabase, race.id);
  for (const s of stages) s.game_day = gameDayByStageNumber.get(s.stage_number ?? 1) ?? null;
}

// S5 (#2224): resolvér peak-kontekst for ét løb og hæft den på stages + entrants
// (muterer de friskt-loadede objekter — samme livscyklus som fatigue/role-
// berigelsen). KUN kaldt når v3=true, så flag-off rører ALDRIG disse loadere.
// Loaderne + tq-resolveren er injectable (default = de ægte) så simulateRace/
// simulateStageRace kan testes uden ægte peak-planer. Entrants uden vindue får
// INGEN peak-felter (holder simEntrant-formen bit-identisk med v3-uden-plan).
async function attachPeakContext({ supabase, race, stages, entrants, loadPeakPlansFn, loadStageDayOrdinalsFn, resolveTQsFn, peakLeadupAllRows = false }) {
  const stageDayByNumber = await loadStageDayOrdinalsFn({ supabase, raceId: race.id });
  for (const s of stages) s.peakDay = stageDayByNumber.get(s.stage_number ?? 1) ?? null;

  const peakPlansByRider = await loadPeakPlansFn({
    supabase, seasonId: race.season_id, riderIds: entrants.map((e) => e.rider_id),
  });
  // S5-kobling (addendum §2): beregn ÆGTE per-vindue traeningskvalitet fra optakts-
  // signaler (konsistens/fokus-match/sundhed/trætheds-styring) — muterer hvert vindue
  // i peakPlansByRider med .trainingQuality. Batch (ét kald pr. tabel for hele feltet).
  // #8180: kun et løb stemplet ved start læser hele optakten. Slukket = samme argumenter som før.
  await resolveTQsFn({ supabase, entrants, peakPlansByRider, ...(peakLeadupAllRows === true ? { allRows: true } : {}) });
  for (const e of entrants) {
    const windows = peakPlansByRider.get(e.rider_id);
    if (windows?.length) e.peakWindows = windows; // vinduerne bærer nu per-vindue tq
  }
}

// Range-pagineret fetch (PostgREST default-cap = 1000 rækker → tavs trunkering; #1839).
const PAGE_SIZE = 1000;
async function fetchAllPaged(query) {
  const out = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await query().range(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    out.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return { data: out, error: null };
}

// #1845: binding-kontekst for runtime auto-fill — dette løbs CET-dag-vindue + hvert holds
// ryttere udtaget i ANDRE løb (med deres vinduer), så excludeBoundRiders kan udelukke en
// rytter der allerede er bundet i et tidsoverlappende løb (inkl. igangværende). Tynd I/O.
async function loadFieldBindingContext({ supabase, race, teamIds }) {
  const empty = { thisWindow: null, otherRacesByTeam: new Map() };
  if (!teamIds?.length) return empty;

  // game_day er OBLIGATORISK i disse to selects: raceBindingWindow (raceBinding.js:56)
  // nøgler på in-game-dagen KUN hvis hver row har et endeligt game_day — ellers falder den
  // tavst tilbage til real-kalenderdag-ordinalen. Efter kalender-rebuilden (2026-06-27,
  // #1945) er mange in-game-dage komprimeret til samme real-eftermiddag, så kalenderdag-
  // nøgling lader ALLE løb overlappe → excludeBoundRiders udelukker hele feltet → tomt
  // startfelt → "No start list". Søster-stien loadTeamBindingContext selecter allerede game_day.
  const { data: thisSched, error: e0 } = await supabase
    .from("race_stage_schedule").select("scheduled_at, game_day").eq("race_id", race.id);
  if (e0) throw new Error(`race_stage_schedule (binding this): ${e0.message}`);
  const thisWindow = raceBindingWindow(thisSched);
  if (!thisWindow) return empty; // dette løb har intet vindue → kan ikke binde

  // Holdenes entries i ANDRE løb (range-pagineret mod 1000-cap'en). #1906: gennem den
  // delte eligibility-loader, så en ghost/udlånt rytter ikke phantom-låser en ægte
  // rytter væk fra det aktuelle løbs felt under runtime auto-fill (excludeBoundRiders).
  const { data: entries, error: e1 } = await loadEligibleEntries({
    supabase, paged: true,
    // ANY_SQUAD (som raceBinding.loadTeamBindingContext, #5645): en entry binder
    // rytterens løbsdag uanset trup. Med default (senior) forsvandt juniorernes
    // entries i juniorløbet, så U23-autofyldet valgte dem igen og DB-invarianten
    // (#3420) afviste hele startlisten (S4 løbsdag 1, 28/9, CYCLINGZONE-71).
    squad: ANY_SQUAD,
    // #3126: .order() på PK (race_id, rider_id) — .range() uden en deterministisk
    // totalordning kan hoppe rækker mellem sider (samme fejlklasse som #3113).
    baseQuery: () =>
      supabase.from("race_entries").select("race_id, team_id, rider_id").in("team_id", teamIds).neq("race_id", race.id)
        .order("race_id", { ascending: true }).order("rider_id", { ascending: true }),
  });
  if (e1) throw new Error(`race_entries (binding others): ${e1.message}`);
  if (!entries.length) return { thisWindow, otherRacesByTeam: new Map() };

  // Rod A-paritet (#1823/#4283): et holds AFMELDTE løb binder ikke — entries bevares ved
  // afmelding (gen-tilmelding giver samme trup), men de tæller ikke som optaget tid.
  // Søster-stien loadTeamBindingContext filtrerer allerede withdrawn; uden samme filter her
  // phantom-binder et afmeldt etapeløbs entries rytterne, og runtime-autofyldet stiller et
  // unødigt tyndt startfelt i overlappende løb.
  const { data: wRows, error: eWd } = await supabase
    .from("race_withdrawals").select("race_id, team_id").in("team_id", teamIds);
  if (eWd) throw new Error(`race_withdrawals (binding others): ${eWd.message}`);
  const withdrawnKeys = new Set((wRows || []).map((w) => `${w.team_id}|${w.race_id}`));
  const bindingEntries = entries.filter((e) => !withdrawnKeys.has(`${e.team_id}|${e.race_id}`));
  if (!bindingEntries.length) return { thisWindow, otherRacesByTeam: new Map() };

  // #3076 (samme rod-årsag som #3070, tredje lag): binding-nøglen er game_day, som er
  // SÆSON-RELATIV og nulstilles hver sæson (prod: både S1 og S2 spænder 0..~100000).
  // Uden sæson-filter ser excludeBoundRiders en forrige-sæsons entry som en aktiv binding
  // og udelader rytteren fra startfeltet — samme "for tyndt felt"-udfald som kommentaren
  // om game_day ovenfor advarer mod, blot udløst af sæsonskiftet i stedet for manglende
  // backfill. Sæsonen opløses HER frem for at stole på at hver kaldevej har season_id med
  // på race-objektet: loadEntrantsForRace nås fra flere steder (stage-løkken, admin-
  // simulering), og en kalder der glemmer feltet ville ellers slå binding helt fra i
  // tavshed — netop den fejlklasse dette fix findes for.
  let seasonId = race?.season_id ?? null;
  if (!seasonId && race?.id) {
    const { data: raceRow, error: eSeason } = await supabase
      .from("races").select("season_id").eq("id", race.id).maybeSingle();
    if (eSeason) throw new Error(`races season (binding this): ${eSeason.message}`);
    seasonId = raceRow?.season_id ?? null;
  }
  if (!seasonId) {
    throw new Error(`loadFieldBindingContext: could not resolve season_id for race ${race?.id}; binding would cross the season boundary (#3076)`);
  }

  const candidateRaceIds = [...new Set(bindingEntries.map((e) => e.race_id))];
  const seasonRows = [];
  for (let i = 0; i < candidateRaceIds.length; i += 200) {
    const { data, error } = await supabase
      .from("races").select("id, season_id").in("id", candidateRaceIds.slice(i, i + 200));
    if (error) throw new Error(`races season (binding others): ${error.message}`);
    seasonRows.push(...(data || []));
  }
  const seasonByRaceId = new Map(seasonRows.map((r) => [r.id, r.season_id]));
  const otherRaceIds = candidateRaceIds.filter((rid) => seasonByRaceId.get(rid) === seasonId);
  if (!otherRaceIds.length) return { thisWindow, otherRacesByTeam: new Map() };

  const scheds = [];
  for (let i = 0; i < otherRaceIds.length; i += 200) {
    const chunk = otherRaceIds.slice(i, i + 200);
    // #3126: .order() på PK (race_id, stage_number) — se fetchAllScheduleRows i
    // api.js for hvorfor et uordnet .range() genindfører #3113-fejlklassen.
    const { data, error } = await fetchAllPaged(() =>
      supabase.from("race_stage_schedule").select("race_id, scheduled_at, game_day").in("race_id", chunk)
        .order("race_id", { ascending: true }).order("stage_number", { ascending: true })
    );
    if (error) throw new Error(`race_stage_schedule (binding others): ${error.message}`);
    scheds.push(...data);
  }
  const schedByRace = new Map();
  for (const s of scheds) {
    if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
    schedByRace.get(s.race_id).push(s);
  }
  const windowByRace = new Map();
  for (const rid of otherRaceIds) windowByRace.set(rid, raceBindingWindow(schedByRace.get(rid)));

  const byTeamRace = new Map(); // teamId → Map(raceId → [rider_id])
  for (const e of bindingEntries) {
    if (!byTeamRace.has(e.team_id)) byTeamRace.set(e.team_id, new Map());
    const m = byTeamRace.get(e.team_id);
    if (!m.has(e.race_id)) m.set(e.race_id, []);
    m.get(e.race_id).push(e.rider_id);
  }
  const otherRacesByTeam = new Map();
  for (const [teamId, raceMap] of byTeamRace) {
    const arr = [];
    for (const [rid, riderIds] of raceMap) {
      const w = windowByRace.get(rid);
      if (w) arr.push({ window: w, riderIds });
    }
    otherRacesByTeam.set(teamId, arr);
  }
  return { thisWindow, otherRacesByTeam };
}

// #1844: rider_ids fra et løbs FØRSTE etape-simulering (race_simulation_runs) = det
// frosne start-felt. Bruges til at låse senere etapers felt. Legacy/single-løb uden
// snapshot → null (ingen frysning). Håndterer både string-array og {rider_id}-objekter.
async function loadEarliestRun({ supabase, raceId }) {
  const { data, error } = await supabase
    .from("race_simulation_runs").select("stage_number, entrant_snapshot")
    .eq("race_id", raceId).order("stage_number", { ascending: true }).limit(1);
  if (error) throw new Error(`race_simulation_runs (start field): ${error.message}`);
  return data?.[0];
}

function snapshotRiderIds(run) {
  const snap = run?.entrant_snapshot;
  if (!Array.isArray(snap)) return null;
  return snap.map((x) => (typeof x === "string" ? x : x?.rider_id)).filter(Boolean);
}

// #1307: per-hold autopick. For hvert egnet hold (ikke test/frosset) UDEN entries
// for løbet: assistenten udtager 6-8 bedst egnede + kaptajn (spec 8.1 — "vælger du
// ikke, vælger assistenten fornuftigt; ingen straf for fravær"). Hold MED entries
// (manager-udtagne) røres ikke. Skadede (injured_until >= i dag) udelades (#1306 6.5).
//
// #4959: friskt billede af hvilke hold der er markeret til nedlæggelse (eller allerede
// nedlagt) EFTER at DB-guarden afviste batchen. Returnerer rækkerne uden dem. Rører
// intet andet: er ingen af holdene drænende, skyldtes afvisningen noget andet (fx en
// pensioneret rytter) og kaldstedet kaster videre med det oprindelige signal.
async function dropDrainingTeamRows({ supabase, rows }) {
  const teamIds = [...new Set(rows.map((r) => r.team_id).filter(Boolean))];
  if (!teamIds.length) return rows;
  const { data, error } = await selectInChunks({
    supabase, table: "teams", columns: "id, is_ai, pending_removal_at, retired_at",
    inColumn: "id", ids: teamIds,
  });
  if (error) throw new Error(`teams (drain re-scan): ${error.message}`);
  const draining = new Set((data || [])
    .filter((t) => t.is_ai && (t.pending_removal_at || t.retired_at)).map((t) => t.id));
  if (!draining.size) return rows;
  return rows.filter((r) => !draining.has(r.team_id));
}

// #5146: samme TOCTOU-opskrift som dropDrainingTeamRows lige ovenfor, men for guardens
// ANDEN gren ('AI rider is retired', guard_draining_ai_obligation, #4753) — en AI-rytter
// blev pensioneret i vinduet mellem rytter-udvælgelsen og denne skrivning. Guardens
// fejlbesked bærer ikke selv rytterens id, så vi genlæser (samme grund som
// dropDrainingTeamRows: et FRISK billede EFTER afvisningen, ikke et forsøg på at trække
// et id ud af teksten). Dropper KUN rækker med den pensionerede rytter, rører intet andet.
async function dropRetiredRiderRows({ supabase, rows }) {
  const riderIds = [...new Set(rows.map((r) => r.rider_id).filter(Boolean))];
  if (!riderIds.length) return rows;
  const { data, error } = await selectInChunks({
    supabase, table: "riders", columns: "id, is_retired",
    inColumn: "id", ids: riderIds,
  });
  if (error) throw new Error(`riders (retired re-scan): ${error.message}`);
  const retired = new Set((data || []).filter((r) => r.is_retired).map((r) => r.id));
  if (!retired.size) return rows;
  return rows.filter((r) => !retired.has(r.rider_id));
}

// #1688 (forever-relaunch race-scale): to additive felt-garantier oven på #1307:
//   1. PULJE-FILTER — når løbet har en pulje (race.league_division_id), auto-fyldes
//      KUN hold i den pulje. Et løb hører til én pulje (race/standings-gruppe, #1608);
//      hold fra andre puljer hører ikke i feltet. Bærer løbet endnu ingen pulje
//      (pre-per-pool-race-virkelighed — `races` har ingen pulje-kolonne i dag, og
//      parallelle pulje-løb-instanser er bevidst out-of-scope), springes filteret
//      over og hele feltet behandles som én pulje (uændret #1307-adfærd) — men
//      felt-cap'et nedenfor beskytter stadig mod et urealistisk stort startfelt.
//   2. FELT-CAP — feltet cappes til POOL_TARGET_SIZE (24, = pulje-target). Er flere
//      end 24 hold egnede, beholdes de 24 STÆRKESTE målt på aggregeret roster-
//      base_value (markedsværdi-proxy). Det forener race-feltets størrelse med
//      pulje-kapaciteten (#1608: pulje-target = race-feltcap = 24).
export async function fillMissingTeamEntries({
  supabase, race, stages, existingEntries, persist = true,
  // #6740: hold under gulvet kun pga. skade efter udtagelsen (raceFieldIntegrity.
  // injuryShortTeamIds). Assistenten fylder dem med de frie ryttere den har, også når
  // 6 ikke nås, for holdet starter alligevel (regel B).
  injuryShortTeamIds = new Set(),
  occupiedEntries = [],
  // #6739: { ridersByTeam, injuredEntries } fra loadEntrantsForRace. Fyldes her med de
  // ryttere der kører et andet løb på startdagen; et overlap-kort hold skrives med mindst 4.
  overlap = null,
  // #4759: injicérbar for test (samme mønster som notificationService.js's
  // `notify`-parametre) — default rammer den rigtige notifikationsfunktion i drift.
  notify = notifyAssistantFilledSquad,
  today = null, // #6739 (AGENTS 16): injicérbar dag (YYYY-MM-DD) til skadefilteret; null = Copenhagen-dag nu
  loadSettledRiderIds = loadRaceSettledRiderIds, // #9231: injicérbar for test
}) {
  // #2962: ufiltreret teams-select (kun test-konto-filtreret, ellers ALLE hold) —
  // 155 rækker 25/7, samme #2951-klasse (vokser med hver signup). Pagineret via
  // fetchAllRows; stabilt .order("id") som tiebreak.
  // #5645 (Y4): løbets trup. Senior = alt nedenfor er uændret (samme selects, samme
  // filtre). Ungdom = holdets pulje for truppen, truppens ryttere og junior-aldersgaten.
  const raceSquad = raceSquadOf(race);
  const isYouthRace = raceSquad !== "senior";
  let teams;
  try {
    teams = await fetchAllRows(() => (
      supabase
        .from("teams")
        // #4759: user_id med, så vi kan skelne menneske- fra AI-hold til
        // "assistenten udtog dit hold"-notifikationen nedenfor.
        .select(isYouthRace
          ? "id, is_ai, pending_removal_at, is_test_account, is_frozen, league_division_id, u23_league_division_id, junior_league_division_id, user_id"
          : "id, is_ai, pending_removal_at, is_test_account, is_frozen, league_division_id, user_id")
        .or("is_test_account.is.null,is_test_account.eq.false")
        .order("id", { ascending: true })
    ));
  } catch (teamErr) {
    throw new Error(`teams: ${teamErr.message}`, { cause: teamErr });
  }
  // #4759: menneske-hold — bruges KUN til at afgøre om den fulde (ikke-redning)
  // gren nedenfor skal notificere ejeren, aldrig til at ændre selve udvælgelsen.
  const ownerTeamIds = new Set((teams || []).filter((t) => t.user_id).map((t) => t.id));
  // #4295 (ejer-godkendt 27/8): redningen fylder op til GULVET, ikke kun fra nul.
  // Før talte ethvert hold med mindst én entry som "har valgt" og blev sprunget over.
  // Med et fladt gulv på 6 gjorde det den forkerte handling billigst: gemte du nul,
  // udtog assistenten en fuld trup til dig; gemte du tre, stod du med tre og startede
  // ikke. Nu er "har valgt" = har mindst MIN_RACE_ENTRIES ryttere i feltet; ligger
  // holdet under, fylder assistenten forskellen fra holdets frie ryttere.
  // Afmeldte (Fase 0b) og ryddede (#4285/#4200) hold springes fortsat over — begge
  // markeringer er spillerens egen udtalte beslutning om ikke at stille op.
  const riderIdsByTeam = new Map();
  for (const e of existingEntries || []) {
    if (!riderIdsByTeam.has(e.team_id)) riderIdsByTeam.set(e.team_id, new Set());
    riderIdsByTeam.get(e.team_id).add(e.rider_id);
  }
  const entryCountByTeam = new Map([...riderIdsByTeam].map(([teamId, ids]) => [teamId, ids.size]));
  // Hold der allerede er PÅ eller OVER gulvet røres ikke (uændret #1307-adfærd for dem).
  const teamsAtOrAboveFloor = new Set(
    [...entryCountByTeam].filter(([, count]) => count >= MIN_RACE_ENTRIES).map(([teamId]) => teamId)
  );
  // Ryttere der allerede står i feltet må aldrig fyldes ind igen (dublet-entry).
  const alreadyEnteredRiderIds = new Set((existingEntries || []).map((e) => e.rider_id));
  // Fase 0b: hold der har trukket sig fra løbet (frivillig deltagelse) udelades.
  const withdrawnTeams = await loadWithdrawnTeamIds({ supabase, raceId: race.id });
  // #4200 (anden halvdel): hold der eksplicit har RYDDET denne enhed udelades også.
  // #2599 gav sweepen den regel; løbs-tidens autofyld her var den sidste push-sti der
  // stadig fyldte en bekræftet-tom trup ud igen. Ryddet er ikke det samme som "har
  // ikke valgt": markeringen findes netop for at kunne skelne, og #4174's regel
  // ("udtager du ikke, udtager assistenten") gælder kun den sidste gruppe. Markeringen
  // forsvinder af sig selv i samme øjeblik spilleren udtager manuelt eller selv beder
  // om auto-fill, så tilstanden er altid spillerens egen og altid omgørlig.
  // #9504: markeringen gælder kun en tom trup. Har holdet ryttere i feltet (gemt fra en anden fane
  // efter rydningen), er den forældet, og holdet fyldes op som alle andre.
  const clearedTeams = new Set([...await loadClearedTeamIds({ supabase, raceId: race.id })]
    .filter((teamId) => !entryCountByTeam.get(teamId) && !injuryShortTeamIds.has(teamId)));
  // #6006/#6139: en rytter der traenede ("Train now") paa en af loebets datoer er afgjort for
  // dagen (I3): assistenten maa aldrig fylde ham ind (en loebsdag = loeb ELLER traening, #5267).
  // Holdets oevrige ryttere (fx nykoebte) kan fyldes ind som normalt.
  const trainNowLockedRiders = (await loadRaceTrainNowLock({ supabase, raceId: race.id })).riderIds;

  // #1688 pulje-filter: kun hold i løbets pulje (når løbet har en). NB: DB-eq på
  // league_division_id kunne gøre dette server-side, men selectInChunks-/teams-stien
  // henter alle hold; vi filtrerer i app-koden så logikken er testbar og pulje-
  // semantikken er eksplicit (service_role/bulk bypasser desuden RLS).
  const racePoolId = race?.league_division_id ?? null;
  const drainingEnabled = await isAiTeamRetireEnabled(supabase);
  let eligibleTeams = (teams || []).filter(
    (t) => !t.is_frozen && !(drainingEnabled && t.is_ai && t.pending_removal_at) && !teamsAtOrAboveFloor.has(t.id)
      && !withdrawnTeams.has(t.id) && !clearedTeams.has(t.id)
  );
  if (isYouthRace) {
    // #5645: holdets U23-/juniorpulje, ikke seniorpuljen. Et hold uden pulje for
    // truppen, eller et ungdomsløb uden pulje, giver intet felt (fejl lukket).
    eligibleTeams = eligibleTeams.filter((t) => teamInRaceSquadPool({ team: t, race }));
    // #5944: en trup sat til "Train only" reddes aldrig ind i feltet.
    const trainOnlyKeys = eligibleTeams.length ? await loadOptedOutKeys(supabase, { teamIds: eligibleTeams.map((t) => t.id) }) : new Set();
    eligibleTeams = eligibleTeams.filter((t) => !trainOnlyKeys.has(optOutKey(t.id, raceSquad)));
  } else if (racePoolId != null) {
    eligibleTeams = eligibleTeams.filter((t) => t.league_division_id === racePoolId);
  }
  let missingTeamIds = eligibleTeams.map((t) => t.id);
  if (!missingTeamIds.length) return [];
  const raceSeasonNumber = await loadRaceSeasonNumber({ supabase, race }); // #6964

  const { data: riders, error: riderErr } = await selectInChunks({
    supabase, table: "riders", columns: "id, team_id, base_value",
    // Rod B: delt eligibility-filter (ikke-akademi + ikke-pensioneret). Manglede
    // is_academy → akademiryttere kunne sim-tids-autofyldes (#1742/#1800).
    // #5645: trup-parameteren — et U23-/juniorløb fylder KUN med holdets egen trup.
    // #6964 (ejer 20/10): alder afgør ungdomsløb — for gammel = aldrig autofyldt.
    inColumn: "team_id", ids: missingTeamIds,
    extra: (q) => applyRiderEligibilityFilter(q, { squad: raceSquad, seasonNumber: raceSeasonNumber }),
    orderBy: ["team_id", "id"], // #8797: team_id er ikke unik; id gør side-ordenen stabil
  });
  if (riderErr) throw new Error(`riders: ${riderErr.message}`);

  // #1688 felt-cap: er der flere end POOL_TARGET_SIZE egnede hold, behold de 24
  // stærkeste på aggregeret roster-base_value. Beregnes FØR skade-/abilities-
  // filtrering, så cap'et følger holdets reelle styrke (ikke det tilfældige antal
  // skadede den dag). Deterministisk tie-break på team_id, så samme felt hver gang.
  //
  // #4295: cap'et gælder kun hold der TILFØJES feltet, altså dem uden en eneste entry.
  // Et hold der ligger under gulvet er allerede i feltet med sine egne manuelle picks;
  // at cappe det væk ville betyde at manageren blev skåret ud af sit eget løb, og
  // strength-summen ville desuden være undervurderet for netop dem (deres udtagne
  // ryttere er filtreret ud af `riders` ovenfor).
  // #6740: et skade-kort hold uden raske tilbage havde en udtagelse; det er en redning, ikke et tomt hold.
  const hadSelection = (id) => (entryCountByTeam.get(id) || 0) > 0 || injuryShortTeamIds.has(id);
  const rescueTeamIds = missingTeamIds.filter(hadSelection);
  let emptyTeamIds = missingTeamIds.filter((id) => !hadSelection(id));
  if (emptyTeamIds.length > POOL_TARGET_SIZE) {
    const strengthByTeam = new Map(emptyTeamIds.map((id) => [id, 0]));
    for (const r of riders || []) {
      if (strengthByTeam.has(r.team_id)) {
        strengthByTeam.set(r.team_id, strengthByTeam.get(r.team_id) + (r.base_value || 0));
      }
    }
    const keptIds = new Set(
      [...emptyTeamIds]
        .sort((a, b) => {
          const diff = (strengthByTeam.get(b) || 0) - (strengthByTeam.get(a) || 0);
          return diff !== 0 ? diff : (a < b ? -1 : a > b ? 1 : 0);
        })
        .slice(0, POOL_TARGET_SIZE),
    );
    emptyTeamIds = emptyTeamIds.filter((id) => keptIds.has(id));
    missingTeamIds = [...emptyTeamIds, ...rescueTeamIds];
  }
  const keptTeamSet = new Set(missingTeamIds);

  // Spec 6.5 (#1306) / #3896: skadede ryttere (kanonisk isRiderInjured) må ikke
  // auto-fyldes i startfeltet.
  const todayStr = today ?? copenhagenDateString();
  const { data: injured, error: injErr } = await applyInjuredFilter(
    supabase.from("rider_condition").select("rider_id"), todayStr
  );
  if (injErr) throw new Error(`rider_condition (injured): ${injErr.message}`);
  const injuredIds = new Set((injured || []).map((r) => r.rider_id));
  // #1688: riders blev hentet for hele pre-cap-sættet — behold kun ryttere på de
  // hold der overlevede felt-cap'et, så cappede hold ikke smutter ind i feltet.
  // #4295: en rytter der ALLEREDE står i feltet (holdets egne manuelle picks) må ikke
  // fyldes ind igen af redningen — det ville give en dublet-entry for samme (race, rider).
  const unsettled = (riders || []).filter(
    (r) => !injuredIds.has(r.id) && keptTeamSet.has(r.team_id) && !alreadyEnteredRiderIds.has(r.id)
      && !trainNowLockedRiders.has(r.id)
  );
  // #9231 (ejer 6/12, valg A): ved en sen start springes ryttere over, hvis en af løbets
  // etapedatoer allerede er afregnet for dem. Bliver feltet derved for lille, aflyses løbet
  // af den almindelige gulv-regel (#9205), ikke af datovagten.
  const settledRiderIds = await loadSettledRiderIds({ supabase, raceId: race.id, riderIds: unsettled.map((r) => r.id) });
  const candidates = unsettled.filter((r) => !settledRiderIds.has(r.id));
  if (!candidates.length) return [];

  const candidateIds = candidates.map((r) => r.id);
  const abilityCols = ["rider_id", ...ABILITY_KEYS].join(", ");
  const { data: abilities, error: aErr } = await selectInChunks({
    supabase, table: "rider_derived_abilities", columns: abilityCols,
    inColumn: "rider_id", ids: candidateIds,
  });
  if (aErr) throw new Error(`rider_derived_abilities: ${aErr.message}`);
  const abilityByRider = new Map((abilities || []).map((a) => [a.rider_id, a]));

  // Træthed (let dæmpning i autopick) — degraderer til 0 ved fejl, mirror B2.
  let fatigueByRider = new Map();
  const { data: conditions, error: condErr } = await selectInChunks({
    supabase, table: "rider_condition", columns: "rider_id, fatigue",
    inColumn: "rider_id", ids: candidateIds,
  });
  // #7801: med fatigue_now_7801 regner assistenten på trætheden ved etapens planlagte start (ikke uret); slukket = samme map som før.
  if (!condErr) fatigueByRider = await fatigueByRiderNow({ supabase, conditions, abilityByRider, teamIdByRider: new Map(candidates.map((r) => [r.id, r.team_id])), atStage: { raceId: race.id, stageNumber: firstStageNumber(stages) } });

  const sizeRule = selectionSizeForRace(race);
  const rows = [];
  // #4759: hold der fik udtaget en HEL trup fra nul (ikke en delvis redning —
  // se §10 i docs/ASSISTANT_RULES.md, "manageren vinder" naar han selv havde
  // en udtagelse inde). Kun disse, skæret mod ownerTeamIds, udløser "assistenten
  // udtog dit hold"-notifikationen efter en bekræftet skrivning nedenfor.
  const fullyFilledTeamIds = new Set();
  const byTeam = new Map();
  for (const r of candidates) {
    const abRow = abilityByRider.get(r.id);
    if (!abRow) continue; // uden abilities kan rytteren ikke scores (defensivt, som entrants)
    if (!byTeam.has(r.team_id)) byTeam.set(r.team_id, []);
    byTeam.get(r.team_id).push({ rider_id: r.id, abilities: abRow, fatigue: fatigueByRider.get(r.id) });
  }
  // #1845: cross-race binding — runtime auto-fill MÅ ikke vælge en rytter der allerede
  // er bundet i et tidsoverlappende løb (samme CET-dag, inkl. IGANGVÆRENDE løb). Uden
  // dette fyldte fx Tour des Alpes Suisses med den igangværende La Corsas ryttere
  // (142 dobbeltbookinger 25/6). Spejler raceEntryGenerator.assignTeamAcrossRaces.
  const { thisWindow, otherRacesByTeam } = await loadFieldBindingContext({
    supabase, race, teamIds: [...byTeam.keys()],
  });
  const spentRows=race.season_id && thisWindow
    ? await loadSpentRaceDays({supabase,raceId:race.id,riderIds:[...byTeam.values()].flat().map(row=>row.rider_id)}) : [];
  const spentRiderIds=new Set(spentRows.map(row=>row.rider_id));
  // #7339: et hold uden entries fyldes kun så dybt, at holdets andre løb samme dag kan nå gulvet.
  const siblingNeeds = await loadSameDaySiblingNeeds({ supabase, race, thisWindow, teamIds: [...byTeam.keys()].filter((id) => !entryCountByTeam.get(id) && !injuryShortTeamIds.has(id)) });
  for (const [teamId, teamRiders] of byTeam) {
    const available = excludeBoundRiders({
      riders: teamRiders.filter(row=>!spentRiderIds.has(row.rider_id)), thisWindow, otherRaces: otherRacesByTeam.get(teamId) || [],
    });
    // #4295: to forskellige jobs bag samme løkke.
    //   0 entries  → uændret #1307-autopick: assistenten udtager en HEL trup (sizeRule)
    //                med kaptajn og spurt-kaptajn, fordi manageren intet har valgt.
    //   1..5 entries → SEN REDNING: fyld præcis op til gulvet (6), ikke op til feltet.
    //                Managerens egne picks og roller står; de tilføjede er hjælpere, så
    //                redningen aldrig sætter en anden kaptajn end den han selv valgte.
    //   #6740: et skade-kort hold med NUL raske tilbage er også en redning (op til 6, ingen
    //                "assistenten udtog dit hold"-besked), men får autopickens roller, for
    //                ingen af managerens egne ryttere står tilbage at bære kaptajnen.
    const existingCount = entryCountByTeam.get(teamId) || 0;
    const isRescue = existingCount > 0 || injuryShortTeamIds.has(teamId);
    const rule = isRescue
      ? { min: MIN_RACE_ENTRIES - existingCount, max: MIN_RACE_ENTRIES - existingCount }
      : { ...sizeRule, max: floorAwareRescueCap({ max: sizeRule.max, supply: available.length, siblings: siblingNeeds.get(teamId) }) }; // #7339
    const picks = autopickTeamSelection({ riders: available, stages, sizeRule: rule });
    // Rækker kun hvis holdet FAKTISK når gulvet. Kan det ikke (for få frie ryttere),
    // stiller det ikke op alligevel — og så skal der ikke skrives auto-entries der
    // binder rytterne på løbsdagen for et startfelt de aldrig kommer i.
    // #6740: et skade-kort hold starter alligevel (regel B), så dér skrives det der kan.
    // #6739: et overlap-kort hold (mindst 4, resten kører et andet løb på startdagen) også.
    if (overlap) addRidersByTeam(overlap.ridersByTeam, teamId, startDayOverlapRiderIds({ riders: teamRiders, spentRiderIds: startDaySpentRiderIds(spentRows, thisWindow?.start), thisWindow, otherRaces: otherRacesByTeam.get(teamId) || [] }));
    const overlapShort = overlap != null && teamStartsShortOnOverlap({ teamId, overlapRidersByTeam: overlap.ridersByTeam, injuredEntries: overlap.injuredEntries,
      starterIds: new Set([...(riderIdsByTeam.get(teamId) ?? []), ...picks.map((p) => p.rider_id)]) });
    if (existingCount + picks.length < MIN_RACE_ENTRIES && !injuryShortTeamIds.has(teamId) && !overlapShort) continue;
    if (!picks.length) continue;
    // #4759: kun den FULDE udtagelse (existingCount===0) er "assistenten udtog
    // dit hold, du havde intet inde" — en redning der topper en delvis trup op
    // (isRescue) fandt netop en udtagelse manageren allerede havde lavet.
    if (!isRescue) fullyFilledTeamIds.add(teamId);
    for (const pick of picks) {
      rows.push({
        race_id: race.id, rider_id: pick.rider_id, team_id: teamId,
        race_role: existingCount > 0 ? "helper" : pick.race_role, is_auto_filled: true,
        // #5246: eksplicit kilde, saa redningen ved start skilles fra assistentens
        // late-fill i maalingen. Triggeren giver ingen default (uden kilde = unknown).
        auto_filled_source: AUTO_FILL_SOURCES.START_RESCUE,
      });
    }
  }

  // #4759: send "assistenten udtog dit hold"-notifikationen til menneske-hold
  // hvis (og kun hvis) deres enhed rent faktisk blev skrevet i denne kørsel.
  // Best-effort — en notifikationsfejl må ALDRIG vælte selve løbsstarten
  // (samme A2-isolerings-mønster som #1995/#4423-flushene ovenfor i filen).
  async function notifyOwnersOfFullFill(finalRows) {
    if (!persist || !fullyFilledTeamIds.size) return;
    const writtenTeamIds = new Set(finalRows.map((r) => r.team_id));
    for (const teamId of fullyFilledTeamIds) {
      if (!ownerTeamIds.has(teamId) || !writtenTeamIds.has(teamId)) continue;
      try {
        await notify({ supabase, teamId, raceId: race.id, raceName: race?.name ?? null });
      } catch (err) {
        console.error(`  ⚠️  assistant-filled-squad-notifikation fejlede (race ${race.id}, team ${teamId}, #4759, ikke-fatal):`, err?.message || err);
        captureException(err, { tags: { flow: "notifications", stage: "assistant-filled-squad" }, raceId: race.id, teamId });
      }
    }
  }

  if (persist && rows.length) {
    // #5246: tolerant skrivning — i vinduet mellem backend-deploy og migrationen
    // findes auto_filled_source ikke endnu; saa skrives raekkerne uden kilden i
    // stedet for at vaelte loebsstartens autofyld (raceEntryAutoFillSource.js).
    // #9231 fund 3: en rytter, hvis dato blev afregnet efter udvaelgelsen ovenfor, tages ud
    // (startliste-triggeren afviser ham), og resten skrives; een rytter vaelter aldrig startet.
    const writeRows = payload => supabase.from("race_entries").insert(startRescueRows(payload, occupiedEntries));
    const { error: insErr, writtenRows, droppedRiderIds } = await writeRaceEntriesWithSource({ supabase, rows, writeRows, dropRejectedRiders: true });
    if (!insErr && droppedRiderIds.length) rows.splice(0, rows.length, ...writtenRows);
    if (insErr) {
      // #3420: DB-backstoppet (no_rider_double_booking) er den sidste linje hvis
      // loadFieldBindingContext/excludeBoundRiders ovenfor alligevel skulle overse
      // en konflikt ved race-start — det ville afsløre en bug i selve runtime-
      // autofillet, ikke bare en enkelt spillerhandling, så fejlen skal være
      // tydelig i loggen (ikke maskeret som en generisk Postgres-tekst).
      if (isRiderDayInvariantViolation(insErr)) {
        throw new Error(
          `race_entries insert: rider-day invariant (#3420) rejected the race-start autofill for race ${race.id} — ` +
          `the runtime autofill's own binding exclusion missed a double-booking (${insErr.message})`
        );
      }
      // #4959/#5146: enten et hold blev markeret til nedlæggelse, eller en AI-rytter blev
      // pensioneret, i vinduet mellem udvælgelsen ovenfor og denne skrivning, så DB-guarden
      // (#4753, trg_ai_drain_entries) afviste HELE batchen. Uden dette ville ét ramt hold
      // eller én pensioneret rytter blokere løbsstartens autofyld for alle andre hold i
      // løbet. Guardens to grene rammer aldrig samme afvisning på én gang (#4753's SQL
      // raiser den ene ELLER den anden), så isRetiredAiRiderRejection afgør hvilken
      // genlæsning der er relevant — vi dropper KUN de(n) ramte række(r) og skriver
      // resten én gang.
      if (isDrainingAiObligation(insErr)) {
        const retiredRider = isRetiredAiRiderRejection(insErr);
        const kept = retiredRider
          ? await dropRetiredRiderRows({ supabase, rows })
          : await dropDrainingTeamRows({ supabase, rows });
        if (kept.length === rows.length) throw new Error(`race_entries insert: ${insErr.message}`);
        console.warn(
          retiredRider
            ? `⚠️  Løbsstart-autofyld ${race.id}: ${rows.length - kept.length} række(r) hørte til en ` +
              `pensioneret AI-rytter — skrevet uden dem (#5146)`
            : `⚠️  Løbsstart-autofyld ${race.id}: ${rows.length - kept.length} række(r) hørte til et hold ` +
              `markeret til nedlæggelse — skrevet uden dem (#4959)`
        );
        rows.splice(0, rows.length, ...kept);
        if (rows.length) {
          const { error: retryErr } = await writeRaceEntriesWithSource({ supabase, rows, writeRows });
          if (retryErr) throw new Error(`race_entries insert (efter drain-filter): ${retryErr.message}`);
        }
        await notifyOwnersOfFullFill(rows);
        return rows.map((r) => ({ rider_id: r.rider_id, team_id: r.team_id, race_role: r.race_role }));
      }
      throw new Error(`race_entries insert: ${insErr.message}`);
    }
  }
  await notifyOwnersOfFullFill(rows);
  return rows.map((r) => ({ rider_id: r.rider_id, team_id: r.team_id, race_role: r.race_role }));
}

// U25 afledt SÆSON-korrekt fra birthdate (#109/#2073), efter UCI-reglen (ejer-
// beslutning 2/9-2026): Den lagrede riders.is_u25-kolonne er statisk (DEFAULT
// FALSE) og re-deriveres aldrig → 16-18-årige oprettet uden flag (akademi/
// intake/generatorer) forblev false for evigt og manglede i ungdomsklassementet.
// Selve grænsen bor nu ÉT sted (riderSeasonAge.isU25ForReferenceYear):
//   U25 = fødselsår ≥ referenceår - 25  ⇔  (referenceår − fødselsår) ≤ 25.
// referenceåret er SÆSONENS SSOT-år (riderSeasonAge.seasonReferenceYear), ikke
// wall-clock/seasons.start_date (#4485), så gaten er sæson-drevet.
export function deriveIsU25FromBirthdate(birthdate, seasonYear) {
  return isU25ForReferenceYear(birthdate, seasonYear);
}

// Sæsonens referenceår = SSOT-formlen i riderSeasonAge.js (LAUNCH_REFERENCE_YEAR +
// (sæsonnummer − 1)), IKKE året for seasons.start_date (#4485). start_date sættes til
// WALL-CLOCK-tidspunktet for sæsonskiftet (seasonTransition.js), som ikke er sæsonens
// alders-referenceår — samme fejlklasse #riderSeasonAge.js's topkommentar advarer mod
// (#3071/#3081): fire tidligere kopier af aldersformlen, hver med sin egen wall-clock-
// afvigelse. Additiv/degraderende opslag (som condition-/team_name-berigelsen): fejler
// det, falder vi tilbage til at bruge det lagrede is_u25-flag frem for at blokere
// finalization. race.season_id er garanteret af kalderne (runRaceFinalization/
// finalizeRaceStage kaster uden det).
async function loadSeasonReferenceYear({ supabase, seasonId }) {
  if (!seasonId) return null;
  try {
    // Await query-builderen direkte (thenable) frem for .maybeSingle() — så
    // opslaget virker mod både den ægte klient og de minimale test-mocks, og
    // enhver uventet throw degraderer til null (fallback til lagret is_u25).
    const { data, error } = await supabase
      .from("seasons")
      .select("number")
      .eq("id", seasonId);
    if (error) {
      console.error(`season reference-year lookup failed (falling back to stored is_u25): ${error.message}`);
      return null;
    }
    const seasonNumber = Array.isArray(data) ? data[0]?.number : data?.number;
    return seasonReferenceYear(seasonNumber);
  } catch (e) {
    console.error(`season reference-year lookup threw (falling back to stored is_u25): ${e.message}`);
    return null;
  }
}

// #5645 (Y4): løbets trup SKAL kendes før feltet bygges og præmierne udledes. Stage-
// schedulerens vej (adminSimulateRace) projicerer ikke `squad`, så vi slår den op her,
// én gang pr. afvikling — samme mønster som reputationHook.isSeniorRaceForReputation.
//   - race-objektet bærer allerede `squad` (også null) → brug den, intet opslag.
//   - 42703 (kolonnen findes ikke endnu) → senior: uden kolonnen findes intet ungdomsløb.
//   - ingen række → senior: race-objektet kom fra samme tabel, så det sker kun i
//     minimale test-mocks; en ægte, slettet række fejler andre steder først.
//   - enhver anden DB-fejl → kast (fejl lukket: et gæt kunne give et ungdomsløb
//     præmiepenge eller et seniorfelt). Løbet prøves igen ved næste tick.
export async function resolveRaceSquad({ supabase, race }) {
  if (!race || race.squad !== undefined) return race;
  let result;
  try {
    result = await supabase.from("races").select("squad").eq("id", race.id).maybeSingle();
  } catch (err) {
    if (isMissingSquadColumnError(err)) return { ...race, squad: "senior" };
    throw err;
  }
  const { data, error } = result || {};
  if (error) {
    if (isMissingSquadColumnError(error)) return { ...race, squad: "senior" };
    throw new Error(`races.squad lookup failed for race ${race.id}: ${error.message}`);
  }
  return { ...race, squad: data?.squad ?? "senior" };
}

// Indlæs startfeltet (race_entries → per-hold autopick for hold UDEN entries) beriget
// med navn, is_u25, abilities + race_role. Hold MED manager-udtagne entries røres ikke.
// persist=false (#1102 dryRun): auto-fill beregnes i hukommelsen — ingen DB-insert.
// stages bruges af autopick til egnethedsscore (suitabilityScore pr. terrain).
export async function loadEntrantsForRace({ supabase, race, stages = [], persist = true, allowAutofill = true, onTeamsDropped = null, today = null, startField = null, readStartField = null, startedFieldLock = false, onSettledRemoved = null, loadSettledRiderIds = loadRaceSettledRiderIds }) {
  // #4357: Postgres garanterer INGEN rækkefølge uden ORDER BY — kan skifte efter
  // updates/vacuum/planændring. Selve motoren (buildTeamContext) er nu FØRSTE-
  // vinder-deterministisk uafhængigt af denne rækkefølge (se raceSimulator.js), men
  // en stabil rækkefølge her er billig, generel DB-hygiejne der eliminerer klassen
  // af fremtidige rækkefølge-afhængige fejl i alt der konsumerer `entries` direkte.
  const readEntries = columns => supabase.from("race_entries").select(columns)
    .eq("race_id", race.id)
    .order("team_id", { ascending: true })
    .order("rider_id", { ascending: true });
  const baseColumns = "rider_id, team_id, race_role";
  const { data: existing, error } = await readStartRoles(readEntries, baseColumns);
  if (error) throw new Error(`race_entries: ${error.message}`);

  // Eligibility can change without freeing the corresponding unique index.
  // Remove only rows actually pruned or demoted before the supplement.
  const occupiedEntries = new Map((existing || []).map(e => [e.rider_id, e]));
  let existingEntries = existing || [];
  // #1846: drop stale cross-division entries — et hold der har skiftet division (op/nedrykning)
  // efterlod entries i den gamle divisions løb. Kun hold i løbets EGEN division må være i feltet.
  // #5645: for et ungdomsløb sammenlignes løbets pulje med holdets pulje FOR TRUPPEN.
  const raceSquad = raceSquadOf(race);
  // #7733: pulje og trup afgoer hvem der maa stille op, ikke hvem der er i loebet. Med
  // startedFieldLock (kun fra etape 2, kontakten started_field_lock_7733) springes de to
  // regler over, saa et hold eller en rytter der skifter pulje eller trup koerer loebet
  // faerdigt i stedet for at forsvinde uden spor. Solgt, fyret, pensioneret og skadet
  // gaelder stadig.
  if (race.league_division_id != null && existingEntries.length && !startedFieldLock) {
    const teamIds = [...new Set(existingEntries.map((e) => e.team_id).filter(Boolean))];
    const { data: teamDivs, error: teamDivErr } = await supabase.from("teams")
      .select(raceSquad === "senior" ? "id, league_division_id" : "id, league_division_id, u23_league_division_id, junior_league_division_id")
      .in("id", teamIds);
    // #5645 (CodeRabbit): en fejlet læsning må ikke tømme feltet for hold med
    // committede entries (tom map → alle hold "ukendt pulje"). Kast i stedet.
    if (teamDivErr) throw new Error(`teams (race pool filter): ${teamDivErr.message}`);
    const teamDivisionById = new Map((teamDivs || []).map((t) => [t.id, teamPoolIdForSquad(t, raceSquad)]));
    existingEntries = filterEntriesToRaceDivision({ entries: existingEntries, teamDivisionById, raceDivisionId: race.league_division_id });
  }
  // #6740: holdene med en udtagelse i løbets egen pulje, FØR ghost-/skade-/spent-filtrene.
  // Mister et hold alle sine entries dér og kan assistenten ikke nå 6, når det aldrig
  // gulv-filteret nedenfor, men det stillede stadig ikke op og skal have besked (review #6742).
  const selectedTeamIds = new Set(existingEntries.map((e) => e.team_id).filter(Boolean));
  let withdrawnTeamIds = new Set();
  // Rod B (#1742/#1800): drop committede ghost-entries — rytter solgt/fyret (off-team),
  // blevet akademi eller pensioneret EFTER udtagelse. Krydses mod rytterens NUVÆRENDE
  // tilstand, så en fremmed/uegnet rytter aldrig kører for et hold han har forladt
  // (forbrugs-punkt-gyldighed; spejler #1846-divisions-filteret ovenfor). Ingen query-
  // eligibility-filter her — vi henter netop akademi/pensioneret-rækkerne for at se dem.
  if (existingEntries.length) {
    const entryRiderIds = [...new Set(existingEntries.map((e) => e.rider_id))];
    const { data: entryRiders, error: erErr } = await selectInChunks({
      supabase, table: "riders",
      columns: "id, team_id, squad, is_academy, is_retired, birthdate, pending_team_id",
      inColumn: "id", ids: entryRiderIds,
    });
    if (erErr) throw new Error(`riders (eligibility): ${erErr.message}`);
    const ridersById = new Map((entryRiders || []).map((r) => [r.id, r]));
    // #5645: ghost-tjekket mod LØBETS trup — en U23-rytter i et U23-løb er ikke en ghost,
    // en senior i et U23-løb er. #6964 (ejer 20/10): og en for gammel rytter starter ikke.
    // Kun FØR start: et igangværende etapeløbs startfelt er låst (#1825/#1844).
    const seasonNumber = startedFieldLock || Number(race.stages_completed) > 0 ? undefined : await loadRaceSeasonNumber({ supabase, race });
    // #7692: en solgt rytter med parkeret skifte koerer et startet etapeloeb faerdigt.
    existingEntries = filterEligibleEntriesKeepingParked({ entries: existingEntries, ridersById, squad: startedFieldLock ? ANY_SQUAD : raceSquad, seasonNumber, raceStarted: Number(race.stages_completed) > 0 });
  }
  // #3896: skadede committede entries må hverken starte eller simuleres — motoren
  // ekskluderede tidligere KUN skade fra auto-fyld/auto-pick-kandidatpuljer (#2637/#1306),
  // ALDRIG fra manager-udtagne race_entries. En rytter der blev udtaget rask og siden
  // skadet FØR løbsstart kunne derfor stadig stå i startfeltet og score en etapesejr
  // (Discord-bug 17/8, Cooper Bennett). Kører på HVER etape-build (mirror ghost-filteret
  // ovenfor) — for etape 2+ fryser #1844 feltet alligevel til etape-1-snapshottet, så
  // denne eksklusion reelt kun kan ændre feltet FØR løbet er startet.
  // #6740: de skadede udtagne huskes til gulvet nedenfor (regel B).
  let injuredEntries = [];
  if (existingEntries.length) {
    const entryRiderIds = [...new Set(existingEntries.map((e) => e.rider_id))];
    const { data: conditions, error: condErr } = await selectInChunks({
      supabase, table: "rider_condition", columns: "rider_id, injured_until",
      inColumn: "rider_id", ids: entryRiderIds,
    });
    if (condErr) throw new Error(`rider_condition (injured): ${condErr.message}`);
    const injuredUntilByRider = new Map((conditions || []).map((c) => [c.rider_id, c.injured_until]));
    const fit = new Set(filterOutInjuredEntries({
      entries: existingEntries, injuredUntilByRider, todayStr: today ?? copenhagenDateString(),
    }));
    injuredEntries = existingEntries.filter((e) => !fit.has(e));
    existingEntries = existingEntries.filter((e) => fit.has(e));
  }
  // #4306: hold der har trukket sig fra løbet (Fase 0b, frivillig deltagelse) deltager
  // ikke, heller ikke med BEVAREDE entries fra før afmeldingen. loadWithdrawnTeamIds
  // kaldtes hidtil kun fra fillMissingTeamEntries (sen redning); et afmeldt holds
  // committede race_entries blev derfor aldrig fjernet, og holdet startede løbet med
  // en NULL-binding (race_entries_binding_span forudsætter bevidst at et afmeldt hold
  // heller ikke STARTER, se database/2026-08-21-4075-monument-normal-gameday.sql).
  // Filtreres HER, FØR autopick/minimum-gulv nedenfor, så et afmeldt hold aldrig kan
  // "reddes" op til feltet af sen-rednings- eller minimum-logikken (koordination #4295).
  // Et hold uden entries er ikke i feltet, ingen ny tilstand, samme mekanik som
  // division/ghost/skade-filtrene ovenfor.
  // #6740: læses også når filtrene ovenfor tømte listen, så et afmeldt hold aldrig får
  // en "stillede ikke op"-besked (selectedTeamIds nedenfor).
  if (existingEntries.length || selectedTeamIds.size) {
    withdrawnTeamIds = await loadWithdrawnTeamIds({ supabase, raceId: race.id });
    if (withdrawnTeamIds.size) {
      existingEntries = existingEntries.filter((e) => !withdrawnTeamIds.has(e.team_id));
      injuredEntries = injuredEntries.filter((e) => !withdrawnTeamIds.has(e.team_id));
    }
  }
  // #1307: autopick for hold UDEN entries. #1844: KUN ved etape 1 (allowAutofill) — et
  // igangværende etapeløb må ikke få nye ryttere fyldt ind mellem etaper (feltet er låst).
  // #6740 (Codex P1): de skadede udtagne tjekkes også, så en rytter der både er skadet og
  // har brugt løbsdagen ikke tæller som skade i regel B nedenfor. Oprydningen (prune)
  // rører stadig kun de raske, som før.
  const overlap = { ridersByTeam: new Map(), injuredEntries: [] }; // #6739: overlap-regnskabet (regel A)
  if(allowAutofill && race.season_id && !race.finalize_state && !(Number(race.stages_completed)>0) && (existingEntries.length || injuredEntries.length)) {
    const spentRows=await loadSpentRaceDays({supabase,raceId:race.id,riderIds:[...existingEntries,...injuredEntries].map(row=>row.rider_id)});
    const spent=new Set(spentRows.map(row=>row.rider_id));
    // #6739: kun spent PÅ startdagen er overlap (Codex P2); spent-filteret nedenfor er uændret.
    const spentStart = overlapRuleApplies(race) ? await loadStartDaySpentRiderIds({ supabase, raceId: race.id, spentRows, strict: true }) : new Set();
    for (const row of [...existingEntries, ...injuredEntries]) if (spentStart.has(row.rider_id)) addRidersByTeam(overlap.ridersByTeam, row.team_id, [row.rider_id]);
    const spentFit=existingEntries.filter(row=>spent.has(row.rider_id)).map(row=>row.rider_id);
    if(persist && spentFit.length>0) {
      // Lock/check the fresh race row: never delete recorded participants based
      // on a stale JS race object. Entry-day rows follow the existing cascade.
      const {error:pruneError}=await supabase.rpc('prune_spent_race_entries',{p_race_id:race.id,p_rider_ids:[...new Set(spentFit)]});
      if(pruneError) throw new Error(`spent race selection cleanup: ${pruneError.message}`);
      for (const id of spentFit) occupiedEntries.delete(id);
    }
    existingEntries=existingEntries.filter(row=>!spent.has(row.rider_id));
    injuredEntries=injuredEntries.filter(row=>!spent.has(row.rider_id));
  }
  // #9231 (dirigent 6/12): en udtaget rytter, hvis træningsdag på en af løbets datoer allerede
  // er gjort færdig op, kan ikke starte: ledgeren tager aldrig imod hans belastning. Han tages
  // ud FØR redning og gulv, så assistenten kan fylde op med ryttere med åben dato, og gulvet
  // (#4295) afgør resten. Det er ikke en skade, så holdet får ingen skade-undtagelse.
  // Kun i hukommelsen (dommer M1): rækkerne bliver stående, til etape 1 skrives, så hvert
  // forsøg ser det samme, og et hold, der ikke kan stille op, stadig får sin besked.
  // Kalderen sletter de startende holds rækker lige før skrivningen.
  if (allowAutofill && !(Number(race.stages_completed) > 0) && (existingEntries.length || injuredEntries.length)) {
    const settled = await loadSettledRiderIds({ supabase, raceId: race.id, riderIds: [...existingEntries, ...injuredEntries].map((row) => row.rider_id), finalOnly: true });
    if (settled.size) {
      const removedRows = [...new Map([...existingEntries, ...injuredEntries]
        .filter((row) => settled.has(row.rider_id)).map((row) => [row.rider_id, { rider_id: row.rider_id, team_id: row.team_id }])).values()];
      if (persist) onSettledRemoved?.(removedRows);
      // Codex P1 (#9244): et hold, hvis udtagne alle er afregnet, ser tomt ud og fyldes op af
      // assistenten med en ny kaptajn, mens de gamle rækker står til etape 1 skrives. De gamle
      // rækkers lederroller sættes derfor til hjælper først, så de unikke rolle-indeks
      // (uq_race_entries_captain m.fl.) ikke afviser opfyldningen. Rytterne kan ikke starte,
      // og rytter-sættet er uændret, så hvert forsøg stadig ser det samme.
      const leaderIds = [...new Set([...existingEntries, ...injuredEntries]
        .filter((row) => settled.has(row.rider_id) && row.race_role && row.race_role !== "helper").map((row) => row.rider_id))];
      if (persist && leaderIds.length) {
        const { error: roleError } = await supabase.from("race_entries").update({ race_role: "helper" }).eq("race_id", race.id).in("rider_id", leaderIds);
        if (roleError) throw new Error(`settled-date role release (#9231): ${roleError.message}`);
        for (const id of leaderIds) occupiedEntries.delete(id);
      }
      console.log(`[race ${race.id}] ${removedRows.length} udtaget rytter(e) starter ikke: træningsdagen på løbets dato er allerede gjort op (#9231)`);
      existingEntries = existingEntries.filter((row) => !settled.has(row.rider_id));
      injuredEntries = injuredEntries.filter((row) => !settled.has(row.rider_id));
    }
  }
  // #6740 (ejer-beslutning B 16/10): hold der kun er under gulvet fordi udtagne ryttere
  // blev skadet efter udtagelsen. Måles EFTER afmelding og spent days ovenfor, så de
  // grunde aldrig tæller som skade (6 udtaget, 1 skadet, 1 spent = 5: gulvet gælder).
  const injuryShort = allowAutofill
    ? injuryShortTeamIds({ entries: existingEntries, injuredEntries })
    : new Set();
  overlap.injuredEntries = injuredEntries;
  const autopicked = allowAutofill
    ? await fillMissingTeamEntries({ supabase, race, stages, existingEntries, persist, occupiedEntries: [...occupiedEntries.values()], injuryShortTeamIds: injuryShort, overlap: overlapRuleApplies(race) ? overlap : null, today })
    : [];
  let entries = [...existingEntries, ...autopicked];
  // #6739 (ejer-beslutning A 24/10): kort fordi ryttere kører et andet løb på startdagen (etapeløb).
  const overlapShort = allowAutofill && overlapRuleApplies(race) ? overlapShortTeamIds({ entries, overlapRidersByTeam: overlap.ridersByTeam, injuredEntries }) : new Set();
  // #4295 (ejer-beslutning 27/8): GULVET. Et hold skal have mindst 6 ryttere for at
  // stille op. Kører EFTER redningen ovenfor, så et hold der kunne fyldes op til 6 er
  // fyldt op FØR gulvet måles — ellers ville et hold med 3 gemte ryttere ryge ud af et
  // felt assistenten lige havde reddet.
  //
  // Kun ved løbets start (allowAutofill = stageIndex 0, raceRunner.js:2127). Et
  // igangværende etapeløb må ikke miste et hold midtvejs fordi skade-filteret ovenfor
  // har taget en rytter fra en trup der startede med præcis 6: gulvet gælder hvem der
  // STILLER OP, ikke hvem der stadig er i løbet på etape 4.
  if (allowAutofill) {
    // #6740: skade-korte hold starter med de raske ryttere de har (mindst 1).
    const { kept, droppedTeamIds } = filterTeamsBelowMinimumEntries({ entries, exemptTeamIds: new Set([...injuryShort, ...overlapShort]) });
    const keptTeamIds = new Set(kept.map((e) => e.team_id));
    const startsShort = [...injuryShort].filter((id) => keptTeamIds.has(id));
    const overlapStarts = [...overlapShort].filter((id) => keptTeamIds.has(id) && !injuryShort.has(id));
    if (overlapStarts.length) console.log(`[race ${race.id}] ${overlapStarts.length} hold starter under ${MIN_RACE_ENTRIES} ryttere: ryttere kører et andet løb samme løbsdag (#6739)`);
    if (startsShort.length) {
      console.log(
        `[race ${race.id}] ${startsShort.length} hold starter under ${MIN_RACE_ENTRIES} ryttere: udtagne ryttere skadet efter udtagelsen (#6740)`
      );
    }
    if (droppedTeamIds.length) {
      console.log(
        `[race ${race.id}] ${droppedTeamIds.length} hold stiller ikke op: under ${MIN_RACE_ENTRIES} udtagne ryttere (#4295)`
      );
    }
    // #6740: holdet fik ingen besked og stod som "Lineup locked" (Friis/knud 16/10).
    // Kun ved en rigtig start (persist). Kalderen sender beskeden FØRST når etape 1 er
    // skrevet: fejler starten bagefter (tomt felt, sim-fejl), må ingen have fået
    // "dit hold stillede ikke op" for en start der aldrig skete. Ud over gulvets hold
    // tæller et hold der havde en udtagelse, men mistede alle entries i filtrene; et
    // afmeldt hold tæller aldrig.
    const notStartedTeamIds = notStartedTeams({ droppedTeamIds, selectedTeamIds, keptTeamIds, withdrawnTeamIds });
    if (persist && notStartedTeamIds.length) onTeamsDropped?.(notStartedTeamIds);
    entries = kept;
  }
  if (!entries.length) return [];

  const teamByRider = new Map(entries.map((e) => [e.rider_id, e.team_id]));
  if (readStartField && entries.some(e => e.start_rescue_role)) startField = firstStageIds(await readStartField());
  // A later withdrawal cannot change who held the original role at the start.
  const roleByRider = effectiveStartRoles(startField ? existing : entries, startField);
  const riderIds = entries.map((e) => e.rider_id);

  const { data: riders, error: rErr } = await selectInChunks({
    supabase, table: "riders", columns: "id, firstname, lastname, is_u25, birthdate",
    inColumn: "id", ids: riderIds,
  });
  if (rErr) throw new Error(`riders: ${rErr.message}`);

  // #109/#2073: U25 afledes sæson-korrekt fra birthdate frem for det stale
  // riders.is_u25-flag. Referenceåret hentes fra sæsonen (additivt/degraderende:
  // fejler opslaget, falder vi tilbage til det lagrede flag pr. rytter nedenfor).
  const seasonRefYear = await loadSeasonReferenceYear({ supabase, seasonId: race.season_id });

  const abilityCols = ["rider_id", ...ABILITY_KEYS].join(", ");
  const { data: abilities, error: aErr } = await selectInChunks({
    supabase, table: "rider_derived_abilities", columns: abilityCols,
    inColumn: "rider_id", ids: riderIds,
  });
  if (aErr) throw new Error(`rider_derived_abilities: ${aErr.message}`);
  const abilityByRider = new Map((abilities || []).map((a) => [a.rider_id, a]));

  // Berig entrants med form/træthed fra rider_condition i ét batched opslag (spec #1306 B2).
  // Berigelsen er additiv: fejler opslaget, degraderer vi til neutral (undefined) frem for
  // at blokere race-finalization — modsat skade-eksklusionen i fillMissingTeamEntries, der SKAL fejle hårdt.
  let conditionByRider = new Map();
  const { data: conditions, error: condErr } = await selectInChunks({
    supabase, table: "rider_condition", columns: "rider_id, form, fatigue",
    inColumn: "rider_id", ids: riderIds,
  });
  if (condErr) {
    console.error(`rider_condition-berigelse fejlede (degraderer til neutral): ${condErr.message}`);
  } else {
    conditionByRider = new Map((conditions || []).map((c) => [c.rider_id, c]));
  }

  // #1993: snapshot holdnavnet på løbstidspunktet ind på hver entrant, så
  // buildRaceResults kan skrive et immutabelt team_name på race_results. Navnet
  // hentes fra teams ud fra entry'ens (frosne) team_id — IKKE fra rytterens
  // nuværende hold (team_id-snapshottet i race_entries er #1844-beskyttet).
  const teamIds = [...new Set([...teamByRider.values()].filter(Boolean))];
  let teamNameById = new Map();
  // #5571: hvilke hold er AI-styrede — løbsmotor v4 giver KUN dem M14's
  // taktik (aldrig autopilot for et menneskehold). Samme additive opslag som
  // navnet: fejler det, er intet hold markeret AI, og alle kører rollernes
  // standardordre, præcis som før.
  let aiTeamIds = new Set();
  if (teamIds.length) {
    const { data: teamRows, error: teamErr } = await selectInChunks({
      supabase, table: "teams", columns: "id, name, is_ai",
      inColumn: "id", ids: teamIds,
    });
    if (teamErr) {
      // Additiv berigelse: degradér til null frem for at blokere finalization.
      console.error(`team_name-berigelse fejlede (degraderer til null): ${teamErr.message}`);
    } else {
      teamNameById = new Map((teamRows || []).map((t) => [t.id, t.name]));
      aiTeamIds = new Set((teamRows || []).filter((t) => t.is_ai === true).map((t) => t.id));
    }
  }

  // #8614: med ai_team_frozen_state_8614 on har AI-ryttere fast træthed og form (læst kun med AI-hold i feltet).
  const aiFrozen8614 = aiTeamIds.size > 0 && await isAiTeamFrozenStateEnabled(supabase);
  const entrants = [];
  for (const r of riders || []) {
    const ab = abilityByRider.get(r.id);
    if (!ab) continue; // uden abilities kan rytteren ikke scores → udelad (defensivt)
    const teamId = teamByRider.get(r.id) ?? null;
    const entrant = {
      rider_id: r.id,
      team_id: teamId,
      team_name: teamId != null ? (teamNameById.get(teamId) ?? null) : null,
      rider_name: [r.firstname, r.lastname].filter(Boolean).join(" ") || null,
      // #109/#2073: sæson-afledt U25 (referenceår − fødselsår < 25). Kun hvis
      // sæson-referenceåret kunne læses; ellers fald tilbage til det lagrede flag
      // (degraderende — blokerer aldrig finalization).
      is_u25: seasonRefYear != null ? deriveIsU25FromBirthdate(r.birthdate, seasonRefYear) : !!r.is_u25,
      abilities: ab,
    };
    const role = roleByRider.get(r.id);
    if (role) entrant.race_role = role;
    if (teamId != null && aiTeamIds.has(teamId)) entrant.team_is_ai = true;
    const cond = conditionByRider.get(r.id);
    if (cond !== undefined) {
      entrant.form = cond.form;
      entrant.fatigue = cond.fatigue;
    }
    // Ryttere uden condition-række: form/fatigue sættes IKKE (undefined → neutral i simulatoren).
    applyFrozenAiEntrantState(entrant, aiFrozen8614); // #8614
    entrants.push(entrant);
  }
  return entrants;
}

async function loadRacePoints(supabase, raceClass) {
  if (!raceClass) return [];
  const { data, error } = await supabase
    .from("race_points")
    .select("result_type, rank, points")
    .eq("race_class", raceClass);
  if (error) throw new Error(`race_points: ${error.message}`);
  return data || [];
}

// source: diskriminator til stage-schedulerens daglige cap (FIX 4). 'scheduler' →
// tælles i cap'en; null (admin-fuld-sim / manuel afvikling) → tælles ikke.
//
// #2352 (Race v3 S1, spec §11.3): når runs bærer `riderScores` (kun når v3 var
// ON i buildRaceResults/buildStageRowsAccumulated) genereres run-id'et CLIENT-
// SIDE (randomUUID) i stedet for at læne sig på DB'ens DEFAULT — så vi kan
// linke race_simulation_rider_scores.run_id UDEN en select-roundtrip efter
// insert. v3=false (langt de fleste kald i dag) rører IKKE denne sti — id
// forbliver DB-genereret som altid, adfærd uændret.
// #6984 M2+M3: medicinen på etapens skadeudfald læser den FROSNE bonus fra belastnings-
// snapshottet (medical_bonus, skrevet ved første frysning under condition_model_v2).
// Et genoptaget enrichment-trin genbruger snapshottet og giver derfor samme udfald,
// også hvis holdet har ændret afdeling/læge imellem. Uden frosset bonus = uændret.
export function applyFrozenMedical({ race, runs, incidents, timelines }) {
  const bonusByRider = new Map();
  for (const run of runs ?? []) {
    for (const row of run.condition_load_snapshot ?? []) {
      if (Number(row?.medical_bonus) > 0) bonusByRider.set(String(row.rider_id), Number(row.medical_bonus));
    }
  }
  if (!bonusByRider.size) return { incidents, timelines };
  return applyMedicalToStageOutputs({ incidents, timelines, bonusByRider, raceId: race.id });
}

/** #6984 REN: v2-snapshot + den gamle models belastning pr. rytter (legacy_load, til rollback-replay). */
export function attachLegacyLoads(v2Rows, legacyRows) {
  const legacy = new Map((legacyRows ?? []).map((row) => [String(row.rider_id), row.load]));
  return (v2Rows ?? []).map((row) => ({ ...row, legacy_load: legacy.get(String(row.rider_id)) ?? null }));
}

async function freezeConditionLoadSnapshots({supabase,race,runs,stages,v3,stageRoleOverrides,v4Engine,teamOrderRows,rulesRevision=null}) {
  // schema-columns-ok: condition_load_snapshot is added by this PR's 2026-09-29-5928-training-condition-date.sql and covered by actual SQL tests; reads are flag-gated until migration.
  const {data:saved,error}=await supabase.from('race_simulation_runs')
    .select('stage_number,entrant_snapshot,condition_load_snapshot').eq('race_id',race.id).in('stage_number',runs.map(run=>run.stage_number));
  if(error) throw new Error(`race condition snapshot: ${error.message}`);
  // #6984: v2-belastningen (profil, længde, sæson) fryses med den samme snapshot. Flaget
  // læses kun når der faktisk skal fryses noget nyt; en gemt snapshot genbruges uændret.
  const needsFreeze=runs.some(run=>!(saved??[]).some(row=>row.stage_number===run.stage_number && row.condition_load_snapshot != null));
  const conditionV2On=needsFreeze ? await isConditionModelV2Enabled(supabase) : false;
  for(const run of runs) {
    const previous=(saved??[]).find(row=>row.stage_number===run.stage_number && row.condition_load_snapshot != null);
    if(previous) {
      run.entrant_snapshot=previous.entrant_snapshot;
      run.condition_load_snapshot=previous.condition_load_snapshot;
    } else {
      const stage=stages.find(row=>(row.stage_number||1)===run.stage_number);
      const effortByRider=!v3?null:v4Engine
        ?resolvedEffortByRiderForStage(stageRoleOverrides,run.stage_number,orderEffortByRiderForStage(teamOrderRows,run.stage_number))
        :effortByRiderForStage(stageRoleOverrides,run.stage_number);
      const conditionV2=conditionV2On ? {
        distanceKm: stage?.distance_km ?? null,
        seasonRaceDaysByRider: await loadSeasonRaceDaysByRider({supabase,seasonId:race.season_id,riderIds:run.entrant_snapshot,excludeRaceId:race.id,excludeStageNumber:run.stage_number}),
      } : null;
      run.condition_load_snapshot=raceConditionLoads(run.entrant_snapshot,stage?.profile_type,effortByRider,rulesRevision,conditionWorkForRun(run),conditionV2);
      // #6984: den gamle models belastning fryses ved siden af (legacy_load), så en
      // eventuel rollback-reparation kan genafspille den kontrafaktiske gamle tilstand
      // i stedet for at køre v2-tal gennem den gamle afregning. RPC'en læser kun rider_id/load.
      if(conditionV2On) {
        run.condition_load_snapshot=attachLegacyLoads(run.condition_load_snapshot,raceConditionLoads(run.entrant_snapshot,stage?.profile_type,effortByRider,rulesRevision,conditionWorkForRun(run)));
      }
      // #6984: medicin-bonus fryses med snapshottet (RPC'en læser kun rider_id/load).
      if(conditionV2On) {
        const medical=await loadMedicalBonusForRiders({supabase,raceId:race.id,riderIds:run.entrant_snapshot,retryOnTransient:true});
        run.condition_load_snapshot=run.condition_load_snapshot.map(row=>medical.get(String(row.rider_id))>0?{...row,medical_bonus:medical.get(String(row.rider_id))}:row);
      }
    }
  }
}

async function persistRuns({ supabase, race, runs, source = null }) {
  if (!runs.length) return;
  const hasRiderScores = runs.some((r) => Array.isArray(r.riderScores));
  const rows = runs.map((r) => ({
    ...(hasRiderScores ? { id: randomUUID() } : {}),
    race_id: race.id,
    stage_number: r.stage_number,
    seed: r.seed,
    engine_version: r.engine_version,
    entrant_snapshot: r.entrant_snapshot,
    ...(r.condition_load_snapshot ? {condition_load_snapshot:r.condition_load_snapshot} : {}),
    input_checksum: r.input_checksum,
    source,
    // #2351: salt_version-kolonnen findes først efter migrationen er applied —
    // spread KUN når sat, så insert forbliver kompatibel med prod FØR migrationen
    // (salten aktiveres alligevel først når ejeren sætter env efter migrationen).
    ...(r.salt_version != null ? { salt_version: r.salt_version } : {}),
  }));
  if(runs.every(run=>Array.isArray(run.condition_load_snapshot))) {
    for(let i=0;i<runs.length;i++) {
      const {error}=await supabase.rpc('persist_training_condition_run',{
        p_run:rows[i],p_scores:runs[i].riderScores??[],
      });
      if(error) throw new Error(`immutable race condition run: ${error.message}`);
    }
    return;
  }
  // Idempotent: slet tidligere runs for de samme etaper før insert. §11.3:
  // race_simulation_rider_scores.run_id har ON DELETE CASCADE → gamle
  // rider_scores-rækker ryddes automatisk op sammen med deres run — ingen
  // separat delete af rider_scores nødvendig.
  //
  // #2974: eksplicit error-tjek er PÅKRÆVET — samme fejlklasse som #2898.
  // supabase-js kaster ikke: fejler denne delete tavst, kører insertet nedenfor
  // alligevel og lægger de nye runs OVEN PÅ de gamle. Resultatet er dublerede
  // run-snapshots for samme (race_id, stage_number) — og dermed også dublerede
  // rider_scores, fordi hver dublet-run trækker sit eget sæt med. Abort FØR insert.
  const stageNumbersInRun = [...new Set(rows.map((r) => r.stage_number))];
  const { error: deleteError } = await supabase
    .from("race_simulation_runs")
    .delete()
    .eq("race_id", race.id)
    .in("stage_number", stageNumbersInRun);
  if (deleteError) {
    const err = new Error(
      `race_simulation_runs delete failed for race ${race.id} (stages ${stageNumbersInRun.join(",")}) — ` +
        `aborting BEFORE insert to prevent duplicated run snapshots: ${deleteError.message}`,
    );
    console.error(`  ⚠️  ${err.message}`);
    captureException(err, { tags: { flow: "race-run", stage: "sim-runs-delete" }, raceId: race.id });
    throw err;
  }
  const { error } = await supabase.from("race_simulation_runs").insert(rows);
  if (error) throw new Error(`race_simulation_runs: ${error.message}`);

  if (hasRiderScores) {
    const scoreRows = [];
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      if (!Array.isArray(run.riderScores)) continue;
      const runId = rows[i].id;
      for (const rs of run.riderScores) {
        scoreRows.push({ run_id: runId, rider_id: rs.rider_id, rank: rs.rank, components: rs.components });
      }
    }
    if (scoreRows.length) {
      const { error: scoreErr } = await supabase.from("race_simulation_rider_scores").insert(scoreRows);
      if (scoreErr) throw new Error(`race_simulation_rider_scores: ${scoreErr.message}`);
    }
  }
}

// #4418: injured_until for en lille, kendt maengde ryttere (de "forsvundne" fra
// #1844-frysningen — typisk 0, sjaeldent over en haandfuld). Kaldes KUN naar der
// faktisk er forsvundne, saa den normale etape betaler ingen ekstra query.
async function loadInjuredUntilByRider({ supabase, riderIds = [] }) {
  if (!riderIds.length) return new Map();
  const { data, error } = await selectInChunks({
    supabase, table: "rider_condition", columns: "rider_id, injured_until",
    inColumn: "rider_id", ids: [...new Set(riderIds)],
  });
  if (error) throw new Error(`rider_condition (injured_until): ${error.message}`);
  return new Map((data || []).map((c) => [c.rider_id, c.injured_until]));
}

// Beregn injured_until-dato: dateStr (YYYY-MM-DD) + days → YYYY-MM-DD. Noon UTC
// undgår DST-kanttilfælde ved dato-aritmetik. Duplikeret fra dailyTrainingEngine.js
// (ikke eksporteret derfra) — samme lille helper, samme begrundelse som fnv1a32-
// duplikationen i raceDayForm.js/raceIncidents.js (undgår krydsimport for én linje).
function addDaysToDate(dateStr, days) {
  const d = new Date(dateStr + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * #7042: ryttere hvis SKADENDE uheld var et hårdt styrt han kørte videre efter (trin 2),
 * så skadebeskeden kan sige at han kørte etapen færdig. Afgøres af det skadende uheld på
 * rytterens seneste etape, samme filter som incidentInjuryUpsertRows: kører hele løbet
 * i ét kald (admin-simulering), kan et tidligt styrt han kørte videre efter ellers
 * maskere en senere udgåelse (Codex P2).
 */
export function injuryFinishedRiderIds(incidents = []) {
  const latest = new Map();
  for (const inc of incidents) {
    const injuring = (inc.outcome === "abandon" && inc.kind === "crash")
      || (inc.kind !== "injury" && Number.isFinite(inc.injury_days) && inc.injury_days > 0);
    if (!injuring || !inc.rider_id) continue;
    const prev = latest.get(inc.rider_id);
    if (!prev || Number(inc.stage_number) >= Number(prev.stage_number)) latest.set(inc.rider_id, inc);
  }
  const out = new Set();
  for (const [riderId, inc] of latest) {
    if (inc.kind === "crash" && inc.outcome !== "abandon") out.add(riderId);
  }
  return out;
}

/**
 * Hvilke rider_condition-rækker skal et sæt uheld skrive? REN funktion —
 * udtrukket af persistIncidents (#4879) fordi netop denne regel er den ene der
 * ændrede sig ved v4-koblingen og skal kunne fældes af en test uden DB-mock.
 *
 * REGLEN (#4520, docs/RACE_ENGINE_RULES.md §2c): KUN et styrt må skade en
 * rytter.
 *   - Gren 1 (v3, UÆNDRET): en styrt-UDGÅELSE giver skadedage. v3 kunne kun
 *     skade via en udgåelse, så det var udtømmende dér.
 *   - Gren 2 (v4's trappe, #2944): et HÅRDT styrt koster tid OG skadedage uden
 *     at rytteren udgår, og en `kind='time_limit'`-række (#2582) kan bære
 *     netop de skadedage, fordi race_incidents' UNIQUE-nøgle kun tillader ÉN
 *     række pr. rytter pr. etape. Grenen læser derfor `injury_days` direkte —
 *     feltet sættes kun af et styrt, både i v3's rollIncidents og i v4's
 *     mechanics/incidents.ts.
 *   - `kind='injury'` (#4418) er ALDRIG med: skaden opstod uden for løbet og
 *     ejes af rider_condition, så injury_cause må ikke overskrives.
 *
 * #5462 (ejer-laast 15/9, TRAINING_RULES §13.3 pkt. 7): VARIGHEDEN regnes i
 * LOEBSDAGE naar `training_tick_per_race_day` er on. `gameDay`/`seasonId` er
 * loebsdags-konteksten for den etape uheldene skete paa; udelades de (flag off),
 * er payloaden BIT-IDENTISK med foer — tre noegler, kalenderdato som foer.
 *
 * `injured_until` saettes her til kalenderdags-fallbacken i BEGGE tilstande.
 * Paa loebsdags-stien overskriver `persistIncidents` den med datoen for
 * slut-loebsdagen; sker det ikke (tom kalender, DB-fejl), staar fallbacken, og
 * skaden bliver skrevet uanset hvad.
 *
 * LOEBSDAGEN SLAAS OP PR. ETAPE, ikke pr. koersel. Whole-race-stien afvikler ALLE
 * etaper i ét kald og sender uheldene samlet hertil; brugte vi koerslens hoejeste
 * loebsdag for dem alle, ville et styrt paa etape 1 faa etape 21's loebsdag som
 * udgangspunkt og dermed en skade der slutter for sent (CodeRabbit 21/9).
 *
 * @param {{incidents: Array, todayStr: string, gameDayByStage?: Map<number, number>|null,
 *   seasonId?: string|null}} args
 * @returns {Array<{rider_id, injured_until, injury_cause}>}
 */
export function incidentInjuryUpsertRows({ incidents = [], todayStr, gameDayByStage = null, seasonId = null, seasonNumber = null, raceDayInjuries = false }) {
  // #6984: et styrt hvor medicinen undgik skaden (injury_avoided) skader ikke.
  const injuring = incidents.filter(
    (inc) => !inc.injury_avoided && ((inc.outcome === "abandon" && inc.kind === "crash")
      || (inc.kind !== "injury" && Number.isFinite(inc.injury_days) && inc.injury_days > 0)),
  );
  return injuring.map((inc) => {
    const days = Number.isFinite(inc.injury_days) ? inc.injury_days : 1;
    // `Number(null)` er 0, ikke NaN — derfor det eksplicitte null-led, ellers ville
    // en manglende loebsdag tavst blive til loebsdag 0 (den forkerte akse).
    const rawGameDay = seasonId == null ? null : (gameDayByStage?.get(Number(inc.stage_number)) ?? null);
    const endGameDay = rawGameDay == null ? null : injuryEndGameDay({ gameDay: Number(rawGameDay), days, seasonNumber });
    return {
      rider_id: inc.rider_id,
      injured_until: addDaysToDate(todayStr, days),
      injury_cause: "race_crash",
      ...(endGameDay == null
        ? (raceDayInjuries ? { injury_end_game_day: null, injury_season_id: null, injury_race_days_left: null } : {})
        : {
          injury_end_game_day: endGameDay,
          injury_season_id: seasonId,
          // #9339: etapens loebsdag er koert; resten taeller fra den naeste.
          injury_race_days_left: injuryRaceDaysAfterRun({ endGameDay, lastRunGameDay: Number(rawGameDay) }),
        }),
    };
  });
}

// #5462: loebsdagen pr. etape genbruger #3470's `loadStageGameDays(supabase, raceId)`
// ovenfor — samme tabel, samme Map, samme akse-kontrakt (CALENDAR_RULES §0:
// `game_day` LAESES, udledes aldrig af `scheduled_at`). Den KASTER ved DB-fejl, og
// det er med vilje: persistIncidents kaster paa hver eneste anden skrivefejl, saa en
// tavs degradering til kalenderdage ville vaere det ene sted i funktionen hvor en
// fejl ikke kunne ses (CodeRabbit 21/9). Finalization er idempotent og proever igen.

// S4 (#1176): persistér race_incidents (idempotent delete-then-insert pr.
// (race_id, stageNumbers i DENNE kørsel) — spejrer persistRuns' mønster) +
// upsert rider_condition.injured_until/injury_cause for STYRT-abandons (#4520 —
// en mekanisk udgang koster løbet, ikke kroppen). KUN kaldt
// når v3=true OG incidents ikke er tom (kald-stedets ansvar). Upsert-semantikken
// (supabase-js: UPDATE-stien rører KUN de angivne kolonner) betyder form/fatigue
// ALDRIG røres her — spejler raceFatigue.applyRaceFatigue's samme garanti.
// #6740 (PURE): hvilke hold stillede ikke op? Gulvets hold + hold der havde en udtagelse
// i løbets pulje men ikke er i det endelige felt. Afmeldte hold er aldrig med.
export function notStartedTeams({ droppedTeamIds = [], selectedTeamIds = new Set(), keptTeamIds = new Set(), withdrawnTeamIds = new Set() }) {
  const out = new Set(droppedTeamIds.filter((id) => !withdrawnTeamIds.has(id)));
  for (const id of selectedTeamIds) {
    if (!keptTeamIds.has(id) && !withdrawnTeamIds.has(id)) out.add(id);
  }
  return [...out].sort();
}

// #6740: "dit hold stillede ikke op" — kaldes kun EFTER at etape 1's resultater er
// committet. Fejl isoleres: en besked må aldrig vælte en afviklet etape.
// #9231 (dommer M1): udtagne med afregnet dato på hold, der stiller op, slettes lige før
// etape 1 skrives. Hold uden en startende beholder rækkerne (frigives som "stillede ikke op").
export async function removeSettledStarterRows({ supabase, race, removedRows, entrants }) {
  const startingTeams = new Set((entrants ?? []).map((e) => e.team_id));
  const riderIds = [...new Set((removedRows ?? []).filter((row) => startingTeams.has(row.team_id)).map((row) => row.rider_id))];
  if (!riderIds.length) return 0;
  const { error } = await supabase.from("race_entries").delete().eq("race_id", race.id).in("rider_id", riderIds);
  if (error) throw new Error(`settled-date selection cleanup (#9231): ${error.message}`);
  return riderIds.length;
}

async function sendDidNotStartNotices({ supabase, race, teamIds }) {
  if (!teamIds?.length) return;
  // #6740 (Friis 17/10): frigiv rytterne FØR beskeden — ellers står de bundet løbet ud
  // i et løb holdet ikke kører. Egen try/catch: en fejl her må hverken vælte etapen
  // eller koste beskeden.
  // Ét genforsøg med det samme; slår begge fejl, indhenter afstemningen ved næste etape
  // (reconcileDidNotStartReleases i simulateStageByIndex) frigivelsen.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await releaseTeamsThatDidNotStart({ supabase, raceId: race.id, teamIds });
      break;
    } catch (err) {
      if (attempt === 2) captureException(err, { tags: { flow: "race-run", stage: "did-not-start-release" }, raceId: race.id });
    }
  }
  try {
    await notifyTeamsDidNotStart({ supabase, race, teamIds });
  } catch (err) {
    captureException(err, { tags: { flow: "race-run", stage: "did-not-start-notice" }, raceId: race.id });
  }
}

async function persistIncidents({ supabase, race, incidents, stageNumbers, seasonNumber }) {
  if (!incidents?.length) return;
  const rows = incidents.map((inc) => ({
    race_id: race.id,
    stage_number: inc.stage_number,
    rider_id: inc.rider_id,
    kind: inc.kind,
    outcome: inc.outcome,
    time_loss_seconds: inc.time_loss_seconds,
    injury_days: inc.injury_days,
    // #4879: alvorsgraden er v4's trappe (#2944). v3 har kun ét styrt-trin og
    // sætter ALDRIG feltet — spread'en holder derfor v3's insert-payload
    // bit-identisk med før, præcis som salt_version-mønsteret i persistRuns.
    ...(inc.severity != null ? { severity: inc.severity } : {}),
  }));
  // #2974: samme utjekkede delete-før-insert som #2898. Et tavst fejlet delete
  // efterfølges alligevel af insertet → dublerede hændelser i etape-loggen, og
  // dermed dobbelt-tællende skades-/styrt-visninger. Abort FØR insert.
  const incidentStages = [...new Set(stageNumbers)];
  const { error: deleteError } = await supabase
    .from("race_incidents")
    .delete()
    .eq("race_id", race.id)
    .in("stage_number", incidentStages);
  if (deleteError) {
    const err = new Error(
      `race_incidents delete failed for race ${race.id} (stages ${incidentStages.join(",")}) — ` +
        `aborting BEFORE insert to prevent duplicated incidents: ${deleteError.message}`,
    );
    console.error(`  ⚠️  ${err.message}`);
    captureException(err, { tags: { flow: "race-run", stage: "incidents-delete" }, raceId: race.id });
    throw err;
  }
  const { error } = await supabase.from("race_incidents").insert(rows);
  if (error) throw new Error(`race_incidents: ${error.message}`);

  // #4520/#4879: KUN styrt skader rytteren — hele reglen (og hvorfor v4's
  // trappe kræver en anden gren end v3's) står i incidentInjuryUpsertRows.
  //
  // #5462: paa loebsdags-aksen regnes varigheden i LOEBSDAGE. Flaget laeses foerst
  // naar der FAKTISK er uheld at skrive (kald-stedet garanterer `incidents.length`),
  // og loebsdagen slaas kun op naar flaget er on — flag off koster praecis nul
  // ekstra kald og skriver praecis de samme tre kolonner som foer.
  // `engineWrite: true` — SAMME option som dailyTrainingEngine.js og
  // trainingDayCloseTrigger.js. Uden den svarer `beta`-stadiet false her og true
  // dér, saa traeningsskader ville taelle loebsdage mens styrt taalte kalenderdage
  // paa samme tidspunkt (CodeRabbit 21/9).
  const raceDayInjuries = await isTrainingTickPerRaceDayEnabled(supabase, { engineWrite: true });
  const gameDayByStage = raceDayInjuries
    ? await loadStageGameDays(supabase, race.id)
    : null;
  const injuryRows = incidentInjuryUpsertRows({
    incidents,
    todayStr: copenhagenDateString(),
    gameDayByStage,
    seasonId: raceDayInjuries ? (race.season_id ?? null) : null,
    seasonNumber,
    raceDayInjuries,
  });
  if (injuryRows.length) await dropFrozenAiInjuryRows({ supabase, rows: injuryRows }); // #8614: AI-hold faar ingen skader
  if (!injuryRows.length) return;

  // Udled `injured_until` af slut-loebsdagen (ÉT opslag for alle ramte ryttere).
  // Fail-safe: uden svar staar kalenderdags-fallbacken fra rækkebyggeren.
  const endGameDays = injuryRows.map((r) => r.injury_end_game_day).filter((n) => n != null);
  if (endGameDays.length) {
    const dateByGameDay = await resolveInjuryEndDates({
      supabase,
      seasonId: race.season_id,
      divisionId: race.league_division_id ?? null,
      endGameDays,
    });
    for (const row of injuryRows) {
      if (row.injury_end_game_day == null) continue;
      const dateStr = dateByGameDay.get(row.injury_end_game_day) ?? null;
      Object.assign(row, resolveIncidentInjuryEndDate(row, dateStr));
    }
  }
  const { error: injErr } = await supabase.from("rider_condition").upsert(injuryRows, { onConflict: "rider_id" });
  if (injErr) throw new Error(`rider_condition (incident injury): ${injErr.message}`);

  // #6740: manageren skal vide det. En rytter der kører i mål efter et hårdt styrt ser
  // ellers rask ud (Friis 16/10). Efter den bekræftede skrivning; en fejl her må aldrig
  // vælte etapen. notifyTeamOwner's 24t-dedup dækker en gen-kørsel af samme etape.
  try {
    await notifyRaceInjuries({ supabase, race, injuryRows, finishedRiderIds: injuryFinishedRiderIds(incidents) });
  } catch (err) {
    captureException(err, { tags: { flow: "race-run", stage: "injury-notice" }, raceId: race.id });
  }
}

// Sub-2 (#2770): persistér race_stage_passages (idempotent delete-then-insert
// pr. (race_id, stageNumbers i DENNE kørsel) — spejrer persistIncidents' mønster
// 1:1. Chunked insert (500/batch) — et stort felt × mange waypoints pr. etape
// kan let overstige typiske enkelt-insert-grænser. Data-gated (ikke v3-gated):
// kaldes for ALLE løb, men no-op'er naturligt når passageRows er tom (løb uden
// rutedata) — samme mønster som persistIncidents/persistStageMoments's tomme-
// liste-guard.
const PASSAGE_INSERT_CHUNK_SIZE = 500;
async function persistPassages({ supabase, race, passageRows, stageNumbers }) {
  if (!passageRows?.length) return;
  // #2974: samme utjekkede delete-før-insert som #2898. Fejler den tavst, lægger
  // chunk-insertet nedenfor de nye passager OVEN PÅ de gamle → dublerede
  // waypoints på etape-profilen. Abort FØR insert.
  const passageStages = [...new Set(stageNumbers)];
  const { error: deleteError } = await supabase
    .from("race_stage_passages")
    .delete()
    .eq("race_id", race.id)
    .in("stage_number", passageStages);
  if (deleteError) {
    const err = new Error(
      `race_stage_passages delete failed for race ${race.id} (stages ${passageStages.join(",")}) — ` +
        `aborting BEFORE insert to prevent duplicated passages: ${deleteError.message}`,
    );
    console.error(`  ⚠️  ${err.message}`);
    captureException(err, { tags: { flow: "race-run", stage: "passages-delete" }, raceId: race.id });
    throw err;
  }
  for (let i = 0; i < passageRows.length; i += PASSAGE_INSERT_CHUNK_SIZE) {
    const chunk = passageRows.slice(i, i + PASSAGE_INSERT_CHUNK_SIZE);
    const { error } = await supabase.from("race_stage_passages").insert(chunk);
    if (error) throw new Error(`race_stage_passages: ${error.message}`);
  }
}

// S6 (#2355): persistér race_stage_moments (idempotent delete-then-insert pr.
// (race_id, stageNumbers i DENNE kørsel) — spejler persistIncidents' mønster.
// KUN kaldt når v3=true OG moments ikke er tom (kald-stedets ansvar, samme som
// persistIncidents).
//
// GRACEFUL DEGRADATION (bevidst forskel fra persistIncidents' hårde throw):
// v3-scoring er ALLEREDE ON i prod (raceEngineFlag.js's note), så denne
// funktion begynder at kalde ind PRÆCIS når PR'en merges — FØR ejeren har nået
// at anvende migrationen manuelt (samme rækkefølge-problem S4 undgik ved at
// migrationen blev anvendt FØR v3 blev flippet). En fejl her må derfor ALDRIG
// vælte etape-afviklingen — log og fortsæt, samme "ærlig degradering"-regel
// som frontend-læsestien (RaceDetailPage's incidents-fetch).
async function persistStageMoments({ supabase, race, moments, stageNumbers }) {
  if (!moments?.length) return;
  try {
    const rows = moments.map((m) => ({
      race_id: race.id,
      stage_number: m.stage_number,
      moment_key: m.moment_key,
      params: m.params ?? {},
      significance: m.significance ?? 0,
      rider_ids: m.rider_ids ?? [],
      team_ids: m.team_ids ?? [],
    }));
    // #2974: tjek delete-fejlen FØR insertet. Funktionen degraderer bevidst
    // gracefully (catch'en nedenfor), men et TAVST fejlet delete er noget andet
    // end en degradering: så kører insertet alligevel og lægger momenterne OVEN
    // PÅ de gamle → dublerede why-momenter i etape-rapporten. Kastes fejlen i
    // stedet, rammer den catch'en og fladen degraderer som dokumenteret — til
    // INGEN nye momenter, ikke dobbelte.
    const { error: deleteError } = await supabase
      .from("race_stage_moments")
      .delete()
      .eq("race_id", race.id)
      .in("stage_number", [...new Set(stageNumbers)]);
    if (deleteError) throw deleteError;
    const { error } = await supabase.from("race_stage_moments").insert(rows);
    if (error) throw error;
  } catch (err) {
    // best-effort: why-rapporten er additiv pynt oven på resultatet — migrationen
    // (2026-07-16-race-v3-s6-why-moments.sql) applies manuelt EFTER merge, så
    // tabellen kan mangle i vinduet. Et fejlet moment-persist må ALDRIG vælte
    // selve løbs-finaliseringen; fladen degraderer til ingen momenter.
    console.warn(`  ⚠️  race_stage_moments persist failed for race ${race.id} (table may not be migrated yet — why-rapport degraderer til ingen momenter): ${err.message}`);
    captureException(err, { tags: { flow: "race-finalization", stage: "persist-stage-moments" }, raceId: race.id });
  }
}

// #2410 (event-log S1): persistér race_stage_timelines (idempotent delete-then-
// insert pr. (race_id, stageNumbers i DENNE kørsel) — spejler persistStageMoments'
// mønster 1:1, INKL. graceful degradation: migrationen (ny tabel, spiller-RLS)
// applies manuelt EFTER merge (#2642-rammer), så tabellen kan mangle i vinduet
// mellem merge og ejerens apply. En fejlet tidslinje-persist må ALDRIG vælte
// selve løbs-finaliseringen — kaldeSTEDETS ansvar (raceRunner.js) er allerede at
// kun kalde denne funktion når `timeline`-flaget er ON og timelines ikke er tom.
async function persistStageTimelines({ supabase, race, timelines, riderTracks = [], stageNumbers }) {
  if (!timelines?.length) return;
  try {
    // #8737: positionssporet skrives kun med kontakten rider_track_8737 = "on". Slukket
    // (eller fejlet opslag) har raekken praecis samme form som foer.
    const withTrack = await isRiderTrack8737Enabled(supabase);
    const trackByStage = new Map((riderTracks ?? []).map((t) => [t.stage_number, t.rider_track]));
    const rows = timelines.map((t) => ({
      race_id: race.id,
      stage_number: t.stage_number,
      timeline_version: t.timeline_version ?? 1,
      events: t.events ?? [],
      ...(withTrack ? { rider_track: trackByStage.get(t.stage_number) ?? null } : {}),
    }));
    // Samme "tjek delete-fejlen FØR insertet"-disciplin som persistStageMoments
    // (#2974): et TAVST fejlet delete efterfulgt af et insert ville dublere
    // tidslinjer for samme (race_id, stage_number) i stedet for at degradere
    // rent til "ingen tidslinje" via catch'en nedenfor.
    const { error: deleteError } = await supabase
      .from("race_stage_timelines")
      .delete()
      .eq("race_id", race.id)
      .in("stage_number", [...new Set(stageNumbers)]);
    if (deleteError) throw deleteError;
    let { error } = await supabase.from("race_stage_timelines").insert(rows);
    // #8737: mangler kolonnen (migrationen er ikke applied), gemmes tidslinjen uden sporet.
    if (error && withTrack && isMissingRiderTrackColumn(error)) {
      console.warn(`  ⚠️  race_stage_timelines.rider_track mangler for race ${race.id}; tidslinjen gemmes uden positionsspor`);
      ({ error } = await supabase.from("race_stage_timelines").insert(rows.map(({ rider_track: _dropped, ...row }) => row)));
    }
    if (error) throw error;
  } catch (err) {
    // best-effort: tidslinjen er additiv observation oven på resultatet (spec
    // §2.1) — en fejlet persist må ALDRIG vælte selve løbs-finaliseringen;
    // fladen degraderer til ingen tidslinje (samme regel som race_stage_moments).
    console.warn(`  ⚠️  race_stage_timelines persist failed for race ${race.id} (table may not be migrated yet — tidslinjen degraderer til ingen tidslinje): ${err.message}`);
    captureException(err, { tags: { flow: "race-finalization", stage: "persist-stage-timelines" }, raceId: race.id });
  }
}

// #3398 (Maiden Win Engine): career-firsts-detektion — samme grad af graceful
// degradation som persistStageMoments ovenfor (rider_career_events kan mangle i
// vinduet mellem merge og ejerens manuelle migration-apply, #2642-rammerne).
// detectCareerFirsts fanger allerede fejl PR. kandidat internt og returnerer
// altid et stats-objekt (aldrig en throw) — denne ydre try/catch er et ekstra
// sikkerhedslag mod uventede fejl FØR selve kandidat-loopet (fx en malformed
// resultRows-form), så en career-firsts-fejl under INGEN omstændigheder kan
// vælte selve løbs-finaliseringen.
async function runCareerFirstsDetection({ supabase, race, resultRows, stageNumbers, seasonNumber }) {
  if (!resultRows?.length) return;
  try {
    await detectCareerFirsts({ supabase, race, resultRows, stageNumbers, seasonNumber });
  } catch (err) {
    // best-effort: career-firsts-momenter er additiv pynt oven på resultatet —
    // migrationen (2026-08-05-3398-maiden-win-engine.sql) applies manuelt EFTER
    // merge, så tabellen kan mangle i vinduet. En fejl her må ALDRIG vælte
    // selve løbs-finaliseringen; fladen degraderer til ingen career-first-events.
    console.warn(`  ⚠️  career-firsts detection failed for race ${race.id} (table may not be migrated yet — degraderer til ingen career-first-events): ${err.message}`);
  }
}

// S4 (#1176): race_incidents bærer kun rider_id (samme mønster som
// race_results/persistIncidents ovenfor) — ét let riders-opslag før
// notifyDiscord, så buildRaceSimEmbed's DNF-linje kan vise navne uden selv at
// kende supabase. Fejlfri degradering: et opslags-problem giver rider_name=null
// i stedet for at vælte Discord-notifikationen (som selv er try/catch'et af
// kald-stederne).
async function enrichIncidentsForDiscord({ supabase, incidents }) {
  if (!incidents?.length) return [];
  const riderIds = [...new Set(incidents.map((inc) => inc.rider_id).filter(Boolean))];
  if (!riderIds.length) return incidents;
  const { data: riders } = await supabase.from("riders").select("id, firstname, lastname").in("id", riderIds);
  const nameById = new Map((riders || []).map((r) => [r.id, [r.firstname, r.lastname].filter(Boolean).join(" ") || null]));
  return incidents.map((inc) => ({ ...inc, rider_name: nameById.get(inc.rider_id) ?? null }));
}

/**
 * I/O-orchestrator: afvikl ét løb via motoren og skriv via den UÆNDREDE
 * applyRaceResults. Spejler pcmResultsImport's idempotens + efter-orkestrering.
 * Bør kun kaldes når RACE_ENGINE_V2_ENABLED er ON (se raceEngineFlag.js).
 */
export async function simulateRace({
  supabase,
  race,
  dryRun = false,
  applyRaceResults = applyRaceResultsShared,
  ensureSeasonStandings = async () => {},
  updateStandings = async () => {},
  // #5675 (CodeRabbit-fund, Y7-opfølgning): injectable som i simulateStageByIndex
  // — default læser den ægte refreshYouthStandings (youthStandings.js). Kaldt
  // lige efter applyRaceResults nedenfor, samme best-effort-garanti.
  refreshYouthStandings = refreshYouthStandingsShared,
  recomputeRaceDays = recomputeSeasonRaceDays,
  processBoardWeekend = processBoardWeekendFinalizationShared,
  notifyDiscord = null,
  notifyInApp = null,
  applyFatigue = applyRaceFatigue,
  // #3470: injectable, default læser race_stage_schedule.game_day + persisterer via
  // den ægte GT-hviledags-restitution (bit-identisk no-op når ingen game_day-huller).
  loadStageGameDays: loadStageGameDaysFn = loadStageGameDays,
  applyGrandTourRestDayFatigue: applyGrandTourRestDayFatigueFn = applyGrandTourRestDayFatigueShared,
  // #9357: injectable, default stempler/læser races.team_class_per_stage_9357 (kun etapeløb).
  resolveTeamClassPerStage = resolveTeamClassPerStage9357,
  // #2352 (Race v3 S1): injectable som de øvrige samarbejdspartnere ovenfor —
  // default læser den ægte kill-switch (app_config.race_engine_v3_scoring).
  checkV3Enabled = isRaceEngineV3ScoringEnabled,
  // #2410 (event-log S1): injectable, default læser den ægte kill-switch
  // (app_config.race_stage_timeline). flag-off → buildRaceResults kaldes med
  // timeline=false → INGEN ekstra DB-kald (samme mønster som checkV3Enabled).
  checkTimelineEnabled = isRaceStageTimelineEnabled,
  // #3855/#4707 (løbsmotor v4): injectable, default læser den ægte kill-switch
  // (app_config.race_engine_v4). flag-off → v4Engine=null → ingen dynamisk
  // import og ingen ekstra DB-kald (samme mønster som checkV3Enabled).
  checkV4Enabled = isRaceEngineV4Enabled,
  // #5955: injectable, default binder/læser races.engine_rules_revision (kun under v4).
  bindRulesRevision = bindRaceRulesRevision,
  // S3 (#2034): injectable, default læser race_stage_roles. Kun kaldt når v3=true
  // (se nedenfor) — undgår et unødvendigt DB-kald ved flag-off.
  loadStageRoleOverrides: loadStageRoleOverridesFn = loadStageRoleOverrides,
  // S5 (#2224): injectable peak-loadere + tq-resolver. Kun kaldt når v3=true.
  loadPeakPlans: loadPeakPlansFn = loadPeakPlans,
  loadStageDayOrdinals: loadStageDayOrdinalsFn = loadStageDayOrdinals,
  resolvePeakTrainingQualities: resolveTQsFn = resolvePeakTrainingQualities,
  // #8180: injectable, default stempler/læser races.peak_leadup_all_rows_8180. Kun kaldt når v3=true.
  resolvePeakLeadupAllRows8180: resolvePeakLeadupAllRowsFn = resolvePeakLeadupAllRows8180,
  // #9205: injectable, default aflyser et løb uden felt ved start.
  cancelEmptyRace = cancelEmptyRaceAtStart,
}) {
  if (!supabase?.from) throw new Error("supabase client required");
  if (!race?.id || !race?.season_id) throw new Error("race {id, season_id} required");
  // #5645: løbets trup (felt + præmievagt), se resolveRaceSquad.
  race = await resolveRaceSquad({ supabase, race });
  const trainingOwnsRecovery = await isTrainingConditionPerDateEnabled(supabase);

  // #1187 · race_days_completed FØR afviklingen — checkpoint-udgangspunkt for
  // board-weekend-wiring nedenfor. Defensiv: manglende række → null (ingen
  // checkpoint-evaluering, satisfaction opdateres stadig).
  const { data: seasonBefore } = await supabase
    .from("seasons")
    .select("id, number, status, race_days_completed, race_days_total")
    .eq("id", race.season_id)
    .maybeSingle();

  const stages = await loadStageProfiles(supabase, race.id);
  // #3470: hæft game_day på hver etape (kun meningsfuldt for etapeløb — endagsløb har
  // trivielt game_day-hul=0 uanset) FØR entrants/results bygges, UAFHÆNGIGT af v3.
  if (race.race_type === "stage_race") {
    await attachStageGameDays({ supabase, race, stages, loadStageGameDaysFn });
  }
  if (!stages.length) throw new Error(`No race_stage_profiles for race ${race.id} — run backfill`);

  if(trainingOwnsRecovery) {
    const {data:state,error:stateError}=await supabase.from('races').select('finalize_state').eq('id',race.id).maybeSingle();
    if(stateError) throw new Error(`race recovery hold: ${stateError.message}`);
    if(state?.finalize_state?.condition_recovery_hold) throw new Error('Race is held for reviewed historical recovery');
    if(stages.length>1) {
      const schedule=await fetchAllRows(()=>supabase.from('race_stage_schedule').select('stage_number,scheduled_at').eq('race_id',race.id).order('stage_number'));
      const byStage=new Map((schedule??[]).map(row=>[Number(row.stage_number),row]));
      const dates=new Set();
      for(const stage of stages) {
        const row=byStage.get(stage.stage_number||1);
        if(!row?.scheduled_at||!Number.isFinite(Date.parse(row.scheduled_at))) throw new Error('Normalized full simulation requires a single canonical date; use recorded-load recovery for historical dates');
        dates.add(copenhagenDateString(new Date(row.scheduled_at)));
      }
      if(byStage.size!==stages.length||dates.size!==1) throw new Error('Normalized full simulation requires a single canonical date; use recorded-load recovery for historical dates');
      // #6984: under condition_model_v2 bygger fuld-simuleringen alle etaper før nogen
      // belastning er registreret, så B2 (træthed mellem dagens etaper) og sæsonens
      // løbsdage (B3) ville blive regnet forkert for etape 2+. Fail-closed: kun etape
      // for etape, der regner begge korrekt. Endagsløb er uberørte. Læses FØR bindingen.
      if(await isConditionModelV2Enabled(supabase)) throw new Error('condition_model_v2: multi-stage full simulation is not supported; run the race stage by stage');
    }
  }

  const droppedAtStart = []; // #6740: beskeden sendes efter result-skrivningen nedenfor
  const entrants = await loadEntrantsForRace({
    supabase, race, stages, persist: !dryRun, onTeamsDropped: (ids) => droppedAtStart.push(...ids),
  });
  if (!entrants.length) {
    // #9205 / #6490: samme aflysning som simulateStageByIndex' etape 1.
    if (!dryRun && await cancelEmptyRace({ supabase, race, now: new Date() })) {
      return { cancelled: true, rowsImported: 0, rows: 0, entrants: 0, stages: stages.length };
    }
    throw new Error(`No start list for race ${race.id}`);
  }
  // #7737 (foer taending): den fulde kørsel har hverken genoptagelse af et afbrudt tryk eller
  // motorens rekonstruktion af en stemplet rytters tilstand. Fail-closed som ved flere etaper
  // under condition_model_v2: kør løbet etape for etape, som håndterer begge.
  if (trainingOwnsRecovery) {
    const start = await loadStageStartAt({ supabase, raceId: race.id, stageNumber: firstStageNumber(stages) });
    const tickDate = copenhagenDateString(start?.now ?? new Date());
    const ids = entrants.map((e) => e.rider_id);
    let stamped = 0;
    for (let i = 0; i < ids.length; i += SUPABASE_IN_CHUNK_SIZE) {
      stamped += (await loadTrainNowInstantRiderIds({ supabase, tickDate, riderIds: ids.slice(i, i + SUPABASE_IN_CHUNK_SIZE) })).size;
    }
    if (stamped) throw new Error('train-now instant: full simulation is not supported for riders who pressed Train now; run the race stage by stage');
  }

  const racePoints = await loadRacePoints(supabase, race.race_class);
  const pointsLookup = buildRacePointsLookup({ racePoints, raceType: race.race_type });

  // #2352: kill-switch læst ÉN gang pr. afvikling — hele løbet simuleres med
  // samme v3-tilstand (ingen mid-race-flip).
  const v3 = await checkV3Enabled(supabase);
  // #2410: samme engangs-læsning som v3 ovenfor, UAFHÆNGIGT flag.
  const timelineEnabled = await checkTimelineEnabled(supabase);
  // #3855/#4707: samme engangs-læsning — hele løbet afvikles med samme motor.
  const { v4Engine: resolvedV4Engine, teamOrderRows } = await resolveRaceEngineV4({ supabase, race, checkV4Enabled });
  // #5955: helt-løb-stien afvikler løbet fra start, så den ER første claim
  // (bindRaceRulesRevision afviser selv et allerede startet løb). Kun under v4.
  const rulesRevision = resolvedV4Engine
    ? await bindRulesRevision({ supabase, race, firstStageClaim: true, dryRun })
    : LEGACY_RULES_REVISION;
  // #7726 og #7730: bindes samme sted som revisionen, og et stemplet loeb koerer faerdigt paa sine regler.
  const ittEngine = await bindIttNoDayRoll7726({ supabase, race, v4Engine: resolvedV4Engine, rulesRevision, firstStageClaim: true, dryRun });
  const chaseEngine = await bindTeamChase7730({ supabase, race, v4Engine: ittEngine, rulesRevision, firstStageClaim: true, dryRun });
  const huntBoundEngine = await bindJerseyHunt7855({ supabase, race, v4Engine: chaseEngine, rulesRevision, firstStageClaim: true, dryRun }); // #7855
  const capBoundEngine = await bindDescentRegroupCap7644({ supabase, race, v4Engine: huntBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #7644 startstempel
  const letGoBoundEngine = await bindLetGoOrder7557({ supabase, race, v4Engine: capBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #7557
  const selectionBoundEngine = await bindHillySelection8799({ supabase, race, v4Engine: letGoBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #8799
  const longAttackBoundEngine = await bindLongAttack7884({ supabase, race, v4Engine: selectionBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #8828 startstempel
  const holdBoundEngine = await bindBreakawayHold6912({ supabase, race, v4Engine: longAttackBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #6912 startstempel
  const captainBoundEngine = await captainBunchSprint9895Rule.bind({ supabase, race, v4Engine: holdBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #9895 startstempel
  const ownRaceBoundEngine = await helperIfCaptainDropped5574Rule.bind({ supabase, race, v4Engine: captainBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #5574 startstempel
  const v4Engine = await withRaceTimeLimitFatigue7715({ supabase, race, v4Engine: ownRaceBoundEngine, rulesRevision, firstStageClaim: true, dryRun }); // #7715
  // #9357: holdklassementets regel stemples samme sted, uanset motorversion. Kun etapeloeb.
  const teamClassPerStage = await resolveTeamClassPerStage({ supabase, race, firstStageClaim: true, dryRun });
  if (v4Engine) await applyRouteProfileHills({ supabase, raceId: race.id, stages, rulesRevision }); // #7290: kun s5_profiles_v3 + flaget
  // S3 (#2034): overrides hentes KUN når v3=true — v3=false undgår DB-kaldet helt
  // og buildRaceResults modtager undefined, hvilket garanterer bit-identisk flag-off.
  const stageRoleOverrides = v3 ? await loadStageRoleOverridesFn({ supabase, raceId: race.id }) : undefined;
  // S5 (#2224): peak-kontekst hæftes på stages + entrants KUN når v3=true → flag-off
  // undgår begge DB-kald og buildRaceResults ser ingen peak-felter (bit-identisk).
  // #8180: helt-løb-stien ER første claim (stemplet afviser selv et startet løb).
  const peakLeadupAllRows = v3 && await resolvePeakLeadupAllRowsFn({ supabase, race, firstStageClaim: true, dryRun }) === true;
  if (v3) await attachPeakContext({ supabase, race, stages, entrants, loadPeakPlansFn, loadStageDayOrdinalsFn, resolveTQsFn, peakLeadupAllRows });

  // #6984: incidents/timelines er `let`: medicin-skridtet efter frysningen (se nedenfor) erstatter dem.
  const engineInputRecorder = dryRun ? null : createEngineInputRecorder({ raceId: race.id }); // #1857
  let { resultRows, passageRows, runs, incidents, moments, timelines, riderTracks } = buildRaceResults({ race, stages, entrants, pointsLookup, v3, stageRoleOverrides, timeline: timelineEnabled, v4Engine, teamOrderRows, trainingOwnsRecovery, rulesRevision, engineInputRecorder, teamClassPerStage });

  // Dry-run-preview (#1102 runtime-wiring): alt loades og beregnes som ved en
  // ægte afvikling, men INTET skrives — admin kan inspicere udfaldet før flip.
  if (dryRun) {
    const stageWinners = resultRows
      .filter((r) => r.result_type === "stage" && r.rank === 1)
      .map((r) => ({ stage: r.stage_number, rider: r.rider_name }));
    const gcPodium = resultRows
      .filter((r) => r.result_type === "gc" && r.rank <= 3)
      .sort((a, b) => a.rank - b.rank)
      .map((r) => ({ rank: r.rank, rider: r.rider_name }));
    return {
      dryRun: true,
      rows: resultRows.length, stages: stages.length, entrants: entrants.length,
      stageWinners, gcPodium,
    };
  }

  // #3022 (afløser #2898's separate delete-tjek her): delete-af-berørte-etaper +
  // insert køres nu ATOMISK i ÉN DB-transaktion via applyRaceResults' interne
  // apply_race_results_batch-RPC-kald (stageNumbers sat → RPC-branch, se
  // raceResultsEngine.js). #2898's pointe (en fejlet delete må IKKE lade et
  // insert køre oven på de gamle rækker) er dermed en Postgres-transaktions-
  // garanti i stedet for en JS-level check-og-abort — strengere: den lukker
  // OGSÅ crash-mellem-de-to-kald-vinduet (#3022 fejlmode B), som #2898 ikke
  // dækkede. Idempotent PR. ETAPE uændret: kun de etaper denne afvikling faktisk
  // dækker slettes, så en gen-afvikling ikke wiper andre etaper.
  const stagesInRun = [...new Set(resultRows.map((r) => r.stage_number))];

  if (trainingOwnsRecovery) {
    await freezeConditionLoadSnapshots({supabase,race,runs,stages,v3,stageRoleOverrides,v4Engine,teamOrderRows,rulesRevision});
    ({ incidents, timelines } = applyFrozenMedical({ race, runs, incidents, timelines }));
    await persistRuns({supabase,race,runs});
    for(const run of runs) {
      await applyFatigue({supabase,raceId:race.id,stageNumber:run.stage_number,
        riderIds:run.entrant_snapshot,loadSnapshot:run.condition_load_snapshot,
        profileType:stages.find(stage=>(stage.stage_number||1)===run.stage_number)?.profile_type,...v4RulesRevisionArg(rulesRevision)});
    }
  }

  const applied = await applyRaceResults({
    supabase,
    race: { ...race },
    resultRows,
    stageNumbers: stagesInRun,
    ensureSeasonStandings,
    updateStandings,
  });
  await persistEngineInputSnapshots({ supabase, race, recorder: engineInputRecorder }); // #1857: først efter committede resultater; kaster aldrig
  await sendDidNotStartNotices({ supabase, race, teamIds: droppedAtStart });

  // #5675 (CodeRabbit-fund, Y7-opfølgning): ungdomsstillingen genberegnes samme
  // sted som seniorstillingen ovenfor — denne heldags-/endagsløbs-sti
  // (simulateRace) kalder IKKE simulateStageByIndex, så uden dette kald ville
  // et endagsungdomsløb aldrig genberegne youth_season_standings. Kun for
  // ungdomsløb (squad u23/junior) — no-op for seniorløb. Egen try/catch: en
  // fejl må aldrig vælte afviklingen, og retter sig selv ved næste løb/recompute
  // (samme best-effort-garanti som refreshRankingMatviewsSafe nedenfor).
  if (isYouthSquad(race.squad)) {
    try {
      await refreshYouthStandings({ supabase, race, captureExceptionFn: captureException });
    } catch (err) {
      console.error(`  ⚠️  youth standings refresh failed after race ${race.id} — finalization continues, standings will self-heal on next recompute: ${err.message}`);
      captureException(err, { tags: { flow: "race-run", stage: "youth-standings-refresh" }, raceId: race.id });
    }
  }

  // #3193: refresh rangliste-matviews (rider_rankings_mv, team_standings_ext_mv,
  // team_race_points_mv, global_rank_mv) LIGE EFTER season_standings er opdateret
  // — IKKE efter processBoardWeekend/notifyDiscord/notifyInApp nedenfor. Diagnose
  // (execute_sql mod prod 3/8, se PR-beskrivelsen): season_standings.total_points
  // er live (/standings læser den direkte), mens Global Rank læser global_rank_mv
  // (periodisk snapshot). Refresh lå tidligere HELT SIDST i denne funktion, efter
  // board-weekend-beregning + en ekstern Discord-webhook-kald + in-app-notifikation
  // — alt sammen best-effort-arbejde der intet har med selve refresh'en at gøre,
  // men som forlængede vinduet hvor /standings viste friske tal og Global Rank
  // stadig viste løbets FØR-tilstand. Flyttet hertil skærer det vindue ned til
  // selve REFRESH-statements' egen eksekveringstid. Best-effort (resultaterne ER
  // allerede skrevet) — en refresh-fejl må ikke vælte afviklingen.
  await requestRankingMatviewRefresh(supabase, { captureExceptionFn: captureException });

  if (!trainingOwnsRecovery) await persistRuns({ supabase, race, runs });
  // Sub-2 (#2770): passage-detalje — data-gated (ikke v3-gated), no-op'er selv
  // ved tom liste (legacy-løb uden rutedata). Scopet til DENNE afviklings etaper
  // (stagesInRun), samme mønster som race_results-deleten ovenfor.
  if (passageRows.length) {
    await persistPassages({ supabase, race, passageRows, stageNumbers: stagesInRun });
  }
  // S4 (#1176): KUN når v3 ELLER v4 (#4879 — buildRaceResults returnerer
  // incidents=[] når hverken v3-scoring eller v4-motoren kørte, så dette
  // no-op'er uden DB-kald; persistIncidents selv guard'er på tom liste).
  // Uden v4-grenen ville motorens uheldstrappe og tidsgrænse forsvinde i
  // persisteringen, og loadAbandonedRiderIds ville ikke have noget at læse.
  if ((v3 || v4Engine) && incidents.length) {
    await persistIncidents({ supabase, race, incidents, stageNumbers: stages.map((s) => s.stage_number || 1), seasonNumber: seasonBefore?.number });
  }
  // S6 (#2355): why-rapport-momenter — samme gate som incidents.
  if ((v3 || v4Engine) && moments.length) {
    await persistStageMoments({ supabase, race, moments, stageNumbers: stages.map((s) => s.stage_number || 1) });
  }
  // #2410 (event-log S1): tidslinjer — UAFHÆNGIGT af v3 (egen flag-gate:
  // timelineEnabled). persistStageTimelines selv guard'er på tom liste, men
  // tjekket her undgår funktionskaldet helt ved flag-off (INGEN ekstra DB-kald).
  if (timelineEnabled && timelines.length) {
    await persistStageTimelines({ supabase, race, timelines, riderTracks, stageNumbers: stages.map((s) => s.stage_number || 1) });
  }
  // #3398 (Maiden Win Engine): career-firsts — UAFHÆNGIG af v3 (læser kun
  // result_type/rank/rider_id/team_id, som ALLE løb altid skriver til
  // resultRows). Samme stageNumbers-scoping som incidents/moments ovenfor.
  await runCareerFirstsDetection({
    supabase, race, resultRows,
    stageNumbers: stages.map((s) => s.stage_number || 1),
    seasonNumber: seasonBefore?.number ?? null,
  });
  // #1099 (omdømme): samme placering, scoping og best-effort-kontrakt som
  // career-firsts ovenfor. Flaget læses inde i hook'en — med default `off`
  // returnerer den før motoren og skriver INTET.
  await runReputationDetectionSafe({
    supabase, race, resultRows,
    stageNumbers: stages.map((s) => s.stage_number || 1),
    seasonNumber: seasonBefore?.number ?? null,
  });
  // #2898: race_results er allerede skrevet på dette tidspunkt — recovery-logikken
  // (fx den stage-scheduler-baserede retry-sti #2878) læner sig på at status='completed'
  // er pålideligt sat. Et tavst-fejlet update ville efterlade løbet stående som
  // "ikke afviklet" trods skrevne resultater → et gen-forsøg ville forsøge at
  // afvikle igen oven på allerede skrevne race_results. Tjek + kast.
  const { error: statusError } = await supabase.from("races").update({ status: "completed" }).eq("id", race.id);
  if (statusError) {
    const err = new Error(
      `Failed to mark race ${race.id} as completed after results were persisted — results ARE written, ` +
        `only the status flag failed: ${statusError.message}`,
    );
    console.error(`  ⚠️  ${err.message}`);
    captureException(err, { tags: { flow: "race-run", stage: "race-status-completed" }, raceId: race.id });
    throw err;
  }
  // #6278: kerne-rejsens milepæl, efter commit. Fire-and-forget, kaster aldrig.
  recordFirstRaceWithOwnSquadInBackground({ supabase, race, resultRows });

  // #1995: løbet er finaliseret → flush parkerede holdskifter for deltagerne.
  await flushDeferredTransfersSafe({ supabase, race });
  await executePendingReleasesSafe({ supabase, race }); // #8153
  // #4423: løbet er finaliseret → flush udskudte akademi-optagelser for deltagerne.
  await flushDeferredAcademySigningsSafe({ supabase, race });

  // #1306 spec 6.4: løbsdage bygger træthed — én batch pr. simuleret etape, kun ved
  // persist (dry-run returnerer allerede ovenfor). Fejl sluges: træthed er additiv
  // berigelse; et upsert-problem må ikke vælte finalization (mirror B2-beslutningen
  // for condition-berigelse i loadEntrantsForRace).
  const riderIds = entrants.map((e) => e.rider_id);
  const recoveryAbilityByRider = new Map(entrants.map((e) => [e.rider_id, e.abilities?.recovery]));
  // #3470: samme rækkefølge + samme game_day-hul-udledning som fatigueSeqById ovenfor
  // (restDaysBeforeEachStage(stagesSorted)) — persisteringen HER skal matche det
  // simuleringen allerede regnede med, ikke en uafhængig genberegning.
  const persistStagesSorted = [...stages].sort((a, b) => (a.stage_number || 1) - (b.stage_number || 1));
  const persistRestDaysBefore = restDaysBeforeEachStage(persistStagesSorted);
  for (let i = 0; i < persistStagesSorted.length; i++) {
    if (trainingOwnsRecovery) continue; // Durable normalized loads preceded results.
    const stage = persistStagesSorted[i];
    // #3470: eksplicit hviledags-restitution FØR denne etapes belastning skrives, hvis
    // der er et game_day-hul til FORRIGE etape (GT-rest-dag). Fejl sluges (samme mønster
    // som applyFatigue nedenfor) — restitutionen er additiv berigelse, ikke kritisk sti.
    if (!trainingOwnsRecovery && persistRestDaysBefore[i] > 0) {
      try {
        await applyGrandTourRestDayFatigueFn({
          supabase, riderIds, restDays: persistRestDaysBefore[i], recoveryAbilityByRider,
        });
      } catch (err) {
        console.error(`  ⚠️  GT hviledags-restitution fejlede (etape ${stage.stage_number}, ${persistRestDaysBefore[i]} hviledage): ${err.message}`);
        captureException(err, { tags: { flow: "race-run", stage: "gt-rest-day-fatigue" }, raceId: race.id, stageNumber: stage.stage_number });
      }
    }
    try {
      // S3 (#2034): denne etapes effort pr. rytter (kun når v3=true) ganger
      // dagens fatigue-load — se raceFatigue.applyRaceFatigue's jsdoc.
      // #5580 (M1 punkt 7): kørte v4, er trætheden bygget på SAMME effort som
      // motoren (ordren vinder). v3-stien er uændret.
      const fatigueStageNumber = stage.stage_number || 1;
      const effortByRider = !v3
        ? null
        : v4Engine
          ? resolvedEffortByRiderForStage(stageRoleOverrides, fatigueStageNumber, orderEffortByRiderForStage(teamOrderRows, fatigueStageNumber))
          : effortByRiderForStage(stageRoleOverrides, fatigueStageNumber);
      const fatigueRiderIds = trainingOwnsRecovery
        ? runs.find(run => run.stage_number === fatigueStageNumber)?.entrant_snapshot
        : riderIds;
      if (!Array.isArray(fatigueRiderIds)) throw new Error('Actual stage start field required for normalized race load');
      await applyFatigue({ supabase, riderIds: fatigueRiderIds, profileType: stage.profile_type, effortByRider, raceId: race.id, stageNumber: fatigueStageNumber, ...v4RulesRevisionArg(rulesRevision) });
    } catch (err) {
      // #2389 A2: en fejlet fatigue-skrivning lader træthed drive ud af sync — capture.
      console.error(`  ⚠️  race fatigue upsert failed (stage ${stage.stage_number}, ${stage.profile_type}): ${err.message}`);
      captureException(err, { tags: { flow: "race-run", stage: "fatigue-upsert" }, raceId: race.id, stageNumber: stage.stage_number });
      if (trainingOwnsRecovery) throw err;
    }
  }

  const newRaceDaysCompleted = await recomputeRaceDays({ supabase, seasonId: race.season_id });

  // #1187 · Løbende bestyrelses-tilfredshed efter afviklet løb. Fejl må ikke
  // vælte afviklingen — resultaterne ER allerede skrevet.
  if (seasonBefore?.id) {
    try {
      await processBoardWeekend({
        supabase,
        season: {
          ...seasonBefore,
          race_days_completed: Number.isFinite(Number(newRaceDaysCompleted))
            ? newRaceDaysCompleted
            : seasonBefore.race_days_completed,
        },
        previousRaceDaysCompleted: seasonBefore.race_days_completed ?? null,
        // #3144 · league_division_id med, så weekend-financen kun skriver et
        // race-mærket board_satisfaction_events-row for hold i løbets EGEN
        // pulje (ellers "reagerer" andre divisioners boards på dette løb).
        race: { id: race.id, name: race.name, league_division_id: race.league_division_id ?? null, squad: race.squad ?? "senior" },
      });
    } catch (error) {
      // #2389 A2: fanger fejl FØR processBoardWeekends interne captures (fx
      // forudsætnings-queries) — de nåede aldrig Sentry.
      console.error("  ⚠️  board weekend update failed after race simulation:", error.message);
      captureException(error, { tags: { flow: "race-run", stage: "board-weekend" }, raceId: race.id });
    }
  }

  if (notifyDiscord) {
    try {
      // S4 (#1176): incidents er allerede HELE løbets (buildRaceResults, ingen
      // stage-filtrering her, modsat stage-by-stage-stien nedenfor) — intet
      // ekstra DB-kald nødvendigt ud over navne-opslaget.
      const incidentsForDiscord = v3 ? await enrichIncidentsForDiscord({ supabase, incidents }) : [];
      await notifyDiscord({ race, resultRows, incidents: incidentsForDiscord });
    } catch {
      // best-effort: Discord-fejl må ikke vælte afviklingen; sendWebhook capturer selv
      // persistente 4xx-routing-fejl (#2395), så en tavs slugning her er bevidst.
    }
  }

  // #1952 · In-app resultat-notifikation til hver deltagende menneske-manager.
  // Samme fejl-isolation som Discord: en notif-fejl må ikke vælte afviklingen.
  if (notifyInApp) {
    try {
      await notifyInApp({ race });
    } catch {
      // best-effort: in-app notif-fejl må ikke vælte afviklingen; notificationService
      // capturer internt (#2394), så en tavs slugning her er bevidst (#2395).
    }
  }

  // #3193: matview-refresh flyttet tidligere i funktionen (lige efter
  // applyRaceResults/updateStandings, se kommentaren der) — ingen dublet-kald her.

  return {
    rowsImported: applied.rowsImported,
    rows: resultRows.length,
    stages: stages.length,
    entrants: entrants.length,
    runs: runs.length,
  };
}

// ── #2072: stage-by-stage klassements-akkumulering ────────────────────────────

// Persisterede etaperækker fra tidligere etaper — SSOT for klassementerne.
// Range-pagineret (startfelter på 100-200 ryttere × mange etaper overstiger
// PostgREST's 1000-cap). Defensivt client-side-filter oveni query-filtrene:
// akkumuleringen må KUN se 'stage'-rækker fra FØR dagens etape.
async function loadPriorStageRows({ supabase, raceId, beforeStageNumber }) {
  const { data, error } = await fetchAllPaged(() =>
    supabase
      .from("race_results")
      // Sub-2 (#2770): passage-aggregater med — accumulateStageRows (Task 4)
      // bruger dem (når non-null) i stedet for classPointsForRank-heuristikken.
      .select("stage_number, result_type, rank, rider_id, team_id, finish_time, sprint_points, kom_points, bonus_seconds")
      .eq("race_id", raceId)
      .eq("result_type", "stage")
      .lt("stage_number", beforeStageNumber)
      .order("id", { ascending: true })
  );
  if (error) throw new Error(`race_results (prior stages): ${error.message}`);
  return (data || []).filter(
    (r) => r.result_type === "stage" && (r.stage_number || 1) < beforeStageNumber && r.rider_id
  );
}

/**
 * #2072-kerne (etapeløb, stage-by-stage): simulér PRÆCIS dagens etape og AKKUMULÉR
 * klassementerne (GC/point/bjerg/ungdom/hold) fra de persisterede race_results-
 * etaperækker + dagens resultat. Slut-GC og alle klassementer er dermed ALTID
 * summen af de publicerede etape-gaps — aldrig en frisk re-simulation med dagens
 * felt/form/træthed (rod-årsagen bag Vuelta Burgalesa: etape-resultater og slut-GC
 * kom fra 4-5 forskellige simulationer, og spillerne kunne regne modstriden ud).
 *
 * Træthed: dagens sim kører på rytterens NUVÆRENDE rider_condition.fatigue — den
 * indeholder allerede tidligere etapers belastning (applyRaceFatigue efter hver
 * etape) plus evt. restitution mellem etapedage. stageEnteringFatigues-re-
 * akkumulering oveni ville dobbelt-tælle de kørte etaper (del af #2072).
 *
 * Feltændringer håndteres af data-formen selv: en rytter der forlod feltet
 * (solgt/slettet/udlånt) beholder sine persisterede etaperækker og præmier, men
 * mangler en etape → udgår af klassementerne (filterCompletedEntrants).
 *
 * priorStageRows injiceres af kalderen (I/O adskilt fra beregning — testbar kerne).
 * Ren + deterministisk givet (race.id, stagesSorted, entrants, priorStageRows).
 *
 * @param {boolean} [v3=false]  Race v3 S1 (#2352) — se buildRaceResults' jsdoc.
 * @param {Map} [stageRoleOverrides]  S3 (#2034) — se buildRaceResults' jsdoc. KUN
 *   anvendt når v3=true; her nok med DENNE etapes overrides (ingen fatigue-
 *   akkumulering sker i denne funktion, i modsætning til buildRaceResults).
 * @returns {{ resultRows, passageRows, runs, incidents, moments, timelines }}  alle rækker bærer stage_number = dagens
 *   etape, så apply_stage_result-RPC'ens idempotente delete-then-insert dækker dem.
 *   incidents: S4 (#1176) — dagens rollIncidents-output, stemplet med stage_number.
 *   ALTID [] når v3=false. Abandon-eksklusion af DENNE etapes felt (rytteren styrtede
 *   på en TIDLIGERE etape) er kald-stedets ansvar (simulateStageByIndex filtrerer
 *   `entrants` FØR denne funktion kaldes — se loadAbandonedRiderIds).
 *   moments: S6 (#2355) — dagens extractStageMoments-output, stemplet med
 *   stage_number. ALTID [] når v3=false.
 *   passageRows: Sub-2 (#2770) — dagens race_stage_passages-kompatible rækker,
 *   stemplet med stage_number. ALTID [] når etapen ikke har rutedata (data-gated,
 *   ikke v3-gated — se buildRaceResults' tilsvarende note).
 *   timelines: #2410 (event-log S1) — dagens buildStageTimeline-output som ét
 *   {stage_number, timeline_version, events}-element. ALTID [] når `timeline`=false
 *   (flag `race_stage_timeline`) — UAFHÆNGIGT af v3, se buildRaceResults' note.
 * @param {boolean} [timeline=false]  #2410 — se buildRaceResults' jsdoc.
 * @param {object|null} [v4Engine=null]  #3855/#4707 (flag `race_engine_v4`) — se
 *   buildRaceResults' jsdoc. Her ligger kill-switchen: hver etape-invokation
 *   læser flaget forfra, så etape 1 kan være skrevet af v4 og etape 2 af v3.
 *   Klassementet akkumuleres fra race_results og er ligeglad med hvilken motor
 *   der skrev den enkelte etape.
 * @param {Array} [teamOrderRows=[]]  #3855 — se buildRaceResults' jsdoc.
 */
export function buildStageRowsAccumulated({ race, stagesSorted, stageIndex, entrants = [], pointsLookup = {}, priorStageRows = [], v3 = false, stageRoleOverrides, timeline = false, v4Engine = null, teamOrderRows = [], rulesRevision = "legacy", engineInputRecorder = null, teamClassPerStage = false }) {
  if (!race?.id) throw new Error("race.id required");
  if (!stagesSorted?.length) throw new Error("no stage profiles");
  if (!entrants.length) throw new Error("no entrants");
  const thisStage = stagesSorted[stageIndex];
  if (!thisStage) throw new Error(`stageIndex ${stageIndex} out of range`);
  const stageNumber = thisStage.stage_number || stageIndex + 1;
  const isFinal = stageIndex === stagesSorted.length - 1;

  const byId = new Map();
  const teamNameByTeam = new Map();
  for (const e of entrants) {
    byId.set(e.rider_id, e);
    if (e?.team_id != null && e?.team_name != null && !teamNameByTeam.has(e.team_id)) {
      teamNameByTeam.set(e.team_id, e.team_name);
    }
  }

  const resultRows = [];
  // Sub-2 (#2770): passage-detalje-rækker for DENNE etape (race_stage_passages).
  const passageRows = [];
  const { pushIndiv, pushTeam } = makeResultRowPushers({ race, byId, teamNameByTeam, pointsLookup, resultRows });

  // S3 (#2034): denne etapes race_stage_roles-overrides — KUN opslået/anvendt når
  // v3=true (flag-off skal forblive bit-identisk, jf. buildRaceResults' note).
  // #5223: hold-niveau-sammenfletning, se buildRaceResults' tilsvarende note —
  // det er DENNE sti (stage-scheduler → simulateStageByIndex) Sentry
  // CYCLINGZONE-5Z kom fra. `stageResolved.entrants` er index-parallel med
  // `entrants`.
  const overridesForStage = v3 ? stageRoleOverrides?.get(stageNumber) : undefined;
  // #5580 (M1 punkt 6): se buildRaceResults' tilsvarende note (kun v4).
  const orderEffortByRider = v4Engine ? orderEffortByRiderForStage(teamOrderRows, stageNumber) : null;
  const stageResolved = v3 ? resolveStageEntrants(entrants, overridesForStage, { orderEffortByRider }) : null;
  if (stageResolved?.conflicts.length) {
    reportStageRoleConflicts({ raceId: race.id, stageNumber, conflicts: stageResolved.conflicts });
  }
  const simEntrants = entrants.map((e, idx) => {
    const resolved = v3 ? stageResolved.entrants[idx] : null;
    return {
      rider_id: e.rider_id,
      team_id: e.team_id,
      abilities: e.abilities,
      ...(e.form != null ? { form: e.form } : {}),
      fatigue: Math.max(0, Math.min(100, Number(e.fatigue) || 0)),
      ...(v3
        ? (resolved.race_role ? { race_role: resolved.race_role } : {})
        : (e.race_role ? { race_role: e.race_role } : {})),
      ...(v3 ? { effort: resolved.effort } : {}),
      // S5 (#2224): peak-vinduer + tq — se buildRaceResults' tilsvarende note.
      ...(v3 && e.peakWindows?.length
        ? { peakWindows: e.peakWindows }
        : {}),
      // #5571: se buildRaceResults' tilsvarende note (kun v4).
      ...(v4Engine && e.team_is_ai === true ? { team_is_ai: true } : {}),
    };
  });

  // S5 (#2224): peak-input-signatur til checksum (bagudkompatibel når tom).
  const peakInputs = v3 ? serializePeakInputs(simEntrants) : [];

  // #3855/#4707: se buildRaceResults' note — v3 seeder på heltallet, v4 på strengen.
  const seedInput = raceSeedInput(race.id, stageNumber);
  const seed = stableSeed(seedInput);
  // #5914: troejefoererne FOER dagens etape, fra de persisterede etaperaekker
  // (samme akkumulering som klassementerne nedenfor). Etape 1 = ingen foerer.
  const jerseyLeaders = v4Engine && priorStageRows.length
    ? (() => {
      const priorComps = accumulateStageRows({
        stageRows: priorStageRows,
        profileTypeByStage: new Map(stagesSorted.map((s) => [s.stage_number || 1, s.profile_type])),
      });
      return jerseyLeadersFromComps(simEntrants, priorComps.pointsComp, priorComps.komComp, komHunterOpts(rulesRevision));
    })()
    : null;
  // #5978: klassementet FOER etapen, kun under orders_gc_v1 ([] = 1. etape, null = mangler); legacy-kaldet er uændret.
  const priorGcAcc = v4Engine && isOrdersGcRulesRevision(rulesRevision) && stageIndex > 0 && priorStageRows.length ? accumulateStageRows({ stageRows: priorStageRows }) : null;
  const gcStandings = v4Engine && isOrdersGcRulesRevision(rulesRevision) ? (stageIndex === 0 ? [] : priorGcAcc ? rankByCumTimeAsc(filterCompletedEntrants(simEntrants, priorGcAcc.stagesByRider, priorGcAcc.stageNumbers), priorGcAcc.cumTime, priorGcAcc.posSum) : null) : undefined;
  // Motorvalget (#3855/#4707) — se buildRaceResults' tilsvarende note.
  // #1857: se buildRaceResults' tilsvarende note.
  let v4StageResult = null; // #8737: kun til riderTrackOf, se nedenfor
  const { ranked, incidents, timeline: v4Timeline = null, passages: v4Passages = null, v4Output: v4StageOutput = null, efforts: v4StageEfforts = null } = runRecordedEngineCall(engineInputRecorder, { stageNumber, engine: v4Engine ? "v4" : "v3", engineVersion: v4Engine ? ENGINE_VERSION_V4 : (v3 ? ENGINE_VERSION_V3 : ENGINE_VERSION), rulesRevision, seedInput, formPeaksOff: v4Engine?.formPeaks === false }, v4Engine
    ? { entrants: simEntrants, stageProfile: thisStage, seedString: seedInput, stageNumber, teamOrderRows, isStageRace: true, raceStages: stagesSorted, squad: raceSquadOf(race), jerseyLeaders, ...v4RulesRevisionArg(rulesRevision), ...(gcStandings !== undefined ? { gcStandings } : {}), ...v4DayForm6649Arg(v4Engine, rulesRevision), ...v4DayWords7725Arg(v4Engine, rulesRevision), ...v4IttNoDayRoll7726Arg(v4Engine, rulesRevision), ...v4TeamChase7730Arg(v4Engine, rulesRevision), ...v4JerseyHunt7855Arg(v4Engine, rulesRevision), ...v4QueenStageGap7236Arg(v4Engine, rulesRevision), ...v4StagePlanDroppedFront7635Arg(v4Engine, rulesRevision), ...v4DescentRegroupCap7644Arg(v4Engine, rulesRevision), ...v4SplitAttackCause7640Arg(v4Engine, rulesRevision), ...v4LetGoOrder7557Arg(v4Engine, rulesRevision), ...v4TimeLimitFatigue7715Arg(v4Engine, rulesRevision), ...v4HillySelection8799Arg(v4Engine, rulesRevision), ...v4BreakawayHold6912Arg(v4Engine, rulesRevision), ...captainBunchSprint9895Rule.engineArg(v4Engine, rulesRevision), ...helperIfCaptainDropped5574Rule.engineArg(v4Engine, rulesRevision), ...v4LongAttack7884Arg(v4Engine, rulesRevision) }
    : { entrants: simEntrants, stageProfile: thisStage, seed, v3 }, v4Engine ? (a) => (v4StageResult = v4Engine.simulateStage(a)) : simulateStage);
  const v4RiderTrack = riderTrackOf(v4StageResult); // #8737: positionssporet, aldrig i resultatet
  // S4 (#1176): stemplet med dagens stage_number — additiv, rører ikke resultRows/runs-formen.
  const stampedIncidents = incidents.map((inc) => ({ stage_number: stageNumber, ...inc }));
  // #1499: deskriptive udbruds-etiketter for dagens finish-order (ren read).
  const breakawayStatus = deriveBreakawayStatus(ranked);
  const bwOf = (riderId) => breakawayStatus.get(riderId) || { in_breakaway: false, breakaway_caught: false };

  // Sub-2 (#2770): passage-lag — SAMME seed som simulateStage ovenfor. Denne
  // funktion kaldes KUN for etapeløb (kald-stedets ansvar, se simulateStageByIndex),
  // så isStageRace er altid true her. Data-gated: tomt for etaper uden rutedata.
  // #2770/#2413 (ejer 6/9): v4's egen M9-mekanik ER passage-laget når v4 kørte
  // etapen — se den tilsvarende note i buildRaceResults.
  const passage = v4Passages
    ?? computePassages({ ranked, stageProfile: thisStage, entrants: simEntrants, seed, isStageRace: true });
  const passageActive = passage.passages.length > 0;
  const passageAgg = (riderId) => passage.perRider.get(riderId) || { sprint_points: 0, kom_points: 0, bonus_seconds: 0 };
  for (const wp of passage.passages) {
    for (const res of wp.results) {
      const e = byId.get(res.rider_id);
      passageRows.push({
        race_id: race.id,
        stage_number: stageNumber,
        waypoint_kind: wp.kind,
        waypoint_index: wp.index,
        waypoint_name: wp.name,
        waypoint_km: wp.km,
        climb_category: wp.category ?? null,
        rider_id: res.rider_id,
        rider_name: e?.rider_name ?? null,
        team_id: e?.team_id ?? null,
        passage_rank: res.passage_rank,
        points: res.points,
        bonus_seconds: res.bonus_seconds,
      });
    }
  }

  const runs = [{
    stage_number: stageNumber,
    seed,
    salt_version: activeSaltVersion(),
    // Se buildRaceResults' note: 1 = light, 2 = v3-scoring, 4 = v4.
    engine_version: v4Engine ? ENGINE_VERSION_V4 : (v3 ? ENGINE_VERSION_V3 : ENGINE_VERSION),
    entrant_snapshot: simEntrants.map((e) => e.rider_id).sort(),
    input_checksum: stableSeed(JSON.stringify({
      ids: simEntrants.map((e) => e.rider_id).sort(),
      roles: simEntrants.filter((e) => e.race_role).map((e) => [e.rider_id, e.race_role]).sort(),
      demand: thisStage.demand_vector,
      profile: thisStage.profile_type,
      // S3 (#2034): se buildRaceResults' tilsvarende note (bagudkompatibel checksum).
      ...(v3 && stageRoleOverrides?.size ? { stageRoles: serializeStageRoleOverrides(stageRoleOverrides) } : {}),
      // S5 (#2224): se buildRaceResults' tilsvarende note (bagudkompatibel checksum).
      ...(v3 && peakInputs.length ? { peaks: peakInputs, peakDay: thisStage.peakDay ?? null } : {}),
        // #6156: race_form_peaks slukket aendrer v4's input under s5_profiles_v2; kun da
        // med i identiteten (taendt/aeldre revisioner = uaendret checksum).
        ...(v3 && peakInputs.length && v4Engine?.formPeaks === false && isS5ProfilesV2OrLater(rulesRevision) ? { formPeaks: false } : {}),
        // #6649: dagsformen aendrer v4's input under s5_profiles_v3; kun da med (slukket = uaendret checksum).
        ...v4DayForm6649Arg(v4Engine, rulesRevision),
        // #7236: topgab-loftet aendrer v4's input under s5_profiles_v3; kun da med (slukket = uaendret checksum).
        ...v4QueenStageGap7236Arg(v4Engine, rulesRevision), ...v4StagePlanDroppedFront7635Arg(v4Engine, rulesRevision),
        ...v4DescentRegroupCap7644Arg(v4Engine, rulesRevision), // #7644 (slukket = uaendret checksum)
        ...v4SplitAttackCause7640Arg(v4Engine, rulesRevision), // #7640 (slukket = uaendret checksum)
        ...v4LetGoOrder7557Arg(v4Engine, rulesRevision), // #7557 (slukket = uaendret checksum)
        ...v4HillySelection8799Arg(v4Engine, rulesRevision), // #8799 (slukket = uaendret checksum)
        ...v4BreakawayHold6912Arg(v4Engine, rulesRevision), // #6912 (slukket = uaendret checksum)
        ...captainBunchSprint9895Rule.engineArg(v4Engine, rulesRevision), // #9895 (slukket = uaendret checksum)
        ...helperIfCaptainDropped5574Rule.engineArg(v4Engine, rulesRevision), // #5574 (slukket = uaendret checksum)
        ...v4IttNoDayRoll7726Arg(v4Engine, rulesRevision), // #7726 (slukket = uaendret checksum)
        ...v4TeamChase7730Arg(v4Engine, rulesRevision), // #7730 (slukket = uaendret checksum)
        ...v4JerseyHunt7855Arg(v4Engine, rulesRevision), // #7855 (slukket = uaendret checksum)
        ...v4LongAttack7884Arg(v4Engine, rulesRevision), // #8828 (slukket = uaendret checksum)
        ...v4TimeLimitFatigue7715Arg(v4Engine, rulesRevision), // #7715 (slukket = uaendret checksum)
        // #7290: se buildRaceResults' tilsvarende note (bagudkompatibel checksum).
        ...(thisStage.routeProfileHills === true ? { profileHills: true } : {}),
      // #5914: se buildRaceResults' tilsvarende note (bagudkompatibel checksum).
      ...(jerseyLeaders && (jerseyLeaders.points || jerseyLeaders.kom) ? { jerseyLeaders } : {}),
    })),
    // #2352 (Race v3 S1, spec §11.3) + #3855 (v4-undtagelsen): se
    // buildRaceResults' tilsvarende note.
    ...(v3 && !v4Engine ? { riderScores: ranked.map((r) => ({ rider_id: r.rider_id, rank: r.rank, components: r.components })) } : {}),
  }];
  // #5928: se buildRaceResults' tilsvarende note.
  attachConditionWork(runs[0], stageConditionWork({ rulesRevision, stageNumber, profileType: thisStage.profile_type, v4Result: v4Engine ? { v4Output: v4StageOutput, efforts: v4StageEfforts } : null }));

  // Dagens etaperækker (samme form som buildRaceResults' stage-emission).
  for (const r of ranked) {
    const agg = passageActive ? passageAgg(r.rider_id) : null;
    pushIndiv({
      result_type: "stage", rank: r.rank, rider_id: r.rider_id, stage_number: stageNumber,
      finish_time: formatGap(r.stageGap), ...bwOf(r.rider_id),
      ...(agg ? { sprint_points: agg.sprint_points, kom_points: agg.kom_points, bonus_seconds: agg.bonus_seconds } : {}),
    });
  }

  // Klassementer akkumuleres fra persisterede + dagens rækker — dagens gap går
  // igennem formatGap FØRST, så klassementet bygger på PRÆCIS de afrundede gaps
  // spillerne ser publiceret. #4197: GC = sum af etape-gaps MINUS bonussekunder —
  // ikke sum af gaps alene. Uden ruter er der ingen passager og dermed ingen
  // bonussekunder, så de to udtryk falder sammen dér; med ruter gør de IKKE.
  // Den forkortelse stod tidligere her og forplantede sig til dry-run-oraklet,
  // som derfor råbte falsk op på 3 af 50 seeds. Sub-2 (#2770):
  // passage-aggregaterne SKAL med her (samme betingelse som pushIndiv ovenfor),
  // ellers ser accumulateStageRows' hasPassageCols-check dem aldrig (Task 4).
  const todayStageRows = ranked.map((r) => {
    const agg = passageActive ? passageAgg(r.rider_id) : null;
    return {
      stage_number: stageNumber,
      result_type: "stage",
      rank: r.rank,
      rider_id: r.rider_id,
      team_id: byId.get(r.rider_id)?.team_id ?? null,
      finish_time: formatGap(r.stageGap),
      ...(agg ? { sprint_points: agg.sprint_points, kom_points: agg.kom_points, bonus_seconds: agg.bonus_seconds } : {}),
    };
  });
  const profileTypeByStage = new Map(stagesSorted.map((s) => [s.stage_number || 1, s.profile_type]));
  const acc = accumulateStageRows({ stageRows: [...priorStageRows, ...todayStageRows], profileTypeByStage });
  const classified = filterCompletedEntrants(entrants, acc.stagesByRider, acc.stageNumbers);
  if (!classified.length && entrants.length) {
    console.error(`  ⚠️  race ${race.id} stage ${stageNumber}: no riders completed all ${acc.stageNumbers.size} ridden stages — classifications omitted`);
  }

  const gc = rankByCumTimeAsc(classified, acc.cumTime, acc.posSum);
  const leaderTime = gc.length ? gc[0].time : 0;
  const gcFinish = (entry) => formatGap(entry.time - leaderTime);
  // #5952: det samlede holdklassements UCI-tiebreak (se buildRaceResults'
  // tilsvarende note) — af de persisterede etaperaekker + dagens.
  const overallTeamTiebreak = {
    mode: "overall",
    placeByRider: new Map(gc.map((g) => [g.rider_id, g.rank])),
    dailyPlacesByTeam: dailyTeamPlacesFromStageRows([...priorStageRows, ...todayStageRows]),
  };
  // #9357: se buildRaceResults' tilsvarende note. Af de persisterede etaperaekker + dagens.
  const overallTeams = teamClassPerStage
    ? teamGeneralClassification({ stageRows: [...priorStageRows, ...todayStageRows], gc })
    : teamClassification(classified, teamClassificationTime(acc, rulesRevision), overallTeamTiebreak);

  // S6 (#2355): why-rapport-momenter. previousGcLeaderId = GC-lederen FØR
  // denne etape, udledt af PRIOR-rækkerne alene (samme akkumulerings-funktion
  // som `acc` ovenfor, blot uden dagens rækker) — stageIndex 0 (priorStageRows=[])
  // giver naturligt previousGcLeaderId=null (ingen tidligere leder at skifte fra,
  // gc_takeover udebliver korrekt på etape 1, spejler buildRaceResults' loop-variant).
  // #2410: `previousGcFull` er den FULDE prior-GC (ikke kun leder-id'et) —
  // genbrugt UÆNDRET (ingen nyt DB-kald) af buildStageTimeline's virtual_leader-
  // event (S5), som skal kende ALLE rytteres GC-deficit før dagens etape, ikke
  // kun hvem der førte.
  let previousGcLeaderId = null;
  let previousGcFull = null;
  if (priorStageRows.length) {
    const priorAcc = accumulateStageRows({ stageRows: priorStageRows, profileTypeByStage });
    const priorClassified = filterCompletedEntrants(entrants, priorAcc.stagesByRider, priorAcc.stageNumbers);
    const priorGc = rankByCumTimeAsc(priorClassified, priorAcc.cumTime, priorAcc.posSum);
    previousGcLeaderId = priorGc[0]?.rider_id ?? null;
    previousGcFull = priorGc;
  }
  const roleByRider = new Map(simEntrants.map((e) => [e.rider_id, e.race_role]));
  const formByRider = new Map(simEntrants.filter((e) => e.form != null).map((e) => [e.rider_id, e.form]));
  // #3115 gap 1b (D3 DEL 2): se buildRaceResults' tilsvarende note.
  const effortByRider = new Map(simEntrants.filter((e) => e.effort != null).map((e) => [e.rider_id, e.effort]));
  // #3855/#4879: v4 → neutral men IKKE tom fortælling (Tier 0 uden form/effort/
  // rolle-kort), se buildRaceResults' tilsvarende note for hvorfor.
  const v4MomentArgs = {
    stageNumber, isFinal, isStageRace: true,
    profileType: thisStage.profile_type ?? null,
    ranked, breakawayStatus,
    incidentsForStage: stampedIncidents,
    gc, previousGcLeaderId,
  };
  const stageMoments = v4Engine
    ? extractStageMoments(v4MomentArgs)
    : (v3 ? extractStageMoments({
      ...v4MomentArgs,
      roleByRider, formByRider, effortByRider,
    }) : []);
  const moments = stageMoments.map((m) => ({ stage_number: stageNumber, ...m }));

  // #2410 (event-log S1): tidslinje — SAMME build-trin (data er i memory).
  // UAFHÆNGIGT af v3 (degraderer gracefully når stageMoments/incidents er tomme).
  // `roleByRider` ovenfor er allerede UBETINGET beregnet (ikke v3-scoped) —
  // genbruges direkte til leadout-eventet, INGEN nye DB-kald.
  // #4879: v4 skriver sin EGEN tidslinje (timeline_version 2) — se
  // buildStageTimelineV4. Tom liste = broens validator forkastede den.
  const timelines = timeline && v4Engine ? (() => {
    const timelineResult = buildStageTimelineV4({
      engineTimeline: v4Timeline,
      stageProfile: thisStage,
      passages: passage.passages,
      gc,
      previousGc: previousGcFull,
      isStageRace: true,
    });
    if (!timelineResult.events.length) return [];
    return [{ stage_number: stageNumber, timeline_version: timelineResult.timeline_version, events: timelineResult.events }];
  })() : timeline ? (() => {
    const rankedForTimeline = ranked.map((r) => ({ ...r, race_role: roleByRider.get(r.rider_id) ?? null }));
    const timelineResult = buildStageTimeline({
      ranked: rankedForTimeline,
      stageProfile: thisStage,
      moments: stageMoments,
      incidents: stampedIncidents,
      passages: passage.passages,
      breakawayStatus,
      gc,
      previousGc: previousGcFull,
      seed,
      isStageRace: true,
    });
    return [{ stage_number: stageNumber, timeline_version: timelineResult.timeline_version, events: timelineResult.events }];
  })() : [];

  const young = youthClassificationRanking({ race, classified, cumTime: acc.cumTime, posSum: acc.posSum });
  const pointsCls = rankByCompDesc(classified, acc.pointsComp);
  const komCls = rankByCompDesc(classified, acc.komComp);

  if (!isFinal) {
    // Mellem-etape (#2081): fulde løbende klassementer under dag-typerne (se
    // buildRaceResults for payout-noten: kun rank 1 har race_points-opslag).
    for (const g of gc) pushIndiv({ result_type: "leader", rank: g.rank, rider_id: g.rider_id, stage_number: stageNumber, finish_time: gcFinish(g) });
    for (const p of pointsCls) pushIndiv({ result_type: "points_day", rank: p.rank, rider_id: p.rider_id, stage_number: stageNumber });
    for (const k of komCls) pushIndiv({ result_type: "mountain_day", rank: k.rank, rider_id: k.rider_id, stage_number: stageNumber, awardPrize: k.score > 0 });
    for (const y of young) pushIndiv({ result_type: "young_day", rank: y.rank, rider_id: y.rider_id, stage_number: stageNumber });
    for (const t of overallTeams) pushTeam({ rank: t.rank, team_id: t.team_id, stage_number: stageNumber, result_type: "team_day" });
  } else {
    // Slut-etape: hele klassementet udbetales — fra AKKUMULERINGEN, ikke en re-sim.
    for (const g of gc) pushIndiv({ result_type: "gc", rank: g.rank, rider_id: g.rider_id, stage_number: stageNumber, finish_time: gcFinish(g) });
    for (const p of pointsCls) pushIndiv({ result_type: "points", rank: p.rank, rider_id: p.rider_id, stage_number: stageNumber });
    for (const k of komCls) pushIndiv({ result_type: "mountain", rank: k.rank, rider_id: k.rider_id, stage_number: stageNumber, awardPrize: k.score > 0 });
    for (const y of young) pushIndiv({ result_type: "young", rank: y.rank, rider_id: y.rider_id, stage_number: stageNumber });
    for (const t of overallTeams) pushTeam({ rank: t.rank, team_id: t.team_id, stage_number: stageNumber });
  }

  // #8737: sporet kun hvis tidslinjen blev skrevet, og aldrig paa tidslinje-objektet.
  const riderTracks = timelines.length && v4RiderTrack ? [{ stage_number: stageNumber, rider_track: v4RiderTrack }] : [];
  return { resultRows, passageRows, runs, incidents: stampedIncidents, moments, timelines, riderTracks };
}

/**
 * Stage-by-stage afvikling (WS1 Fase 3): afvikl PRÆCIS én etape (0-indekseret
 * stageIndex). #2072: dagens etape simuleres ISOLERET (seed = stableSeed(
 * raceSeedInput(race.id, stageNumber)) — #2351: server-side saltet via
 * raceSeedSalt.js, usaltet når env ikke er sat); klassementerne akkumuleres fra de
 * persisterede etaperækker via buildStageRowsAccumulated. Etape 1..N-1's DB-rækker
 * røres ikke — den idempotente delete-then-insert er afgrænset til denne etape.
 *
 * KORREKTHED:
 *  - applyFatigue kaldes KUN for DENNE etapes profil (ikke 1..N — de kørte i
 *    tidligere invokationer; ellers dobbelt-akkumulering).
 *  - Finalization (status=completed, recomputeRaceDays, processBoardWeekend,
 *    notifyDiscord) fyrer KUN på final-etapen. Mellem-etaper afslører resultater
 *    men finaliserer ikke. Discord-embed på final = HELE løbets race_results
 *    genlæst fra DB (alle etaper, ikke kun final-etapens nybyggede rækker).
 *  - loadEntrantsForRace.persist = (stageIndex === 0) — entries auto-fyldes kun
 *    ved første etape; senere etaper rører ikke startfeltet.
 *
 * @returns {{ stageNumber, isFinalStage, rowsImported, entrants, stages }}
 */
export async function simulateStageByIndex({
  supabase,
  stageClaim = null,
  race,
  stageIndex,
  now = new Date(),
  dryRun = false,
  runSource = null,
  // #1598: result-write (counter + race_results delete+insert) går nu via den atomære
  // apply_stage_result-RPC (applyStageResult). ensureSeasonStandings/updateStandings
  // kører EFTER RPC'en committer (standings = idempotent re-derivation, ej desync-følsom).
  ensureSeasonStandings = async () => {},
  updateStandings = async () => {},
  // #5675: injectable som de øvrige samarbejdspartnere ovenfor — default læser
  // den ægte refreshYouthStandings (youthStandings.js). Kaldt lige efter
  // seniorstillingen, samme best-effort-garanti (fejl logges, stopper aldrig
  // finaliseringen).
  refreshYouthStandings = refreshYouthStandingsShared,
  recomputeRaceDays = recomputeSeasonRaceDays,
  processBoardWeekend = processBoardWeekendFinalizationShared,
  notifyDiscord = null,
  notifyInApp = null,
  // #2523: per-etape "din etape er kørt"-notifikation. Kaldt KUN for ikke-final-
  // etaper (se mellem-etape-grenen nedenfor) — final-etapen beholder ALENE
  // notifyInApp's samlede klassements-notifikation (#1952), for at undgå
  // dobbelt-besked på den sidste etape.
  notifyStageInApp = null,
  applyFatigue = applyRaceFatigue,
  applyStageResult = applyStageResultAtomic,
  // #3470: injectable, default læser race_stage_schedule.game_day + persisterer den
  // ægte GT-hviledags-restitution (bit-identisk no-op når intet game_day-hul).
  loadStageGameDays: loadStageGameDaysFn = loadStageGameDays,
  applyGrandTourRestDayFatigue: applyGrandTourRestDayFatigueFn = applyGrandTourRestDayFatigueShared,
  // #2352 (Race v3 S1): injectable, default læser den ægte kill-switch.
  checkV3Enabled = isRaceEngineV3ScoringEnabled,
  // #2410 (event-log S1): injectable, default læser den ægte kill-switch
  // (app_config.race_stage_timeline) — se simulateRace's tilsvarende note.
  checkTimelineEnabled = isRaceStageTimelineEnabled,
  // #9357: injectable, default stempler/læser races.team_class_per_stage_9357 (kun etapeløb).
  resolveTeamClassPerStage = resolveTeamClassPerStage9357,
  // #7733: injectable, default læser app_config started_field_lock_7733. Kun fra etape 2.
  checkStartedFieldLock7733Enabled = isStartedFieldLock7733Enabled,
  readStartedFieldLock7733 = raceHasStartedFieldLock7733,
  // #3855/#4707: se simulateRace' tilsvarende note. Læses pr. etape-invokation,
  // hvilket ER kill-switchen: slukkes flaget midt i et etapeløb, kører næste
  // etape v3, og klassementet akkumuleres uændret fra race_results.
  checkV4Enabled = isRaceEngineV4Enabled,
  // #6912 B: injectable, default den ægte resolveRaceEngineV4. Udbrudsbuddet, der
  // brugte den, er fjernet 13/11; sømmen står, da den ikke ændrer motorens kørsel.
  resolveV4Engine = resolveRaceEngineV4,
  // #5955: injectable, default binder/læser races.engine_rules_revision (kun under v4).
  bindRulesRevision = bindRaceRulesRevision,
  // S3 (#2034): injectable, default læser race_stage_roles. Kun kaldt når v3=true.
  loadStageRoleOverrides: loadStageRoleOverridesFn = loadStageRoleOverrides,
  // S5 (#2224): injectable peak-loadere + tq-resolver. Kun kaldt når v3=true.
  loadPeakPlans: loadPeakPlansFn = loadPeakPlans,
  loadStageDayOrdinals: loadStageDayOrdinalsFn = loadStageDayOrdinals,
  resolvePeakTrainingQualities: resolveTQsFn = resolvePeakTrainingQualities,
  // #8180: injectable, default stempler/læser races.peak_leadup_all_rows_8180. Kun kaldt når v3=true.
  resolvePeakLeadupAllRows8180: resolvePeakLeadupAllRowsFn = resolvePeakLeadupAllRows8180,
  // #4147: injectable, default læser den ægte kill-switch
  // (app_config.race_finalize_resumable_enabled). OFF → ingen markering skrives,
  // ingen læses, og hele funktionen opfører sig bit-identisk med før #4147.
  checkFinalizeResumable = isRaceFinalizeResumableEnabled,
  readFinalizeStateFn = readFinalizeState,
  writeFinalizeStateFn = writeFinalizeState,
  // #9205: injectable, default aflyser via cancel_race_without_field + indbakke-besked.
  cancelEmptyRace = cancelEmptyRaceAtStart,
  stageDateGuard = checkStageDateOpen, // #9231
  cancelMissedDate = cancelRaceMissedDateAtStart, // #9231
  holdSettledDate = holdRaceForSettledDate, // #9231
}) {
  if (!supabase?.from) throw new Error("supabase client required");
  if (!race?.id || !race?.season_id) throw new Error("race {id, season_id} required");
  // #5645: løbets trup (felt + præmievagt), se resolveRaceSquad.
  race = await resolveRaceSquad({ supabase, race });
  const trainingOwnsRecovery = await isTrainingConditionPerDateEnabled(supabase);
  if (!Number.isInteger(stageIndex) || stageIndex < 0) throw new Error("stageIndex must be a non-negative integer");

  // #4148: instrumentér afslutningsstien — måler varighed + Supabase-kald pr. fase
  // uden at ændre nogen forespørgsels adfærd (se finalizeInstrumentation.ts).
  // `supabase` genbindes til den tællende klient, så ALLE nedstrøms hjælpere i
  // resten af funktionen (samme reference) tælles med, uanset hvor mange lag
  // kaldet går igennem (loadEntrantsForRace, persistRuns, applyStageResult, …).
  const { client: countedSupabase, counter: __callCounter } = wrapSupabaseWithCallCounter(supabase);
  supabase = countedSupabase;
  const __finalizePhases = [];
  let __phaseStartMs = Date.now();
  let __phaseStartCalls = __callCounter.calls;
  const __markPhase = (name) => {
    __finalizePhases.push({ name, ms: Date.now() - __phaseStartMs, calls: __callCounter.calls - __phaseStartCalls });
    __phaseStartMs = Date.now();
    __phaseStartCalls = __callCounter.calls;
  };
  const __logFinalizePhases = () => {
    console.log(formatPhaseLogLine(`finalize race=${race.id} stage=${stageNumber}/${totalStages} final=${isFinalStage}`, __finalizePhases));
  };

  // Checkpoint FØR afviklingen — board-weekend bruger previous-vs-new race_days.
  const { data: seasonBefore } = await supabase
    .from("seasons")
    .select("id, number, status, race_days_completed, race_days_total")
    .eq("id", race.season_id)
    .maybeSingle();

  const stages = await loadStageProfiles(supabase, race.id);
  if (!stages.length) throw new Error(`No race_stage_profiles for race ${race.id} — run backfill`);
  if (stageIndex > stages.length - 1) {
    throw new Error(`stageIndex ${stageIndex} out of range (race has ${stages.length} stages)`);
  }
  // #3470: hæft game_day på hver etape FØR entrants/results bygges, UAFHÆNGIGT af v3
  // (samme mønster/begrundelse som simulateRace ovenfor).
  if (race.race_type === "stage_race") {
    await attachStageGameDays({ supabase, race, stages, loadStageGameDaysFn });
  }

  const stagesSorted = [...stages].sort((a, b) => (a.stage_number || 1) - (b.stage_number || 1));
  const thisStage = stagesSorted[stageIndex];
  const stageNumber = thisStage.stage_number || stageIndex + 1;
  const isFinalStage = stageIndex === stagesSorted.length - 1;
  const totalStages = stagesSorted.length;
  const completedBefore = Number(race.stages_completed) || 0;

  // ── #4147: genoptagelig afslutning ────────────────────────────────────────────
  // Trin-markeringen (races.finalize_state) fortæller hvor langt afslutningen af
  // PRÆCIS denne etape nåede sidst. Læses friskt her frem for at kræve kolonnen i
  // hvert kalder-select — så kan markeringen ikke stille forsvinde fordi ét
  // call-site glemte den (adminSimulateRace, admin-routes, tests).
  //
  // Flaget OFF (default) → resumeEnabled=false → intet læses, intet skrives, og
  // resten af funktionen er bit-identisk med før #4147: den grovkornede
  // finalizationPending-recovery (P0 2/7) er stadig den eneste redningsvej.
  const resumeEnabled = !dryRun && (await checkFinalizeResumable(supabase));
  // #5928: the normalized load ledger relies on resumable, retry-until-success
  // finalization. Fail closed BEFORE any write if that machinery is off.
  if (trainingOwnsRecovery && !dryRun && !resumeEnabled) {
    throw new Error("training_condition_per_date requires race_finalize_resumable_enabled");
  }
  const finalizeStartedAt = new Date().toISOString();
  let finalizeDone = [];
  let resumedState = null;
  let finalizeStateRaw = null; // #9248: ejerens frigivelse af et holdt løb læses herfra
  if (resumeEnabled || trainingOwnsRecovery) {
    const row = await readFinalizeStateFn(supabase, race.id);
    if(row?.finalize_state?.condition_recovery_hold) throw new Error('Race is held for reviewed historical recovery');
    finalizeStateRaw = row?.finalize_state ?? null;
    if(resumeEnabled) {
      resumedState = normalizeFinalizeState(row?.finalize_state, { stageNumber });
      if (resumedState) finalizeDone = [...resumedState.done];
    }
  }
  // "resuming" = markeringen siger at result-write ALLEREDE er committet for denne
  // etape. Så må vi under ingen omstændigheder køre apply_stage_result igen (den ville
  // tabe låsen og afbryde), men vi SKAL køre de resterende trin. Simuleringen er
  // seedet (stableSeed(raceSeedInput(race.id, stageNumber))) og entrants er frosset til
  // etape-1-snapshottet, så en genkørsel producerer PRÆCIS de samme rækker — det er dét
  // der gør enrichment/notify genoptagelige uden at modsige de skrevne race_results.
  const resuming = resumeEnabled && finalizeDone.includes("write");
  // Hviledags-restitutionen kører kun når der FAKTISK er et game_day-hul til næste
  // etape. Uden dette ville markeringen love et trin der aldrig kører, og vagten
  // ville se løbet som evigt ufuldstændigt.
  const hasRestDayGap = (() => {
    if (race.race_type !== "stage_race" || stageIndex + 1 >= stagesSorted.length) return false;
    const nextGd = stagesSorted[stageIndex + 1]?.game_day;
    const curGd = thisStage.game_day;
    return Number.isFinite(nextGd) && Number.isFinite(curGd) && nextGd - curGd - 1 > 0;
  })();
  const finalizeSteps = finalizeApplicableSteps({ isFinalStage, hasRestDay: hasRestDayGap });
  const stepDone = (name) => resumeEnabled && finalizeDone.includes(name);
  // #9684: like writeFinalizeState, a failed marker never stops the stage: the next marker carries
  // the whole list, and a step that sends is not repeated for a network error. But an attempt that
  // has lost the stage stops here, and progress that does not fit (P9686) must be seen.
  const writeMarker = async (state) => {
    if (!stageClaim) return writeFinalizeStateFn(supabase, race.id, state);
    try {
      await stageClaim.checkpoint(state);
    } catch (err) {
      if (err.stageClaimLost || err.code === "P9686") throw err;
      console.error(`  ⚠️  race ${race.id} stage ${stageNumber}: marker not written: ${err.message}`);
    }
  };
  /**
   * Markér ét trin færdigt. IDEMPOTENTE trin kaldes efter succes (fejler trinnet,
   * står markeringen ikke → næste tick kører det igen). ENGANGS-trin (fatigue/
   * rest-day/notify) kaldes efter FORSØGET, uanset udfald: de akkumulerer eller
   * sender udad, så en gentagelse er værre end en manglende.
   */
  const markFinalizeStep = async (name) => {
    if (!resumeEnabled || finalizeDone.includes(name)) return;
    finalizeDone.push(name);
    const state = buildFinalizeState({ stageIndex, stageNumber, isFinalStage, startedAt: resumedState?.started_at ?? finalizeStartedAt, done: finalizeDone });
    await writeMarker(state);
  };
  /** Afslutningen af denne etape er i mål → ryd markeringen (NULL = intet i gang). */
  const clearFinalizeState = async () => {
    if (!resumeEnabled) return;
    await writeMarker(null);
  };
  /** Kør ét trin hvis det ikke allerede er markeret. Returnerer true hvis det kørte. */
  const runFinalizeStep = async (name, fn) => {
    if (!finalizeSteps.includes(name)) return false;
    if (stepDone(name)) return false;
    // A resumed worker must still own the stage before starting another step.
    if (stageClaim) await stageClaim.renew();
    if (isAttemptOnceStep(name) && !(trainingOwnsRecovery && name === 'fatigue')) {
      // Engangs-trin: markér FØR/uanset udfald. `fn` sluger selv sine fejl
      // (fatigue/rest-day/notify er alle best-effort i forvejen).
      try {
        await fn();
      } finally {
        await markFinalizeStep(name);
      }
      return true;
    }
    await fn();
    await markFinalizeStep(name);
    return true;
  };
  if (resuming) {
    console.log(
      `  ♻️  race ${race.id} etape ${stageNumber}: genoptager afslutning (#4147) — færdige trin: ${finalizeDone.join(",") || "ingen"}`,
    );
  }

  // ── FIX 1 (re-entrant recovery): et løb hvis ALLE etaper er afviklet
  // (stages_completed >= stages) men status ENDNU ikke er 'completed' sidder fast i
  // "finalization pending" (et crash mellem stages_completed-bump og status-flip, eller
  // mellem finalization-trin). Det skal kunne genoptages idempotent → kør KUN finalization
  // (resultater/standings ER allerede skrevet; vi rør dem ikke igen). isFinalStage SKAL
  // gælde her — recovery giver kun mening for final-etapen.
  //
  // #4147: en genoptagelse (resuming) går ALDRIG denne vej. Den grovkornede
  // finalizationPending-sti springer hele `if (!finalizationPending)`-blokken over og
  // kan derfor ikke køre de trin der bor derinde (enrichment, fatigue, standings) —
  // det var netop hullet der efterlod 34 etaper uden race_simulation_runs. Med en
  // markering ved vi PRÆCIS hvilke trin der mangler, så vi går den normale vej igennem
  // og springer kun de færdige trin over.
  const finalizationPending = !dryRun
    && !resuming
    && isFinalStage
    && completedBefore >= totalStages
    && race.status !== "completed";

  // ── FIX 3 (status-guard, defense-in-depth): et FÆRDIGT løb (status='completed')
  // må ikke gen-afvikles via denne sti — finalization er per definition allerede kørt.
  // Recovery-tilfældet ovenfor er det modsatte (status != completed), så de udelukker hinanden.
  //
  // #4147-undtagelsen: et løb kan nå status='completed' og STADIG bære en markering,
  // hvis processen døde mellem status-flippet og rydningen — eller hvis et tidligere
  // trin blev sprunget over. Det er ikke en gen-afvikling: `resuming` kræver at
  // `write` ER markeret for PRÆCIS denne etape, og genoptagelsen rører aldrig
  // apply_stage_result. Er alle trin færdige, rydder vi bare markeringen; ellers
  // falder vi igennem og kører de manglende trin (alle idempotente eller engangs-
  // markerede) færdige.
  if (!dryRun && race.status === "completed" && !resuming) {
    throw new Error(`Race ${race.id} already simulated (status=completed) — re-simulation blocked`);
  }
  if (!dryRun && race.status === "completed" && resuming && finalizeSteps.every((s) => finalizeDone.includes(s))) {
    await clearFinalizeState();
    return { stageNumber, isFinalStage, rowsImported: 0, rows: 0, entrants: 0, stages: totalStages, resumed: true, alreadyComplete: true };
  }

  // Entries auto-fyldes KUN ved første etape (persist=false fra etape 2). I recovery
  // springer vi entrants/resultatberegning helt over — intet skal genberegnes.
  // #4147: en genoptagelse skal heller ikke re-persistere entries — de blev skrevet af
  // den afbrudte kørsel, og feltet SKAL være uændret for at re-simuleringen kan
  // reproducere de allerede skrevne race_results.
  const persistEntries = !dryRun && !finalizationPending && !resuming && stageIndex === 0;

  let entrants = [];
  let resultRows = [];
  let passageRows = [];
  let runs = [];
  let incidents = [];
  let moments = [];
  let timelines = [];
  let riderTracks = []; // #8737
  let applied = { rowsImported: 0 };
  const droppedAtStart = []; // #6740
  const settledRemovedAtStart = []; // #9231: {rider_id, team_id} for udtagne, hvis dato allerede var gjort op
  // #4418: start-felt-ryttere der ikke kunne stille til start paa DENNE etape fordi
  // de var skadet. Samles ved frysningen nedenfor, skrives efter persistIncidents.
  let injuryWithdrawals = [];

  if (!finalizationPending) {
    // #7733: kun et loeb stemplet ved start har det laaste felt. En laesefejl kaster, saa etapen venter.
    const startedFieldLock = stageIndex > 0 && await readStartedFieldLock7733({ supabase, race }) === true;
    if (stageClaim) await stageClaim.renew();
    // Finish a durably interrupted press before entrants/abilities are loaded.
    if (trainingOwnsRecovery && !dryRun) await recoverInstantTrainingBeforeStage({
      supabase, raceId: race.id, stageNumber, seasonId: race.season_id,
      seasonNumber: seasonBefore?.number, now,
    });
    // #1844: auto-fyld KUN ved etape 1. Senere etaper må ikke tilføje nye ryttere.
    // Only substitutes need the snapshot before normal field filtering.
    let snapshot;
    const readStartField = stageIndex > 0
      ? () => (snapshot ??= loadEarliestRun({ supabase, raceId: race.id }))
      : null;
    entrants = await loadEntrantsForRace({
      supabase, race, stages, persist: persistEntries, allowAutofill: stageIndex === 0, readStartField,
      onTeamsDropped: (ids) => droppedAtStart.push(...ids), // #6740: sendes efter result-skrivningen
      startedFieldLock,
      onSettledRemoved: (ids) => settledRemovedAtStart.push(...ids), // #9231
    });

    // #2352: kill-switch læst ÉN gang pr. etape-invokation (hver stageIndex-kald
    // er sit eget I/O-kald — flippes flaget mellem to etaper, gælder den NYE
    // værdi fra den næste etape, hvilket er den tilsigtede kill-switch-adfærd).
    // Flyttet OP hertil (S4, #1176): abandon-eksklusionen nedenfor SKAL ske FØR
    // #1844-fysningen, ellers rapporterer freezeEntrantsToStartField en abandon
    // som en "forsvundet" start-felt-rytter (falsk #1847-alarm).
    const v3 = await checkV3Enabled(supabase);
    // #2410: samme engangs-læsning som v3 ovenfor, UAFHÆNGIGT flag.
    const timelineEnabled = await checkTimelineEnabled(supabase);
    // #3855/#4707: løbsmotor v4 — se simulateRace' tilsvarende note.
    const { v4Engine: resolvedV4Engine, teamOrderRows } = await resolveV4Engine({ supabase, race, checkV4Enabled });
    // #5955: løbets taktiske regel-revision bindes ved FØRSTE etape (stageIndex 0,
    // intet afviklet, ikke en genoptagelse) og genbruges på alle senere etaper,
    // retries og genstarter. Kun under v4; en ukendt revision kaster.
    const firstStageClaim = stageIndex === 0 && completedBefore === 0 && !resuming;
    const rulesRevision = resolvedV4Engine
      ? await bindRulesRevision({ supabase, race, firstStageClaim, dryRun })
      : LEGACY_RULES_REVISION;
    // #7726 og #7730: bindes samme sted som revisionen, og et stemplet loeb koerer faerdigt paa sine regler.
    const ittEngine = await bindIttNoDayRoll7726({ supabase, race, v4Engine: resolvedV4Engine, rulesRevision, firstStageClaim, dryRun });
    const chaseEngine = await bindTeamChase7730({ supabase, race, v4Engine: ittEngine, rulesRevision, firstStageClaim, dryRun });
    const huntBoundEngine = await bindJerseyHunt7855({ supabase, race, v4Engine: chaseEngine, rulesRevision, firstStageClaim, dryRun }); // #7855
    const capBoundEngine = await bindDescentRegroupCap7644({ supabase, race, v4Engine: huntBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #7644 startstempel
    const letGoBoundEngine = await bindLetGoOrder7557({ supabase, race, v4Engine: capBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #7557
    const selectionBoundEngine = await bindHillySelection8799({ supabase, race, v4Engine: letGoBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #8799
    const longAttackBoundEngine = await bindLongAttack7884({ supabase, race, v4Engine: selectionBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #8828 startstempel
    const holdBoundEngine = await bindBreakawayHold6912({ supabase, race, v4Engine: longAttackBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #6912 startstempel
    const captainBoundEngine = await captainBunchSprint9895Rule.bind({ supabase, race, v4Engine: holdBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #9895 startstempel
    const ownRaceBoundEngine = await helperIfCaptainDropped5574Rule.bind({ supabase, race, v4Engine: captainBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #5574 startstempel
    const v4Engine = await withRaceTimeLimitFatigue7715({ supabase, race, v4Engine: ownRaceBoundEngine, rulesRevision, firstStageClaim, dryRun }); // #7715
    // #9357: holdklassementets regel. Stemplet saettes ved foerste etape og laeses paa alle senere,
    // uanset motorversion; et loeb i gang skifter aldrig regel. Kun etapeloeb laeser noget.
    const teamClassPerStage = await resolveTeamClassPerStage({ supabase, race, firstStageClaim, dryRun });
    // #7733: stemplet saettes samme sted; kontakten rammer kun loeb der ikke er startet.
    await bindStartedFieldLock7733({ supabase, race, firstStageClaim, dryRun, checkEnabled: checkStartedFieldLock7733Enabled });
    if (v4Engine) await applyRouteProfileHills({ supabase, raceId: race.id, stages, rulesRevision }); // #7290: kun s5_profiles_v3 + flaget

    // #1844: frys feltet til etape-1-snapshot. Et igangværende etapeløbs felt MÅ ikke
    // ændre sig mellem etaper — en rytter der kom ind midt i løbet (manuelt edit pre-#1838,
    // rytter-tilføjelse, eller anden drift) blev ellers simuleret retroaktivt gennem alle
    // etaper og kunne vinde GC (Boucles Mayennaises). Etape 1 / legacy-løb uden snapshot
    // → snapshotRiderIds=null → ingen frysning.
    if (stageIndex > 0) {
      // S4 (#1176): ryttere der er udgået (styrt/mekanisk DNF) på en TIDLIGERE
      // etape udelukkes FØR frysningen — både fra det aktuelle felt OG fra
      // start-felt-snapshottet, så de aldrig trigger #1844's missing-warning
      // (de er ikke "forsvundet", de er korrekt DNF'et og allerede persisteret
      // som sådan via race_incidents/manglende senere etape-rækker).
      let effectiveStartField = snapshotRiderIds(await readStartField());
      // #4879: gaten var `if (v3)` alene. Kørte etapen på v4 (flaget
      // race_engine_v4), stillede BÅDE udgåede OG ryttere uden for
      // tidsgrænsen til start dagen efter — tavst, uden fejl. Det er den fælde
      // mechanics/timeLimit.ts's flip-kontrakt punkt 3 udpegede. Motoren skriver
      // begge udfald med outcome='abandon' (kind='crash' hhv. 'time_limit'), så
      // selve filtreringslogikken er uændret; kun gaten er åbnet.
      if (v3 || v4Engine) {
        const abandonedIds = await loadAbandonedRiderIds({ supabase, raceId: race.id });
        if (abandonedIds.size) {
          entrants = entrants.filter((e) => !abandonedIds.has(e.rider_id));
          if (effectiveStartField) {
            effectiveStartField = effectiveStartField.filter((id) => !abandonedIds.has(id));
          }
        }
      }
      const { frozen, added, missing } = freezeEntrantsToStartField(entrants, effectiveStartField);
      if (added.length) {
        console.error(`  ⚠️  race ${race.id} etape ${stageNumber}: ${added.length} mid-race-rytter(e) ekskluderet fra GC (#1844): ${added.slice(0, 5).join(",")}${added.length > 5 ? "…" : ""}`);
      }
      if (missing.length) {
        // #4418: skeln de to aarsager. Skadefilteret (#3896) tager helt bevidst en
        // rytter ud af et loeb han er skadet i (ejer-beslutning 30/8) — det er ikke
        // et brud, men det efterlod hidtil intet spor, saa spilleren saa rytteren
        // forsvinde uden forklaring og advarslen gentog sig paa hver resterende
        // etape. De registreres som udgaaelse nedenfor. Alt ANDET der forsvinder
        // (solgt, akademi-kontrakt midt i loebet, pensioneret) er stadig
        // uforklaret og skal blive ved med at larme.
        const injuredUntilByRider = await loadInjuredUntilByRider({ supabase, riderIds: missing });
        const { injured, unexplained } = partitionMissingByInjury({
          missing, injuredUntilByRider, todayStr: copenhagenDateString(),
        });
        injuryWithdrawals = injured;
        if (injured.length) {
          console.log(`  🩹 race ${race.id} etape ${stageNumber}: ${injured.length} start-felt-rytter(e) kunne ikke starte pga. skade — registreres som udgaaet (#4418)`);
        }
        if (unexplained.length) {
          console.error(`  ⚠️  race ${race.id} etape ${stageNumber}: ${unexplained.length} start-felt-rytter(e) forsvundet UDEN skade (#1844/#1847/#4418): ${unexplained.slice(0, 5).join(",")}${unexplained.length > 5 ? "…" : ""}`);
          captureException(
            new Error(`Start-felt-rytter forsvundet uden forklaring: ${unexplained.length} paa etape ${stageNumber} (#1844/#4418)`),
            {
              tags: { flow: "race-run", stage: "start-field-frozen" },
              fingerprint: ["start-field-rider-vanished"],
              raceId: race.id, stageNumber,
              extra: { count: unexplained.length, sample: unexplained.slice(0, 20) },
            }
          );
        }
      }
      entrants = frozen;
    }
    // #2103: skeln datakorruption fra tomt felt. Et løb midt i afviklingen
    // (stages_completed > 0) UDEN entries betyder at en anden skriver har bumpet
    // counteren/resultaterne uden om motoren (La Corsa dei Due Mari 30/6: to
    // fantom-etaper med arketype-ryttere, ingen race_entries/sim-runs) — det kan
    // ikke self-heale (autofill er bevidst låst efter etape 1, #1844) og kræver
    // data-reparation: slet fantom-resultater + nulstil stages_completed.
    if (!entrants.length) {
      if (stageIndex > 0) {
        throw new Error(
          `No start list for race ${race.id} at stage ${stageNumber} — `
          + `${completedBefore} stage(s) marked completed but race_entries is empty `
          + `(data integrity: results written outside the engine? Reset the race — see #2103)`
        );
      }
      // #9231 (dirigent 6/12): tomt, fordi udtagne blev taget ud med en afregnet dato =>
      // samme varige aflysning, men med den sande grund ('missed_date').
      if (persistEntries && trainingOwnsRecovery && settledRemovedAtStart.length && await cancelMissedDate({ supabase, race, now, cancel: stageClaim?.cancel("cancel_race_missed_date") })) {
        return { stageNumber, isFinalStage, cancelled: true, cancelReason: "missed_date", rowsImported: 0, rows: 0, entrants: 0, stages: totalStages };
      }
      // #9205 / #6490 (ejer 5/12, valg A): intet felt ved en rigtig første start =>
      // løbet aflyses varigt (ikke afholdt), i stedet for at fejle hvert minut. Kun
      // når RPC'en accepterer (ingen kørt etape, ingen resultater); ellers som før.
      if (persistEntries && await cancelEmptyRace({ supabase, race, now, cancel: stageClaim?.cancel("cancel_race_without_field") })) {
        return { stageNumber, isFinalStage, cancelled: true, rowsImported: 0, rows: 0, entrants: 0, stages: totalStages };
      }
      throw new Error(`No start list for race ${race.id}`);
    }

    // #9231 (ejer 6/12): en etape køres aldrig, efter at dens træningsdato er afregnet.
    // Tjekket FØR første skrivning af etapen (ikke ved genoptagelse, hvor write er sket).
    if (trainingOwnsRecovery && !dryRun && !resuming) {
      // Også når datoens afregningsfrist er inden for marginen (closing): ellers kan
      // afregningen lande mellem tjekket og bogføringen.
      const { tickDate, settled, missing, closing, overdue } = await stageDateGuard({ supabase, race, stageNumber, riderIds: entrants.map((e) => e.rider_id), teamIds: entrants.map((e) => e.team_id), now });
      if (stageIndex === 0 && completedBefore === 0) {
        // Etape 1 (dirigent 6/12): aflys aldrig hele løbet her. En startende, der blev afregnet
        // efter at feltet blev bygget, tages ud ved næste forsøg (loadEntrantsForRace), og
        // gulvet afgør resten. Inden for marginen ventes, til datoens afregning har kørt for
        // alle startende: så står de som 'needs_reconciliation', og belastningen tages imod.
        if (settled > 0) {
          throw settlementPendingError(`Race ${race.id} stage 1: ${settled} starter(s) settled on ${tickDate} after the field was built; the next try takes them out (#9231)`);
        }
        if (closing === true && missing > 0) {
          const message = `Race ${race.id} stage 1: date ${tickDate} is closing and ${missing} starter(s) are not settled yet; waiting for the date close (#9231)`;
          if (overdue === true) throw new Error(`${message}, overdue`);
          throw settlementPendingError(message);
        }
      } else if (settled > 0 || closing === true) {
        // #9248 (ejer 6/12): efter datoen køres etapen kun, når ejeren har frigivet netop den
        // etape og dato, ingen startende har en færdig afregning, og alle er afregnet.
        const released = isStageReleasedForDate(finalizeStateRaw, stageNumber, tickDate);
        if (releasedStageMayRun({ released, settled, missing })) {
          console.log(`  ▶️ race ${race.id} stage ${stageNumber}: released by owner for ${tickDate}, all starters awaiting reconciliation (#9248)`);
        } else {
          await holdSettledDate({ supabase, race, stageIndex, stageNumber, isFinalStage, tickDate, settled, now, stageClaim });
          throw new Error(`Race ${race.id} stage ${stageNumber}: date ${tickDate} ${settled > 0 ? `already settled for ${settled} starter(s)` : "closes for settlement"}; race held (#9231)`);
        }
      }
    }

    const racePoints = await loadRacePoints(supabase, race.race_class);
    const pointsLookup = buildRacePointsLookup({ racePoints, raceType: race.race_type });

    // S3 (#2034): overrides hentes KUN når v3=true — samme begrundelse som simulateRace.
    // (v3 selv er læst tidligere, FØR #1844-frysningen — se abandon-eksklusionen ovenfor.)
    const stageRoleOverrides = v3 ? await loadStageRoleOverridesFn({ supabase, raceId: race.id }) : undefined;
    // S5 (#2224): peak-kontekst — KUN når v3=true. entrants er nu finaliseret
    // (#1844-frosset for stageIndex>0); stagesSorted deler objekt-refs med stages,
    // så peakDay-mutationen ses i begge grene nedenfor. Bit-identisk ved flag-off.
    // #8180: optakten over alle rækker bindes ved første claim; senere etaper læser stemplet, så et
    // igangværende etapeløb aldrig skifter input midt i løbet.
    const peakLeadupAllRows = v3 && await resolvePeakLeadupAllRowsFn({ supabase, race, firstStageClaim, dryRun }) === true;
    if (v3) await attachPeakContext({ supabase, race, stages, entrants, loadPeakPlansFn, loadStageDayOrdinalsFn, resolveTQsFn, peakLeadupAllRows });

    // #6984 B2 (ejer 20/10): dagens tidligere etaper trætter rytteren til den næste,
    // også inde i løbet. Ny balance = kun løb bundet til s5_profiles_v2 eller senere
    // (#5955-princippet) OG condition_model_v2 on. Flag off = ingen ekstra read.
    if (trainingOwnsRecovery && isS5ProfilesV2OrLater(rulesRevision) && await isConditionModelV2Enabled(supabase)) {
      const medicalBonusByTeam = await loadMedicalBonusByTeam(supabase, entrants.map((e) => e.team_id), { retryOnTransient: true });
      await applySameDateEnteringFatigueV2({ supabase, raceId: race.id, stageNumber, entrants, medicalBonusByTeam });
    } else if (trainingOwnsRecovery) {
      // A durable instant press keeps its date semantics across switch changes.
      await applySameDateEnteringFatigueV2({ supabase, raceId: race.id, stageNumber, entrants, instantOnly: true });
    }
    await refreezeAiEntrantsAfterStageStart({ supabase, entrants }); // #8808: AI-hold fast tilstand også efter etapestarten

    const engineInputRecorder = dryRun ? null : createEngineInputRecorder({ raceId: race.id }); // #1857
    if (race.race_type === "stage_race") {
      // #2072: simulér KUN dagens etape; klassementer akkumuleres fra de
      // persisterede etaperækker — slut-GC kan aldrig modsige publicerede gaps.
      const priorStageRows = stageIndex > 0
        ? await loadPriorStageRows({ supabase, raceId: race.id, beforeStageNumber: stageNumber })
        : [];
      ({ resultRows, passageRows, runs, incidents, moments, timelines, riderTracks } = buildStageRowsAccumulated({
        race, stagesSorted, stageIndex, entrants, pointsLookup, priorStageRows, v3, stageRoleOverrides,
        timeline: timelineEnabled, v4Engine, teamOrderRows, rulesRevision, engineInputRecorder, teamClassPerStage,
      }));
    } else {
      // Endagsløb (1 etape): buildRaceResults ER allerede én selv-konsistent
      // simulation af præcis denne dag — ingen akkumulering at hente. passageRows
      // er data-gated (Sub-2, #2770): computePassages returnerer altid tomt for
      // isStageRace=false, men filtreres for symmetri/fremtidssikring.
      const { resultRows: allRows, passageRows: allPassageRows, runs: allRuns, incidents: allIncidents, moments: allMoments, timelines: allTimelines, riderTracks: allRiderTracks } = buildRaceResults({ race, stages, entrants, pointsLookup, v3, stageRoleOverrides, timeline: timelineEnabled, v4Engine, teamOrderRows, trainingOwnsRecovery, rulesRevision, engineInputRecorder, teamClassPerStage });
      resultRows = allRows.filter((r) => r.stage_number === stageNumber);
      passageRows = (allPassageRows || []).filter((p) => p.stage_number === stageNumber);
      runs = allRuns.filter((r) => r.stage_number === stageNumber);
      incidents = (allIncidents || []).filter((inc) => inc.stage_number === stageNumber);
      moments = (allMoments || []).filter((m) => m.stage_number === stageNumber);
      timelines = (allTimelines || []).filter((t) => t.stage_number === stageNumber);
      riderTracks = (allRiderTracks || []).filter((t) => t.stage_number === stageNumber);
    }


    if (dryRun) {
      const stageWinner = resultRows.find((r) => r.result_type === "stage" && r.rank === 1);
      const gcPodium = resultRows
        .filter((r) => r.result_type === "gc" && r.rank <= 3)
        .sort((a, b) => a.rank - b.rank)
        .map((r) => ({ rank: r.rank, rider: r.rider_name }));
      return {
        dryRun: true,
        stageNumber, isFinalStage,
        rows: resultRows.length, stages: totalStages, entrants: entrants.length,
        stageWinner: stageWinner ? stageWinner.rider_name : null,
        gcPodium,
      };
    }

    // ── #1598: atomær per-etape-skrivning (counter-bump + race_results delete+insert)
    // i ÉN Postgres-transaktion via apply_stage_result-RPC. Lukker det skarpe crash-
    // vindue #1574 efterlod: et HÅRDT proces-kill mellem counter-bump og result-write
    // på en mellem-etape kunne efterlade stages_completed FORAN tomme race_results.
    // RPC'en committer de tre trin samlet eller ruller ALT tilbage — ingen partial state.
    //
    // FIX 5-lås (uændret prædikat): RPC'en bumper kun stages_completed WHERE
    // stages_completed = stageIndex. To næsten-samtidige runs (dobbelt-klik, eller
    // admin + scheduler) for samme løb beregner begge SAMME stageIndex; kun den FØRSTE
    // vinder. Taberen ser lockWon=false → afbryd FØR standings, så standings/præmier
    // ikke dobbelt-anvendes. status sættes IKKE her (FIX 1: status flippes sidst).
    //
    // #4148: lukker "sim"-fasen (entrants-load + etape-bygning ovenfor) FØR den
    // atomære result-write nedenfor — se __markPhase-opsætningen ved funktionens start.
    __markPhase("sim");

    // resultRows er allerede afgrænset til DENNE etape (linje ~691), og rækkerne har
    // points_earned/prize_money udledt via buildRacePointsLookup — RPC'en persisterer
    // dem 1:1 (samme normaliserede kolonne-mapping som applyRaceResults). Balance-NEUTRAL.
    //
    // #4147: er `write` allerede markeret færdig, ER rækkerne skrevet og counteren
    // bumpet af den afbrudte kørsel. Et nyt RPC-kald ville tabe låsen (prædikatet
    // stages_completed = stageIndex holder ikke længere) og afbryde os FØR de
    // manglende trin — så vi springer det over og genoptager kæden nedenfor.
    let lockWon = true;
    let rowsImported = 0;
    if (stepDone("write")) {
      __markPhase("write-resumed");
    } else {
      // #9231 (dommer M1): udtagne med afregnet dato på et hold, der starter, slettes først nu,
      // lige før etape 1 skrives (efter skrivningen tillader race_entries-vagten det ikke).
      // Et hold, der ikke kan stille op, beholder sine rækker og frigives som "stillede ikke op".
      if (stageIndex === 0 && persistEntries && settledRemovedAtStart.length) {
        await removeSettledStarterRows({ supabase, race, removedRows: settledRemovedAtStart, entrants });
      }
      // #9615: kun det samme vundne kald må bekræfte både resultat og markør.
      const atomicResume = resumeEnabled && await isAtomicStageResumeEnabled(supabase);
      ({ lockWon, rowsImported } = await applyStageResult(stageClaim?.resultClient ?? supabase, {
        raceId: race.id,
        stageIndex,
        stageNumber,
        totalStages,
        resultRows,
        ...(atomicResume ? { atomicResume: true } : {}),
      }));
      __markPhase("write");
      if (lockWon && atomicResume) finalizeDone.push("write");
      else if (lockWon) await markFinalizeStep("write");
      // #1857: kun den run der selv skrev etapens resultater gemmer inputtet (aldrig en genoptagelse). Kaster aldrig.
      if (lockWon) await persistEngineInputSnapshots({ supabase, race, recorder: engineInputRecorder });
    }
    if (!lockWon) {
      // Konkurrerende run vandt (eller stages_completed er allerede forbi denne etape).
      // RPC'en kørte INGEN side-effekter → sikkert at afbryde uden dobbelt-anvendelse.
      __logFinalizePhases();
      return {
        stageNumber, isFinalStage, skipped: "concurrent_lock_lost",
        rowsImported: 0, rows: 0, entrants: entrants.length, stages: totalStages,
      };
    }
    applied = { rowsImported };
    // #6514 (Codex-fund): kalenderen udleder lineupFrozen af stages_completed, saa den
    // cachede kalender skal toemmes naar en etape er committet, ellers viser
    // kalenderkortet en udtagelses-knap som lineup-endpointet afviser (op til 60 s).
    invalidateNamespace("calendar");
    // #6740: etape 1 er committet (låsen vundet) — først nu er "stillede ikke op" sandt.
    await sendDidNotStartNotices({ supabase, race, teamIds: droppedAtStart });
    // #6740 (review #6747): ved senere etaper afstemmes feltet, så en frigivelse der
    // fejlede ved etape 1 (eller et nedbrud før den) bliver indhentet. Best-effort med
    // logning: en fejl her må aldrig vælte en committet etape.
    if (stageIndex > 0) {
      try {
        await reconcileDidNotStartReleases({
          supabase, raceId: race.id, startFieldRiderIds: snapshotRiderIds(await loadEarliestRun({ supabase, raceId: race.id })),
        });
      } catch (err) {
        captureException(err, { tags: { flow: "race-run", stage: "did-not-start-reconcile" }, raceId: race.id });
      }
    }

    // Standings-recompute kører EFTER den atomære result-write committer. updateStandings
    // er en fuld re-derivation fra race_results (alle etaper) — inhærent idempotent og
    // self-healing, og var aldrig en del af counter↔results-desync'en. Et crash her
    // efterlader korrekte race_results + counter; en næste afvikling/recompute re-deriverer
    // standings. persistRuns (run-snapshot) er ligeledes additiv enrichment.
    //
    // #2877: FØR denne try/catch væltede en standings-fejl (fx statement timeout
    // under samtidige etape-afviklinger — se economyEngine.js's withSupabaseRetry-
    // kommentar) resten af funktionen, OG fordi stages_completed allerede er bumpet
    // af den atomære apply_stage_result-RPC ovenfor, kører etapen ALDRIG igen (den
    // reelle udløser: FIX 5-låsen forhindrer re-afvikling af samme stageIndex).
    // persistRuns/persistIncidents/persistStageMoments/applyFatigue nedenfor er IKKE
    // self-healende som standings er — de skrives PRÆCIS ÉN gang pr. etape. At lade
    // en standings-fejl vælte dem gjorde berigelsen gidsel for et recompute den intet
    // har med at gøre (19 etaper i 14 løb tabt permanent, målt i prod 25/7). Fanget +
    // Sentry-capturet (synligt, ikke tavst skjult) — standings retter sig selv ved
    // næste etape/recompute; berigelsen nedenfor skrives uanset udfaldet her.
    //
    // #4147: markeringen skrives kun når recomputen faktisk LYKKEDES. Fejler den,
    // fanger vi den (uændret, jf. #2877) OG lader trinnet stå umarkeret, så en
    // genoptagelse kører det igen i stedet for at lade løbet stå med stale standings.
    if (!stepDone("standings")) {
      if (stageClaim) await stageClaim.renew();
      let standingsOk = true;
      try {
        await ensureSeasonStandings(race.season_id);
        await updateStandings(race.season_id, race.id);
      } catch (err) {
        standingsOk = false;
        console.error(`  ⚠️  standings recompute failed after stage ${stageNumber} (race ${race.id}) — enrichment continues, standings will self-heal on next recompute: ${err.message}`);
        captureException(err, { tags: { flow: "race-run", stage: "standings-recompute" }, raceId: race.id, stageNumber });
      }
      // #4147: markér KUN ved succes. #2877-adfærden er uændret (fejlen vælter ikke
      // berigelsen nedenfor); forskellen er alene at et fejlet trin forbliver umarkeret
      // og derfor genoptages, i stedet for at løbet står med stale standings.
      if (standingsOk) await markFinalizeStep("standings");
    }
    // #5675 (Y7-opfølgning): ungdomsstillingen genberegnes samme sted som
    // seniorstillingen ovenfor. Kun for ungdomsløb (squad u23/junior) — no-op
    // for seniorløb, undgår et unødigt kald pr. seniorafvikling. Egen try/catch
    // (uafhængig af standings-trinnets resume-markering ovenfor): en fejl må
    // aldrig vælte finaliseringen, og retter sig selv ved næste etape/recompute
    // (samme best-effort-garanti som refreshRankingMatviewsSafe).
    if (isYouthSquad(race.squad)) {
      try {
        await refreshYouthStandings({ supabase, race, captureExceptionFn: captureException });
      } catch (err) {
        console.error(`  ⚠️  youth standings refresh failed after stage ${stageNumber} (race ${race.id}) — finalization continues, standings will self-heal on next recompute: ${err.message}`);
        captureException(err, { tags: { flow: "race-run", stage: "youth-standings-refresh" }, raceId: race.id, stageNumber });
      }
    }
    __markPhase("standings");

    // #3193: samme flytning som fuld-løb-stien ovenfor — refresh rangliste-
    // matviews LIGE EFTER season_standings er opdateret, ikke efter board-
    // weekend/notify-kæden nedenfor (se kommentaren ved den anden call-site for
    // den fulde diagnose). Kun ved final-etapen: mellem-etaper rammer aldrig
    // finalization-blokken nedenfor (early-return et par linjer nede), så uden
    // dette isFinalStage-tjek ville hver mellem-etape trigge en unødig 4x-RPC-
    // refresh — cron-fallback (10 min) dækker allerede mellem-etaper.
    if (isFinalStage) {
      const ran = await runFinalizeStep("matview", async () => {
        await requestRankingMatviewRefresh(supabase, { captureExceptionFn: captureException });
      });
      __markPhase(ran ? "matview" : "matview-resumed");
    }

    // #4147: HELE berigelsen er ét trin. Alle skrivningerne indeni er delete-then-insert
    // scopet til denne etape (persistRuns/persistPassages/persistIncidents/…), altså
    // idempotente — men de er IKKE indbyrdes atomare, så markeringen sættes først når
    // hele blokken er nået igennem. En afbrydelse midtvejs kører hele blokken igen, og
    // fordi simuleringen er seedet, skrives præcis de samme rækker.
    await runFinalizeStep("enrichment", async () => {
    if(trainingOwnsRecovery) {
      await freezeConditionLoadSnapshots({supabase,race,runs,stages,v3,stageRoleOverrides,v4Engine,teamOrderRows,rulesRevision});
      ({ incidents, timelines } = applyFrozenMedical({ race, runs, incidents, timelines }));
    }
    await persistRuns({ supabase, race, runs, source: runSource });
    // Sub-2 (#2770): samme scoping-mønster (denne etape alene) — data-gated,
    // no-op'er ved tom liste (legacy-løb uden rutedata).
    if (passageRows.length) {
      await persistPassages({ supabase, race, passageRows, stageNumbers: [stageNumber] });
    }
    // S4 (#1176): KUN denne etapes incidents — persistIncidents scoper delete-
    // then-insert til [stageNumber] alene, andre etapers race_incidents-rækker
    // røres ikke (samme idempotens-mønster som persistRuns/apply_stage_result).
    if ((v3 || v4Engine) && incidents.length) {
      await persistIncidents({ supabase, race, incidents, stageNumbers: [stageNumber], seasonNumber: seasonBefore?.number });
    }
    // #4418: EFTER persistIncidents — den scoper sit delete-then-insert til hele
    // etapen, saa raekkerne her ville blive slettet igen hvis de blev skrevet foer.
    // v3 ELLER v4 (#4879): det er loadAbandonedRiderIds der forbruger dem, og
    // den gren daekker nu begge motorer (se abandon-eksklusionen ovenfor).
    if (v3 || v4Engine) {
      await persistInjuryWithdrawals({ supabase, raceId: race.id, stageNumber, riderIds: injuryWithdrawals });
    }
    // S6 (#2355): samme scoping-mønster (denne etape alene).
    if ((v3 || v4Engine) && moments.length) {
      await persistStageMoments({ supabase, race, moments, stageNumbers: [stageNumber] });
    }
    // #2410 (event-log S1): samme scoping-mønster (denne etape alene) —
    // UAFHÆNGIGT af v3, egen flag-gate (timelineEnabled).
    if (timelineEnabled && timelines.length) {
      await persistStageTimelines({ supabase, race, timelines, riderTracks, stageNumbers: [stageNumber] });
    }
    // #3398 (Maiden Win Engine): career-firsts — UAFHÆNGIG af v3 (samme
    // begrundelse som simulateRace's call-site). Dækker BÅDE mellem-etaper og
    // final-etapen (denne blok kører før mellem-etapens early-return nedenfor).
    await runCareerFirstsDetection({
      supabase, race, resultRows, stageNumbers: [stageNumber],
      seasonNumber: seasonBefore?.number ?? null,
    });
    // #1099 (omdømme): samme scoping-mønster (denne etape alene). Dækker BÅDE
    // mellem-etaper (førertrøje-dage, etapesejre) og final-etapen (GC, trøjer).
    // Flag-gated inde i hook'en — default `off` skriver intet.
    await runReputationDetectionSafe({
      supabase, race, resultRows, stageNumbers: [stageNumber],
      seasonNumber: seasonBefore?.number ?? null,
    });
    }); // ── #4147: slut på "enrichment"-trinnet ───────────────────────────────────
    // #6278: kerne-rejsens milepæl, efter den committede apply_stage_result. Fire-and-forget.
    recordFirstRaceWithOwnSquadInBackground({ supabase, race, resultRows, stageNumber });

    // #1306 spec 6.4: træthed bygges af DENNE etapes belastning — PRÆCIS ét kald
    // (ikke 1..N: de tidligere etaper akkumulerede deres last i tidligere invokationer).
    //
    // #4147: ENGANGS-trin. applyRaceFatigue LÆGGER belastning TIL rider_condition.fatigue
    // — den er ikke idempotent, og to kørsler ville gøre feltet dobbelt trætte. Markeringen
    // sættes derfor efter FORSØGET (runFinalizeStep's attempt-once-gren), uanset udfald:
    // en manglende trætheds-skrivning er langt mindre skadelig end en dobbelt.
    await runFinalizeStep("fatigue", async () => {
      try {
        // S3 (#2034): denne etapes effort pr. rytter (kun når v3=true) — se
        // raceFatigue.applyRaceFatigue's jsdoc.
        // #5580 (M1 punkt 7): se simulateRace' tilsvarende note (kun v4).
        const effortByRider = !v3
          ? null
          : v4Engine
            ? resolvedEffortByRiderForStage(stageRoleOverrides, stageNumber, orderEffortByRiderForStage(teamOrderRows, stageNumber))
            : effortByRiderForStage(stageRoleOverrides, stageNumber);
        let loadSnapshot=null;
        if(trainingOwnsRecovery) {
          if(resuming) {
            // schema-columns-ok: condition_load_snapshot is added by this PR's tested 2026-09-29-5928-training-condition-date.sql; this read requires the disabled-by-default flag.
            const {data:saved,error}=await supabase.from('race_simulation_runs')
              .select('entrant_snapshot,condition_load_snapshot').eq('race_id',race.id).eq('stage_number',stageNumber).maybeSingle();
            if(error) throw new Error(`race condition snapshot: ${error.message}`);
            loadSnapshot=saved?.condition_load_snapshot;
          } else loadSnapshot=runs.find(run=>run.stage_number===stageNumber)?.condition_load_snapshot;
          if(!Array.isArray(loadSnapshot)||!loadSnapshot.length) throw new Error('Immutable current stage condition snapshot required');
        }
        await applyFatigue({ supabase, riderIds: loadSnapshot?.map(row=>row.rider_id) ?? entrants.map((e) => e.rider_id), profileType: thisStage.profile_type, effortByRider, raceId: race.id, stageNumber, loadSnapshot, ...v4RulesRevisionArg(rulesRevision) });
      } catch (err) {
        // #2389 A2: mirror fuld-sim-grenen ovenfor — capture.
        console.error(`  ⚠️  race fatigue upsert failed (stage ${stageNumber}, ${thisStage.profile_type}): ${err.message}`);
        captureException(err, { tags: { flow: "race-run", stage: "fatigue-upsert" }, raceId: race.id, stageNumber });
        // #9231: afregnet dato => et genforsøg kan aldrig lykkes. Hold løbet (én alarm), så
        // scheduleren holder op med at prøve hvert femte minut. Reparationen er ejer-gated.
        if (trainingOwnsRecovery && isSettledDateLoadError(err)) {
          // Sentry CYCLINGZONE-BV: uden dato og antal sagde alarmen "date ? ... ? starter(s)".
          // Datovagten slås op bedst muligt; fejler opslaget, holdes løbet stadig.
          let guard = null;
          try {
            guard = await stageDateGuard({ supabase, race, stageNumber, riderIds: entrants.map((e) => e.rider_id), teamIds: entrants.map((e) => e.team_id), now });
          } catch (guardErr) { // best-effort: holdet skrives alligevel; kun alarmens dato og antal mangler
            console.error(`  ⚠️  race ${race.id} stage ${stageNumber}: date lookup for the hold failed: ${guardErr.message}`);
          }
          await holdSettledDate({ supabase, race, stageIndex, stageNumber, isFinalStage, tickDate: guard?.tickDate ?? null, settled: guard?.settled ?? null, now, stageClaim });
        }
        if (trainingOwnsRecovery) throw err;
      }
    });

    // #3470: eksplicit hviledags-restitution — game_day-hul til NÆSTE etape (GT-rest-dag)
    // tickes HER, umiddelbart efter DENNE etapes egen fatigue-skrivning (post-lock, samme
    // sti som applyFatigue ovenfor) — IKKE ved starten af næste etapes invokation. Det
    // garanterer idempotens: kun den VINDENDE afvikling af DENNE etape (FIX 5-låsen
    // ovenfor) når hertil, så et genforsøg/samtidigt kald af samme stageIndex kan
    // ALDRIG dobbelt-anvende restitutionen. Næste etapes loadEntrantsForRace læser den
    // restituerede rider_condition.fatigue som en frisk DB-læsning — ingen ekstra kode
    // nødvendig i simuleringsstien (samme mekanik buildStageRowsAccumulated's docstring
    // beskriver: "…plus evt. restitution mellem etapedage").
    //
    // #4147: ENGANGS-trin af samme grund som fatigue ovenfor — restitutionen TRÆKKER FRA
    // rider_condition.fatigue, så en dobbelt-anvendelse ville give feltet en hviledag det
    // aldrig havde. Kun markeret som et trin når der faktisk ER et game_day-hul
    // (hasRestDayGap), så markeringen aldrig lover et trin der ikke skal køre.
    if (hasRestDayGap) {
      await runFinalizeStep("rest-day", async () => {
        if (trainingOwnsRecovery) return;
        const nextGd = stagesSorted[stageIndex + 1]?.game_day;
        const curGd = thisStage.game_day;
        const restDays = Math.max(0, nextGd - curGd - 1);
        try {
          const recoveryAbilityByRider = new Map(entrants.map((e) => [e.rider_id, e.abilities?.recovery]));
          await applyGrandTourRestDayFatigueFn({
            supabase, riderIds: entrants.map((e) => e.rider_id), restDays, recoveryAbilityByRider,
          });
        } catch (err) {
          console.error(`  ⚠️  GT hviledags-restitution fejlede (race ${race.id} efter etape ${stageNumber}, ${restDays} hviledage): ${err.message}`);
          captureException(err, { tags: { flow: "race-run", stage: "gt-rest-day-fatigue" }, raceId: race.id, stageNumber });
        }
      });
    }
    // #4148: lukker "enrichment"-fasen (persistRuns/…/fatigue ovenfor).
    __markPhase("enrichment");

    // ── Mellem-etape: INGEN finalization. status forbliver scheduled (binær enum). ──
    if (!isFinalStage) {
      // #2523: per-etape "din etape er kørt"-notifikation til deltagende managers.
      // KUN her (ikke i finalization-grenen nedenfor) — final-etapen får i stedet
      // notifyInApp's samlede klassements-notifikation, så en manager aldrig får
      // to beskeder for samme etape. Best-effort (samme mønster som notifyDiscord/
      // notifyInApp): en notif-fejl må ikke vælte afviklingen.
      //
      // #4147: ENGANGS-trin — den sender udad. Markeres efter forsøget, så en
      // genoptagelse aldrig giver managere to beskeder om samme etape.
      await runFinalizeStep("notify", async () => {
        if (!notifyStageInApp) return;
        try {
          await notifyStageInApp({ race, stageNumber, totalStages });
        } catch {
          // best-effort: notificationService capturer internt, tavs slugning er bevidst.
        }
      });
      __markPhase("notify");
      // #4147: mellem-etapen er i mål — ryd markeringen. NULL = intet i gang, og det er
      // netop fraværet af en markering vagten bruger til at se at alt er godt.
      await clearFinalizeState();
      __logFinalizePhases();
      return { stageNumber, isFinalStage, rowsImported: applied.rowsImported, rows: resultRows.length, entrants: entrants.length, stages: totalStages, ...(resuming ? { resumed: true } : {}) };
    }
  }

  // ── FINALIZATION (final-etape ELLER recovery) ───────────────────────────────
  // FIX 1: kør finalization FØR status='completed'. recomputeSeasonRaceDays er idempotent
  // og processBoardWeekend er sikker at gen-køre; et crash her efterlader status != completed
  // → recovery-stien ovenfor genoptager. status flippes KUN hvis finalization lykkes.
  //
  // #4147: recomputeSeasonRaceDays + processBoardWeekend er ÉT trin. Begge er
  // idempotente (re-derivation henholdsvis previous-vs-new-diff), så en afbrydelse
  // midtvejs betyder blot at trinnet kører helt om ved næste tick.
  const __boardRan = await runFinalizeStep("board", async () => {
  const newRaceDaysCompleted = await recomputeRaceDays({ supabase, seasonId: race.season_id });

  if (seasonBefore?.id) {
    try {
      await processBoardWeekend({
        supabase,
        season: {
          ...seasonBefore,
          race_days_completed: Number.isFinite(Number(newRaceDaysCompleted))
            ? newRaceDaysCompleted
            : seasonBefore.race_days_completed,
        },
        previousRaceDaysCompleted: seasonBefore.race_days_completed ?? null,
        // #3144 · league_division_id med, så weekend-financen kun skriver et
        // race-mærket board_satisfaction_events-row for hold i løbets EGEN
        // pulje (ellers "reagerer" andre divisioners boards på dette løb).
        race: { id: race.id, name: race.name, league_division_id: race.league_division_id ?? null, squad: race.squad ?? "senior" },
      });
    } catch (error) {
      // #2389 A2: mirror fuld-sim-grenen — capture.
      console.error("  ⚠️  board weekend update failed after stage simulation:", error.message);
      captureException(error, { tags: { flow: "race-run", stage: "board-weekend" }, raceId: race.id });
    }
  }
  }); // ── #4147: slut på "board"-trinnet ──────────────────────────────────────────
  __markPhase(__boardRan ? "board" : "board-resumed");

  // #4147: ENGANGS-trin. Discord-embed + in-app-notifikation SENDER UDAD; en
  // gentagelse er synlig for spillerne. Markeres efter forsøget.
  //
  // #3624 (LOAD-BEARING — flyt ikke markeringen ind i `fn`): med
  // race_notify_outbox_enabled på afleverer notifyDiscord beskeden i en udgående
  // kø i stedet for at sende den. Fordi runFinalizeStep markerer engangs-trin i
  // sit `finally` — altså EFTER `fn` er løbet færdigt — er kø-rækken committet
  // før finalize_state siger "notify kørt". Et nedbrud mellem de to skridt
  // efterlader derfor en umarkeret række, ikke en tavst tabt besked. Det er
  // punkt 1 i kontrakten i docs/audits/2026-09-18-3624-loebsforsinkelser.md §5.
  //
  // Sidegevinst ved markeringen: den gamle finalizationPending-recovery sprang
  // notifikationen HELT over (den kunne ikke vide om den var sendt), så et løb der
  // crashede før notify aldrig fortalte nogen at det var kørt. Med markeringen ved vi
  // det præcist — og sender netop den besked der mangler.
  const __notifyRan = await runFinalizeStep("notify", async () => {
  if (notifyDiscord) {
    try {
      // Embed = HELE løbets race_results (alle etaper) genlæst fra DB, ikke kun
      // final-etapens nybyggede rækker — så GC-vinder + alle etapevindere vises.
      // #3331: grand tours already exceed 1000 race_results rows in prod — paginate.
      const wholeRaceRows = await fetchAllRows(() => supabase
        .from("race_results")
        .select("result_type, rank, rider_name, stage_number")
        .eq("race_id", race.id)
        .order("id", { ascending: true }));
      // S4 (#1176): stage-by-stage-stiens `incidents`-variabel er scopet til KUN
      // final-etapen (linje ~1483 filtrerer på stageNumber) — for DNF-linjen i
      // hele-løbet-embeddet re-hentes derfor race_incidents for HELE løbet her.
      // Ingen v3-gate nødvendig: `v3` er blok-scopet til `if (!finalizationPending)`
      // ovenfor og findes IKKE i recovery-grenen — men det er også overflødigt,
      // for var flaget OFF da løbet blev afviklet, er der ganske enkelt aldrig
      // skrevet nogen rækker for dette race_id, og forespørgslen returnerer [] helt
      // af sig selv. Samme graceful-degradation-regel som frontendens forespørgsel
      // (RaceDetailPage.jsx): tabellen er endnu ikke migreret i prod ved denne
      // slices merge, en fejl må ALDRIG vælte afviklingen — kun logges + [].
      let incidentsForDiscord = [];
      try {
        const { data: incRows, error: incErr } = await supabase
          .from("race_incidents")
          .select("stage_number, rider_id, kind, outcome")
          .eq("race_id", race.id);
        if (incErr) throw incErr;
        incidentsForDiscord = await enrichIncidentsForDiscord({ supabase, incidents: incRows || [] });
      } catch (err) {
        console.warn(`  ⚠️  race_incidents fetch failed (Discord DNF-linje udelades): ${err.message}`);
      }
      // FIX 1: undgå dobbelt-send ved re-finalization. Et discord_sent-flag i admin_log
      // ville kræve en CHECK-constraint-migration (uden for scope); i stedet er denne
      // notifyDiscord-callback selv idempotent (cron-laget de-duper på løb), OG recovery
      // sker kun efter et crash hvor en embed sjældent allerede nåede ud. Vi sender derfor
      // KUN hvis dette IKKE er en recovery-genkørsel — den normale final-etape sender én gang.
      if (!finalizationPending) {
        await notifyDiscord({ race, resultRows: wholeRaceRows || resultRows, incidents: incidentsForDiscord });
      }
    } catch {
      // best-effort: Discord-fejl må ikke vælte afviklingen; sendWebhook capturer selv
      // persistente 4xx-routing-fejl (#2395), så en tavs slugning her er bevidst.
    }
  }

  // #1952 · In-app resultat-notifikation til hver deltagende menneske-manager,
  // KUN på den faktiske final-etape (samme finalizationPending-guard som Discord:
  // undgå dobbelt-send ved recovery-genkørsel; notifyUser dedup'er desuden 24t).
  if (notifyInApp && !finalizationPending) {
    try {
      await notifyInApp({ race });
    } catch {
      // best-effort: in-app notif-fejl må ikke vælte afviklingen; notificationService
      // capturer internt (#2394), så en tavs slugning her er bevidst (#2395).
    }
  }
  }); // ── #4147: slut på "notify"-trinnet ─────────────────────────────────────────
  __markPhase(__notifyRan ? "notify" : "notify-resumed");

  // FIX 1: status='completed' sættes SIDST — efter al finalization er lykkedes. Idempotent
  // (en recovery-genkørsel sætter samme værdi). stages_completed sættes også (recovery-sti
  // hvor låsen ikke kørte; normal-sti har allerede sat den via låsen, så dette er en no-op-værdi).
  // #2974: samme tjek som fuld-sim-stien fik i #2898. Resultaterne ER skrevet på
  // dette tidspunkt; fejler status-flaget tavst, står løbet som "ikke afviklet"
  // trods skrevne race_results — og recovery-genkørslen vil forsøge at afvikle
  // det igen oven på dem. Tjek + kast, så retry-laget kan gribe det.
  //
  // #4147: status-flippet + de to flush'es er ÉT trin, og det er det SIDSTE. Alt der
  // kan gå galt før dette punkt efterlader status != 'completed' — hvilket er præcis
  // den tilstand både den gamle recovery-sti OG vagten kan se og handle på.
  const __statusFlushRan = await runFinalizeStep("status-flush", async () => {
  const { error: statusError } = stageClaim
    ? await stageClaim.complete(totalStages).then(() => ({ error: null }))
    : await supabase.from("races")
    .update({ status: "completed", stages_completed: totalStages })
    .eq("id", race.id);
  if (statusError) {
    const err = new Error(
      `Failed to mark race ${race.id} as completed after stage finalization — results ARE written, ` +
        `only the status flag failed: ${statusError.message}`,
    );
    console.error(`  ⚠️  ${err.message}`);
    captureException(err, { tags: { flow: "race-run", stage: "race-status-completed" }, raceId: race.id });
    throw err;
  }

  // #1995: løbet er finaliseret → flush parkerede holdskifter for deltagerne.
  // Idempotent, så den kører også i recovery-genkørsel (ingen finalizationPending-guard).
  await flushDeferredTransfersSafe({ supabase, race });
  await executePendingReleasesSafe({ supabase, race }); // #8153
  // #4423: løbet er finaliseret → flush udskudte akademi-optagelser for deltagerne.
  await flushDeferredAcademySigningsSafe({ supabase, race });
  }); // ── #4147: slut på "status-flush"-trinnet ───────────────────────────────────
  __markPhase(__statusFlushRan ? "status-flush" : "status-flush-resumed");

  // #3193: normal final-etape-afvikling refresher allerede tidligere i denne
  // funktion (lige efter updateStandings, isFinalStage-gated) — et kald her
  // ville blot gentage det samme (harmløst, men spildt RPC-arbejde). KUN
  // recovery-grenen (finalizationPending=true) sprang det tidlige kald over,
  // fordi hele `if (!finalizationPending)`-blokken (inkl. updateStandings)
  // ikke køres igen på et allerede-skrevet resultat — recovery skal derfor
  // stadig refreshe her, ellers forbliver global_rank_mv stale efter en
  // crash-recovery-genoptagelse indtil næste 10-min cron-tick.
  if (finalizationPending) {
    await runFinalizeStep("matview", async () => {
      await requestRankingMatviewRefresh(supabase, { captureExceptionFn: captureException });
    });
    __markPhase("matview");
  }

  // #4147: afslutningen er i mål — ryd markeringen. Fra dette øjeblik har løbet igen
  // ingen igangværende afslutning, og vagten (raceFinalizeWatch.ts) ser intet.
  await clearFinalizeState();

  // #4148: sidste log-linje for denne invokation — dækker BÅDE normal
  // final-etape-afvikling og recovery-genoptagelse (finalizationPending).
  __logFinalizePhases();

  return {
    stageNumber, isFinalStage,
    rowsImported: applied.rowsImported, rows: resultRows.length,
    entrants: entrants.length, stages: totalStages,
    ...(finalizationPending ? { recovered: true } : {}),
    ...(resuming ? { resumed: true } : {}),
  };
}
