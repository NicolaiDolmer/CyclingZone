import { isAutomaticSeasonCutoverEnabled } from "./lib/seasonCutover9302.js";
/**
 * Cycling Zone Manager — Scheduled Tasks (Cron)
 * ===============================================
 * Runs background jobs:
 *   - Every 60s: finalize expired auctions
 *   - Every 24h: check debt interest warnings (statisk message → dedup-safe, #607)
 *
 * To run standalone:
 *   node cron.js
 *
 * Or integrate into server.js for single-process deployment.
 */

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { finalizeExpiredAuctions as finalizeExpiredAuctionsShared } from "./lib/auctionFinalization.js";
import { getMarketPauseState, isAuctionsBlocked } from "./lib/marketPause.js";
import {
  notifyTeamOwner as notifyTeamOwnerShared,
  notifyUser as notifyUserShared,
  emitRaceResultNotifications, // #1952
  emitStageResultNotifications, // #2523
} from "./lib/notificationService.js";
import {
  notifyAuctionWon,
  notifyBoardUpdateDM,
  getResultWebhooksAndLabel,
  sendWebhook,
  getBotToken,
  drainDiscordDmOutbox,
  drainDiscordWebhookOutbox,
  enqueueRaceResultNotify, // #3624
  drainRaceNotifyOutbox, // #3624
  getOpsWebhook,
  sendOpsWebhook,
  sendOpsWebhookNoMention,
} from "./lib/discordNotifier.js";
import { deliverRaceResultNotify, RACE_RESULT_MESSAGE_TYPE } from "./lib/raceNotifyOutbox.js"; // #3624
import { isRaceNotifyOutboxEnabled } from "./lib/raceNotifyOutboxFlag.js"; // #3624
import { runPushSweepOnce } from "./lib/pushService.js"; // #6590
import { flushDmRunGuard } from "./lib/discordDmRateGuard.js"; // #2571
import { makeBoardDmNotifier, makeInAppBoardNotifier } from "./lib/boardDmMirror.js"; // #2619, #8196
import { syncAllDivisionRoles } from "./lib/discordRoleSync.js";
import { processSquadEnforcementCron } from "./lib/squadEnforcement.js";
import { loadSingleActiveSeason } from "./lib/activeSeasonLookup.js";
import { runSelectionWarningSweep } from "./lib/selectionWarningSweep.js"; // #2180
import { runSeniorStartReminderSweep } from "./lib/seniorStartReminder.js"; // #5867
import { runJourneyMilestoneSweep } from "./lib/journeyMilestones.ts"; // #9081
import { processBoardAutoAcceptCron } from "./lib/boardAutoAccept.js";
import { processMandateAutoAcceptCron } from "./lib/boardMandateAutoAccept.js";
import { isParkedTeam } from "./lib/managerParking.js"; // #8110
import { countStaleActiveMandates } from "./lib/boardMandateEngine.js"; // #6773
import { processMidSeasonReviewCron } from "./lib/boardMidSeason.js";
import { processDailySeasonCountCheck } from "./lib/dailySeasonCountCheck.js";
import { advanceSeasonCutover } from "./lib/seasonTransition.js";
import { listSeasonCutoverBlockers, readPlannedCutoverAt } from "./lib/seasonCutoverStart9435.js";
import { createSeasonCutoverTick } from "./lib/seasonCutoverTick9435.js";
import { checkSeasonTransitionKeyDrift } from "./lib/seasonTransitionKeyGuard.js"; // #4129
import { processDiscordBotTokenCheck } from "./lib/discordBotTokenCheck.js";
import { runTrainingSweep } from "./lib/trainingSweep.js";
import { runGradualAgingCron } from "./lib/gradualAging8531.ts"; // #8531
import { runRiderHistoryCheck } from "./lib/riderHistoryCheck2490.ts"; // #2490
import { runTrainingDayCloseSweep, createTrainingDayCloseFailureTracker, dryRunTomorrowTrainingDate, TrainingDateSpanError } from "./lib/trainingDayCloseTrigger.js"; // #4847, #8914
import { runAiRecoverySweep } from "./lib/aiRecoverySweep.js";
import { runScoutSweep } from "./lib/scoutSweep.js";
import { runWageDeductionSweep } from "./lib/wageDeductionSweep.js";
import { runAutoPrizeSweep } from "./lib/autoPrizeSweep.js";
import { isAutoPrizeEnabled } from "./lib/autoPrizeFlag.js";
import { runStageScheduler } from "./lib/stageScheduler.js";
import { startClockAlignedInterval } from "./lib/schedulerTick.js"; // #3624 trin 1
import { runHalfFinalizedRaceWatch } from "./lib/raceFinalizeWatch.ts"; // #4147
import { refreshRankingMatviewsGated } from "./lib/refreshRankingMatviews.js"; // #5911
import { takeGlobalRankWeeklySnapshotSafe } from "./lib/globalRankWeeklySnapshot.js";
import { isStageSchedulerEnabled } from "./lib/stageSchedulerFlag.ts";
import { isRaceEngineV2Enabled } from "./lib/raceEngineFlag.js";
import { processStallWatchdog } from "./lib/stallWatchdog.js";
import { createOutageMonitor, OUTAGE_PROBE_INTERVAL_MS } from "./lib/outageMonitor.js"; // #6854
import { runAdminSimulateStage, buildRaceSimEmbed } from "./lib/adminSimulateRace.js";
import { stageClaimProtocol } from "./lib/stageClaim.js"; // #9684
import { makeEnsureSeasonStandings } from "./lib/seasonStandingsBootstrap.js";
import { updateStandings } from "./lib/economyEngine.js";
import { runStarterSquadHealSweep } from "./lib/starterSquadHealSweep.js";
import { runAcademyHealSweep } from "./lib/academyHealSweep.ts";
import { runRiderDeriveHealSweep } from "./lib/riderDeriveHealSweep.js";
import { runAiTeamTrimHealSweep } from "./lib/aiTeamTrimHealSweep.js";
import { singleFlight } from "./lib/singleFlight.js";
import { runDeferredTransferHealSweep } from "./lib/deferredTransferHealSweep.js"; // #3330
import { runRaceEntryGeneratorSweep } from "./lib/raceEntryGeneratorSweep.js";
import { runIntakeOfferExpirySweep } from "./lib/academyIntakeExpirySweep.js";
import { runSundayIntakeTick } from "./lib/sundayIntakeTick.js";
import { isAcademyIntakePullEnabled } from "./lib/academyIntakePullFlag.ts";
import { runAcademyWeeklyPullSweep } from "./lib/academyWeeklyPull.ts";
import { runAcademyPullReminderSweep } from "./lib/academyReminder.ts";
import { runSeasonTransitionReminder } from "./lib/seasonTransitionReminder7250.js"; // #7250
import { runChampionTitlesTick } from "./lib/championTitles7824.js"; // #7824
import { runYouthSeatQueue } from "./lib/youthSeats.ts"; // #8931
import { runMarketValueLevelCorrectionGateSweep } from "./lib/marketValueLevelCorrectionGate.js"; // #3449
import { runSundayValueSweep } from "./lib/sundayValueSweep.js"; // #4419
import { runSundayPotentialEstimateTick } from "./lib/sundayPotentialEstimateSweep.js"; // #7685
import { runPotentialEstimateTeamChangeTick } from "./lib/potentialEstimateTeamChangeSweep.js"; // #7685
import { runPrognosisTrendTick } from "./lib/prognosisTrendSweep.js"; // #8604 trend-prognosen
import { runYouthPlacesWatch } from "./lib/youthPlacesWatch.ts"; // #8931
import { runTalentMarksDailyTick, TALENT_MARKS_TICK } from "./lib/talentMarks7879.js"; // #7879
import { runBalanceDriftWatch } from "./lib/balanceDriftWatch.js";
import { runOwnershipInvariantWatch } from "./lib/ownershipInvariantWatch.ts";
import { runRiderDoubleBookingWatch } from "./lib/riderDoubleBookingWatch.js";
import { runSquadEntryGateWatch } from "./lib/squadEntryGate.js"; // #6489
import { buildAlertSignature, shouldAlertOnChange } from "./lib/opsAlertDedupe.js";
import { configureActionTimingFlush, FLUSH_INTERVAL_MS as ACTION_TIMING_FLUSH_MS } from "./lib/actionTimingMonitor8101.js"; // #8101
import { runTrainingSlotHealthWatch } from "./lib/trainingSlotHealthWatch.js"; // #3639
import { runEmailWelcomeSweep } from "./lib/emailWelcomeSweep.js"; // #2725
import { runEmailDay1Sweep } from "./lib/emailDay1Sweep.js"; // #2725
import { runEmailRaceDigestSweep } from "./lib/emailRaceDigestSweep.js"; // #2725
import { processEmailRetryDrain } from "./lib/emailRetrySweep.js"; // #3600
import { runEmailHealthReport } from "./lib/emailHealthReport.js"; // #2853
import { runDiscordRaceDigestSweep } from "./lib/discordRaceDigestSweep.js"; // #3400
import { runDiscordWelcomeSweep } from "./lib/discordWelcomeSweep.js"; // #5130
import { runRoadmapDeliveredNotify } from "./lib/roadmapDeliveredNotify.js"; // #7792
import { runSeasonDocumentarySweep } from "./lib/seasonDocumentarySweep.js"; // #3402
import { createAluntaClient } from "./lib/alunta.js"; // #2736
import { runAluntaSubscriptionReconcile } from "./lib/aluntaSubscriptionReconcile.js"; // #2736
import { isAluntaReconcileEnabled } from "./lib/aluntaReconcileFlag.js"; // #2736
import { runAluntaOverdueWatch } from "./lib/aluntaOverdueWatch.js"; // #4514
import { runAluntaPeriodRollWatch } from "./lib/aluntaPeriodRollWatch.js"; // #4555
import { runFairplayScoringSweep } from "./lib/fairplayFlagsCron.js"; // #3138
import { captureException as sentryCapture, monitorCron, captureCheckIn, setCronHeartbeatRecorder } from "./lib/sentry.js";
import { evaluateCronRuntimeGuard } from "./lib/cronRuntimeGuard.js"; // #drift-3-9 — lokal proces må ikke tikke mod prod
// #2892 — egen cron-heartbeat-vagt (backup for Sentrys kvote-begrænsede
// cron-monitorer, se lib/cronHeartbeat.js for den fulde forklaring).
import {
  recordCronCheckIn,
  primeCronHeartbeatCheckIns,
  cadenceSecondsFromConfig,
  runCronHeartbeatSweepCron,
} from "./lib/cronHeartbeat.js";
// #2892 — cron-monitor-registret (config-cadences + ALL_CRON_MONITORS) er
// udtrukket til lib/cronMonitorRegistry.js, så det kan importeres direkte af
// backend/cron.monitorCoverage.test.js i stedet for regex-parses som rå
// tekst. Se filen for den fulde forklaring + bidragyder-kontrakten.
import {
  CRON_MONITOR_1MIN,
  CRON_MONITOR_5MIN,
  CRON_MONITOR_15MIN,
  CRON_MONITOR_30MIN,
  CRON_MONITOR_60MIN,
  CRON_MONITOR_GROWTH_SNAPSHOT,
  CRON_MONITOR_24H,
  CRON_MONITOR_SUNDAY_VALUE,
  CRON_MONITOR_SUNDAY_START,
  CRON_MONITOR_EMAIL_HEALTH,
  CRON_MONITOR_EMAIL_RACE_DIGEST,
  CRON_MONITOR_DISCORD_RACE_DIGEST,
  CRON_MONITOR_SEASON_TRANSITION_REMINDER,
  CRON_MONITOR_ACADEMY_REMINDER,
  CRON_MONITOR_POTENTIAL_ESTIMATE_SUNDAY,
  CRON_MONITOR_RIDER_HISTORY_CHECK,
  ALL_CRON_MONITORS,
} from "./lib/cronMonitorRegistry.js";
// #6858 — job med fast tidspunkt planlaegges efter dansk vaegur, ikke fra proces-start.
import { startWallClockSchedule, DEPLOY_OVERLAP_GRACE_MS } from "./lib/wallClockScheduler.js";
import { retryMaintenance } from "./lib/retryMaintenance.js";
import { withSupabaseRetry } from "./lib/supabaseErrorNormalize.js";
import { growthSnapshotDates, runGrowthSnapshotTick, unfinishedGrowthSnapshotDates } from "./lib/growthSnapshotLifecycle.js";
import { createSupabaseFetchWithRetry } from "./lib/supabaseFetchRetry.js";
const __envdir = dirname(fileURLToPath(import.meta.url));
// cron.js ligger i backend/-roden: ".env" er backend/.env (som server.js). "../.env" pegede
// uden for backend/ (#6367, fanget af railway.backendOnlyFiles.test.js).
dotenv.config({ path: join(__envdir, ".env"), quiet: true });

// #7675 — læsninger/upserts prøves igen ved kortvarige Cloudflare-HTML-svar.
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
  global: { fetch: createSupabaseFetchWithRetry() },
});

// #2892 — kobl den egne cron-heartbeat-vagt ind i monitorCron (lib/sentry.js).
// DI i stedet for at kopiere et check-in-kald ind i hvert af de ~40
// monitorCron(...)-kaldsteder herunder — se cronHeartbeat.js's fil-header.
setCronHeartbeatRecorder((monitorSlug, monitorConfig) =>
  recordCronCheckIn({
    supabase,
    jobSlug: monitorSlug,
    cadenceSeconds: cadenceSecondsFromConfig(monitorConfig),
    captureExceptionFn: sentryCapture,
  })
);
const aluntaClient = createAluntaClient(); // #2736 — lazy: kaster først ved faktisk kald hvis ALUNTA_API_TOKEN mangler

const XP_REWARDS = {
  auction_won: 15,
  auction_sold: 10,
};

// ─── Auction Finalizer ────────────────────────────────────────────────────────

async function finalizeExpiredAuctions() {
  // #2571: flush ved tick-start (ikke -slut) — så forrige tick's fire-and-forget
  // discordNotify-kald (se nedenfor) har haft ~60s til at lande, uden at vi
  // rører selve leverings-logikken (ingen ny await tilføjet i finalize-stien).
  flushDmRunGuard(["auction_won"]);

  // Skip finalization while auctions are paused — otherwise frozen auctions whose
  // calculated_end is past would silently finalize before the admin resumes the market.
  // On resume, /api/admin/market/resume shifts calculated_end forward by the pause duration.
  const pauseState = await getMarketPauseState(supabase);
  if (isAuctionsBlocked(pauseState.level)) return;

  const results = await finalizeExpiredAuctionsShared({
    supabase,
    notifyTeamOwner,
    // cronRun:true — se notifyAuctionWon i discordNotifier.js: dette er den ene
    // af to kaldere (den anden er admin-request-scopet finalize i routes/api.js,
    // som bevidst IKKE sætter cronRun).
    discordNotify: (args) => notifyAuctionWon({ ...args, cronRun: true }).catch(() => {}),
    logActivity,
    awardXP: awardTeamOwnerXP,
    now: new Date(),
    onError: ({ auctionId, error }) => {
      console.error(`  ❌ Failed to finalize auction ${auctionId}:`, error.message);
      // #1872: en fastlåst auktion kørte ~25 min i en cron-retry-loop uden alarm,
      // fordi denne sti tidligere kun console.error'ede. Surfacér nu i Sentry, så
      // en gentaget finalize-fejl opdages med det samme i stedet for tavst.
      sentryCapture(error, { tags: { cron: "auctions" }, extra: { auctionId } });
    },
  });

  if (!results.length) return;

  console.log(
    `⚡ Finalized ${results.filter((result) => result.ok).length}/${results.length} expired auctions`
  );
}

// ─── Debt Warnings ────────────────────────────────────────────────────────────
// Cadence: 24h (#607). Tidligere 6h cadence + dynamisk balance i message bypassede
// notifyUser-dedup, så et team kunne få op til 4 warnings/døgn ved svingende saldo.
// Nu: statisk message + 24h cadence → garanteret én warning/døgn per team.
// UI viser den faktiske balance på Økonomi-siden.

export async function checkDebtWarnings({
  supabaseClient = supabase,
  now = new Date(),
  notifyUserFn = notifyUserShared,
  captureExceptionFn = sentryCapture,
} = {}) {
  const { data: fetchedTeams, error: teamsError } = await supabaseClient
    .from("teams")
    .select("id, name, balance, user_id, parked_at")
    .eq("is_ai", false)
    .eq("is_bank", false)
    .eq("is_frozen", false)
    .lt("balance", 0);
  if (teamsError) throw teamsError;
  // #8110 · Bestyrelsen er frosset for parkerede hold (#5902, A): samme filter
  // som #8068/#8103, og fail-closed hvis parked_at mangler i opslaget.
  if ((fetchedTeams || []).some((team) => team?.parked_at === undefined)) {
    throw new Error("debt warnings: teams.parked_at mangler i hold-opslaget, intet sendt (#8110 fail-closed)");
  }
  const teams = (fetchedTeams || []).filter((team) => !isParkedTeam(team));
  const parkedSkipped = (fetchedTeams || []).length - teams.length;

  let sent = 0;
  let errors = 0;
  for (const team of teams) {
    try {
      const result = await notifyUserFn({
        supabase: supabaseClient,
        userId: team.user_id,
        type: "board_update",
        // title/message er DA fallback for legacy rows + dedup-signatur (#607).
        // #678 Track 3: metadata.{titleCode, messageCode} driver locale-rendering
        // via NotificationsPage → renderBackendMessage, så engelske spillere ser
        // engelsk i stedet for den hardcodede danske streng.
        title: "⚠️ Negativ saldo",
        message: "Dit hold har negativ saldo. Tjek Økonomi-siden for detaljer.",
        metadata: {
          titleCode: "notif.debtWarning.title",
          messageCode: "notif.debtWarning.message",
        },
        now,
      });
      if (result?.delivered) sent += 1;
    } catch (err) {
      errors += 1;
      console.error(`  ❌ debt warning failed for team ${team.id}:`, err.message);
      if (captureExceptionFn) {
        captureExceptionFn(err, {
          tags: { cron: "debt-warnings" },
          extra: { teamId: team.id, userId: team.user_id },
        });
      }
    }
  }

  if (sent) console.log(`  ⚠️  Debt warnings sent to ${sent} teams`);
  if (parkedSkipped) console.log(`  ⏸️  Debt warnings: ${parkedSkipped} parkerede hold sprunget over (#8110)`);
  if (errors) console.error(`  ❌ Debt warnings: ${errors} fejl (per-team try/catch isolerede)`);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function notifyTeamOwner(teamId, type, title, message, relatedId = null, metadata = null) {
  await notifyTeamOwnerShared({
    supabase,
    teamId,
    type,
    title,
    message,
    relatedId,
    metadata,
  });
}

async function awardUserXP(userId, action) {
  if (!userId || !XP_REWARDS[action]) return;
  const amount = XP_REWARDS[action];
  const { data: user, error } = await supabase
    .from("users")
    .select("xp, level")
    .eq("id", userId)
    .single();

  if (error || !user) return;

  const newXp = (user.xp || 0) + amount;
  const newLevel = Math.min(50, Math.floor(newXp / 100) + 1);

  await supabase.from("users").update({ xp: newXp, level: newLevel }).eq("id", userId);
  await supabase.from("xp_log").insert({ user_id: userId, amount, reason: action });
}

async function awardTeamOwnerXP(teamId, action) {
  if (!teamId) return;
  const { data: team, error } = await supabase
    .from("teams")
    .select("user_id")
    .eq("id", teamId)
    .single();

  if (error || !team?.user_id) return;
  await awardUserXP(team.user_id, action);
}

async function logActivity(type, data = {}) {
  try {
    await supabase.from("activity_feed").insert({
      type,
      team_id: data.team_id || null,
      team_name: data.team_name || null,
      rider_id: data.rider_id || null,
      rider_name: data.rider_name || null,
      amount: data.amount || null,
      meta: data.meta || {},
    });
  } catch {
    // Activity feed must never block auction finalization.
  }
}

// ─── Board Auto-Accept (S-02b) ──────────────────────────────────────────────
// Tjek alle human teams for pending board-planer + send T-3/T-1 reminders +
// auto-accept ved race_days_completed >= 5. Notif-dedup (24h) gør cron idempotent.

// In-app board notifier that also mirrors board_update/board_critical to a
// Discord DM (gated by the board_update pref). Shared by the board crons so the
// toggle governs every board reminder, not just some. DM is fire-and-forget.
// #2619: spejler kun til DM når in-app-notifikationen blev NYOPRETTET (ikke
// 24h-dedup-ramt) — ellers re-fyrede DM'en hvert 30-min-tick så længe holdet
// havde en pending plan (DM-spam hvis leveret, falsk 100%-skip-streak i
// #2571-guarden når modtageren var ulinket). Logik + test i lib/boardDmMirror.js.
const notifyUserWithBoardDM = makeBoardDmNotifier({
  notifyUser: notifyUserShared,
  notifyBoardUpdateDM,
  supabase,
});

async function runBoardAutoAcceptCron() {
  // #2571: begge board-DM-typer deles med runMidSeasonReviewCron (samme
  // underliggende risiko: resolveDmRecipient-datafejl for board-strømmen) —
  // se flushDmRunGuard-note i discordDmRateGuard.js for hvorfor et fælles
  // per-type-streak på tværs af de to board-crons er tilsigtet.
  flushDmRunGuard(["board_update", "board_critical"]);
  try {
    const result = await processBoardAutoAcceptCron({
      supabase,
      notifyUser: notifyUserWithBoardDM,
      captureExceptionFn: sentryCapture,
      now: new Date(),
    });
    if (result.reminders_sent || result.auto_accepted || result.errors) {
      console.log(
        `🪑 Board auto-accept: ${result.teams_checked} hold tjekket — ${result.reminders_sent} reminders, ${result.auto_accepted} auto-accepted, ${result.errors} fejl`
      );
    } else {
      // #3587: heartbeat ved 0 handlinger — ellers ser "kører fint, intet at
      // gøre" identisk ud med "kører ikke" i Railway-loggen (samme blinde
      // vinkel som #3502). Billig linje pr. 30. minut, matcher mid-season-mønstret.
      console.log(`🪑 Board auto-accept: ${result.teams_checked} hold tjekket — intet at gøre`);
    }
    if (result.parked_teams_skipped) console.log(`🪑 Board auto-accept: ${result.parked_teams_skipped} parkerede hold sprunget over (#8110)`);
  } catch (err) {
    // #2389 A2: den ydre catch sluger top-level-fejl (window/season/teams-queries)
    // som processBoardAutoAcceptCron's interne per-team-catch aldrig ser — capture,
    // ellers når fejlen hverken Sentry eller trackedTick.
    console.error("Cron error (board auto-accept):", err.message);
    sentryCapture(err, { tags: { cron: "board auto-accept" } });
  }
}

// ─── Board Mandate Auto-Accept (#4557 S-M2c, årsmødet) ─────────────────────
// Samme kadence + DM-run-guard-mønster som runBoardAutoAcceptCron ovenfor,
// bare mod board_mandates.status='proposed' i stedet for board_profiles.
// Kill-switch-gated indeni processMandateAutoAcceptCron selv — no-op når
// board_mandate_model_enabled er 'off'.
async function runBoardMandateAutoAcceptCron() {
  flushDmRunGuard(["board_update", "board_critical"]);
  try {
    const result = await processMandateAutoAcceptCron({
      supabase,
      notifyUser: notifyUserWithBoardDM,
      captureExceptionFn: sentryCapture,
      now: new Date(),
    });
    if (result.reminders_sent || result.auto_accepted || result.errors) {
      console.log(
        `📋 Mandate auto-accept: ${result.mandates_checked} mandater tjekket — ${result.reminders_sent} reminders, ${result.auto_accepted} auto-accepted, ${result.errors} fejl`
      );
    } else {
      console.log(`📋 Mandate auto-accept: ${result.mandates_checked} mandater tjekket — intet at gøre`);
    }
    if (result.parked_teams_skipped) console.log(`📋 Mandate auto-accept: ${result.parked_teams_skipped} parkerede hold sprunget over (#8110)`);
    // #6773 · Vagt: aktive mandater fra en afsluttet sæson skal altid være 0.
    const watch = await countStaleActiveMandates(supabase);
    if (watch.stale > 0) {
      console.warn(`⚠️  [mandate] ${watch.stale} aktive mandater fra før sæson ${watch.seasonNumber} (#6773)`);
      sentryCapture(new Error("board_mandates: aktive mandater fra en afsluttet sæson (#6773)"), {
        tags: { cron: "board-mandate-auto-accept", invariant: "stale_active_mandate" },
        extra: { stale: watch.stale, seasonNumber: watch.seasonNumber },
      });
    }
  } catch (err) {
    console.error("Cron error (board mandate auto-accept):", err.message);
    sentryCapture(err, { tags: { cron: "board mandate auto-accept" } });
  }
}

// ─── Board Mid-Season Review (S-02g) ────────────────────────────────────────
// Når race_days_completed krydser midpoint (= floor(race_days_total/2)) tjekker cron
// hver human team. Hvis satisfaction <50 ELLER ≥50% mål 'behind' → fyrer board_critical-banner.
// Idempotens (#8196): maerket board_profiles.mid_season_notified_season, ikke indbakke-raekken.
// Beskeden sendes kun i spillet (ejer 15/11): ingen Discord-DM og derfor ingen DM-vagt her.
const notifyMidSeasonInApp = makeInAppBoardNotifier({ notifyUser: notifyUserShared, supabase });

async function runMidSeasonReviewCron() {
  try {
    const result = await processMidSeasonReviewCron({
      supabase,
      notifyUser: notifyMidSeasonInApp,
      captureExceptionFn: sentryCapture,
      now: new Date(),
    });
    if (result.banners_sent || result.errors) {
      console.log(
        `📣 Mid-season review: ${result.teams_checked} hold tjekket — ${result.banners_sent} banner(e) sendt, ${result.errors} fejl`
      );
    }
    if (result.parked_teams_skipped) console.log(`📣 Mid-season review: ${result.parked_teams_skipped} parkerede hold sprunget over (#8099/#8110)`);
  } catch (err) {
    // #2389 A2: mirror board auto-accept — top-level-fejl skal captures her.
    console.error("Cron error (mid-season review):", err.message);
    sentryCapture(err, { tags: { cron: "board mid-season" } });
  }
}

// ─── Daily Season-Count Safety-Net ───────────────────────────────────────────
// Forward-guard mod gentagelse af incident 2026-05-21 (cron-loop fyrede 4
// transitions på 30 min). Hvis admin_log viser >1 sæson-transition per døgn
// → alert til Discord + Sentry. Pure read + notify, ingen DB-writes.

const SEASON_TRANSITION_KEY_DRIFT_ALERT_KEY = "season-transition-key-drift";
const SEASON_TRANSITION_KEY_DRIFT_REALERT_MS = 24 * 60 * 60 * 1000;

async function runDailySeasonCountCheck() {
  const result = await processDailySeasonCountCheck({
    supabase,
    now: new Date(),
    // #2077: alarm → privat ops-kanal m. @mention (var "general").
    sendWebhookFn: sendOpsWebhook,
    getDefaultWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
  });
  if (result.alerted) {
    console.error(
      `🚨 Daily season-count check: ${result.transitionCount} transitions seneste 24h (>1 alert fyret)`
    );
  }

  // #4129: forward-guard for season_transition_planned_at (#4004-guardens anker).
  // buildSeasonCalendar.js --apply sætter nu nøglen selv ved sæson-oprettelse —
  // dette er sikkerhedsnettet for de veje der springer det uden om (manuel SQL,
  // glemt --apply). Read-only; se seasonTransitionKeyGuard.js.
  let drift;
  try {
    drift = await checkSeasonTransitionKeyDrift({ supabase, now: new Date() });
  } catch (err) {
    console.error("Cron error (season-transition-key drift check):", err.message);
    sentryCapture(err, { tags: { cron: "season-transition-key-drift" } });
    return;
  }
  if (drift.drift) {
    // Signaturen skifter når årsag/forventet/faktisk ændrer sig — en uændret
    // "missing" for samme sæson alarmerer først igen efter re-alert-gulvet
    // (samme #4752-mønster som AI-trim-stall-vagten ovenfor).
    const signature = buildAlertSignature([
      String(drift.reason), String(drift.seasonNumber ?? ""), String(drift.expected ?? ""), String(drift.existing ?? ""),
    ]);
    const { alert } = await shouldAlertOnChange({
      supabase,
      alertKey: SEASON_TRANSITION_KEY_DRIFT_ALERT_KEY,
      signature,
      reAlertAfterMs: SEASON_TRANSITION_KEY_DRIFT_REALERT_MS,
      captureExceptionFn: sentryCapture,
    });
    if (alert) {
      console.error(
        `🚨 season_transition_planned_at ${drift.reason}: sæson ${drift.seasonNumber} starter ${Math.round(drift.daysUntilStart)}d ude ` +
        `(forventet ${drift.expected}, faktisk ${drift.existing ?? "(mangler)"}) — #4129`
      );
      sentryCapture(new Error(`season_transition_planned_at ${drift.reason} < 7 dage før sæsonstart (#4129)`), {
        tags: { cron: "season-transition-key-drift" },
        fingerprint: ["season-transition-key-drift"],
        extra: drift,
      });
    }
  }
}

// ─── Daily Discord bot-token safety-net ──────────────────────────────────────
// Person-rettede DMs sendes via bot-token, der kan rotere/komme ud af sync uden
// at nogen opdager det (2026-06-03: alle DMs fejlede tavst med openDm 401).
// Validerer token mod Discord + alerter via Sentry/webhook hvis ugyldigt.

async function runDiscordBotTokenCheck() {
  const result = await processDiscordBotTokenCheck({
    botToken: getBotToken(),
    // #2077: alarm → privat ops-kanal m. @mention (var "general").
    sendWebhookFn: sendOpsWebhook,
    getDefaultWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
    now: new Date(),
  });
  if (result.alerted) {
    console.error(`🚨 Discord bot-token check: ugyldigt/manglende token (status=${result.status ?? "n/a"})`);
  }
}

// ─── Discord DM-outbox drain (#1115) ─────────────────────────────────────────
// Retryable DM-fejl (429 fra Railways delte egress-IP, Discord 5xx, netværk)
// lander i discord_dm_outbox i stedet for at blive droppet. Denne cron prøver
// forfaldne rækker igen med eksponentiel backoff; opgivne rækker markeres dead
// + alarmeres via webhook/Sentry — så DM-død opdages i stedet for at fejle tavst.

async function runDiscordDmOutboxDrain() {
  const result = await drainDiscordDmOutbox({ now: new Date() });
  if (result.processed) {
    console.log(
      `📬 Discord DM-outbox: ${result.processed} behandlet — ${result.sent} sendt, ${result.rescheduled} replanlagt, ${result.dead} opgivet`
    );
  }
}

// ─── Discord webhook-outbox drain (#3545) ────────────────────────────────────
// Samme mønster for KANAL-poster: en Discord-5xx der overlever de ~3 sekunders
// inline-retry lander i discord_webhook_outbox i stedet for at blive droppet.
// 7/8 tabte præcis den sti 8 auktions-annonceringer permanent.

async function runDiscordWebhookOutboxDrain() {
  const result = await drainDiscordWebhookOutbox({ now: new Date() });
  if (result.processed) {
    console.log(
      `📮 Discord webhook-outbox: ${result.processed} behandlet — ${result.sent} sendt, ${result.rescheduled} replanlagt, ${result.dead} opgivet`
    );
  }
}

// ─── Notify-outbox drain (#3624) ─────────────────────────────────────────────
// Afsenderen af den udgående notify-kø. Dette tick er hele pointen med #3624:
// afviklingen afleverer resultat-beskeden og går videre, og VENTETIDEN på
// Discord flytter herhen, hvor ingen etape står i kø bagved. Tikker hvert
// minut — beskeden må gerne komme efter siden, men ikke længe efter.
// No-op så længe race_notify_outbox_enabled er off (køen er tom).

async function runRaceNotifyOutboxDrain() {
  const result = await drainRaceNotifyOutbox({ now: new Date() });
  if (result.processed || result.failed) {
    console.log(
      `📨 Notify-outbox: ${result.processed} behandlet — ${result.sent} sendt, ${result.rescheduled} replanlagt, ${result.failed} opgivet, ${result.skipped} taget af andet tick`
    );
  }
}

// ─── Web push sweep (#6590) ──────────────────────────────────────────────────
// No-op saa laenge app_config.push_enabled er off eller VAPID-noeglerne mangler.
async function runPushSweepCron() {
  const r = await runPushSweepOnce({ supabase, now: new Date() });
  if (r.sent || r.digests || r.failed) console.log(`📲 Push: ${r.sent} sendt, ${r.digests} resuméer, ${r.queued} i kø, ${r.failed} fejlet`);
}

// ─── Discord division-role sync (#2153) ──────────────────────────────────────
// Spillet ejer sandheden om hvilken division/gruppe en spiller er i. Denne
// daglige reconcile holder Discord-gruppe-rollen i sync (op-/nedrykning, sæson-
// skift, nye links) uden manuelle reaction-roller. Idempotent + selv-helende.

async function runDiscordRoleSyncCron() {
  const botToken = getBotToken();
  if (!botToken) return; // token-mangel fanges af runDiscordBotTokenCheck
  const result = await syncAllDivisionRoles({ supabase, botToken });
  if (result.changed) {
    console.log(`🎭 Discord division-roller: ${result.changed} ændret (${result.synced} synket, ${result.skipped} sprunget over)`);
  }
}

// ─── Udfalds-vagt (#6854) ────────────────────────────────────────────────────
// Tilstand i closure; alarmvejen rører aldrig databasen (se lib/outageMonitor.js).
const runOutageMonitorTick = createOutageMonitor();

// ─── Stall-watchdog (#2077) ──────────────────────────────────────────────────
// Fanger TAVSE stalls som exception-capture ikke ser: løb der er kørt men ikke
// finalized, forfaldne etaper uden resultater (m. reelt startfelt), completede løb
// med ubetalte præmier, og standings der hænger bag results. Alarm → ops-kanal +
// Sentry. Dedup pr. (check, løb, dag) via delt Set → ingen 30-min-spam.
const stallWatchdogSeenKeys = new Set();

async function runStallWatchdogCron() {
  const autoPrizeEnabled = await isAutoPrizeEnabled(supabase);
  const result = await processStallWatchdog({
    supabase,
    now: new Date(),
    sendWebhookFn: sendOpsWebhook,
    getOpsWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
    autoPrizeEnabled,
    seenKeys: stallWatchdogSeenKeys,
  });
  if (result.alerted) {
    console.error(`🚨 Stall-watchdog: ${result.newFindings.length} ny(e) tavs(e) stall(s) alarmeret`);
  }
}

// ─── Squad Enforcement ───────────────────────────────────────────────────────

async function runSquadEnforcementCron() {
  const season = await loadSingleActiveSeason(supabase, { select: "id, number", tag: "squad-enforcement" });
  if (!season || season.number >= 6) return;
  const result = await processSquadEnforcementCron({
    supabase,
    notifyTeamOwner,
    captureExceptionFn: sentryCapture,
    now: new Date(),
    onError: ({ teamId, error }) => {
      console.error(`  ❌ Squad enforcement failed for team ${teamId}:`, error.message);
    },
  });
  if (result.claimed) {
    console.log(
      `🛂 Squad enforcement: window ${result.windowId} — ${result.enforced} hold håndhævet`
    );
  }
}

// ─── Daglig træning: assistent-sweep (#1305) ─────────────────────────────────

// #2180 — 36t-før-løbsstart "mangler holdudtagelse"-varsel (indbakke). Kører hele
// tiden (ikke kl.22-gatet som trænings-/scout-sweepene) — et løb kan starte når som
// helst i døgnet, så varslet skal kunne fyre uafhængigt af den daglige rytme.
async function runSelectionWarningSweepCron() {
  const result = await runSelectionWarningSweep({ supabase, now: new Date(), suppressLowRoster: true });
  if (result.warned) {
    console.log(`📋 Holdudtagelse-varsel: ${result.warned} hold varslet (løb <36t væk uden manuel udtagelse)`);
  }
  if (result.failed) {
    console.error(`❌ Holdudtagelse-varsel: ${result.failed} notifikationer fejlede (per-hold try/catch isoleret)`);
    // #2389 A2: aggregeret capture pr. tick (mirror trænings-/heal-sweep-mønstret) —
    // en systemisk notif-fejl her betyder spillere IKKE bliver advaret før deadline.
    sentryCapture(new Error(`selection warning sweep: ${result.failed} notifikationer fejlede`), {
      tags: { cron: "selection-warning" },
      extra: { racesDue: result.racesDue, warned: result.warned, deduped: result.deduped, failed: result.failed },
    });
  }
}

async function runSeniorStartReminderCron() {
  const result = await runSeniorStartReminderSweep({ supabase, now: new Date() });
  if (result.sent || result.failed) {
    console.log(`Senior-startpåmindelse: ${result.sent} sendt, ${result.deduped} deduplikeret, ${result.failed} fejlet`);
  }
  if (result.failed) {
    sentryCapture(new Error(`senior-start reminder: ${result.failed} notification(s) failed`), {
      tags: { cron: "senior-start-reminder" },
      extra: result,
    });
  }
}

// #9081 — server-milepaele i kerne-rejsen (first_auction_won, first_lineup_set)
// for brugere oprettet de seneste 30 dage. Postgres (user_milestones) er de-dup'en,
// PostHog faar en kopi med det rigtige tidspunkt. Kaster aldrig; fejl naar Sentry
// via sweepens egen rapportering.
async function runJourneyMilestoneCron() {
  const result = await runJourneyMilestoneSweep({ supabase, now: new Date() });
  if (result.recorded) {
    console.log(`Kerne-rejse-milepaele: ${result.recorded} skrevet, ${result.sent} sendt til PostHog`);
  }
}

async function runTrainingSweepCron() {
  const result = await runTrainingSweep({ supabase, now: new Date() });
  if (result.swept) {
    console.log(`🚴 Trænings-sweep: ${result.swept} hold trænet af assistenten`);
  }
  if (result.failed) {
    console.error(`❌ Trænings-sweep: ${result.failed} hold fejlede (per-team try/catch isolerede)`);
    // #2389 A2: én aggregeret capture pr. tick (mirror entry-generator-mønstret) —
    // daglig træning er kerne-gameplay; systemiske fejl var usynlige i Sentry.
    sentryCapture(new Error(`training sweep: ${result.failed} hold fejlede`), {
      tags: { cron: "training sweep" },
      extra: { swept: result.swept, failed: result.failed },
    });
  }
}

// ─── Samlet daglig traening naar dagens loebsdage lukker (#4847, fase B4) ─────
// Ejer-beslutning 15/9 (TRAINING_RULES.md §13.3 beslutning 3+4): EEN sweep pr.
// kalenderdag, tidligst kl. 20 dansk tid OG foerst naar dagens sidste finalization
// er faerdig. Gated bag `training_tick_per_race_day` (off i dag) — flag off er et
// rent no-op-tick, saa den kan sameksistere med runTrainingSweepCron ovenfor indtil
// cutover. Overlap-guarden bor i modulet (kode-invariant, testet), ikke her.
const trainingDayCloseFailureTracker = createTrainingDayCloseFailureTracker();
function captureUnhandledTrainingDayCloseError(error, context) {
  // The sweep already reports this typed error with a shared throttle.
  if (!(error instanceof TrainingDateSpanError)) sentryCapture(error, context);
}
async function runTrainingDayCloseCron() {
  const now = new Date();
  const result = await runTrainingDayCloseSweep({
    supabase,
    now,
    // Maks-ventetids-alarmen (etaper der stadig var aabne efter kl. 23) gaar til
    // Sentry med praecis hvilke etaper det var — ellers ville en haengende
    // finalization koste en loebsdags udvikling uden spor.
    onAlarm: (err, ctx) => {
      sentryCapture(err, {
        tags: { cron: "training-day-close" },
        extra: { tickDate: ctx?.tickDate, pending: ctx?.pending?.slice(0, 20), pendingEvidence: ctx?.pendingEvidence },
      });
    },
  });
  if (result.ran) {
    console.log(`🚴 Traenings-lukning: ${result.swept} tick(s) koert paa loebsdag(e) ${result.gameDays.join(", ")} (${result.divisions} division(er), ${result.alreadyRan} allerede koert, ${result.failed} fejl, ${Math.round(result.durationMs / 1000)} s)`);
  }
  // #6004 + #6609: failures sendes som strenge (`dato|hold|loebsdag|besked`), saa de
  // overlever Sentrys normalisering. Foerste fejl for et (hold, loebsdag) er kun en
  // warning (retry heler typisk); error foerst naar samme (hold, loebsdag) fejler igen
  // ved naeste tick. Uaendret saet giver ikke en ny capture pr. tick.
  const tracked = trainingDayCloseFailureTracker.track(result);
  if (result.failed) console.error(`❌ Traenings-lukning: ${result.failed} fejl${tracked.repeated ? " (uaendret, ingen ny Sentry-capture)" : ""}`, tracked.failures);
  if (tracked.capture) {
    // #2389 A2-moenstret: én aggregeret capture pr. tick. Daglig traening er
    // kerne-gameplay; systemiske fejl maa ikke vaere usynlige i Sentry.
    sentryCapture(new Error(`training day-close sweep: ${result.failed} tick(s) fejlede`), {
      level: tracked.level,
      tags: { cron: "training-day-close" },
      extra: { swept: result.swept, failed: result.failed, failures: tracked.failures },
    });
  }
}

// ─── Sæsonskiftet (#9302, #9435) ──────────────────────────────────────────────
// Eget minutjob: en fejl i træningens afregning må ikke holde skiftet tilbage. Porten
// (tidligst kl. 17 på sæsonens sidste dag) sidder i withSeasonCutoverWorker og gælder også
// adminknapperne. Alarmen gentages højst hvert 10. minut for samme årsag, også over deploys.
const SEASON_CUTOVER_REALERT_MS = 10 * 60 * 1000;
async function reportSeasonCutover({ key, title, detail, ok = false, error = null, now }) {
  const check = key.startsWith("check:");
  const { alert } = await shouldAlertOnChange({
    supabase, alertKey: check ? "season-cutover-check" : "season-cutover", signature: key, now,
    reAlertAfterMs: check || ok ? null : SEASON_CUTOVER_REALERT_MS, captureExceptionFn: sentryCapture,
  });
  if (!alert) return;
  console.log(`🏁 ${title}: ${detail}`);
  if (!ok) {
    sentryCapture(error ?? new Error(title), {
      level: check ? "warning" : "error",
      tags: { cron: "season-cutover", code: error?.code ?? key.split(":")[1] },
      extra: { detail },
    });
  }
  try {
    const url = await getOpsWebhook();
    if (url) await sendOpsWebhook(url, { embeds: [{ title, description: detail.slice(0, 3500), color: ok ? 0x2ecc71 : 0xe74c3c }] });
  } catch (err) {
    // best-effort: Sentry har allerede fået alarmen; en fejlende webhook må ikke stoppe skiftet.
    sentryCapture(err, { tags: { cron: "season-cutover", step: "ops-webhook" } });
  }
}
const runSeasonCutoverCron = createSeasonCutoverTick({
  isEnabled: () => isAutomaticSeasonCutoverEnabled(supabase),
  readPlannedAt: () => readPlannedCutoverAt(supabase),
  advance: (now) => advanceSeasonCutover({ supabase, now }),
  listBlockers: async (now) => {
    const { data: fromSeason, error } = await supabase.from("seasons").select("id,number").eq("status", "active").single();
    if (error) throw new Error(error.message);
    return listSeasonCutoverBlockers({ supabase, fromSeason, now });
  },
  report: reportSeasonCutover,
});

// ─── Varsel for morgendagens træningsdato (#8914, ejer 30/11 punkt 4) ─────────
// Prøver morgendagens træningsdato af som aftenens sweep vil se den (samme loader),
// Selve prøven er READ-ONLY (ingen spil-data skrives). Vil datoen fejle, alarmeres
// Discord-ops + Sentry dagen FØR, så kalenderen kan rettes inden sweepen rammer den
// (S6 30/11 blev først opdaget, da træningen fejlede for alle). Kører hver time og ved
// boot, så en kalenderændring i løbet af dagen også ses. Dedup (Fable-fund): samme
// (dato, brud) alarmeres én gang pr. proces OG højst hver 6. time på tværs af deploys
// via den eksisterende ops_alert_state (#2730-mønsteret, fail-open), så boot-kørslen ikke
// gentager alarmen ved hvert deploy, mens et brud står.
const TRAINING_DATE_FORECAST_ALERT_KEY = "training-date-forecast";
const TRAINING_DATE_FORECAST_REALERT_MS = 6 * 60 * 60 * 1000;
let lastTrainingDateForecastSignature = null;
async function runTrainingDateForecastWatchCron() {
  // Retry only the read-only forecast, never the alerts or the training itself.
  const now = new Date();
  const result = await withSupabaseRetry(() => dryRunTomorrowTrainingDate({ supabase, now }), {
    retries: 1, delayMs: 5_000,
  });
  if (!result.ran) return;
  if (result.perDateSkippedGameDays.length) {
    console.log(`  ↳ træningsdato-varsel ${result.tickDate}: dato-loftet springer løbsdag(e) uden etape over i ${result.perDateSkippedGameDays.length} division(er)`);
  }
  if (!result.breaches.length) {
    lastTrainingDateForecastSignature = null;
    return;
  }
  const signature = buildAlertSignature([result.tickDate, ...result.breaches.map((b) => `${b.divisionId}:${b.code}`)]);
  console.error(`❌ Træningsdato-varsel ${result.tickDate}: ${result.breaches.length} brud`, result.breaches.slice(0, 10).map((b) => b.message));
  if (signature === lastTrainingDateForecastSignature) return;
  const { alert } = await shouldAlertOnChange({
    supabase,
    alertKey: TRAINING_DATE_FORECAST_ALERT_KEY,
    signature,
    reAlertAfterMs: TRAINING_DATE_FORECAST_REALERT_MS,
    captureExceptionFn: sentryCapture,
  });
  lastTrainingDateForecastSignature = signature;
  if (!alert) return;
  const lines = result.breaches.slice(0, 10).map((b) => `• ${b.message}`);
  if (result.breaches.length > 10) lines.push(`… og ${result.breaches.length - 10} flere`);
  sentryCapture(new Error(`training date forecast: ${result.tickDate} will fail (${result.breaches.length} breach(es))`), {
    level: "error",
    tags: { cron: "training-date-forecast" },
    fingerprint: ["training-date-forecast", result.tickDate],
    tickDate: result.tickDate,
    breaches: result.breaches.slice(0, 20).map((b) => b.message),
  });
  try {
    const url = await getOpsWebhook();
    if (url) {
      await sendOpsWebhook(url, {
        embeds: [{
          title: `⚠️ Træningsdato-varsel: ${result.tickDate} vil fejle`,
          description: "Morgendagens træningsdato passer ikke med dato-kontrakten (5 løbsdage pr. dato). Read-only tjek, intet er skrevet. Ret kalenderen før aftenens sweep (#8914).",
          color: 0xe74c3c,
          fields: [{ name: "Brud", value: lines.join("\n").slice(0, 1000) }],
        }],
      });
    }
  } catch (err) {
    // best-effort: Sentry-capturen ovenfor er allerede sendt; en fejlende webhook må
    // ikke vælte cron-tick'et.
    sentryCapture(err, { tags: { cron: "training-date-forecast", step: "ops-webhook" } });
  }
}

// ─── AI-rytter-restitution: dagligt recovery-tick for AI-holdenes ryttere (#3015) ──
// Mirror af trænings-sweepen (kl. 22 dansk tid + team-niveau mutex, ai_recovery_runs),
// men KUN fatigue/form — ingen ability-progression/skaderisiko/træningsplan. Retter at
// trainingSweep.js's is_ai=false-filter (korrekt for bestyrelses-/gælds-notifikationer)
// utilsigtet også udelukkede AI-ryttere fra den fysiologiske restitution — 3.372
// AI-ryttere sad permanent på træthed 100 (målt i prod 26/7, se #3015).

async function runAiRecoverySweepCron() {
  const result = await runAiRecoverySweep({ supabase, now: new Date() });
  if (result.swept) {
    console.log(`🔋 AI-recovery-sweep: ${result.swept} AI-hold restitueret (${result.ridersRecovered} ryttere)`);
  }
  if (result.failed) {
    console.error(`❌ AI-recovery-sweep: ${result.failed} hold fejlede (per-hold try/catch isolerede)`);
    sentryCapture(new Error(`ai recovery sweep: ${result.failed} hold fejlede`), {
      tags: { cron: "ai recovery sweep" },
      extra: { swept: result.swept, failed: result.failed, ridersRecovered: result.ridersRecovered },
    });
  }
}

// ─── Talentspejder: modner scout_assignments (missioner + målrettede opgaver) (#2244) ──
// #3997: missioner har INGEN dags-gate mere — de tjekkes på hvert tick (5 min,
// setInterval nedenfor), og modner ~N×24t efter afsendelse (ikke ved først-
// kommende kl.22). Target-backstoppet er uændret: kl. 22 dansk tid + team-
// niveau mutex (scout_sweep_runs) — se scoutSweep.js.

async function runScoutSweepCron() {
  const result = await runScoutSweep({ supabase, now: new Date() });
  if (result.swept) {
    console.log(`🔭 Scout-sweep: ${result.swept} opgave(r) modnet`);
  }
  if (result.failed) {
    console.error(`❌ Scout-sweep: ${result.failed} opgave(r) fejlede (per-hold try/catch isolerede)`);
    // #2389 A2: aggregeret capture pr. tick (mirror entry-generator-mønstret).
    sentryCapture(new Error(`scout sweep: ${result.failed} opgaver fejlede`), {
      tags: { cron: "scout sweep" },
      extra: { swept: result.swept, failed: result.failed },
    });
  }
}

// ─── Dagsbaseret løntræk (#2840) — sweep-mønster mirror af trænings-sweepen ───
// (kl. 22 dansk tid + dags-marker-mutex). Config-gated: no-op indtil ejeren
// flipper app_config-nøglen wage_deduction_mode til "daily" (default
// "season_upfront" = uændret nuværende adfærd, se wageDeductionConfig.js).

async function runWageDeductionSweepCron() {
  const result = await runWageDeductionSweep({ supabase, now: new Date() });
  if (result.swept) {
    console.log(`💰 Løn-sweep: ${result.swept} hold trukket for dagens løn`);
  }
  if (result.failed) {
    console.error(`❌ Løn-sweep: ${result.failed} hold fejlede (per-hold try/catch isolerede)`);
    sentryCapture(new Error(`wage deduction sweep: ${result.failed} hold fejlede`), {
      tags: { cron: "wage deduction sweep" },
      extra: { swept: result.swept, failed: result.failed },
    });
  }
}

// ─── Start-trup heal: reparér nye hold hvis signup-allokeringen fejlede (#1563) ─
// Markør-gatet (starter_squad_allocated_at NULL) + alders-guard → rører kun hold
// hvis bootstrap fejlede, aldrig et hold der selv har solgt ned (ingen exploit).

async function runStarterSquadHealSweepCron() {
  const result = await runStarterSquadHealSweep({ supabase, now: new Date() });
  if (result.healed) {
    console.log(`🛟 Start-trup heal-sweep: ${result.healed} hold repareret (manglende start-trup)`);
  }
  if (result.busy) {
    console.warn(`⚠️ Start-trup heal-sweep: ${result.busy} hold med aktiv reservation over aldersgrænsen`);
  }
  if (result.failed) {
    console.error(`❌ Start-trup heal-sweep: ${result.failed} hold fejlede (per-team try/catch isolerede)`);
    // #2389 A2: fejler heal'en, står holdet med tom trup UDEN alarm — capture.
    sentryCapture(new Error(`starter-squad heal sweep: ${result.failed} hold fejlede`), {
      tags: { cron: "starter-squad heal sweep" },
      extra: { healed: result.healed, failed: result.failed, errors: result.errors },
    });
  }
}

// ─── Akademi-kuld heal: reparér nye hold hvis signup-seedingen fejlede (#1584) ──
// Markør-gatet (academy_intake_seeded_at NULL) + alders-guard → rører kun hold hvis
// deres første akademi-kuld-seeding fejlede (bevidst ikke-fatal ved signup), aldrig
// et hold der selv har brugt/afvist sine pladser (ingen gratis-kuld-exploit).

async function runAcademyHealSweepCron() {
  const result = await runAcademyHealSweep({ supabase, now: new Date() });
  if (result.healed) {
    console.log(`🎓 Akademi-kuld heal-sweep: ${result.healed} hold repareret (manglende første kuld)`);
  }
  if (result.failed) {
    console.error(`❌ Akademi-kuld heal-sweep: ${result.failed} hold fejlede (per-team try/catch isolerede)`);
    // #2389 A2: mirror starter-squad heal — en fejlende heal må ikke være tavs.
    sentryCapture(new Error(`academy heal sweep: ${result.failed} hold fejlede`), {
      tags: { cron: "academy heal sweep" },
      extra: { healed: result.healed, failed: result.failed, errors: result.errors },
    });
  }
}

// ─── Rytter-derive heal: re-deriver "strandede" ryttere (#1673) ──────────────
// RYTTER-data-gatet (ikke team-markør): finder aktive ryttere uden rider_derived_
// abilities-række ELLER med base_value NULL og re-deriver dem. Fanger strandede
// free agents OG ryttere på hold (hvor markør er sat) som starterSquad/academy-
// heal-sweepene strukturelt ikke kan se. Idempotent + deterministisk, ingen flag.

// CYCLINGZONE-51: en rytter modellen ikke KAN værdisætte (fx over NPV-motorens
// alders-horisont, se backfillCores.js' guard-kommentar) forbliver strandet uanset
// hvor mange gange sweep'en re-deriver ham. Tilstanden er ægte og skal ses, men den
// kan først forsvinde ved en data-beslutning — derfor samme dedupe-kontrakt som
// AI-trim-stallet (#4752): ÉN alarm pr. tilstand, gen-alarm én gang i døgnet, aldrig
// pr. 5-min-tick (den gamle adfærd kostede 189 events på 16 timer).
const RIDER_UNVALUABLE_ALERT_KEY = "rider-derive-unvaluable";
const RIDER_UNVALUABLE_REALERT_MS = 24 * 60 * 60 * 1000;

async function runRiderDeriveHealSweepCron() {
  const result = await runRiderDeriveHealSweep({ supabase });
  if (result.healed) {
    console.log(`🩺 Rytter-derive heal-sweep: ${result.healed} strandede ryttere re-derived (${result.remaining ?? 0} tilbage)`);
  }

  // Kaldet sker OGSÅ når sættet er tomt: ellers ville en tilstand der kom sig
  // efterlade sin gamle signatur, og et senere brud se "uændret" ud og tie.
  const unvaluable = result.unvaluable ?? [];
  const { alert } = await shouldAlertOnChange({
    supabase,
    alertKey: RIDER_UNVALUABLE_ALERT_KEY,
    signature: buildAlertSignature(unvaluable),
    reAlertAfterMs: unvaluable.length ? RIDER_UNVALUABLE_REALERT_MS : null,
    captureExceptionFn: sentryCapture,
  });

  if (unvaluable.length && alert) {
    console.error(
      `🚨 Rytter-derive heal-sweep: ${unvaluable.length} rytter(e) kan ikke værdisættes af modellen — se Sentry (CYCLINGZONE-51)`
    );
    sentryCapture(new Error(`Rytter-derive: ${unvaluable.length} rytter(e) uden base_value modellen ikke kan værdisætte`), {
      tags: { cron: "rider-derive-heal" },
      fingerprint: ["rider-derive-unvaluable"],
      // Flade strenge, ikke nestede objekter: Sentry-SDK'ens normalizeDepth
      // kollapser dybe strukturer til "[Object]" og gør triagen blind.
      extra: { count: unvaluable.length, riderIds: unvaluable.slice(0, 50) },
    });
  }
}

// ─── AI-trim heal: fuldfør udskudte AI-hold-trims (#2187/#2377) ───────────────
// Markør-gatet (teams.pending_removal_at NOT NULL, kun is_ai=true) — rører kun
// AI-hold som removeAiTeams selv har udskudt pga. inflight-entries i et igangværende
// løb (#2269); ægte hold rammes aldrig. Uden denne sweep sad en pulje fast over
// 24-holds-target indtil et helt NYT signup i SAMME pulje tilfældigvis gav trimmet
// endnu en chance (sjældent — rod-årsagen til at Division 4 B/C blev hængende på 26).
// Persistente udskydelser (>48t, STALE_PENDING_HOURS) Sentry-alarmeres pr. hold —
// det er længere end noget realistisk etapeløb varer, så det signalerer et
// strukturelt problem, ikke bare "løbet er ikke færdigt endnu".

// #4752 (CYCLINGZONE-58): persistent-stall-alarmen fyrede pr. 5-min-tick — 378
// Sentry-events på 32 t, ~95 % af Railway-loggens error-linjer. Fundet er ægte,
// men betingelsen kan kun løftes af en ejer-beslutning (FK-semantikken i #4233),
// så den kan stå i dagevis. Edge-trigget dedupe: nyt/ændret sæt alarmerer straks,
// et uændret sæt højst én gang i døgnet.
const AI_TRIM_STALL_ALERT_KEY = "ai-trim-persistent-stall";
const AI_TRIM_STALL_REALERT_MS = 24 * 60 * 60 * 1000;

// #4974 (CodeRabbit-fund på #4828): et hold kan skifte fra ét stalled
// blocking_race til et andet mens `reason` forbliver blocking_race_stalled —
// hold+reason alene gør derfor skiftet usynligt for shouldAlertOnChange.
// Signaturen tager også blockKind + en stabil, SORTERET raceIds-streng med
// (rækkefølgen fra kilden må aldrig i sig selv se ud som en ændring).
// Exporteret for testbarhed (se cron.staleAlertSignature.test.js).
export function buildStaleAlertSignature(staleList) {
  return buildAlertSignature(
    staleList.map(
      (s) => `${s.teamId}:${s.reason}:${s.blockKind ?? ""}:${[...(s.raceIds ?? [])].sort().join(",")}`
    )
  );
}

// #9307: fælles overlap-vagt for time-kørslen og boot-kørslen.
const runAiTrimHealSweepGuarded = singleFlight(runAiTeamTrimHealSweepCron, {
  onSkip: () => console.warn("AI-trim heal-sweep: forrige kørsel er stadig i gang, springer over"),
});

async function runAiTeamTrimHealSweepCron() {
  const result = await runAiTeamTrimHealSweep({ supabase, now: new Date() });
  if (result.healed) {
    console.log(`🧹 AI-trim heal-sweep: ${result.healed} udskudt(e) AI-hold trimmet (løb kørt færdigt siden sidst)`);
  }
  if (result.guard?.length) {
    // #2407: invariant-guarden greb ind — enten blev forældede markører ryddet
    // (pulje på/under target: en sletning ville have brudt 24-holds-invarianten,
    // #2377) eller en kandidat manglede pulje-kontekst (fail-closed). Begge dele
    // betyder at NOGET upstream har over-markeret (#2407 Fejl 1-regression) eller
    // at puljens tilstand har ændret sig — skal ses, ikke ties. Fast fingerprint:
    // ét Sentry-issue, ikke ét pr. hold pr. tick (CYCLINGZONE-31-lektien).
    console.warn(
      `🛡️ AI-trim heal-sweep: invariant-guard greb ind — ${result.cleared} forældet(e) markering(er) ryddet, ` +
      `${result.guard.length} guard-event(s) i alt (#2407)`
    );
    sentryCapture(new Error("AI-trim invariant-guard: sletning stoppet ved pulje-target (#2407)"), {
      tags: { cron: "ai-team-trim-heal" },
      fingerprint: ["ai-trim-invariant-guard"],
      extra: { cleared: result.cleared, guard: result.guard },
    });
  }
  if (result.failed) {
    console.error(`❌ AI-trim heal-sweep: ${result.failed} hold fejlede (per-hold try/catch isolerede)`);
    // #4594: CYCLINGZONE-49 fyrede 221 gange over 27 dage uden at nogen kunne se
    // HVORFOR — Sentrys normalizeDepth klipper `errors` (et array af {teamId,
    // message}-objekter) til `["[Object]"]` i extra-visningen, og #3414 blev derfor
    // lukket på symptomet i stedet for rodårsagen. Fix: (1) den FØRSTE fejlbesked
    // står nu direkte i selve Error-teksten → synlig i Sentry-titlen uden at åbne
    // extra, (2) `errors` sendes som flade STRENGE ("teamId: message"), som Sentry
    // aldrig klipper uanset normalizeDepth (primitiver, ikke indlejrede objekter).
    // #2389 A2: akutte per-hold-fejl (den stale-gren nedenfor dækker kun >120t, #2434).
    const firstMessage = result.errors[0]?.message || "(ukendt fejl)";
    sentryCapture(new Error(`ai-trim heal sweep: ${result.failed} hold fejlede — ${firstMessage}`), {
      tags: { cron: "ai-trim heal sweep", firstFailedTeamId: result.errors[0]?.teamId || "",
        firstFailedPoolId: String(result.errors[0]?.poolId ?? "") },
      extra: {
        healed: result.healed,
        failed: result.failed,
        errorMessages: result.errors.map((e) => `${e.teamId || `pool ${e.poolId}`}: ${e.message}`),
      },
    });
  }
  // #4752: signaturen afgør om alarmen er ny information. Kaldet sker OGSÅ når
  // sættet er tomt — ellers ville en tilstand der kom sig efterlade sin gamle
  // signatur i ops_alert_state, og et senere brud ville se "uændret" ud og tie.
  const staleList = result.stale ?? [];
  // Hold + årsag, ikke alder: ageHours ticker hvert femte minut og ville få hver
  // eneste tick til at ligne en ændring.
  const staleSignature = buildStaleAlertSignature(staleList);
  const { alert: staleAlert } = await shouldAlertOnChange({
    supabase,
    alertKey: AI_TRIM_STALL_ALERT_KEY,
    signature: staleSignature,
    reAlertAfterMs: staleList.length ? AI_TRIM_STALL_REALERT_MS : null,
    captureExceptionFn: sentryCapture,
  });

  if (staleList.length && staleAlert) {
    // #2434: ÉN aggregeret capture med FAST fingerprint (før: én Error pr. hold pr.
    // tick → CYCLINGZONE-31 spammede 200+ events, 65 hold × 5-min-kadence).
    // stale[] er løbs-bevidst (blokerende løb selv stallet el. > backstop), ikke ren
    // alder >48t — så et lovligt kørende multi-dag etapeløb alarmerer ikke længere.
    // #4594: en PERSISTENT genuin fejl (samme hold, samme exception, hver tick i
    // >120t) eskaleres her i stedet for at blive ved med at spamme `failed`
    // (reason="error_exceeds_backstop", carries `message`) — teams flades til strenge.
    const n = staleList.length;
    console.error(
      `🚨 AI-trim heal-sweep: ${n} AI-hold reelt fastlåst (blokerende løb stallet, > backstop, el. vedvarende fejl) — se Sentry (#2187/#2434/#4594)`
    );
    sentryCapture(new Error("AI-trim persistent stall: AI-hold reelt fastlåst"), {
      tags: { cron: "ai-team-trim-heal" },
      fingerprint: ["ai-trim-persistent-stall"],
      extra: {
        count: n,
        // #4828: blokerings-klasse (+ race-id'er for blocking_race) følger med, så
        // et Sentry-event kan afgøres uden en DB-session — ageHours er nu
        // blokeringens alder (blockedSince), ikke markørens (pendingSince).
        teams: staleList.map((s) => {
          const kind = s.blockKind ? ` [${s.blockKind}${s.raceIds?.length ? `: ${s.raceIds.join(",")}` : ""}]` : "";
          return `${s.teamId} (pool ${s.poolId}): ${s.reason}${kind}, ${s.ageHours}t${s.message ? ` — ${s.message}` : ""}`;
        }),
      },
    });
  }
}

// ─── Udskudt-holdskifte heal: flush parkerede ryttere flushen sprang over (#3330) ─
// Rod-årsag: flushDeferredTransfersForRace (stageRaceTransferDefer.js) kaldes KUN
// ved et løbs finalisering, og KUN for det løbs egne deltagere. Falder flushen på
// gulvet dér, er der intet andet i systemet der rører pending_team_id igen — en
// betalt handel kan blive hængende for evigt (prod: Vasco Fernandes, 22/6→4/8).
// Denne sweep finder enhver rytter med pending_team_id != null der ikke ER i et
// aktivt fleretape-løb (getRidersInActiveStageRace — samme diskriminator som
// flushen selv bruger) og flusher ham. Idempotent (delt TOCTOU-guard via
// flushParkedRider) → genkørsel = 0 rows. Cadence matcher de andre heal-sweeps.

async function runDeferredTransferHealSweepCron() {
  const notifyTeamOwner = (teamId, type, title, message, relatedId = null, metadata = null) =>
    notifyTeamOwnerShared({ supabase, teamId, type, title, message, relatedId, metadata });
  const result = await runDeferredTransferHealSweep({ supabase, now: new Date(), notifyTeamOwner });
  if (result.healed) {
    console.log(`🚚 Udskudt-holdskifte heal-sweep: ${result.healed} parkeret(e) rytter(e) flushet (#3330)`);
  }
  if (result.failed) {
    console.error(`❌ Udskudt-holdskifte heal-sweep: ${result.failed} rytter(e) fejlede (per-rytter try/catch isolerede)`);
    sentryCapture(new Error(`deferred-transfer heal sweep: ${result.failed} rytter(e) fejlede`), {
      tags: { cron: "deferred-transfer-heal" },
      extra: { healed: result.healed, failed: result.failed, errors: result.errors },
    });
  }
}

// ─── Entry-generator sweep (#2375) ───────────────────────────────────────────
// Rod-årsag: den proaktive entry-generator (raceEntryGenerator.js, #1810) kørte hidtil
// KUN ved sæson-transition. Løb oprettet/genskabt MIDT i en aktiv sæson (fx admin
// regenererer en pulje) fik derfor aldrig deltagere automatisk — Division 4-grupperne
// C-G stod med 0-entry-løb 10/7. Denne sweep kører generatoren periodisk for den
// aktive sæson, så et deploy/tick straks fylder ethvert hul. Idempotent (kun
// is_auto_filled=true rykkes, manuelle entries røres aldrig) + gated bag
// auto_entry_generator_enabled (fail-safe OFF, mirror auto-prize-sweepen nedenfor).

async function runRaceEntryGeneratorSweepCron() {
  const result = await runRaceEntryGeneratorSweep({ supabase });
  if (result.ran) {
    console.log(
      `🏁 Entry-generator sweep: sæson ${result.seasonId} — ${result.races} løb, ${result.teams} hold, ${result.generated} ønskede entries (${result.inserted ?? 0} indsat, ${result.removed ?? 0} fjernet, ${result.role_updated ?? 0} rolle-opdateret), ${result.skipped} sprunget over, ${result.replanned_units ?? 0} planlagt om`
    );
  }
  // #2375-hotfix: generatoren isolerer nu fejl pr. (race,team)-enhed i stedet for at
  // kaste — én ødelagt enhed vælter ikke tick'et, men skal stadig ALARMERES, ellers
  // fejler den tavst hver time. Én samlet Sentry-capture pr. tick (ikke pr. enhed).
  if (result.ran && result.failed_units > 0) {
    console.error(
      `❌ Entry-generator sweep: ${result.failed_units} (løb,hold)-enhed(er) fejlede — ${(result.errors || []).join("; ")}`
    );
    sentryCapture(new Error(`entry-generator sweep: ${result.failed_units} failed units`), {
      tags: { cron: "entry-generator sweep" },
      extra: { errors: result.errors, seasonId: result.seasonId },
    });
  }
  // #3415 rod-årsag: binding-invariant-vagten (nedenfor) kørte kun hver 24. time, mens
  // DENNE sweep — den ENESTE proces der proaktivt skriver race_entries og dermed kan
  // introducere ELLER fjerne et binding-brud — kører hver TIME. #3185's lukkekriterie
  // ("15 ticks i træk med count=4, actionable=0") målte derfor 15 DAGE ved en vagt-
  // kadence der reelt havde brug for time-opløsning: prod 11/8 viste 14 levende par
  // kl. 15:22 og 0 kl. 21:43, ren funktion af sweep-kørslen kl. 20:45 — en oscillation
  // vagtens egen 24h-cyklus strukturelt ikke kunne have fanget. Kæd derfor vagten
  // DIREKTE efter enhver sweep-kørsel der rent faktisk skrev noget (insert ELLER
  // delete — begge kan ændre binding-tilstanden), så vagtens sample-rate matcher den
  // proces den overvåger. Den uafhængige 24h+boot-run-planlægning nedenfor bevares
  // uændret som bagstopper (fanger fx en manuel manager-gem der aldrig rammer sweepen).
  // Best-effort: en fejl her må ALDRIG vælte selve entry-generator-tick'et.
  if (result.ran && ((result.inserted ?? 0) > 0 || (result.removed ?? 0) > 0)) {
    try {
      await runRiderDoubleBookingWatchCron();
    } catch (err) {
      console.error("Cron error (rider-double-booking-watch, post-sweep):", err.message);
      sentryCapture(err, { tags: { cron: "rider-double-booking-watch-post-sweep" } });
    }
  }
}

// ─── Akademi-intake-udløb (#2627) ─────────────────────────────────────────────
// Rod-årsag: 'offered'-tilbud har ingen udløbstid, så inaktive holds åbne tilbud
// akkumulerer og skjuler ryttere for HELE spillerbasen via offered_intake_rider_ids
// (RLS, #6341). Sætter 'offered'-rækker ældre end INTAKE_OFFER_EXPIRY_DAYS (7) til
// 'expired' + resolved_at. Gated bag intake_offer_expiry_enabled (fail-safe OFF).
// Idempotent (WHERE status='offered' i UPDATE'en) → daglig cadence er nok.

async function runIntakeOfferExpirySweepCron() {
  const r = await runIntakeOfferExpirySweep({ supabase });
  if (r.ran && r.expired > 0) {
    // quota/overdue med i linjen: uden dem kan man ikke se om sweep'en kører i
    // indhentning (efterslæb) eller normal drift uden selv at spørge databasen.
    console.log(`🎓 Intake-udløb: ${r.expired} 'offered'-tilbud sat til 'expired' (kvote ${r.quota}/dag, ${r.overdue} overmodne i kø, cutoff ${r.cutoff})`);
  }
}

// ─── Sunday Intake Drip (#2064 S0) ───────────────────────────────────────────
// Søndags-drip af akademi-kandidater. Modulet er selv søndags-gated + claim-
// idempotent, så timelig polling + boot-run er sikre.
async function runSundayIntakeTickCron() {
  try {
    // #3550 (ejer-beslutning 19/8): pull-mekanikken erstatter det løbende drip —
    // når flaget flippes til "on" i cutover-drejebogen, bliver denne cron en no-op
    // og holdene henter i stedet selv via POST /api/academy/intake/pull. Fail-safe
    // OFF (seedet), så uændret adfærd indtil flippet (punkt 7).
    if (await isAcademyIntakePullEnabled(supabase)) {
      // #6666: AI-hold henter selv (eget flag, fail-safe OFF; påmindelsen har sin egen cron).
      const w = await runAcademyWeeklyPullSweep({ supabase, now: new Date() });
      if (w.ran && w.aiPulled > 0) {
        console.log(`🎓 Ugens akademi: ${w.aiPulled} AI-hold hentede (${w.aiRemaining} tilbage) (${w.weekKey})`);
      }
      if (w.ran && w.errors.length) {
        sentryCapture(new Error(`academy weekly pull partial failures: ${w.errors.join("; ")}`), { tags: { cron: "academy weekly pull" } });
      }
      return;
    }
    const r = await runSundayIntakeTick({ supabase, now: new Date() });
    if (r.ran && r.candidates > 0) {
      console.log(`🎓 Søndags-drip: ${r.candidates} akademi-kandidater til ${r.teams} hold (${r.tickDate})`);
    }
    if (r.errors?.length) {
      console.error(`Søndags-drip delfejl (${r.errors.length}):`, r.errors.join("; "));
      sentryCapture(new Error(`sunday-intake-drip partial failures: ${r.errors.join("; ")}`), {
        tags: { cron: "sunday intake drip" },
      });
    }
  } catch (err) {
    console.error("Cron error (sunday intake drip):", err.message);
    sentryCapture(err, { tags: { cron: "sunday intake drip" } });
  }
}

// #6666/#7177: påmindelser om ugens akademi-kuld (søndag fra 10, lørdag fra 18).
// Modulet er selv vindue- og flag-gated (fail-safe OFF) og dedupet pr. uge.
async function runAcademyPullReminderCron() {
  try {
    const r = await runAcademyPullReminderSweep({ supabase, now: new Date() });
    if (r.ran && r.reminded > 0) console.log(`🎓 Akademi-påmindelse (${r.kind}): ${r.reminded} hold (${r.weekKey})`);
    if (r.ran && r.errors.length) {
      sentryCapture(new Error(`academy pull reminder partial failures: ${r.errors.join("; ")}`), { tags: { cron: "academy pull reminder" } });
    }
  } catch (err) {
    console.error("Cron error (academy pull reminder):", err.message);
    sentryCapture(err, { tags: { cron: "academy pull reminder" } });
  }
}

// ─── Påmindelsen før sæsonskiftet (#7250) ──────────────────────────────────────
// Sender intet, før ejeren tænder season_transition_reminder_enabled. Reglerne og
// de lukkede fejlveje bor i modulet; her meldes kun resultatet til log og drift.
async function runSeasonTransitionReminderCron() {
  const now = new Date();
  try {
    const r = await runSeasonTransitionReminder({ supabase, now });
    // Hver kørsel: udskudte hold skal kunne ses, også når ingen fik beskeden.
    if (r.ran) console.log(`Sæsonskifte-påmindelse (${r.step}): ${r.delivered} sendt, ${r.postponed} udskudt, ${r.duplicate} fik den før, ${r.not_first_run} kom til senere, sæson ${r.seasonNumber}`);
    if (!r.warning) return;
    const { alert } = await shouldAlertOnChange({
      supabase,
      alertKey: "season-transition-reminder",
      signature: buildAlertSignature([r.warning, `season-${r.seasonNumber ?? "unknown"}`, r.step ?? "no-step"]),
      now,
      reAlertAfterMs: 24 * 60 * 60 * 1000,
      captureExceptionFn: sentryCapture,
    });
    if (!alert) return;
    console.error(`Sæsonskifte-påmindelse: ${r.warning} (#7250)`);
    sentryCapture(new Error(`season transition reminder: ${r.warning} (#7250)`), {
      tags: { cron: "season-transition-reminder", reason: r.warning },
      fingerprint: ["season-transition-reminder", r.warning],
      extra: { step: r.step ?? null, seasonNumber: r.seasonNumber ?? null, errors: r.errors ?? [] },
    });
    const url = await getOpsWebhook();
    if (url) {
      await sendOpsWebhook(url, {
        embeds: [{
          title: "⚠️ Påmindelsen før sæsonskiftet kræver et kig",
          description: `Årsag: ${r.warning}. Sæson ${r.seasonNumber ?? "ukendt"}, trin ${r.step ?? "intet"}, fejlede hold: ${r.errors?.length ?? 0}. Se season_transition_planned_at og season_transition_reminder_enabled (#7250).`,
          color: 0xe74c3c,
        }],
      });
    }
  } catch (err) {
    console.error("Cron error (season transition reminder):", err.message);
    sentryCapture(err, { tags: { cron: "season-transition-reminder" } });
  }
}

// ─── Niveau-korrektionens søndags-gate (#3449/#3750) ───────────────────────────
// Ren MÅLING — skriver ALDRIG riders.market_value (se marketValueLevelCorrectionGate.js's
// header). Selv-gated (søndag + claim-dedup), så timelig polling + boot-run er sikre.
async function runMarketValueLevelCorrectionGateSweepCron() {
  try {
    const r = await runMarketValueLevelCorrectionGateSweep({ supabase, now: new Date() });
    if (r.ran) {
      console.log(`📐 Niveau-korrektions-gate: ${r.status?.toUpperCase()} (${r.reason}) — n90=${r.n90}, median90=${r.median90?.toFixed(3) ?? "n/a"}`);
    }
  } catch (err) {
    console.error("Cron error (market-value-level-correction-gate):", err.message);
    sentryCapture(err, { tags: { cron: "market-value-level-correction-gate" } });
  }
}

// ─── Søndagens værdi-pipeline (#4419) ─────────────────────────────────────────
// Værdi-refresh (base_value/CPV/typer følger udviklede evner; markedsblendet
// #3448 fjernet i #6642), søndag fra SUNDAY_VALUE_FROM_HOUR dansk tid (#5842). Selv-gated (søndag +
// vindue + persisteret dato-claim), så vægur-planlægningen (#6858: 14:00 + hver hele
// time til midnat) og boot-run er sikre.
// Ejer 28/9 (#5842): én gang om ugen, søndag eftermiddag, aldrig om morgenen;
// på skiftedagen først efter det fuldførte sæsonskifte.
async function runSundayValueSweepCron() {
  try {
    const r = await runSundayValueSweep({ supabase, now: new Date() });
    if (r.ran) {
      const v = r.valueRefresh;
      console.log(
        `💰 Søndags-værdier (${r.runDate}): ${v?.scanned ?? 0} scannet · ${v?.changed ?? 0} ændret` +
        // #5497: post-verify af trin-tælleren og løngrundlaget, direkte i Railway.
        ` · model ${v?.modelId ?? "?"} · phase step ${r.phase?.step ?? "-"} · production_value changed: ${v?.productionChanged ?? "?"}`
      );
    } else if (String(r.skipped || "").startsWith("transition")) {
      console.log(`💰 Søndags-værdier venter på sæsonskiftet (${r.runDate}): ${r.skipped}`); // #5842
    }
  } catch (err) {
    console.error("Cron error (sunday-value-refresh):", err.message);
    sentryCapture(err, { tags: { cron: "sunday-value-refresh" } });
  }
}

// ─── Auto-prize: udbetal udestående præmier for completede løb (#WS1) ─────────
// Gated bag runtime-flag auto_prize_enabled (fail-safe OFF) — er flaget ikke tændt,
// returnerer sweep'en straks { skipped: "flag_off" } uden side-effekter.

async function runAutoPrizeSweepCron() {
  const r = await runAutoPrizeSweep({ supabase });
  if (r.paid > 0) {
    console.log(`💰 Auto-prize: ${r.paid} løb udbetalt (${r.total} CZ$)`);
  }
}

// ─── Stage-scheduler: afvikl forfaldne etaper én ad gangen (#WS1 Fase 3) ──────
// Gated bag stage_scheduler_enabled + race_engine_v2 (fail-safe OFF) + daglig cap
// (maks 5 etaper/dag). runStageFn = runAdminSimulateStage, så samme flag-/profil-/
// completed-guards som den manuelle admin-route gælder. Discord-embed (final-etape) =
// hele løbets race_results, hentet inde i simulateStageByIndex.

const ensureSeasonStandingsCron = makeEnsureSeasonStandings(supabase);

// #2090: overlap-guard. Under post-incident-catch-up 2/7 tog et tick >5 min →
// setInterval startede næste tick OVENI; hvert tick udvalgte løb ud fra sit eget
// forældede races-snapshot, og fordi runAdminSimulateStage kører "næste etape" ud
// fra frisk stages_completed, blev 10 etaper afviklet FØR deres scheduled_at
// (Volta Algarvia st2-3, Hauts Plateaux st8). Ét tick ad gangen — altid.
let stageSchedulerTickRunning = false;

// #2251: delt dedup på tværs af ticks (mirror stallWatchdogSeenKeys nedenfor) —
// et fastlåst løb ("No start list" — tyndt/tomt felt i lav-division) logges/captures
// kun ÉN gang pr. løb pr. dag i stedet for hvert 5-min-tick. #2389: Map (var Set) —
// {firstFailedAt, escalated} pr. nøgle driver eskalerings-capturen efter 3 timer.
const stageSchedulerSeenKeys = new Map();

async function runStageSchedulerCron() {
  if (stageSchedulerTickRunning) {
    console.log("⏭️ Stage-scheduler: forrige tick kører stadig — springer over (overlap-guard #2090)");
    return;
  }
  stageSchedulerTickRunning = true;
  try {
    const result = await runStageScheduler({
      supabase,
      now: new Date(),
      isStageSchedulerEnabled,
      isRaceEngineV2Enabled,
      seenKeys: stageSchedulerSeenKeys,
      runStageFn: async ({ raceId, stageIndex, resume = false }) => {
        // #3624 · Den EKSTERNE resultat-besked. Flag OFF: sendes synkront her,
        // bit-identisk med før — og hele køen af forfaldne etaper venter imens
        // (målt til 25-62 s pr. afslutning, docs/audits/2026-09-18-3624-*).
        // Flag ON: beskeden afleveres i race_notify_outbox og sendes af sit eget
        // tick; afviklingen rører ikke Discord. Embeddet bygges i BEGGE tilfælde
        // her, mens vi har resultatrækkerne — kun afsendelsen flytter.
        //
        // Rækkefølge-kontrakten (#3624 punkt 1): dette kald sker inde i #4147's
        // notify-trin, som først markerer trinnet udført i sit `finally`. Kø-
        // rækken er derfor committet FØR races.finalize_state siger "notify kørt".
        const notifyDiscord = async ({ race, resultRows, incidents }) => {
          const { urls, label } = await getResultWebhooksAndLabel(race.league_division_id);
          if (!urls.length) return;
          const embed = buildRaceSimEmbed({ race, resultRows, incidents, divisionLabel: label });
          const payload = { embeds: [{ ...embed, footer: { text: "Cycling Zone" } }] };
          await deliverRaceResultNotify({
            urls,
            payload,
            raceId: race.id,
            messageType: RACE_RESULT_MESSAGE_TYPE,
            queueEnabled: await isRaceNotifyOutboxEnabled(supabase),
            enqueueFn: enqueueRaceResultNotify,
            sendFn: sendWebhook,
          });
        };
        // #1952 · In-app resultat-notifikation til deltagende menneske-managers.
        const notifyInApp = async ({ race }) => {
          await emitRaceResultNotifications({ supabase, race });
        };
        // #2523 · Per-etape "din etape er kørt"-notifikation (mellem-etaper KUN —
        // se raceRunner.simulateStageByIndex's mellem-etape-gren for finalization-guarden).
        const notifyStageInApp = async ({ race, stageNumber, totalStages }) => {
          await emitStageResultNotifications({ supabase, race, stageNumber, totalStages });
        };
        return runAdminSimulateStage({
          supabase,
          raceId,
          dryRun: false,
          runSource: "scheduler", // FIX 4: kun scheduler-runs tæller i den daglige cap
          // #2090 defense-in-depth: løbet må KUN afvikle præcis den etape scheduleren
          // udvalgte som forfalden — er løbet imens bumpet af et andet run, 409'es der.
          expectedStageIndex: resume ? null : stageIndex,
          // #4147: genoptagelse — etapen er GIVET af trin-markeringen, ikke udledt af
          // stages_completed (som den afbrudte kørsel allerede har bumpet).
          resumeStageIndex: resume ? stageIndex : null,
          ensureSeasonStandings: ensureSeasonStandingsCron,
          updateStandings,
          notifyDiscord,
          notifyInApp,
          notifyStageInApp,
        });
      },
    });
    if (result.ran || result.errors || result.recovered || result.resumed) {
      console.log(`🚵 Stage-scheduler: ${result.ran} etape(r) afviklet, ${result.recovered || 0} finalization-recovery, ${result.resumed || 0} genoptaget afslutning, ${result.errors} fejl`);
    }
  } finally {
    stageSchedulerTickRunning = false;
  }
}

// ─── Halv-finaliserings-vagt (#4147) ─────────────────────────────────────────
// Read-only. Finder løb der sidder fast midt i afslutningen: en trin-markering der
// har stået stille i over 10 minutter, et løb hvor alle etaper er kørt uden at status
// blev flippet (Llanera-tilstanden 23/8), eller et færdigt løb hvis præmier aldrig
// blev udbetalt. Alarmerer via Sentry med fast fingerprint + opsAlertDedupe, så én
// uafklaret tilstand giver ÉT issue og ikke 96 events i døgnet. Reparerer INTET —
// genopretningen sker (bag flag) i raceRunner.simulateStageByIndex's genoptagelses-
// sti, og alt derudover er ejer-beslutning.
async function runRaceFinalizeWatchCron() {
  // #9248: holdte løb melder sig i ops-kanalen (Discord, pinger ejeren).
  const r = await runHalfFinalizedRaceWatch({ supabase, captureExceptionFn: sentryCapture, getOpsWebhookFn: getOpsWebhook, sendWebhookFn: sendOpsWebhook });
  if (r.findings) {
    console.warn(`🚨 Halv-finaliserings-vagt: ${r.findings} fund (alarmeret: ${r.alerted})`);
  }
}

// ─── Rangliste-matview refresh: fallback for race-finalization-hooken (#2175) ─
// rider_rankings_mv/team_standings_ext_mv/team_race_points_mv aggregerer fra
// race_results og refreshes primært ved race-finalization (raceRunner.js). Denne
// periodiske fallback fanger enhver misset refresh (fx en fejlet finalization-sti)
// + holder ranglisten fersk under et igangværende etapeløb (mellem-etaper).
// Uændrede ticks er billige; fejl markeres i cron-monitoren og work beholdes.
async function runRankingMatviewRefreshCron() {
  const result = await refreshRankingMatviewsGated(supabase, { captureExceptionFn: sentryCapture });
  if (result === false) throw new Error('Ranking refresh coordinator did not complete');
}

// ─── Global Rank ugentligt bevægelses-snapshot (#2453) ────────────────────────
// Kaldes dagligt (samme tick-cadence som andre 24h-jobs), men RPC'en no-op'er
// selv medmindre >= 7 dage er gået siden seneste snapshot — effektivt ugentlig
// kadence uden en ny interval-bucket. Til "▲/▼ siden sidste uge"-pilene på
// /global-rank.
async function runGlobalRankWeeklySnapshotCron() {
  if (!await takeGlobalRankWeeklySnapshotSafe(supabase)) throw new Error("Weekly rank snapshot failed");
}

// ─── Traffic-events retention: hold rå anonyme web-events ≤180 dage (#2040) ───
// traffic_events er bevidst PII-fri, men rå events skal ikke leve for evigt.
// Idempotent delete; service_role bypasser RLS.

async function runTrafficRetentionCron() {
  const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await supabase.from("traffic_events").delete().lt("occurred_at", cutoff);
  if (error) {
    // #2389 A2: vedvarende fejl her = GDPR-relevant rå-data ryddes aldrig op — alarm.
    console.error("  ❌ traffic_events retention fejlede:", error.message);
    sentryCapture(error, { tags: { cron: "traffic retention" } });
  }
}

// ─── Identity-events retention: hold identitets-telemetri ≤180 dage (#3132) ──
// identity_events indeholder IP/UA — personoplysninger (GDPR, grundlag:
// legitim interesse, bekæmpelse af snyd). Ejer-mandat 30/7 (epic #3131):
// retention er 180 dage, derefter automatisk sletning. Idempotent delete;
// service_role bypasser RLS (tabellen er ellers 100% klient-utilgængelig).
async function runIdentityEventsRetentionCron() {
  const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
  return retryMaintenance(() => supabase.from("identity_events").delete().lt("created_at", cutoff));
}

// Compute today's open row and finalize the previous UTC day if needed.
async function runGrowthSnapshotCron() {
  const now = new Date();
  await runGrowthSnapshotTick({ supabase, now });

  // Check recently closed dates once per day, independently of dashboard traffic.
  if (now.getUTCHours() !== 0) return;
  const { today } = growthSnapshotDates(now);
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("growth_metric_snapshots")
    .select("snapshot_date, generated_at")
    .gte("snapshot_date", since)
    .lt("snapshot_date", today)
    .limit(7); // snapshot_date is the primary key, with seven dates in [since, today).
  if (error) throw new Error(`Growth snapshot UTC-day check: ${error.message}`);

  const unfinished = unfinishedGrowthSnapshotDates(data ?? [], since, today);
  if (unfinished.length) console.warn("Growth snapshot UTC-day check: unfinished dates", unfinished.join(", "));
}

// ─── Balance-drift-vagt (#2414) ───────────────────────────────────────────────
// Natlig: beregn gårsdagens dominans/varians-metrikker mod ÆGTE prod-resultater,
// persistér i race_balance_drift_daily, alarmér Discord ved 3+ dages bånd-brud.
// Read-only mod race_results/race_simulation_*/race_incidents (kun SELECT).

async function runBalanceDriftWatchCron() {
  await runBalanceDriftWatch({
    supabase,
    sendWebhookFn: sendOpsWebhook,
    getOpsWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
  });
}

// ─── Trænings-slot-vagt (#3639) ───────────────────────────────────────────────
// Dagligt: tæl hvor mange spiller-ejede ryttere der står i et træningsfokus uden
// hovedrum (alle fokussets evner på livstidsloftet → træningen giver nul),
// persistér i training_slot_health_daily, alarmér ops ved loft-brud eller spring.
// Read-only mod spil-data. Findes fordi fejlen 11/8 kun blev opdaget ved at tre
// spillere skrev i Discord — der fandtes ingen måling der kunne have sagt det.
async function runTrainingSlotHealthWatchCron() {
  const result = await runTrainingSlotHealthWatch({
    supabase,
    sendWebhookFn: sendOpsWebhook,
    getOpsWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
  });
  console.log(
    `  ↳ trænings-slot-vagt ${result.date}: ${result.totals.deadSlots} døde · ` +
      `${result.totals.partialSlots} delvist døde · ${result.totals.ridersInTraining} i træning`
  );
}

// ─── Ownership-invariant-vagt (#2647) ─────────────────────────────────────────
// Daglig READ-ONLY safety-net mod gentagelse af incidenten 2026-07-18 (16
// hold-ejede ryttere endte på ungdomsauktioner). Tre invarianter der aldrig må
// være sande: (A) hold-ejet rytter på aktiv/extended ungdomsauktion, (B) hold-
// ejet rytter på en aktiv/extended sælgerløs ikke-ungdomsauktion, (C) stale
// 'offered' academy_intake-række for en allerede-ejet rytter. Pure read +
// Sentry-notify, ingen writes.

async function runOwnershipInvariantWatchCron() {
  const result = await runOwnershipInvariantWatch({
    supabase,
    captureExceptionFn: sentryCapture,
    now: new Date(),
  });
  if (result.alerted) {
    console.error(
      // CYCLINGZONE-48: log ALLE fem tællere. Linjen viste kun de tre
      // oprindelige (#2647), så et brud på invariant D/E printede
      // "brud fundet — youthOwned=0, sellerlessOwned=0, staleIntake=0" og
      // lignede en falsk alarm i Railway-loggen. Nye invarianter SKAL med her.
      `🚨 Ownership-invariant-vagt: brud fundet — youthOwned=${result.findings.youthOwned}, ` +
      `sellerlessOwned=${result.findings.sellerlessOwned}, staleIntake=${result.findings.staleIntake}, ` +
      `strandedAcademy=${result.findings.strandedAcademy}, ` +
      `stalePendingTransfer=${result.findings.stalePendingTransfer}, ` +
      `teamsMissingBoardMembers=${result.findings.teamsMissingBoardMembers}, ` +
      `stuckAcademyGraduates=${result.findings.stuckAcademyGraduates} ` +
      // Ikke et brud (CYCLINGZONE-59) — men tallet skal stå i samme linje, ellers
      // ligner "0 brud" en vagt der ikke ser hold der venter på deres DNA-valg.
      `(afventer DNA-valg: ${result.findings.teamsAwaitingDnaChoice}) (#2647/#3330/#4664/#4495)`
    );
  }
}

// ─── Binding-invariant-vagt (#3113) ───────────────────────────────────────────
// Daglig READ-ONLY kontrol af den låste ejer-regel "1 rytter = 1 løb pr. løbsdag,
// i ALLE divisioner". Sæson-auditen 28/7 fandt 6 brud i S2 — 4 ryttere nåede at
// køre to løb på game_day 0-1, opdaget tre dage for sent af en manuel audit.
// Rod-årsagen (to læk i raceEntryGenerator) er rettet; dette er safety-nettet der
// fanger et brud uanset hvilken kodevej der måtte introducere det næste gang.
// Reparerer INTET — alarmerer.

// #3415: par-niveau-formatering til churn-loggen — samme "rytter i løb A + løb B"-form
// begge veje (opstået/resolveret), så Railway-loggen kan læses direkte uden opslag.
function formatChurnPair(c) {
  return `rytter ${c.riderId} (hold ${c.teamId}) i "${c.raceA}" + "${c.raceB}"`;
}

async function runRiderDoubleBookingWatchCron() {
  const result = await runRiderDoubleBookingWatch({ supabase, captureExceptionFn: sentryCapture });
  if (result.alerted) {
    console.error(
      `🚨 Binding-invariant-vagt: ${result.live} dobbeltbookede rytter-par ` +
      `(${result.actionable} kan stadig nås før afvikling) (#3113)`
    );
  } else if (result.historical > 0) {
    // Ikke en fejl: historiske par (begge løb afviklet) alarmerer ikke, men skal stadig
    // være synlige i loggen, så de ikke glider ud af syne helt (#3119-opfølgning 4/8).
    console.log(
      `ℹ️  Binding-invariant-vagt: 0 aktive brud, ${result.historical} historiske par ` +
      `(begge løb afviklet) alarmerer ikke (#3113)`
    );
  }
  // #3415: churn er UAFHÆNGIGT af alarm-tilstanden — et par kan opstå og forsvinde
  // uden at nogen af de to grene ovenfor kører (fx alerted=false fordi resolutionen
  // allerede skete FØR dette tick). Logges altid der er noget at se, ellers ingenting
  // (issuets kerneklage var netop at forsvinden var usynlig: "bruddene forsvandt uden
  // spor" — 0 Sentry-signal, 0 log-linje).
  if (result.appeared?.length) {
    console.error(
      `🆕 Binding-invariant-vagt: ${result.appeared.length} par OPSTÅET siden sidste tjek — ` +
      result.appeared.map(formatChurnPair).join("; ")
    );
  }
  if (result.resolved?.length) {
    console.log(
      `✅ Binding-invariant-vagt: ${result.resolved.length} par RESOLVERET siden sidste tjek — ` +
      result.resolved.map(formatChurnPair).join("; ")
    );
  }
}

// ─── Trup-port-vagt (#6489) ───────────────────────────────────────────────────
// Daglig READ-ONLY tælling af startliste-rækker i ikke-startede løb som rytteren
// ikke må køre. DB-triggeren (trg_cleanup_ineligible_future_entries) holder tallet
// på 0 for alle stier; vagten alarmerer i Sentry hvis en sti alligevel slipper
// forbi. Reparerer intet.
async function runSquadEntryGateWatchCron() {
  const result = await runSquadEntryGateWatch({ supabase, captureExceptionFn: sentryCapture });
  if (result.alerted) {
    console.error(
      `🚨 Trup-port-vagt: ${result.offSquad + result.ghosts} forkerte startliste-rækker ` +
      `(anden trup: ${result.offSquad}, ikke på holdet/pensioneret: ${result.ghosts}) (#6489)`
    );
  }
}

// ─── Email retention-loop (#2725) ─────────────────────────────────────────────
// Ships DORMANT: alle tre sweeps no-op'er internt (isEmailLoopActive/
// isEmailLoopEnabled fail-safe OFF) indtil ejeren har godkendt e-mail-teksterne
// og flipper app_config.email_loop_enabled off → dry_run → on. Ingen af
// nedenstående funktioner sender en rigtig e-mail før flaget er "on".

// #2853: ops-alarmerne bruger den BARE sendWebhook plus getOpsWebhook — ikke
// sendOpsWebhook, som auto-prepender @mention på alt. Mail-alarmerne skal
// kunne sende både med mention (brud) og uden (den rolige dagsrapport), og
// emailOpsAlert.js's postOpsEmbed styrer det pr. kald.
// #9031: mail-alarmer er digest (ingen Discord-ping); sendOpsWebhookNoMention logger dem som [ops-digest].
const emailOpsWiring = { sendWebhookFn: sendOpsWebhookNoMention, getOpsWebhookFn: getOpsWebhook };

async function runEmailWelcomeSweepCron() {
  const r = await runEmailWelcomeSweep({ supabase, now: new Date(), ...emailOpsWiring });
  if (r.sent) console.log(`✉️  Email-welcome: ${r.sent} sendt/dry-run (${r.candidates} kandidater)`);
}

// #5130: Discord-velkomstbesked i indbakken. Ren sweep — dedupe på
// teams.discord_welcome_sent_at (idempotent claim inde i selve sweepen),
// ingen ekstra flag/stage nødvendig som email-loopet ovenfor.
async function runDiscordWelcomeSweepCron() {
  const r = await runDiscordWelcomeSweep({ supabase, now: new Date() });
  if (r.sent) console.log(`💬 Discord-welcome: ${r.sent} sendt (${r.candidates} kandidater, ${r.failed} fejlet)`);
}

// #7792: besked til managere der stemte hoejt paa et roadmap-punkt, naar det er leveret.
// Idempotent via roadmap_delivery_receipts; no-op naar intet leveret er aabent.
async function runRoadmapDeliveredNotifyCron() {
  const r = await runRoadmapDeliveredNotify({ supabase, now: new Date() });
  if (r.sent) console.log(`Roadmap-delivered: ${r.sent} beskeder (${r.items} punkter, ${r.failed} fejlet)`);
}

async function runEmailDay1SweepCron() {
  const r = await runEmailDay1Sweep({ supabase, now: new Date(), ...emailOpsWiring });
  if (r.sent) console.log(`✉️  Email-day1: ${r.sent} sendt/dry-run (${r.candidates} kandidater)`);
}

async function runEmailRaceDigestSweepCron() {
  const r = await runEmailRaceDigestSweep({ supabase, now: new Date(), ...emailOpsWiring });
  if (r.sent) console.log(`✉️  Email-race-digest: ${r.sent} sendt/dry-run (${r.candidates} kandidater)`);
}

// #3600 — retry af Resend-sends der fejlede med en retryable fejl
// (5xx/rate-limit/netværk). Samme mønster som Discord DM-/webhook-outbox
// (#1115/#3545): dormant sammen med resten af e-mail-loopet (no-op mens
// email_loop_enabled ikke er "on"), så den er sikker at have kørende.
async function runEmailRetryDrainCron() {
  const r = await processEmailRetryDrain({ supabase, now: new Date(), ...emailOpsWiring });
  if (r.processed) {
    console.log(`✉️  Email retry-drain: ${r.processed} behandlet — ${r.sent} sendt, ${r.rescheduled} replanlagt, ${r.dead} opgivet`);
  }
}

// #2853 — daglig sundhedsrapport til #ops kl. 08 dansk tid. Tikker hver time
// (et præcist times-vindue kan ædes af en deploy-klynge), men rapporten selv
// er dags-dedupet i ops_alert_state — se emailHealthReport.js.
async function runEmailHealthReportCron() {
  const r = await runEmailHealthReport({ supabase, now: new Date(), ...emailOpsWiring });
  if (r.posted) {
    console.log(`✉️  Email-sundhedsrapport sendt (${r.breaches?.length || 0} taerskel-brud)`);
  }
}

// #3400: Discord-DM-digest for race_result/stage_result (max 1/manager/dag,
// egen time-gate — se discordRaceDigestSweep.js's header for begrundelsen).
async function runDiscordRaceDigestSweepCron() {
  const r = await runDiscordRaceDigestSweep({ supabase, now: new Date() });
  if (r.sent) console.log(`🚴 Discord-race-digest: ${r.sent} DM sendt (${r.candidates} kandidater)`);
}

// #3402: Sæsondokumentaren — batch-generering pr. hold for de seneste completed
// sæsoner. Idempotent (upsert på season_id+team_id), no-op når intet mangler —
// se seasonDocumentarySweep.js's header for "batch natten over"-begrundelsen.
async function runSeasonDocumentarySweepCron() {
  const r = await runSeasonDocumentarySweep({ supabase });
  if (r.generated || r.failed) {
    console.log(`📖 Sæsondokumentar-sweep: ${r.generated} genereret, ${r.failed} fejlet (${r.seasonsChecked} sæsoner tjekket)`);
  }
  if (r.failed) {
    for (const e of r.errors) sentryCapture(new Error(`seasonDocumentarySweep: ${e.seasonId}/${e.teamId}: ${e.message}`));
  }
}

// ─── Alunta subscription-reconcile (#2736) ────────────────────────────────────
// aluntaWebhook.js's ACTIVATING-set lytter på 'invoice.paid', men det event
// FINDES IKKE hos Alunta — current_period_end opdateres derfor muligvis
// ALDRIG ved fornyelse (verificeret live 2026-08-03: den eneste betalende
// kundes current_period_end er allerede NULL). Denne cron henter Aluntas
// fulde abonnements-liste dagligt og synker status+current_period_end ind i
// public.subscriptions. Gated bag alunta_reconcile_enabled (fail-safe OFF) —
// ejeren SKAL køre `node scripts/reconcileAluntaSubscriptions.js` (dry-run)
// og bekræfte feltudtrækket mod Aluntas ægte svar FØR flaget flippes til on
// (se aluntaSubscriptionReconcile.js "UVERIFICERET KONTRAKT").
async function runAluntaSubscriptionReconcileCron() {
  if (!(await isAluntaReconcileEnabled(supabase))) return;
  const r = await runAluntaSubscriptionReconcile({ supabase, client: aluntaClient, captureExceptionFn: sentryCapture });
  if (r.applied > 0 || r.missingRemote > 0 || r.activeButExpired > 0) {
    // Én linje pr. kørsel med ændringer: team (kort), status, interval, periodeslut —
    // så en fornyelse kan aflæses direkte i Railway-loggen uden DB-opslag.
    const detail = (r.updates || [])
      .map((u) => `${String(u.team_id).slice(0, 8)}:${u.status}:${u.plan_interval ?? "?"}:${String(u.current_period_end ?? "").slice(0, 10)}`)
      .join(" ");
    console.log(
      `💳 Alunta-reconcile: ${r.applied} opdateret, ${r.unchanged} uændret, ${r.missingRemote} mangler i Alunta-svar, ${r.activeButExpired} aktiv-men-udløbet (#2736/#4541) ${detail}`
    );
  }
}

// ─── Forfalds-vagt (#4514) ────────────────────────────────────────────────────
// Den eneste betalende kunde havde en ubetalt faktura i 23 dage og beholdt fuld
// Pro-adgang. Ingen fik besked: Aluntas betalings-notifikationer var slået fra,
// og selv tændt havde de ikke fanget sagen — `payment_failed` udløses når et
// KORT AFVISES, og her blev der aldrig forsøgt et træk. Alunta har ingen
// "faktura forfalden"-notifikation. En faktura hvor der ikke forsøges betaling
// producerer ingen event overhovedet.
//
// Vagten spørger derfor direkte: er der fakturaer der er forfaldne? Det er et
// spørgsmål ingen event kan besvare. Den er BEVIDST ikke gated bag et
// app_config-flag — en vagt der er slukket som default er præcis den fejl den
// findes for at fange. Den skriver intet, hverken i Alunta eller i vores DB.
async function runAluntaOverdueWatchCron() {
  const r = await runAluntaOverdueWatch({ supabase, client: aluntaClient, captureExceptionFn: sentryCapture });
  if (r.alerted) {
    console.log(
      `🚨 Betalings-vagt: ${r.overdue.length} ubetalt(e) faktura(er), ${r.stale.length} entitlement-afvigelse(r) af ${r.invoicesChecked} tjekkede (#4514)`
    );
  }
}

// ─── Periode-rul-vagt (#4555) ─────────────────────────────────────────────────
// Spørger et andet spørgsmål end forfalds-vagten ovenfor: for et hold hvis
// periode LIGE er rullet, findes der overhovedet en faktura hos Alunta i
// vinduet omkring rulningen? aluntaOverdueWatch.js fanger en UDSTEDT, UBETALT
// faktura — denne fanger den blinde plet hvor Alunta aldrig udsteder en
// faktura overhovedet (§9 punkt 9: et 2xx er ikke bevis for at penge flyttede).
// Read-only, samme kanal (console.warn + Sentry) — se aluntaPeriodRollWatch.js's
// filhoved for det fulde rationale.
async function runAluntaPeriodRollWatchCron() {
  const r = await runAluntaPeriodRollWatch({ supabase, client: aluntaClient, captureExceptionFn: sentryCapture });
  if (r.alerted) {
    console.log(`🚨 Periode-rul-vagt: ${r.missing} af ${r.rolls} nyligt rullede periode(r) uden fundet faktura (#4555)`);
  }
}

// ─── Fair-play scoring-sweep (#3138) ─────────────────────────────────────────
// Dagligt sweep der kombinerer detektorernes signaler (#3135/#3136/#3137) til
// én vægtet score pr. par og upserter mistænkte hændelser i fairplay_flags —
// RENT read-only analyse-lag, ingen håndhævelse (ejeren reviewer i
// /admin/fairplay). Aktiverings-gate: tabellens eksistens — sweepet skipper
// roligt indtil database/2026-08-06-3138-fairplay-flags.sql er applied.
async function runFairplayScoringCron() {
  const r = await runFairplayScoringSweep({ supabase, now: new Date() });
  if (r.skipped) return; // migration ikke applied endnu — bevidst stille
  console.log(
    `🕵️  Fair-play-sweep: ${r.flags.length} over tærsklen (${r.upserted} upserted, ` +
      `${r.skippedDismissed} dismissed-skippet) af ${r.tradingPairs} handlende par (#3138)`
  );
}

// ─── Cron-heartbeat-sweep (#2892) ─────────────────────────────────────────────
// Egen backup for Sentrys kvote-begrænsede cron-monitorer. Læs cron_checkins,
// sammenlign mod ALL_CRON_MONITORS' kadence+margin, alarmér Discord #ops ved
// overskridelse. Read-only mod alle andre tabeller end cron_checkins/
// ops_alert_state selv. Se lib/cronHeartbeat.js for den fulde forklaring +
// anti-spam-mekanismen (edge-triggered dedup via ops_alert_state).
async function runCronHeartbeatSweepCronTick() {
  const result = await runCronHeartbeatSweepCron({
    supabase,
    sendWebhookFn: sendOpsWebhook,
    getOpsWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
  });
  if (result.overdue.length > 0) {
    console.warn(
      `  ⚠️ cron-heartbeat-sweep: ${result.overdue.length} job(s) overskredet (${result.overdue.map((o) => o.slug).join(", ")})` +
        (result.alerted ? " — Discord #ops alarmeret" : " — allerede alarmeret (uændret sæt)")
    );
  }
}

// ─── In-flight tracking for graceful shutdown ────────────────────────────────
// SIGTERM (Railway-deploy) skal ikke afbryde en transition mid-tick. server.js
// kalder awaitCronsIdle() i sin SIGTERM-handler så processen venter til ticks
// er afsluttet før process.exit(0).

let cronInFlight = 0;

export function getCronInFlight() {
  return cronInFlight;
}

export async function awaitCronsIdle(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (cronInFlight > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return cronInFlight === 0;
}

// #4150 — stop nye ticks ved SIGTERM. Railways nedlukningsvindue er hævet til
// drainingSeconds=150 (backend/railway.json), og i HELE det vindue kører den
// gamle og den nye proces samtidig (Railway sender først SIGTERM når det nye
// deploy er aktivt). Uden denne vagt ville den gamle proces blive ved med at
// fyre setInterval-ticks mens den "lukker ned" — 1-min-auktionstikket alene
// ville nå 2 ekstra kørsler pr. deploy, parallelt med den nye proces' egne.
// Med Railways hidtidige default (drainingSeconds=0, SIGTERM → SIGKILL uden
// ophold) var vinduet så kort at problemet var usynligt; derfor skal vagten på
// plads FØR vinduet forlænges. awaitCronsIdle() venter fortsat på de ticks der
// allerede var i gang — der afbrydes intet, der startes bare intet nyt.
//
// Intervallerne selv ryddes bevidst ikke (process.exit(0) gør det alligevel):
// vagten sidder ét sted i trackedTick i stedet for at holde ~30 interval-
// handles ved lige, og dækker samtidig boot-run-kaldene i startCron().
let cronSchedulingStopped = false;

export function stopCronScheduling() {
  cronSchedulingStopped = true;
}

export function isCronSchedulingStopped() {
  return cronSchedulingStopped;
}

export function trackedTick(label, fn, deps = {}) {
  const capture = deps.captureException ?? sentryCapture;
  return async () => {
    if (cronSchedulingStopped) return; // nedlukning i gang — start ikke nye ticks
    cronInFlight++;
    try {
      await fn();
    } catch (err) {
      console.error(`Cron error (${label}):`, err.message);
      capture(err, { tags: { cron: label } });
    } finally {
      cronInFlight--;
    }
  };
}

// ─── Boot-only netværks-retry for Alunta-vagterne (#5015, CYCLINGZONE-5N) ───
// Backend'en forsøger disse read-only vagter STRAKS ved boot (se kaldene i
// startCron() nedenfor) — men Railway-containerens netværk er ikke altid klar
// i det første sekund efter en kold start (IPv6 uden rute, DNS ikke varmet
// op), og Alunta-klienten kaster en ren netværksfejl der intet siger om
// vagten selv eller om Alunta som tjeneste. Uden dette retry-lag rejste HVER
// kold boot et generisk error-issue uden fingerprint, så en harmløs
// opstarts-blip så ud som en driftshændelse.
//
// KUN boot-kaldene bruger dette — den periodiske setInterval-kørsel har fået
// lov at vente på at netværket varmer op og skal stadig fejle normalt
// (error-niveau via trackedTick) hvis Alunta reelt er nede eller svarer en
// ægte HTTP-fejl (4xx/5xx bliver ALDRIG klassificeret som netværksfejl her,
// jf. issuets eget krav: "ægte HTTP-fejl forbliver error som i dag").
const BOOT_NETWORK_ERROR_RE = /\b(fetch failed|ECONNRESET|ETIMEDOUT|ENETUNREACH)\b/;

// True hvis fejlen (eller en af en AggregateErrors underliggende fejl) hører
// til netværksklassen fra #5015. Eksporteret for tests.
export function isBootNetworkError(err) {
  if (!err) return false;
  if (err.name === "AggregateError" && Array.isArray(err.errors)) {
    return err.errors.some((inner) => isBootNetworkError(inner));
  }
  const haystack = `${err.message || ""} ${err.code || ""}`;
  return BOOT_NETWORK_ERROR_RE.test(haystack);
}

// Kører `fn` med op til `attempts` forsøg, men KUN retry'er netværksklassen
// (se isBootNetworkError) — enhver anden fejl (ægte Alunta-svar, programfejl)
// kastes videre med det samme, uændret, til trackedTick's normale error-vej.
// Overlever fejlen alle forsøg, capturer VI selv som "warning" med en FAST
// fingerprint (så hver kolde boot ikke bliver et nyt Sentry-issue) og sluger
// den derefter — trackedTick skal IKKE capture den en gang til som "error".
export async function runBootWithNetworkRetry(label, fn, {
  attempts = 3,
  minDelayMs = 15_000,
  maxDelayMs = 30_000,
  captureExceptionFn = sentryCapture,
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomFn = Math.random,
} = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await fn();
      return;
    } catch (err) {
      if (!isBootNetworkError(err)) throw err; // ægte fejl — bobler uændret til trackedTick
      lastErr = err;
      if (attempt === attempts) break; // sidste forsøg brugt — fald til warning-capture nedenfor
      const delay = minDelayMs + randomFn() * (maxDelayMs - minDelayMs);
      console.warn(`[${label}] boot-netværksfejl (forsøg ${attempt}/${attempts}), prøver igen om ~${Math.round(delay / 1000)}s: ${err.message}`);
      await sleepFn(delay);
    }
  }
  console.warn(`[${label}] boot-netværksfejl efter ${attempts} forsøg — Alunta uden for rækkevidde ved opstart: ${lastErr.message}`);
  captureExceptionFn(lastErr, {
    level: "warning",
    fingerprint: ["alunta-network-unreachable"],
    tags: { flow: "billing", cron: label },
  });
}

// ─── Deploy-grace: boot-priming af cron-monitors (#2440) ────────────────────
// Rod-årsag: hver Railway-redeploy genstarter processen midt i en cron-cyklus.
// Ved en deploy-KLYNGE (flere redeploys på kort tid — 6 på 30 min 12/7,
// gentaget 13/7) ramte hver genstart ALLE periodiske monitors samtidig, og
// #2395's failureIssueThreshold=2 dæmpede kun ÉN isoleret redeploy — to
// redeploys tæt nok på hinanden nåede stadig at bekræfte 2 misses i træk for
// de ~12 jobs på CRON_MONITOR_5MIN, før den næste genstart nåede at gøre noget.
//
// Fix: send et eksplicit "ok" check-in til Sentry for ALLE monitor-configs
// (ALL_CRON_MONITORS, se lib/cronMonitorRegistry.js) med det samme processen
// booter — FØR nogen setInterval er sat op. Det nulstiller Sentrys
// consecutive-miss-streak for hver monitor til 0 ved HVER genstart, så en
// deploy-klynge aldrig ophober nok sammenhængende misses til at nå threshold,
// uanset hvor mange genstarter der sker (kombineret med checkinMargin-
// bufferen ovenfor). En REELT død cron (processen kører videre, men jobbet
// holder op med at ticke) rammes ikke af dette — der sker ingen ny
// boot/priming, så det normale schedule (interval + checkinMargin × threshold)
// gælder uændret. Matematisk verificeret i cron.deployGrace.test.js.
export function primeCronMonitorCheckIns(captureCheckInFn = captureCheckIn) {
  for (const [monitorSlug, config] of ALL_CRON_MONITORS) {
    // Codex P2 (#6860): et fast-tids-job (crontab) primes ikke. Et "ok" efter en
    // overstaaet slot ville faa Sentry til at acceptere en misset kørsel og vente
    // til naeste dags/uges slot. Monitor-configen sendes med ved foerste rigtige kørsel.
    if (config.schedule?.type === "crontab") continue;
    try {
      captureCheckInFn({ monitorSlug, status: "ok" }, config);
    } catch (err) {
      // Priming må ALDRIG blokere boot — best-effort, log og fortsæt.
      console.error(`  ⚠️ Cron-monitor priming fejlede for ${monitorSlug}:`, err.message);
    }
  }
}

// ─── Scheduler ───────────────────────────────────────────────────────────────

export function startCron() {
  // #drift-3-9 — vagt: se lib/cronRuntimeGuard.js for hændelsen (191 x 401
  // "permission denied for table riders" fra en lokal proces mod prod, 2/9-3/9).
  // Cron må kun tikke når nøglen dekoder til service_role OG processen kører
  // på Railways production-miljø — ellers rammer en helt almindelig lokal
  // `node server.js`/`npm run dev` prod med cron-ticks hvert 1.-60. minut uden
  // nogen anelse om det. CRON_FORCE_LOCAL=1 er den eksplicitte undtagelse.
  const cronGuard = evaluateCronRuntimeGuard({
    serviceKey: process.env.SUPABASE_SERVICE_KEY,
    railwayEnvironmentName: process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT,
    forceLocal: process.env.CRON_FORCE_LOCAL,
  });
  if (!cronGuard.allowed) {
    console.error(
      `🛑 Cron-scheduler IKKE startet: ${cronGuard.reason}. ` +
        "Sæt CRON_FORCE_LOCAL=1 for bevidst at køre cron lokalt (OBS: rammer LIVE data hvis SUPABASE_URL peger på prod)."
    );
    return;
  }
  if (cronGuard.forced) {
    console.warn(
      `⚠️  CRON_FORCE_LOCAL=1 sat — cron-scheduler starter UDEN normal produktions-vagt (${cronGuard.reason}). ` +
        "Tjek at SUPABASE_URL rent faktisk peger på det du forventer."
    );
  }

  console.log("⏱  Cron jobs started");

  // #2440: prime ALLE monitor-check-ins FØRST, før noget interval sættes op —
  // se boot-priming-kommentaren ovenfor.
  primeCronMonitorCheckIns();
  // #2892: samme boot-priming-idé for vores EGEN check-in-tabel (cron_checkins)
  // — nulstiller last_checkin_at for ALLE jobs ved hver proces-boot, så en
  // deploy-KLYNGE ikke lader et job stå med et gammelt check-in længe nok til
  // at cron-heartbeat-sweepen fejlagtigt melder det overskredet. Fire-and-
  // forget: startCron() er bevidst IKKE async (se cron.monitorCoverage.test.js'
  // rå streng-match på "export function startCron() {"); funktionen swallower +
  // logger internt og re-throw'er aldrig (recordCronCheckIn), så der er intet
  // unhandled-rejection-scenarie at fange her.
  primeCronHeartbeatCheckIns({ supabase, captureExceptionFn: sentryCapture });

  stageClaimProtocol(); // #9684: a typing error in the switch is reported now, not at the first stage

  // Every 15 seconds: #6854 udfalds-vagt. Prober PostgREST og alarmerer ejeren
  // i Discord-ops ved over 20 fejl paa 10 min (18/10: 2 t 40 min uden alarm).
  setInterval(trackedTick("outage monitor", runOutageMonitorTick), OUTAGE_PROBE_INTERVAL_MS);

  // Every 60 seconds: finalize auctions
  setInterval(
    trackedTick("auctions", monitorCron("auctions", finalizeExpiredAuctions, CRON_MONITOR_1MIN)),
    60 * 1000
  );

  // Every 5 minutes: squad enforcement (kun aktiv på lukkede vinduer der ikke er enforced)
  setInterval(
    trackedTick("squad enforcement", monitorCron("squad-enforcement", runSquadEnforcementCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Every 5 minutes: #2180 "mangler holdudtagelse"-varsel — løb <36t væk uden
  // MANUEL udtagelse. notifyTeamOwner-dedup (24t) holder gentagne ticks harmløse.
  setInterval(
    trackedTick("selection warning", monitorCron("selection-warning", runSelectionWarningSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  setInterval(
    trackedTick("senior start reminder", monitorCron("senior-start-reminder", runSeniorStartReminderCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Every 10 minutes: #9081 kerne-rejse-milepaele (vundet auktion, foerste udtagelse).
  // Bevidst uden Sentry-monitor (se UNMONITORED_CRON_TICKS).
  setInterval(trackedTick("journey-milestones", runJourneyMilestoneCron), 10 * 60 * 1000);

  // Sæson-skift er en bevidst manuel admin-handling (#1155); auto-skifte-cron'en
  // er fjernet (#6796). Squad-tjek (squad enforcement-cron ovenfor) er automatisk.

  // Every 24 hours: check debt (#607 — 6h → 24h. notifyUser-dedup virker nu da
  // message er statisk; matcher cadence-pattern fra processDailySeasonCountCheck).
  setInterval(
    trackedTick("debt", monitorCron("debt-warnings", checkDebtWarnings, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 30 minutes: board auto-accept reminders + auto-accept (S-02b).
  // Notif-dedup (24h) sikrer ingen spam selv ved hyppig polling.
  setInterval(
    trackedTick("board auto-accept", monitorCron("board-auto-accept", runBoardAutoAcceptCron, CRON_MONITOR_30MIN)),
    30 * 60 * 1000
  );

  // Every 30 minutes: board mandate auto-accept (#4557 S-M2c, årsmødet).
  // Kill-switch-gated indeni — no-op når board_mandate_model_enabled er 'off'.
  setInterval(
    trackedTick("board mandate auto-accept", monitorCron("board-mandate-auto-accept", runBoardMandateAutoAcceptCron, CRON_MONITOR_30MIN)),
    30 * 60 * 1000
  );

  // Every 30 minutes: board mid-season review (S-02g).
  // Per-board-per-season dedupe (eksplicit notification-tabel-tjek) gør cron idempotent.
  setInterval(
    trackedTick("board mid-season", monitorCron("board-mid-season", runMidSeasonReviewCron, CRON_MONITOR_30MIN)),
    30 * 60 * 1000
  );

  // Every 24 hours: daily season-count safety-net (forward-guard mod cron-loop).
  setInterval(
    trackedTick("daily season-count check", monitorCron("daily-season-count-check", runDailySeasonCountCheck, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: Discord bot-token safety-net (forward-guard mod tavs token-drift).
  setInterval(
    trackedTick("discord bot-token check", monitorCron("discord-bot-token-check", runDiscordBotTokenCheck, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: reconcile Discord division-roller mod spillets tilstand (#2153).
  setInterval(
    trackedTick("discord division-role sync", monitorCron("discord-role-sync", runDiscordRoleSyncCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 5 minutes: Discord DM-outbox drain (#1115 — retry af fejlede DMs).
  setInterval(
    trackedTick("discord dm-outbox drain", monitorCron("discord-dm-outbox-drain", runDiscordDmOutboxDrain, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Every 5 minutes: Discord webhook-outbox drain (#3545 — retry af fejlede kanal-poster).
  setInterval(
    trackedTick("discord webhook-outbox drain", monitorCron("discord-webhook-outbox-drain", runDiscordWebhookOutboxDrain, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Every minute: notify-outbox drain (#3624 — afsendelsen af de eksterne
  // resultat-beskeder, ude af den blokerende afviklingssti).
  setInterval(
    trackedTick("race notify-outbox drain", monitorCron("race-notify-outbox-drain", runRaceNotifyOutboxDrain, CRON_MONITOR_1MIN)),
    60 * 1000
  );
  // Every minute: web push sweep (#6590). Ingen Sentry-cron-monitor (ny monitor = ny udgift).
  setInterval(trackedTick("push sweep", runPushSweepCron), 60 * 1000);

  // #6858 — de seks 5-min-sweeps med "fra kl. 20/22"-gate ligger på klokken
  // (startClockAlignedInterval, #3624) i stedet for 5 min efter proces-start, så
  // første tick efter gaten rammer kl. 20:00/22:00 + få sekunder i stedet for op
  // til 5 min senere alt efter deploy-tidspunktet. Kadencen er uændret (5 min hele
  // døgnet): pollingen ER deres genforsøg og batch-mekanik, og scout-missionerne +
  // day-close-betingelsen ("dagens sidste finalization er færdig") skal kunne
  // besvares hvert tick. Gate-timerne er uændrede. Offsets er spredt (15-65 s), så
  // sweepene ikke starter i samme sekund som hinanden og etape-scheduleren (5 s).
  // Første tick efter boot venter DEPLOY_OVERLAP_GRACE_MS (5 min), ligesom det gamle
  // setInterval gjorde: under et deploy lever den gamle proces videre til SIGTERM
  // (healthcheck <= 60 s) og gør sit sidste tick færdigt (drain <= 150 s), og to
  // processer på samme klokke ville ellers sweepe i samme sekund. Den garanti er
  // dermed uændret; sweepenes egne dags-mutexer er stadig andet lag.

  // Daglig træning: assistent-sweep efter kl. 22 dansk tid (#1305)
  startClockAlignedInterval(
    trackedTick("training sweep", monitorCron("training-sweep", runTrainingSweepCron, CRON_MONITOR_5MIN)),
    { offsetMs: 15 * 1000, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS }
  );

  // Samlet daglig træning når dagens løbsdage lukker (#4847, fase B4).
  // 5-min-kadence fordi betingelsen "dagens sidste finalization er færdig" først kan
  // besvares når den er det — sweepen selv er gated (kl. 20 + finalization + flag)
  // og har både overlap-guard og dags-claim, så en tæt polling er gratis.
  startClockAlignedInterval(
    trackedTick("training day-close", monitorCron("training-day-close", runTrainingDayCloseCron, CRON_MONITOR_5MIN), { captureException: captureUnhandledTrainingDayCloseError }),
    { offsetMs: 25 * 1000, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS }
  );

  // #9435: sæsonskiftet har sit eget minutjob og starter derfor kl. 17 på minuttet.
  startClockAlignedInterval(
    trackedTick("season cutover", runSeasonCutoverCron),
    { periodMs: 60 * 1000, offsetMs: 2 * 1000, minFirstDelayMs: 60 * 1000 }
  );

  // #8914: varsel for morgendagens træningsdato (read-only dry-run), hver time.
  setInterval(
    trackedTick("training-date-forecast", monitorCron("training-date-forecast", runTrainingDateForecastWatchCron, CRON_MONITOR_60MIN)),
    60 * 60 * 1000
  );

  // AI-rytter-restitution: dagligt recovery-tick, samme kl.22-vindue som trænings-sweepen (#3015)
  startClockAlignedInterval(
    trackedTick("ai recovery sweep", monitorCron("ai-recovery-sweep", runAiRecoverySweepCron, CRON_MONITOR_5MIN)),
    { offsetMs: 35 * 1000, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS }
  );


  // #8531: aldringens fald natten efter hver løbsdato. Uden for kontakten er det ét flag-opslag.
  // Idempotent (kvittering i samme transaktion); mistede nætter indhentes af næste kørsel, og er
  // et point mere end et døgn over tiden, alarmeres der.
  startClockAlignedInterval(
    trackedTick("gradual aging", () => runGradualAgingCron({ supabase, now: new Date(), captureException: sentryCapture })),
    { offsetMs: 45 * 1000, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS }
  );

  // Talentspejder: modner scout_assignments (missioner hvert tick, #3997; target-backstop efter kl. 22, #2244)
  startClockAlignedInterval(
    trackedTick("scout sweep", monitorCron("scout-sweep", runScoutSweepCron, CRON_MONITOR_5MIN)),
    { offsetMs: 55 * 1000, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS }
  );

  // Dagsbaseret løntræk (#2840) efter kl. 22 dansk tid — config-gated, no-op
  // indtil wage_deduction_mode=daily er sat i app_config.
  startClockAlignedInterval(
    trackedTick("wage deduction sweep", monitorCron("wage-deduction-sweep", runWageDeductionSweepCron, CRON_MONITOR_5MIN)),
    { offsetMs: 65 * 1000, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS }
  );

  // Start-trup heal: reparér nye hold hvis signup-allokeringen fejlede (#1563).
  // Markør-gatet + alders-guard → idempotent, exploit-sikker, ingen flag nødvendig.
  setInterval(
    trackedTick("starter-squad heal sweep", monitorCron("starter-squad-heal", runStarterSquadHealSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Akademi-kuld heal: reparér nye hold hvis signup-akademi-seedingen fejlede (#1584).
  // Markør-gatet + alders-guard → idempotent, exploit-sikker, ingen flag nødvendig.
  setInterval(
    trackedTick("academy heal sweep", monitorCron("academy-heal", runAcademyHealSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Rytter-derive heal: re-deriver strandede ryttere uden derive-lag (#1673).
  // RYTTER-data-gatet (ikke team-markør) → fanger free agents OG ryttere på hold.
  // Idempotent + deterministisk, ingen flag. Cadence matcher de andre heal-sweeps.
  setInterval(
    trackedTick("rider-derive heal sweep", monitorCron("rider-derive-heal", runRiderDeriveHealSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // AI-trim heal: fuldfør udskudte AI-hold-trims når blokerende løb er kørt færdigt
  // (#2187/#2377). Markør-gatet (pending_removal_at) → idempotent, rører aldrig ægte
  // hold. Kører hver time (ikke hvert 5. min som de andre heal-sweeps): jobbet
  // scanner alle puljer og kostede uforholdsmæssigt meget databasetid (#7659).
  setInterval(
    trackedTick("ai-trim heal sweep", monitorCron("ai-trim-heal", runAiTrimHealSweepGuarded, CRON_MONITOR_60MIN)),
    60 * 60 * 1000
  );
  // #9307: intervallet starter forfra ved hver deploy, så hyppige deploys kunne
  // udskyde oprydningen på ubestemt tid. Én ekstra kørsel efter boot, først når den
  // gamle proces er drænet (drainingSeconds=150), så to instanser ikke overlapper.
  setTimeout(
    trackedTick("ai-trim heal sweep", monitorCron("ai-trim-heal", runAiTrimHealSweepGuarded, CRON_MONITOR_60MIN)),
    DEPLOY_OVERLAP_GRACE_MS
  );

  // Udskudt-holdskifte heal: flush parkerede ryttere (pending_team_id) der ikke
  // (længere) er i et aktivt fleretape-løb (#3330). Diskriminator-gatet
  // (getRidersInActiveStageRace) → idempotent, rører aldrig en rytter midt i et
  // løb. Cadence matcher de andre heal-sweeps.
  setInterval(
    trackedTick("deferred-transfer heal sweep", monitorCron("deferred-transfer-heal", runDeferredTransferHealSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Auto-prize: udbetal udestående præmier for completede løb (#WS1).
  // trackedTick giver Sentry-capture + graceful-shutdown gratis. Idempotent via
  // prize_paid_at. Gated bag auto_prize_enabled (fail-safe OFF) — sweep'en er en
  // no-op indtil flaget eksplicit tændes runtime. Bevidst INGEN immediate-run:
  // det periodiske tick er nok, og en udbetaling skal ikke fyre ved hver genstart.
  // #2077: Sentry-heartbeat (monitorCron) → MISSED-alarm hvis tick'et udebliver.
  setInterval(
    trackedTick("auto-prize sweep", monitorCron("auto-prize", runAutoPrizeSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // Every 5 minutes: stage-scheduler — afvikl forfaldne etaper én ad gangen (#WS1 Fase 3).
  // trackedTick giver Sentry-capture + graceful-shutdown gratis. Gated bag
  // stage_scheduler_enabled + race_engine_v2 (fail-safe OFF) + daglig cap (maks 5/dag).
  // Bevidst INGEN immediate-run: det periodiske tick er nok, og en etape skal ikke
  // fyre ved hver genstart (mirror auto-prize-mønstret).
  // #2077: Sentry-heartbeat (monitorCron) → MISSED-alarm hvis tick'et udebliver.
  // #3624 trin 1: tikket ligger paa klokken (hh:00:05, hh:05:05 ...) i stedet for
  // 5 min efter processens start — ventetiden fra planlagt etape til foerste tick
  // afhang ellers af hvornaar Railway sidst genstartede. Samme kadence, samme
  // overlap-guard (runStageSchedulerCron), samme daglige cap. To instanser der
  // overlapper under et deploy, tikker nu samtidig; #4026-claimet
  // (race_stage_claims) lader kun den ene afvikle etapen.
  startClockAlignedInterval(
    trackedTick("stage scheduler", monitorCron("stage-scheduler", runStageSchedulerCron, CRON_MONITOR_5MIN))
  );

  // Every 15 minutes: halv-finaliserings-vagt (#4147) — read-only detektion af løb
  // der sidder fast midt i afslutningen. Bevidst INGEN immediate-run: en alarm skal
  // ikke fyre ved hver genstart (mirror stage-scheduler/stall-watchdog-mønstret), og
  // 15 min efter boot er tidligt nok til at fange en afbrydelse fra selve deployet.
  setInterval(
    trackedTick("race-finalize-watch", monitorCron("race-finalize-watch", runRaceFinalizeWatchCron, CRON_MONITOR_15MIN)),
    15 * 60 * 1000
  );

  // Every minute: drain durable ranking changes; clean ticks never refresh views.
  // Fallback for race-finalization-hooken under igangværende etapeløb;
  // bevidst INGEN immediate-run (finalization-hooken dækker friske resultater, og
  // en refresh skal ikke fyre ved hver genstart — mirror stage-scheduler-mønstret).
  setInterval(
    trackedTick("ranking matview refresh", monitorCron("ranking-matview-refresh", runRankingMatviewRefreshCron, CRON_MONITOR_1MIN)),
    60 * 1000
  );

  // Every 24h: Global Rank ugentligt bevægelses-snapshot (#2453) — dagligt tjek,
  // RPC'en no-op'er selv medmindre 7 dage er gået (se runGlobalRankWeeklySnapshotCron).
  setInterval(
    trackedTick("global rank weekly snapshot", monitorCron("global-rank-weekly-snapshot", runGlobalRankWeeklySnapshotCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 30 minutes: stall-watchdog (#2077) — fanger tavse stalls uden exception.
  // Bevidst INGEN immediate-run: cadencen er nok, og en alarm skal ikke fyre ved
  // hver genstart (mirror auto-prize/stage-scheduler-mønstret).
  setInterval(
    trackedTick("stall-watchdog", monitorCron("stall-watchdog", runStallWatchdogCron, CRON_MONITOR_30MIN)),
    30 * 60 * 1000
  );

  // Every 24 hours: traffic_events retention (#2040 — slet rå anonyme events >180 dage).
  setInterval(
    trackedTick("traffic retention", monitorCron("traffic-retention", runTrafficRetentionCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: identity_events retention (#3132 — slet identitets-telemetri >180 dage).
  setInterval(
    trackedTick(
      "identity events retention",
      monitorCron("identity-events-retention", runIdentityEventsRetentionCron, CRON_MONITOR_24H)
    ),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: balance-drift-vagt (#2414) — natlig kredibilitets-scorecard
  // for race v3's kalibrerede bånd mod ÆGTE prod-resultater (i går, UTC).
  setInterval(
    trackedTick("balance-drift-watch", monitorCron("balance-drift-watch", runBalanceDriftWatchCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // #8975: 00:05 UTC closes yesterday; later hourly slots refresh today.
  startWallClockSchedule(
    trackedTick("growth snapshot", monitorCron("growth-snapshot", runGrowthSnapshotCron, CRON_MONITOR_GROWTH_SNAPSHOT)),
    CRON_MONITOR_GROWTH_SNAPSHOT.wallClock,
    { label: "growth-snapshot", shouldStop: isCronSchedulingStopped }
  );

  // Every 24 hours: ownership-invariant-vagt (#2647) — daglig READ-ONLY safety-net
  // mod gentagelse af 18/7-incidenten (hold-ejede ryttere på ungdomsauktioner).
  setInterval(
    trackedTick("ownership-invariant-watch", monitorCron("ownership-invariant-watch", runOwnershipInvariantWatchCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: trænings-slot-vagt (#3639) — daglig tælling af træningsfokus
  // uden hovedrum. Idempotent upsert på (snapshot_date, focus) → tryg ved
  // deploy-genstart. Read-only mod spil-data; alarmerer, reparerer intet.
  setInterval(
    trackedTick(
      "training-slot-health-watch",
      monitorCron("training-slot-health-watch", runTrainingSlotHealthWatchCron, CRON_MONITOR_24H)
    ),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: binding-invariant-vagt (#3113) — daglig READ-ONLY kontrol af
  // "1 rytter = 1 løb pr. løbsdag". Alarmerer; reparerer intet.
  setInterval(
    trackedTick("rider-double-booking-watch", monitorCron("rider-double-booking-watch", runRiderDoubleBookingWatchCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: trup-port-vagt (#6489) — READ-ONLY. Alarmerer; reparerer intet.
  setInterval(
    trackedTick("squad-entry-gate-watch", monitorCron("squad-entry-gate-watch", runSquadEntryGateWatchCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // Every 24 hours: akademi-intake-udløb (#2627) — 'offered'-tilbud ældre end 7
  // dage sættes til 'expired', så rytteren frigives fra offered_intake_rider_ids-
  // skjulet. Gated bag intake_offer_expiry_enabled (fail-safe OFF). Idempotent
  // (WHERE status='offered') → immediate-run nedenfor er sikkert.
  setInterval(
    trackedTick("intake-offer-expiry", monitorCron("intake-offer-expiry", runIntakeOfferExpirySweepCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // #6858 — job med fast tidspunkt kører efter dansk vægur (lib/wallClockScheduler.js),
  // ikke et times-interval fra proces-start (søndagens værdier kørte 18/10 kl.
  // 14:17:45 fordi Railway havde deployet kl. ca. 13:17). Skemaerne bor i
  // cronMonitorRegistry.js sammen med deres crontab-monitor. Indhentning ved boot
  // er de eksisterende boot-runs nederst (claim-idempotente). Modulernes egne gates
  // ("søndag", "fra kl. X") og claims er uændrede og står som andet lag.

  // Søndags-drip (#2064 S0): søndag 00:00 + hver hele time søndagen ud. Claim-
  // idempotent pr. (hold, dato). IKKE wrappet i monitorCron (se
  // UNMONITORED_CRON_TICKS i cronMonitorRegistry.js).
  startWallClockSchedule(
    trackedTick("sunday-intake-drip", runSundayIntakeTickCron),
    CRON_MONITOR_SUNDAY_START.wallClock,
    { label: "sunday-intake-drip", shouldStop: isCronSchedulingStopped }
  );

  // #6666/#7177: akademi-påmindelser, lør+søn fra 10:00 hver hele time (modulets
  // gate: søndag fra 10, lørdag fra 18). Claim-først pr. (hold, uge, påmindelse);
  // deploy-fristen er et ekstra lag mod to processer i samme sekund.
  startWallClockSchedule(
    trackedTick("academy-pull-reminder", runAcademyPullReminderCron),
    CRON_MONITOR_ACADEMY_REMINDER.wallClock,
    { label: "academy-pull-reminder", startupGraceMs: DEPLOY_OVERLAP_GRACE_MS, shouldStop: isCronSchedulingStopped }
  );

  // #7250: påmindelsen før sæsonskiftet, hver hele time fra 10:00 (modulets gate:
  // til og med 19:00). Dedup er databasens kvittering pr. (sæson, hold, trin).
  startWallClockSchedule(
    trackedTick("season-transition-reminder", runSeasonTransitionReminderCron),
    CRON_MONITOR_SEASON_TRANSITION_REMINDER.wallClock,
    { label: "season-transition-reminder", startupGraceMs: DEPLOY_OVERLAP_GRACE_MS, shouldStop: isCronSchedulingStopped }
  );

  // Niveau-korrektionens søndags-gate (#3449/#3750): søndag 00:00 + hver hele time
  // søndagen ud. Måle-claim pr. dato (upsert/ignoreDuplicates). Ren måling.
  startWallClockSchedule(
    trackedTick("market-value-level-correction-gate", monitorCron("market-value-level-correction-gate", runMarketValueLevelCorrectionGateSweepCron, CRON_MONITOR_SUNDAY_START)),
    CRON_MONITOR_SUNDAY_START.wallClock,
    { label: "market-value-level-correction-gate", shouldStop: isCronSchedulingStopped }
  );

  // #8931: ventende "Deltag"-tilmeldinger får plads, når et computerhold er færdigt med sit løb. No-op bag slukket youth_join.
  setInterval(trackedTick("youth-seat-queue", () => runYouthSeatQueue({ supabase, captureExceptionFn: sentryCapture })), 5 * 60 * 1000);

  // #7824: mestertitlerne for sæsonen efter den seneste afsluttede (flag-gated,
  // idempotent pr. sæson). Hver time, så titlerne kommer kort efter et sæsonskifte.
  setInterval(trackedTick("champion-titles", () => runChampionTitlesTick({ supabase, now: new Date() })), 60 * 60 * 1000);

  // Søndagens værdi-pipeline (#4419/#5842): præcis søndag kl. 14:00 dansk tid
  // (SUNDAY_VALUE_FROM_HOUR, ejer 18/10), derefter et genforsøg hver hele time til
  // midnat (fejlet refresh frigiver dagens claim; på skiftedagen venter den på det
  // fuldførte sæsonskifte). rider_value_sunday_log's UNIQUE run_date-claim gør at
  // den kun skriver én gang pr. søndag, også når to processer fyrer samtidig.
  startWallClockSchedule(
    trackedTick("sunday-value-refresh", monitorCron("sunday-value-refresh", runSundayValueSweepCron, CRON_MONITOR_SUNDAY_VALUE)),
    CRON_MONITOR_SUNDAY_VALUE.wallClock,
    { label: "sunday-value-refresh", shouldStop: isCronSchedulingStopped }
  );

  // #7685: gemte potentiale-skøn, søndag efter værdierne + hver hele time til midnat
  // (flag-gated, idempotent). Holdskifte-sweepet kører hver time og ved boot.
  startWallClockSchedule(
    trackedTick("potential-estimate-sunday", () => runSundayPotentialEstimateTick({ supabase })),
    CRON_MONITOR_POTENTIAL_ESTIMATE_SUNDAY.wallClock,
    { label: "potential-estimate-sunday", shouldStop: isCronSchedulingStopped }
  );
  setInterval(trackedTick("potential-estimate-team-change", () => runPotentialEstimateTeamChangeTick({ supabase })), 60 * 60 * 1000);
  // #8604: forbereder trend-prognoserne uden for anmodningen (kontakt-gated, idempotent).
  setInterval(trackedTick("prognosis-trend", () => runPrognosisTrendTick({ supabase })), 60 * 60 * 1000);
  // #2490: ser hver morgen efter, om en ændring mangler i rytterens gemte historie, og skriver den ind.
  // Kontakt-gated og idempotent (databasen tager én kontrol ad gangen), så et overlap ved deploy er ufarligt.
  startWallClockSchedule(
    trackedTick("rider history check", () => runRiderHistoryCheck({ supabase, captureException: sentryCapture })),
    CRON_MONITOR_RIDER_HISTORY_CHECK.wallClock,
    { label: "rider history check", shouldStop: isCronSchedulingStopped }
  );
  // #8931: få pladser tilbage til managere i ungdomsløbene. Læser kun; alarmen går til os, og ingen gruppe åbner af sig selv.
  setInterval(trackedTick("youth-places-watch", () => runYouthPlacesWatch({ supabase, captureExceptionFn: sentryCapture })), 60 * 60 * 1000);
  // #7879: talentmærkerne, i et fast natligt vindue (tikket afgør det uden databasekald). Ingen boot-run.
  startClockAlignedInterval(trackedTick("talent-marks-daily", () => runTalentMarksDailyTick({ supabase })), { ...TALENT_MARKS_TICK, minFirstDelayMs: DEPLOY_OVERLAP_GRACE_MS });

  // Every 60 minutes: entry-generator sweep (#2375) — fylder proaktivt løb for den
  // aktive sæson løbende, ikke kun ved sæson-transition. Generatoren er idempotent
  // (dry-safe re-runs), så en times cadence er rigelig — mirror auto-prize/stage-
  // scheduler-idempotens, men uden 5-min race-kritisk kadence da nye/genskabte løb
  // ikke opstår ofte. Kombineret med immediate-run nedenfor fylder et deploy huller
  // med det samme i stedet for at vente op til en time.
  setInterval(
    trackedTick("entry-generator sweep", monitorCron("entry-generator", runRaceEntryGeneratorSweepCron, CRON_MONITOR_60MIN)),
    60 * 60 * 1000
  );

  // #2725 — email retention-loop. Dormant (flag off) until the owner
  // approves the copy; all three sweeps are cheap no-ops while off.
  setInterval(
    trackedTick("email-welcome sweep", monitorCron("email-welcome", runEmailWelcomeSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );
  // #5130 — Discord-velkomstbesked. Samme 5-min-kadence som email-welcome:
  // tidsvinduet der betyder noget (draft-taerskel/24t-fallback) er timer, ikke
  // minutter, så en 5-min-poll rammer det praktisk talt med det samme.
  setInterval(
    trackedTick("discord-welcome sweep", monitorCron("discord-welcome", runDiscordWelcomeSweepCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );
  // #7792 - leveret-beskeden til dem der stemte hoejt. Samme 5-min-kadence.
  setInterval(
    trackedTick("roadmap-delivered sweep", monitorCron("roadmap-delivered", runRoadmapDeliveredNotifyCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );
  setInterval(
    trackedTick("email-day1 sweep", monitorCron("email-day1", runEmailDay1SweepCron, CRON_MONITOR_60MIN)),
    60 * 60 * 1000
  );
  // #6858: e-mail-digest fra kl. 19 dansk tid, vægur-planlagt (19:00 + hver hele
  // time til midnat). Dedupen (email_log.dedupe_key) tjekkes før send, så den nye
  // proces venter DEPLOY_OVERLAP_GRACE_MS efter boot med første kørsel: den gamle
  // proces kan stadig fyre på samme klokkeslæt indtil SIGTERM.
  startWallClockSchedule(
    trackedTick("email-race-digest sweep", monitorCron("email-race-digest", runEmailRaceDigestSweepCron, CRON_MONITOR_EMAIL_RACE_DIGEST)),
    CRON_MONITOR_EMAIL_RACE_DIGEST.wallClock,
    { label: "email-race-digest", startupGraceMs: DEPLOY_OVERLAP_GRACE_MS, shouldStop: isCronSchedulingStopped }
  );
  // #3600 — retry-drain for fejlede sends, samme 5-min-kadence som Discords
  // DM-/webhook-outbox-drains.
  setInterval(
    trackedTick("email retry-drain", monitorCron("email-retry-drain", runEmailRetryDrainCron, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );
  // #2853 — daglig mail-sundhedsrapport kl. 08 dansk tid. #6858: vægur-planlagt
  // (08:00 + hver hele time til midnat); dags-dedupen sikrer én rapport pr. døgn.
  // Dags-signaturen tjekkes før posten, derfor samme opstarts-frist som digesten.
  startWallClockSchedule(
    trackedTick("email health-report", monitorCron("email-health-report", runEmailHealthReportCron, CRON_MONITOR_EMAIL_HEALTH)),
    CRON_MONITOR_EMAIL_HEALTH.wallClock,
    { label: "email-health-report", startupGraceMs: DEPLOY_OVERLAP_GRACE_MS, shouldStop: isCronSchedulingStopped }
  );
  // #3400/#6858 — Discord-digest fra kl. 20 dansk tid, vægur-planlagt. Dedup-loggen
  // (UNIQUE pr. bruger+dato) skrives efter DM'en, derfor opstarts-fristen.
  startWallClockSchedule(
    trackedTick("discord-race-digest sweep", monitorCron("discord-race-digest", runDiscordRaceDigestSweepCron, CRON_MONITOR_DISCORD_RACE_DIGEST)),
    CRON_MONITOR_DISCORD_RACE_DIGEST.wallClock,
    { label: "discord-race-digest", startupGraceMs: DEPLOY_OVERLAP_GRACE_MS, shouldStop: isCronSchedulingStopped }
  );

  // #3402 — sæsondokumentar-sweep. 60-min-kadence (samme som entry-generator/
  // discord-race-digest): fanger et sæsonskifte inden for timen og fylder
  // resten op idempotent på efterfølgende ticks.
  setInterval(
    trackedTick("season-documentary sweep", monitorCron("season-documentary", runSeasonDocumentarySweepCron, CRON_MONITOR_60MIN)),
    60 * 60 * 1000
  );

  // #2736/#4541 — Alunta subscription-reconcile. Gated bag alunta_reconcile_enabled
  // (true siden 3/8; feltudtrækket verificeret mod Aluntas ægte svar 2/9).
  // HVER TIME + boot-run, ikke hvert døgn: 24h-intervallet måles fra proces-
  // start og nulstilles ved hvert deploy (#2389/B5), så med flere deploys om
  // dagen kørte reconcilen reelt ALDRIG — den eneste betalende kunde mistede
  // Pro ved fornyelsen 1/9 (#4512/#4514). Én GET /subscriptions pr. time er
  // gratis, boot-run fanger en fornyelse ved næste deploy, og kørslen er
  // idempotent (identiske værdier = no-op) og gated bag app_config-flaget.
  setInterval(
    trackedTick(
      "alunta subscription-reconcile",
      monitorCron("alunta-subscription-reconcile", runAluntaSubscriptionReconcileCron, CRON_MONITOR_60MIN)
    ),
    60 * 60 * 1000
  );
  void trackedTick("alunta subscription-reconcile (boot)", runAluntaSubscriptionReconcileCron)();

  // #4514 — daglig forfalds-vagt. Boot-run nedenfor gør 24h-monitoren ærlig
  // (jf. #2389/B5: intervallet nulstilles ved hvert deploy) og betyder samtidig
  // at en ubetalt faktura opdages ved næste deploy, ikke først et døgn efter.
  // Read-only, så en boot-run er gratis og risikofri.
  setInterval(
    trackedTick("alunta forfalds-vagt", monitorCron("alunta-overdue-watch", runAluntaOverdueWatchCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );
  // #5015: boot-kaldet får sit eget netværks-retry-lag FØR trackedTick — se
  // runBootWithNetworkRetry ovenfor. En netværks-blip der overlever 3 forsøg
  // capture'es der selv som warning+fingerprint; alt andet (inkl. en ægte
  // Alunta-fejl) bobler uændret videre til trackedTick's normale error-vej.
  void trackedTick("alunta forfalds-vagt (boot)", () => runBootWithNetworkRetry("alunta-overdue-watch (boot)", runAluntaOverdueWatchCron))();

  // #4555 — periode-rul-vagt. Read-only, samme boot-run-rationale som ovenfor.
  setInterval(
    trackedTick("alunta periode-rul-vagt", monitorCron("alunta-period-roll-watch", runAluntaPeriodRollWatchCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );
  // #5015: samme boot-only netværks-retry som forfalds-vagten ovenfor.
  void trackedTick("alunta periode-rul-vagt (boot)", () => runBootWithNetworkRetry("alunta-period-roll-watch (boot)", runAluntaPeriodRollWatchCron))();

  // #3138 — dagligt fair-play scoring-sweep. Read-only analyse (upsert i
  // service-role-only fairplay_flags); skipper roligt indtil migrationen er
  // applied. Boot-run nedenfor gør 24h-monitoren ærlig (jf. #2389/B5:
  // 24h-intervallet nulstilles ved hvert deploy) — sweepet er idempotent
  // (upsert på dedup-nøgle, dismissed røres aldrig), så det er sikkert.
  setInterval(
    trackedTick("fairplay scoring-sweep", monitorCron("fairplay-scoring", runFairplayScoringCron, CRON_MONITOR_24H)),
    24 * 60 * 60 * 1000
  );

  // #2892 — cron-heartbeat-sweepen selv. 5-min-kadence: hyppig nok til at
  // opdage en død 5-min-cron inden for CRON_MONITOR_5MIN's egen margin (10
  // min) plus ét sweep-interval, uden at spamme Discord-webhooken unødigt.
  setInterval(
    trackedTick("cron heartbeat sweep", monitorCron("cron-heartbeat-sweep", runCronHeartbeatSweepCronTick, CRON_MONITOR_5MIN)),
    5 * 60 * 1000
  );

  // #8101 — svartids-loft: gem kvarterets målinger og alarmér Discord #ops (se lib/actionTimingMonitor8101.js).
  setInterval(
    trackedTick("action-timing-flush", monitorCron("action-timing-flush", configureActionTimingFlush({ supabase, sendWebhookFn: sendOpsWebhook, getOpsWebhookFn: getOpsWebhook, captureExceptionFn: sentryCapture }), CRON_MONITOR_15MIN)),
    ACTION_TIMING_FLUSH_MS
  );

  // Run immediately on start
  trackedTick("auctions", finalizeExpiredAuctions)();
  trackedTick("board auto-accept", runBoardAutoAcceptCron)();
  trackedTick("board mid-season", runMidSeasonReviewCron)();
  trackedTick("daily season-count check", runDailySeasonCountCheck)();
  trackedTick("discord bot-token check", runDiscordBotTokenCheck)();
  trackedTick("discord dm-outbox drain", runDiscordDmOutboxDrain)();
  trackedTick("discord webhook-outbox drain", runDiscordWebhookOutboxDrain)();
  // #3600: safe boot-run — no-op unless email_loop_enabled is "on" (dormant
  // in prod today), and idempotent when it is (dedupe_key stays unique).
  trackedTick("email retry-drain", runEmailRetryDrainCron)();
  // #2375: kør entry-generatoren straks ved boot, så et deploy fylder mid-sæson-
  // genskabte 0-entry-løb med det samme frem for at vente op til en time.
  trackedTick("entry-generator sweep", runRaceEntryGeneratorSweepCron)();
  // #2389/B5: de tre 24h-crons UDEN immediate-run kørte reelt sjældent/aldrig —
  // setInterval(24h) nulstilles ved hvert deploy, og der deployes tit oftere end
  // dagligt. Alle tre er idempotente/dedup-beskyttede (debt: statisk besked +
  // 24h notif-dedup pr. hold; role-sync: ren reconcile; retention: idempotent
  // delete), så boot-run er sikkert og gør 24h-monitorerne ovenfor ærlige.
  trackedTick("debt", checkDebtWarnings)();
  trackedTick("discord division-role sync", runDiscordRoleSyncCron)();
  trackedTick("traffic retention", runTrafficRetentionCron)();
  // #3132: idempotent delete (cutoff-baseret), boot-run er sikkert og gør
  // 24h-monitoren ærlig uden risiko for dubletter.
  trackedTick("identity events retention", runIdentityEventsRetentionCron)();
  // #2414: samme idempotens-begrundelse — upsert på metric_date, boot-run gør
  // vagten ærlig uden at risikere dubletter/dobbelt-alarmer.
  trackedTick("balance-drift-watch", runBalanceDriftWatchCron)();
  // #2647: read-only invariant-vagt — boot-run gør den 24h-monitoren ærlig og er
  // sikkert (ingen writes, alarmerer blot hvis en invariant allerede er brudt).
  trackedTick("ownership-invariant-watch", runOwnershipInvariantWatchCron)();
  // #3113: samme begrundelse — read-only, ingen writes. Boot-run betyder at et brud
  // opdages ved næste deploy i stedet for at vente op til 24 timer.
  trackedTick("rider-double-booking-watch", runRiderDoubleBookingWatchCron)();
  // #6489: read-only, ingen writes. Boot-run gør 24h-monitoren ærlig.
  trackedTick("squad-entry-gate-watch", runSquadEntryGateWatchCron)();
  // #3639: upsert på (snapshot_date, focus) + edge-triggered alarm-dedup → boot-run
  // er idempotent og kan ikke re-spamme ops ved gentagne deploys.
  trackedTick("training-slot-health-watch", runTrainingSlotHealthWatchCron)();
  // #8914: read-only dry-run, ingen writes. Boot-run giver varslet straks efter et deploy.
  trackedTick("training-date-forecast", runTrainingDateForecastWatchCron)();
  // #2627: samme idempotens-begrundelse (WHERE status='offered') — boot-run gør
  // 24h-monitoren ærlig og fylder ikke ventende tilbud unødigt hvis en deploy
  // rammer lige efter det normale tick.
  trackedTick("intake-offer-expiry", runIntakeOfferExpirySweepCron)();
  // #3138: idempotent upsert på dedup-nøgle + tavs skip før migration — boot-run
  // gør 24h-monitoren ærlig uden risiko for dubletter eller støj.
  trackedTick("fairplay scoring-sweep", runFairplayScoringCron)();
  // #8975: recover yesterday if needed and refresh the current UTC day at boot.
  // #4644: the rank snapshot skips boot unless the last one is at least a week old.
  trackedTick("growth snapshot", runGrowthSnapshotCron)();
  trackedTick("global rank weekly snapshot", runGlobalRankWeeklySnapshotCron)();
  trackedTick("champion-titles", () => runChampionTitlesTick({ supabase, now: new Date() }))(); // #7824 boot-run: idempotent pr. sæson
  trackedTick("youth-places-watch", () => runYouthPlacesWatch({ supabase, captureExceptionFn: sentryCapture }))(); // #8931 boot-run: læser kun, højst én besked pr. døgn
  trackedTick("sunday-intake-drip", runSundayIntakeTickCron)(); // boot-run: claim-idempotent, søndags-gated
  trackedTick("market-value-level-correction-gate", monitorCron("market-value-level-correction-gate", runMarketValueLevelCorrectionGateSweepCron, CRON_MONITOR_SUNDAY_START))(); // boot-run: samme, ren måling
  // #6858: indhentning ved boot. Er søndag kl. 14:00 passeret og dagens claim ikke
  // taget (fx processen var nede kl. 14), kører den her med det samme.
  trackedTick("sunday-value-refresh", monitorCron("sunday-value-refresh", runSundayValueSweepCron, CRON_MONITOR_SUNDAY_VALUE))(); // boot-run: claim-idempotent, søndags- + time-gated
  trackedTick("potential-estimate-sunday", () => runSundayPotentialEstimateTick({ supabase }))(); // #7685 boot-run: idempotent, søndags- + time-gated
  trackedTick("potential-estimate-team-change", () => runPotentialEstimateTeamChangeTick({ supabase }))(); // #7685 boot-run: setInterval nulstilles ved hvert deploy
  trackedTick("prognosis-trend", () => runPrognosisTrendTick({ supabase }))(); // #8604 boot-run: kontakt-gated (slukket = kun kontakten læses), idempotent
}

// ── Standalone mode ──────────────────────────────────────────────────────────
if (process.argv[1]?.endsWith("cron.js")) {
  startCron();
  console.log("Running in standalone cron mode. Ctrl+C to stop.");
}
