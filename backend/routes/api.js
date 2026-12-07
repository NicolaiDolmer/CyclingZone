/**
 * Cycling Zone Manager — Backend API Routes
 * ==========================================
 * Express router covering:
 *   /api/auctions   — create, bid, list, finalize
 *   /api/finance    — manager loans and balance flows
 *   /api/transfers  — list, offer, negotiate
 *   /api/teams      — team info, squad, finances
 *   /api/admin      — season, races, overrides
 */

import { loadDoctorReportForSelection } from "../lib/doctorReport.js";
import express from "express";
import { loadDevelopmentReceiptHistory } from "../lib/riderDevelopmentReceipt.js";
import { createRankingsRouter } from "./rankings.ts";
import { createFeatureFlagsRouter } from "../api/featureFlagsApi.js"; // #4948
import { createTrainingProgramsRouter } from "./trainingPrograms.js"; // #4629
import { createTrainingGroupsRouter } from "./trainingGroups.js"; // #6000
import { createAdminRoadmapRouter } from "./adminRoadmap.js";
import { createAdminSaleEscrowsRouter } from "./adminSaleEscrows.js";
import { loadLockedSalesForTeam, countHeldSaleEscrowsForForce, saleEscrowTransitionGuard, SALE_ESCROW_FORCE_BLOCKED_ERROR } from "../lib/saleEscrowView6181.js"; // #6181
import { createTrainingFatigueRulesRouter } from "./trainingFatigueRules.js"; // #4854
import { stripProgramFromWeekDays } from "../lib/trainingPrograms.js"; // #4629
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { readFileSync } from "node:fs";
import {
  calculateAuctionEnd,
  getCustomAuctionEndIssue,
  getAuctionSeasonBoundaryIssue,
  isAuctionExpired,
  isLateBidTriggerError,
  applyLeaderShiftExtension,
  CUSTOM_END_MAX_HOURS,
  CUSTOM_END_MIN_HOURS,
  DEFAULT_AUCTION_CONFIG,
  FREE_AGENT_MIN_DURATION_HOURS,
} from "../lib/auctionEngine.js";
import { fetchSeasonTransitionBoundary } from "../lib/seasonTransitionBoundary.js";
import { applyNameSearch } from "../lib/riderNameSearch.js";
import { splitGcWinsSafe } from "../lib/dashboardRiderRankingGcSplit.js";
import { createRankingFreshnessRouter, createRankingReadClient, rankingReadWithFallback7664, readDashboardTopRiders7664, withShadowFallbackReport } from "../lib/rankingRead7664.js"; // #7664
import { handleAluntaWebhook } from "../lib/aluntaWebhook.js";
import { handleEmailUnsubscribe } from "../lib/emailUnsubRoute.js";
import { handleResendWebhook } from "../lib/resendWebhook.js";
import { createCheckoutHandler } from "../lib/billingCheckout.js";
import { createPortalHandler } from "../lib/billingPortal.js";
import { createAluntaClient } from "../lib/alunta.js"; // #4648 — scopet reconcile-for-team efter checkout.completed
import { getFounderSeats } from "../lib/founderSeats.js";
import { createProRiderHistoryHandler } from "../lib/proRiderHistory.js";
import {
  ACTIVE_AUCTION_STATUSES,
  OPEN_SWAP_STATUSES,
  computeAvailableBalance,
  computeReservedBalance,
  computeWorstCaseCommitment,
  getAuctionBidIssue,
  getAuctionBidRoomBlock,
  getAuctionBidWarnings,
  getAuctionInitialBidderId,
  getAuctionStartIssue,
  getAuctionStartPriceIssue,
  getAuctionStartSwapIssue,
  getMinimumAuctionBid,
  getProxyMaxIssue,
  getProxyOpeningBidAmount,
  getReleaseAuctionConflict,
  getSwapAuctionConflict,
  getTransferAuctionConflict,
  isExpectedPriceStale,
} from "../lib/auctionRules.ts";
import {
  finalizeAuctionById,
  finalizeExpiredAuctions as finalizeExpiredAuctionsShared,
} from "../lib/auctionFinalization.js";
import { getListingOnAuctionIssue, safePauseTransferListingsForAuction, safeResumePausedListingsForAuctionId } from "../lib/auctionTransferListPause.ts";
import {
  buildTransitionPlan,
  closePrevTransferWindow,
  computeSeasonUuid,
  computeTransferWindowUuid,
  emitSeasonEndedNotifications,
  insertTransferWindowIfMissing,
  resolveTransitionSourceSeason,
  transitionToNextSeason,
} from "../lib/seasonTransition.js";
import { runValuesAfterTransition } from "../lib/sundayValueSweep.js"; // #5842
import {
  assessFinalTrainingDateSettlement,
  assessSeasonEndBlockers,
  assessTransitionReadiness,
  formatForceOverrideDescription,
  TRANSITION_BLOCKED_ERROR,
} from "../lib/seasonTransitionReadiness.js";
import {
  logTransitionPhaseSafe,
  TRANSITION_PHASE_STATUS,
} from "../lib/seasonTransitionPhaseLog.js";
import { cancelAuctionByAdmin } from "../lib/auctionCancellation.js";
import { deleteRiderWithCleanup } from "../lib/riderCleanupDeletion.js";
import { fetchAllRows, fetchAllRowsChunkedIn, SUPABASE_IN_CHUNK_SIZE } from "../lib/supabasePagination.js";
import { isTrainingHistoryFromTicksEnabled, TRAINING_HISTORY_RUNS_RPC } from "../lib/trainingHistoryFromTicks6490.js"; // #6490
// #5330 — seniorlæserne af race_pool. Se backend/lib/racePoolCatalog.js.
import {
  fetchRacePoolWithSquad,
  filterSeniorSquadRows,
  isSeniorSquad,
  selectRacePoolWithSquad,
  selectSeniorRacePool,
} from "../lib/racePoolCatalog.js";
// #5301: afmeldings-opslag som ALLE læseflader deler, så "har entries" aldrig igen
// forveksles med "stiller op" (race_entries bevares bevidst ved afmelding, #4306).
import { findRejoinConflicts, loadWithdrawnPairs, loadWithdrawnRaceIdsForTeam, withdrawalKey, splitWithdrawals, DID_NOT_START_REASON } from "../lib/raceWithdrawal.js";
import { planningBulkRoute7535, proposeAssistantSquads7535, withdrawRacesBulk7535 } from "../lib/planningBulkActions7535.js"; // #7535
import { loadExpectedLoad7535 } from "../lib/planningExpectedLoad7535.js"; // #7535 ejervalg 16/11 punkt 5
import { loadTeamsInStartedField } from "../lib/raceStartOutlook.js"; // #6740
import { planningDidNotStart } from "../lib/planningDidNotStart.ts"; // #7518
import { teamDistributionColumns } from "../lib/raceDistributionColumns.ts"; // #7553
import { isOwnerUser } from "../lib/ownerGate.js"; // #3750 ejer-gate
import { AUTH_FAILURE_RESPONSES, verifyBearerToken } from "../lib/authTokenVerification.js"; // #4369
import { normalizeSupabaseErrorMessage, withSupabaseRetry } from "../lib/supabaseErrorNormalize.js";
import { createSupabaseFetchWithRetry } from "../lib/supabaseFetchRetry.js";
import { aggregateRiderViews } from "../lib/riderProfileViews.js";
import {
  PAUSE_LEVELS,
  buildPauseErrorBody,
  getMarketPauseState,
  isActionBlockedDuringMarketPause,
  isAuctionsBlocked,
  isMarketBlocked,
  shiftCalculatedEnd,
} from "../lib/marketPause.js";
import { resolveProxyBids } from "../lib/proxyBidding.js";
import { marketGateResponse6181, canAffordAutoBid6181, canAffordAutoBidScoped2176, syncBidLeader6181, applySellerOutgoingAuctions6181, auctionStartCommitmentResponse6181, readBidContext6181, isLoweredProxy6181 } from "../lib/marketCommitment6181.js"; // #6181 PR 5
import { projectAutoAcceptListings2176, projectAutoAcceptOffers2176, readMarketFlag2176, isMarketProtectionEnabled2176, isMarketAtomicPayments2176 } from "../lib/marketBeta2176.ts";
import { releaseFeeAvailableResponse6181 } from "../lib/releaseFeeGate6181.js"; // #6181 dommer-fund
import {
  createLoan,
  repayLoan,
  getLoanConfig,
  getTotalDebt,
  computeMaxLoanPrincipal,
} from "../lib/loanEngine.js";
import {
  notifyTeamOwner as notifyTeamOwnerShared,
  notifyUser as notifyUserShared,
  buildWelcomeNotification,
  notifyForumThreadReply,
  notifyDirectMessage,
  notifyForumMentions,
  buildKeyedNotification,
} from "../lib/notificationService.js";
import * as transferNotif from "../lib/transferNotifications.js";
import { withdrawCounterOffer, claimCounterForAccept, buildCounterOfferWithdrawnNotification } from "../lib/counterOfferWithdraw.js"; // #6463
import { getParkedRiderReleaseIssue, getParkedRiderTradeIssue } from "../lib/parkedRiderGuard6181.js"; // #6181
import { loadLeavingRiderIds8153, withoutLeavingRiders8153 } from "../lib/riderRelease8153.js"; // #8153: auto-udtagelse
import { releaseDeferContext8153, orderPendingRelease, countPendingReleasesForTeam, getPendingReleaseTradeIssue, loadPendingReleasesForTeam, countPendingReleasesForTransition, PENDING_RELEASE_FORCE_BLOCKED_ERROR, PENDING_RELEASE_SQUAD_CODE, getPendingReleaseSquadIssue, pendingReleaseSquadResponse } from "../lib/riderReleaseDefer8153.js"; // #8153
import { countSellerAuctionOutgoing, checkAutoAcceptMutation, isAutoAcceptEnabled, getListingPriceUpdateErrorResponse, getOfferAutoAcceptIssue, registerAutoAcceptRoutes, releaseRiderUnderTeamLock } from "../lib/autoAccept2176.js"; // #2176
import { sanitizeDmPrefs } from "../lib/discordDmPrefs.js";
import { mergeEmailPrefs, resolveEmailPrefs, sanitizeEmailPrefs } from "../lib/emailPrefs.js";
import { readUiPrefs, sanitizeUiPrefsPatch, writeUiPrefs } from "../lib/userUiPrefs.js"; // #7778
import { readSeenMarkers, sanitizeSeenMarkersPatch, writeSeenMarkers } from "../lib/seenMarkers6515.js"; // #6515
import { createSavedFiltersHandlers } from "../lib/userSavedFilters.js"; // #9116
import {
  notifyNewAuction,
  notifyOutbid,
  notifyAuctionWon,
  notifyTransferOffer,
  notifyTransferResponse,
  notifyTransferCompleted,
  notifySwapCompleted,
  notifySeasonEvent,
  notifyWatchlistRiderAuction,
  notifyPlayerFeedback,
  notifyForumActivity,
  sendTestEmbed,
  sendTestDM,
  getBotToken,
  getOpsWebhook,
} from "../lib/discordNotifier.js";
import { syncAllDivisionRoles } from "../lib/discordRoleSync.js";
import { getPendingInboxItems } from "../lib/inboxPending.js";
import {
  listFeedbackInbox,
  getFeedbackCounts,
  setFeedbackStatus,
  replyToFeedback,
  submitTradeReport,
  TRADE_REPORT_TYPES,
  resolveTradeForReport,
} from "../lib/feedbackInbox.js";
import {
  listForumPosts,
  getForumPost,
  createForumPost,
  createForumReply,
  voteForumPoll,
  reportForumContent,
  listForumReports,
  resolveForumReport,
  setForumPostPinned,
  moveForumPost,
  deleteForumPost,
  deleteForumReply,
  deleteForumImage,
  getForumReportCounts,
  markForumThreadRead,
  markAllForumThreadsRead,
  getForumUnreadStatus,
  resolveAccountCreatedAt,
  toggleForumReaction,
  recordForumThreadView,
  getForumAuthorStats,
  listForumCategoryMutes,
  setForumCategoryMute,
} from "../lib/forum.js";
import { loadMentionableManagers } from "../lib/forumMentions.js";
import {
  listConversations,
  getUnreadSummary,
  getConversation,
  sendDirectMessage,
  markConversationRead,
  blockManager,
  unblockManager,
  reportConversation,
  hideConversation,
  findConversationWith,
  resolveManagerUserId,
  resolveCounterpartUserId,
} from "../lib/directMessages.js";
import {
  contractOnAcquirePatch,
  computeReleaseBuyoutFee,
  computeContractExtension,
  maxAllowedContractEndSeason,
  contractExtensionCapInfo,
  resolveContractSeasonNumber,
} from "../lib/contractSeed.js";
import { quoteBatchExtension, applyBatchExtension } from "../lib/contractBatchExtension.js"; // #6855
import { buildRiderHistory } from "../lib/riderHistory.js";
import { buildRiderInterest } from "../lib/riderInterest.js";
import { buildTeamTransferHistory } from "../lib/teamTransferHistory.js";
import { buildGlobalTradeFeed, parseTradeFeedQuery } from "../lib/tradeListFeed.js";
import { buildRiderBidTimeline } from "../lib/riderBidTimeline.js";
import { buildRaceStory, storyInputsFromResults } from "../lib/raceStory.js"; // #6350: ?story=1 på /timeline
import { ownDayFormEvents } from "../lib/dayFormVisibility7725.js"; // #7725: dagsform kun for egne ryttere
import { withEventPlaces } from "../lib/raceTimeline.js"; // #6350
import { meanPhysiology, BENCHMARK_FIELDS } from "../lib/physiologyBenchmark.js";
import { SCOUTING_CONFIG, deriveScoutState, canScout, buildScoutEstimate, estimatePotentialRange } from "../lib/scouting.js";
import { isScoutPerStaffEnabled } from "../lib/scoutPerStaffFlag.js"; // #3854
import { getScoutState, startTargetAssignment, startMission, cancelAssignment, loadScout, loadReportScoutsForRiders, loadScoutHistory } from "../lib/scoutAssignmentService.js";
import { isScoutQueueEnabled, loadQueue, enqueueScoutJob, removeQueued, moveQueued, promoteScoutQueue, queueMaxFor, isUuid, sanitizeMissionCriteria } from "../lib/scoutQueue.js";
import { recordScoutLooks, loadEstimateDevelopmentXp } from "../lib/potentialEstimateWriter.js"; // #7685, #6110 F1
import { trainingProgressView } from "../lib/trainingProgressView.js"; // #2578 + #6110 taendingsliste pkt. 2
import {
  buildTypeCeilingBands, buildVerdict, scoutPrecisionInfo,
  buildTypePrognosisBands, roleCeilRating, ratingFromAbilities,
} from "../lib/scoutingReport.js";
import { projectCeilingBand, ceilingTiming, DISPLAY_SEASONS } from "../lib/developmentProjection.js";
import { agingCfgForXp, loadPastPeakAging, pastPeakFromAging } from "../lib/pastPeakView.js"; // #7947 / #8476 pkt. 5
import { programForChoice, normalizeProgram, smartDefaultSession } from "../lib/trainingDayTypes.js";
import { effortForWrite, isTrainingEffortLevelsEnabled } from "../lib/trainingEffortLevels.js"; // #7947
import { isV3OnlySession, isTrainingCatalogV3EnabledForViewer, V3_TRAINING_FOCUSES } from "../lib/trainingCatalogV3.js"; // #5319
import { deriveTrainingState, canTrain, isValidFocus, isValidIntensity, partitionBulkTrainingTargets, partitionSmartBulkTargets, BULK_TRAINING_MAX_RIDERS, focusTrainability, isValidWeekPlanDays } from "../lib/training.js";
import { isDailyTrainingEnabled, DAILY_TRAINING_FLAG_KEY } from "../lib/dailyTrainingFlag.js";
import { readFlagStage, evaluateFlagStage, clearFlagStageCache } from "../lib/featureStage.js";
import {
  STAGE_FLAGS, findStageFlag, isValidFlagStage, normalizeStageValue,
  PLAYER_VISIBLE_BINARY_FLAG_KEYS, // #6181
} from "../lib/stageFlagCatalog.js";
import { adminFlagView } from "../lib/adminFlagView6181.js"; // #6181
import {
  BETA_REQUEST_STATUS, decideBetaRequest, isBetaRequestsMissing, listBetaAccess, readBetaAccess,
  requestBetaAccess, setBetaTester, withdrawBetaAccess,
} from "../lib/betaAccess.js";
import { runTeamTrainingDay, isTrainingReservationHeldError } from "../lib/dailyTrainingEngine.js";
// #4847: den frivillige knap "Koer dagens traening nu" haenger paa PRAECIS samme
// lukke-betingelse som cron-sweepen (ejer 15/9, TRAINING_RULES.md §13.3 beslutning 3).
import { resolveDayCloseStatus, teamGameDaysFromDayClose, shouldSweepNow as trainingWindowOpen, SWEEP_FROM_HOUR as TRAINING_SWEEP_FROM_HOUR } from "../lib/trainingDayCloseTrigger.js";
import { loadDayCloseSpans } from "../lib/trainingDayCloseTrigger.js"; // #4847: train-now deler sweepens spaend
import { createTrainNowRouter } from "./trainNow.js"; // #4847
import { createTrainNowPlanLock } from "../lib/trainNow.js"; // #4847
import { loadRaceTrainNowLock, loadTrainNowLocksForRaces, raceStageDates } from "../lib/trainNowLock.js"; // #4847/#6139
import { loadRaceSettledRiderIds } from "../lib/raceSettledDate9231.js"; // #9231
import { isTeamSquadTrainOnly, TRAIN_ONLY_SELECTION_ERROR } from "../lib/youthRaceOptOut.ts"; // #5944
import { createYouthRaceOptOutRouter } from "./youthRaceOptOut.js"; // #5944
import { isTrainingTickPerRaceDayEnabled } from "../lib/trainingTickRaceDayFlag.js";
import { isTrainingConditionPerDateEnabled } from "../lib/trainingDateConditionFlag.js";
import { RACE_DAY_DEVELOPMENT_FLAG_KEY } from "../lib/raceDayDevelopmentFlag.js";
import { TRAINING_SCORE_VISIBLE_FLAG_KEY, TRAINING_DAILY_RECEIPT_FLAG_KEY } from "../lib/trainingScoreFlag.js";
import { trainingRunResponse } from "../lib/trainingRunResponse.ts";
import { attachReceiptSaveOrder7982 } from "../lib/trainingReceiptSaveOrder7982.js"; // #7982 krav 7
import { createFirstRaceCardRouter } from "./firstRaceCard.js"; // #1140
import { createRaceLibraryV2Router } from "../lib/raceLibraryV2Flag.js"; // #6514
import { createPushRouter } from "./pushRoutes.ts"; // #6590
import { createSpoilerShieldRouter } from "../lib/spoilerShield7859.ts"; // #7859
import { TRAINING_MOBILE_TABLE_FLAG_KEY } from "../lib/trainingMobileTableFlag.js";
import { TRAINING_DECISION_FLAG_KEY } from "../lib/trainingDecisionFlag.js"; // #6110 S26
import { loadFatigueStreaks } from "../lib/trainingFatigueStreak.js"; // #6110 S26
import { displayPotentialBand, bestPotentialBand } from "../lib/potentialDisplayBand.js"; // #6853
import { readReputationStage, isReputationReadEnabled } from "../lib/reputationFlag.js";
import { isYouthSquadPagesEnabled } from "../lib/youthSquadPagesFlag.js"; // #5519
import { buildYouthSquadsPayload, YOUTH_SQUAD_ROSTER_COLUMNS } from "../lib/youthSquadRoster.js"; // #5519
import { buildTrainingScoreView, TRAINING_SCORE_VIEW } from "../lib/trainingScore.js";
import { loadRacingTodayByRider } from "../lib/racingTodayLookup.js";
import { computeRiderValueTrend } from "../lib/riderValueTrend.js";
import { saveSelection, getSelectionContext, getSelectionContextsForRaces, prepareSelectionChange, saveSelectionBulk, classifyBulkSelectionConflicts, roleFor as selectionRoleFor, raceAllowsCoCaptain, ridersAtOpeningFatigue } from "../lib/raceSelection.js";
import { pickAutoSelection } from "../lib/selectionAutoFill.js";
import { validateStageRoleOverrides, getStageRolesContext, saveStageRoleOverrides } from "../lib/raceStageRolesApi.js";
import { resolveWriteScope } from "../lib/stageRolesWriteScope.ts"; // #6095
import { resolveSelectionWarnings } from "../lib/selectionWarningResolve.ts"; // #7508
import { validateTeamOrder, getTeamOrdersContext, saveTeamOrder, normalizeTeamOrder, isStageLocked, sprintTrainFlatOnlyForRace, loadStageRoleByRider, loadStageRoleRows } from "../lib/raceTeamOrdersApi.js";
import { loadTacticsStageCapability7864, writeTacticsStages7864, roleSnapshot7864, entrySnapshot7864, tacticsSaveFailure7864 } from "../lib/tacticsStageSave7864.ts";
import { fillRaceTactics7864 } from "../lib/raceTacticsBulk7864.js";
import { isStagePlanEnabled, loadLongAttack7884Places, loadStagePlanContext, longAttack7884OpenForRaceApi, orderHasStagePlan, stagePlanRevisionOk } from "../lib/stagePlanApi.js"; // #7003, #8828
import { jerseyHunt7855OpenForRace } from "../lib/jerseyHunt7855Flag.js"; // #7855
import { isRaceLineupLocked, isRaceLineupLockedNow, firstStageStartsFromSchedule, loadLockedRaceIds } from "../lib/raceStartLock.js";
import { loadTeamBindingContext, findRiderBindingConflicts, mapRiderBindingDetails, resolveBindingConflictDetails, teamInRacePool, teamInRaceSquadPool, raceTimeWindow, raceBindingWindow, raceGameDaySpan, isRiderDayInvariantViolation } from "../lib/raceBinding.js";
import { loadEligibleEntries } from "../lib/raceEntriesLoader.js";
import { AUTO_FILL_SOURCES, replaceTeamRaceEntries, startListDateErrorCode, START_LIST_DATE_SETTLED_ERROR } from "../lib/raceEntryAutoFillSource.js";
import { applyRiderEligibilityFilter, applyRosterVisibilityFilter, isRiderInjured, raceSelectionReferenceDateStr, raceSquadOf, ANY_SQUAD, loadRaceSeasonNumber } from "../lib/riderEligibility.js";
// #5517: withSeniorSquadScope er puljernes og løbenes senior-scope — alle liste-læsere
// af league_divisions og sæson-læsere af races i denne fil går gennem den
// (forward-guard: lib/squadSeniorReaders.test.js).
import { applySeniorSquadFilter, CLUB_RIDER_CAP, SQUAD_CAPS, withSeniorSquadScope, academyPlacementSquad, seniorSquadPatch } from "../lib/squads.js";
import { youthSquadRoom, youthSquadRooms } from "../lib/youthSquadRoom.js"; // #5568: loft pr. ungdomstrup
import { resolveSeasonDay, seasonDayAxis, seasonDayForTime } from "../lib/seasonDay.js";
import { buildColumnSet, buildBindingMap, buildExternalBindings, columnBindingRiderIds, filterBindingEntries, seasonDayProjection, dominantTerrain, lockedWindowsFromEntries, partitionRegenTargets, partitionClearTargets, buildClearPreview, startListVisible, daysUntilStart, groupGrossSquads, raceDaysByRace, seasonLoadByRider, STARTLIST_HORIZON_DAYS } from "../lib/raceDistribution.js";
import { isRaceEngineV2Enabled, isRaceEngineV3ScoringEnabled, isPeakPlannerEnabled } from "../lib/raceEngineFlag.js";
import { buildCalendarModel, toCalendarWireEntry, toCopenhagenISODate, buildGameDayDateMap } from "../lib/raceCalendar.js";
import { snapPeakWindow, lastStageDate, isPlanLocked, canCreatePeakPlan, serializePlan, recommendFocusForDemand, buildSuggestedTrainingBlock, MAX_PEAK_PLANS_PER_SEASON, PEAK_WINDOW_RADIUS_DAYS } from "../lib/riderPeakPlans.js";
import { dateStringToOrdinal, loadTargetRaceDemands, loadPeakPlans, resolvePeakTrainingQualities, aggregateDemandVector } from "../lib/racePeakPlans.js";
import { buildRouteMatch, raceRouteVector, routeMatchRevisionFor, stageRouteVector, ROUTE_MATCH_STAGE_COLUMNS } from "../lib/routeMatch.js"; // #6207
import { RACE_V3_TUNING, VALID_EFFORTS_FIVE_STEP } from "../lib/raceRoles.js";
import { peakStatus, stageProfileStrip, raceProfileSummary, countRivalPeaks, teamDivisionKnownForSeason, peakValueFormPoints, findPaybackCollisions, raceCardPeakOverlay } from "../lib/plannerBoard.js";
import { suggestPeaksForRider, shouldRecommendNoPeak, buildNoPeakSuggestion } from "../lib/peakSuggestions.js";
import { peakTargetRaceStarted, plannerSquadFor } from "../lib/peakTargetScope.js"; // #5992
import { injuryRisk } from "../lib/riderCondition.js";
import { resolveProgram } from "../lib/dailyTraining.js";
import { copenhagenDateString } from "../lib/copenhagenTime.js";
import { buildNextScheduledUpdates } from "../lib/nextScheduledUpdates.js";
import { ACADEMY, isAcademyEnabled } from "../lib/academyFlag.js";
import { isSeasonSignupEnabled } from "../lib/seasonSignupFlag.js";
import { isDormantManager } from "../lib/managerActivity.js";
import { intakeOfferExpiryDaysFor, signingFeeForSource, isMissingSchemaError as isMissingIntakeSourceSchema } from "../lib/academyIntakeSource.ts";
import { findPendingGraduation } from "../lib/academyGraduation.js";
import { promote as promoteAcademyRider, demote as demoteAcademyRider, resolveDemoteSalary, hasCompleteContract, demoteTargetSquad, handleMoveSquadRequest } from "../lib/academyTransfer.js";
import { countFutureRaceEntries, countOngoingRaceEntries, clearFutureRaceEntriesSafe } from "../lib/raceEntryCleanup.js";
import { computeAcademyCurrent, computeAcademyCumulative, buildAcademySales, summarizeAcademyPnl } from "../lib/academyPnl.ts";
import { loadAcademySeasonLedger } from "../lib/academyPnlLoad.ts"; // #8060
import { buildFictionalPopulationPreview } from "../lib/fictionalPopulationPreview.js";
import {
  getTeamAcademyCount,
  signAcademyCandidate,
  rejectAcademyCandidate,
} from "../lib/academyIntake.js";
import { isAcademyIntakePullEnabled } from "../lib/academyIntakePullFlag.ts";
import { pullWeeklyAcademyIntake, hasPulledThisWeek } from "../lib/academyIntakePull.js";
import { academyEstimate, loadAcademyPrognoses, isAcademyKnowledgeEnabled } from "../lib/academyDisclosure.ts";
import { buildIntake2View } from "../lib/academyIntake2View.ts"; // #6666
import { isPotentialEstimateDisplayEnabled } from "../lib/potentialEstimateFlag.js"; // #7684
import { buildAcademyFromViews, buildEstimatesFromViews, buildProjectionFromView, buildScoutingReportFromView, sortScoutedRiderPage } from "../lib/potentialEstimateRead.js"; // #7684
import { applyFormerRiderStepsToEstimates, loadFormerRiderSteps, withFormerRiderDecay } from "../lib/formerRiderKnowledge.js"; // #7455
import { saveAcademyProfile } from "../lib/academyIntakeProfile.ts"; // #6666
import { createAcademyV2Router } from "../lib/academyAgeFocus.ts"; // #8081
import { computeFrozenSalary } from "../lib/contractSeed.js";
import {
  computeDebtRatio,
  computeSustainabilityTier,
} from "../lib/economyAdminDashboard.ts";
import { computeFinanceForecast, computeMultiSeasonForecast } from "../lib/financeForecast.ts";
import { isUpkeepPerRaceDayEnabled } from "../lib/upkeepPerRaceDayFlag.ts";
import { isEconomyNoUpkeepEnabled } from "../lib/economyNoUpkeepFlag.ts";
import { buildSeasonFinanceReport, summarizePrizes } from "../lib/seasonFinanceReport.js";
import { buildSeasonSwitchPreview } from "../lib/seasonSwitchPreview.js";
import { groupCronRuns } from "../lib/cronRunCorrelation.js";
import { getSeasonPrizePreview, paySeasonPrizesToDate } from "../lib/prizePayoutEngine.js";
import { payRaceDaySponsorsToDate } from "../lib/sponsorRaceDayIncome.js";
import {
  getActiveContract,
  getPendingContract,
  getNegotiationState,
  getDefaultRenewOffer,
  acceptOffer,
  acceptOfferImmediately,
  loadSeasonStageCounts,
  loadDivisionStanding,
} from "../lib/sponsorContractsService.js";
import {
  resolveActiveSeason as resolveFacilitySeason,
  getClubFacilitiesHandler,
  postFacilityUpgradeHandler,
  getStaffCandidatesHandler,
  postStaffHireHandler,
  postStaffFireHandler,
  postStaffReleaseHandler,
  getStaffProfileHandler,
} from "../lib/facilityRoutesHandlers.js";
import {
  getStaffDirectoryHandler,
  getStaffPublicProfileHandler,
} from "../lib/staffOverviewHandlers.js";
import { getTeamPublicProfileHandler } from "../lib/teamPublicProfileHandlers.js";
import {
  buildSeasonEndPreviewRows,
  DEFAULT_SPONSOR_INCOME,
  loadHumanSeasonEndTeams,
  processSeasonEnd,
  processSeasonStart,
  updateRiderValues,
  updateStandings,
} from "../lib/economyEngine.js";
import {
  SPONSOR_INCOME_BASE,
  ADMIN_ACTION_TYPE,
  FINANCE_ACTOR_TYPE,
  FINANCE_REASON,
  FINANCE_RELATED_ENTITY,
} from "../lib/economyConstants.js";
import { incrementBalanceWithAudit } from "../lib/balanceRpc.js";
import { calculateRiderMarketValue } from "../lib/marketUtils.js";
import { recordRiderOwnershipEvent, RIDER_OWNERSHIP_REASON } from "../lib/riderOwnershipAudit.ts";
import {
  getPriceBandViolation,
  getSwapPriceBandViolation,
  readTransferPriceBandConfig,
} from "../lib/transferPriceBand.js";
import {
  predictBaseValue,
  riderOverall,
  riderSpecialty,
  ABILITY_KEYS,
} from "../lib/riderValuation.js";
// #5443: model-kontakten. Læse-fladerne herunder skal vise den model
// produktionen faktisk regner med, ikke en JSON de selv har indlæst ved boot.
import { loadValuationModelCached } from "../lib/riderValuationModelSelect.js";
import { RIDER_TYPE_KEYS } from "../lib/riderTypes.js";
import { ageForSeason } from "../lib/riderProgressionEngine.js";
import { scoutBandAge, resolveScoutBandSeasonNumber } from "../lib/scoutBandAge.js";
import {
  RETIREMENT_NOTICE_COLUMNS,
  resolveRetirementNoticeForDisplay,
} from "../lib/retirementNotice.js";
import {
  BOARD_IDENTITY_RIDER_SELECT,
  annotateGoalWithIdentityBasis,
  buildBoardEvalContext,
  buildBoardRequestOptions,
  buildBoardOutlook,
  buildBoardProposal,
  computeDnaSuggestions,
  dnaCopyPayload,
  deriveTeamIdentityProfile,
  finalizeBoardGoals,
  getArchetypeByKey,
  getBoardRenegotiationLock,
  getBoardRequestDefinition,
  getDnaByKey,
  getPlanDuration,
  inferNegotiationIndexesFromGoals,
  isValidBoardFocus,
  isValidBoardPlanType,
  isValidBoardRequestType,
  isValidDnaKey,
  loadGoalContextForBoard,
  preserveExternalGoals,
  chooseDnaForTeam,
  isWithinFirstSeasonForTeam,
  resolveBoardRequest,
} from "../lib/boardEngine.js";
// #4856 · Et accepteret bonustilbuds ekstra-mål skrives BÅDE til
// board_profiles.current_goals (gammel model) og board_mandates.goals (det
// Boardroom læser). Se modul-headeren i boardBonusGoal.js.
import { applyAcceptedBonusGoal } from "../lib/boardBonusGoal.js";
// #1237 · nettostilling-hjælpere (activeDebt/wageBillPerSeason) til no_outstanding_debt
// (scoreFinanceHealthGoal, boardUtils.js) — /board/status + /board/request.
import { sumActiveLoanDebt, sumRiderSalaries } from "../lib/boardUtils.js";
import {
  confirmSwapOffer,
  confirmTransferOffer,
  getListingCancelIssue,
  getListingPriceUpdateIssue,
  getSwapCancelIssue,
  getSwapWithdrawIssue,
  getTransferCancelIssue,
} from "../lib/transferExecution.js";
import {
  loadActiveBonusOffer,
  finalizeBonusOfferAccept,
  assertSalaryIncreaseAllowed,
  assertSigningAllowed,
  declineBonusOffer,
  getActiveConsequencesForTeam,
} from "../lib/boardConsequences.js";
// #3514/#4557 S-M2b · Mandatets Boardroom-endpoint (GET /board/room).
import { isBoardMandateModelEnabled } from "../lib/boardMandateFlag.js";
import { ensureMandateForReturningTeam } from "../lib/boardMandateEngine.js"; // #6773
import { buildBoardRoomPayload, loadMandateOnboardingSignal } from "../lib/boardRoom.js";
// #4557 S-M2c · Årsmødet (GET/POST /board/meeting/*).
import {
  buildBoardMeetingPayload,
  regenerateMandateFocus,
  signMandate,
  MandateSignConflictError,
} from "../lib/boardMandateMeeting.js";
import { MandateAdjustmentBudgetError } from "../lib/boardMandate.js";
import { computeWeekendSatisfactionUpdate } from "../lib/boardWeekendUpdate.js";
import { computeBonusOfferProgress, computePassiveModifierInfo } from "../lib/boardTransparency.js";
import { isBoardTestModeActive } from "../lib/boardTestMode.js";
import { openBoardTestMode, openBoardLive, closeBoardTestMode } from "../lib/boardTestModeService.js";
// #2463 · Genbrug samme kalenderdags-anker-logik som auto-accept-cronen, så
// GET /board/status' auto_accept-payload aldrig kan afvige fra cronens ur.
import {
  AUTO_ACCEPT_THRESHOLDS,
  findPendingPlanType,
  resolveNegotiationOpenedAt,
} from "../lib/boardAutoAccept.js";
import {
  closeTransferListingsForRiders,
  getActiveAuctionRiderIds,
  getIncomingSquadViolation,
  getSquadRiskViolation,
  getTeamMarketState,
  MIN_RIDERS_FOR_RACE,
  SELLER_SQUAD_FLOOR,
  sellerFloorRiskIds,
} from "../lib/marketUtils.js";
import { buildAtRiskErrorParams, fetchAtRiskRiders } from "../lib/squadRiskGuard.js";
import {
  applyRaceResults,
  buildRacePointsLookup,
  buildRaceResultsFromPending,
  rederiveSeasonRacePoints,
} from "../lib/raceResultsEngine.js";
import { getResultWebhooksAndLabel, sendWebhook, sendOpsWebhookNoMention } from "../lib/discordNotifier.js";
import { getRaceEngineStatus, runAdminSimulateRace, runAdminSimulateStage, buildRaceSimEmbed } from "../lib/adminSimulateRace.js";
import { ensureSeasonStandings as ensureSeasonStandingsShared } from "../lib/seasonStandingsBootstrap.js";
import { generateRaceStageProfiles, toStageProfileRow } from "../lib/raceStageProfileGenerator.js";
import { checkAchievements, getAchievementProgressMap } from "../lib/achievementEngine.js";
import { captureException, setSentryUser } from "../lib/sentry.js";
import { summarizeBoardSponsorEffect } from "../lib/sponsorBoardEffect.js";
import { computeBoardBaseModifier } from "../lib/sponsorEngine.js";
import { upsertOwnTeamProfile } from "../lib/teamProfileEngine.js";
import { markActionTiming } from "../lib/actionTimingMonitor8101.js"; // #8101
import { buildSignupAttributionRow } from "../lib/signupAttribution.js";
import { recordIdentityEvent } from "../lib/identityTelemetry.js";
import { aggregateAttribution } from "../lib/attributionDashboard.js";
import { computeRetentionCohorts } from "../lib/retentionScorecard.js";
import { buildCustomerRows, partitionSubscriptions, summarizeNps } from "../lib/growthSnapshot.js";
import { growthSnapshotDates, unfinishedGrowthSnapshotDates } from "../lib/growthSnapshotLifecycle.js";
import { buildSurveyResults, SEGMENT_DIMENSIONS } from "../lib/surveyResults.js";
import { BALANCE_DRIFT_BANDS, ALARM_ELIGIBLE_METRICS, findConsecutiveBreaches, findConsecutiveTierBreaches } from "../lib/balanceDriftMetrics.js";
import { isBotUserAgent } from "../lib/botDetection.js";
import { computeVisitHash, dayString } from "../lib/visitHash.js";
import { aggregateTraffic, aggregateChannelFunnel } from "../lib/trafficMetrics.js";
import { sanitizeCollectChannel } from "../lib/trafficChannel.js";
import { parseRacePoolCsv, summarizePool, WORLD_TOUR_CLASSES } from "../lib/racePoolImport.js";
import {
  UCI_MEN_RACE_CLASSES,
  UCI_MEN_RESULT_TYPES,
  buildUciMenRacePointRows,
} from "../lib/uciRacePointDefaults.js";
import {
  selectFirstSeasonRaces,
  selectSeasonRaces,
  DEFAULT_RACE_DAYS_TARGET,
} from "../lib/seasonRaceSelection.js";
import {
  allocateLeaguePools,
  cancelBetaMarket,
  resetBetaAchievements,
  resetBetaBalances,
  resetBetaBoardProfiles,
  resetBetaLoans,
  resetBetaManagerProgress,
  resetBetaNotifications,
  resetBetaRaceCalendar,
  resetBetaRiderHistory,
  resetBetaRosters,
  resetBetaSeasons,
  resetBetaTransferArchive,
  runFullBetaReset,
} from "../lib/betaResetService.js";
import {
  adminWriteLimiter,
  bidLimiter,
  billingLimiter,
  boardWriteLimiter,
  marketWriteLimiter,
  presencePulseLimiter,
  feedbackLimiter,
  forumWriteLimiter,
  dmSendLimiter,
  dmActionLimiter,
  userOrIpKey,
} from "../lib/rateLimiters.js";
import {
  cached,
  invalidateNamespace,
  getCacheStats,
} from "../lib/responseCache.js";
import { runRaceEntryGenerator, assignTeamAcrossRaces } from "../lib/raceEntryGenerator.js";
import { loadTeamSeasonEntries, raceIdsMissingWindow, withEntryRaceWindows, writeRegeneratedLineups } from "../lib/raceHubAutofill.js";
import { loadRegenerateBindingLocks, writeRegeneratedLineupsPreservingTarget } from "../lib/raceEntryGeneratorBindings.ts";
import { readAssistantSelectionConfig, ASSISTANT_MODES } from "../lib/assistantSelectionMode.js";
import {
  buildSelectionDeadlineReminder,
  SELECTION_REMINDER_WINDOW_HOURS,
  SELECTION_REMINDER_TONES,
  isSelectionReminderMigrationPending,
} from "../lib/selectionDeadlineReminder.js";
import { selectionSizeForRace, MIN_RACE_ENTRIES } from "../lib/raceAutopick.js";
import { ABILITY_KEYS as RACE_SIM_ABILITY_KEYS } from "../lib/raceSimulator.js";
import { fatigueByRiderNow, fatigueByRiderForRaces, fatigueOutlookForTeam, openingFatigueMap } from "../lib/riderFatigueNow.js"; // #7801
import { riderCardFatigueNow7801 } from "../lib/riderCardFatigueNow7801.js"; // #7801
import { REGISTRY_ABILITY_KEYS } from "../lib/abilityRegistry.js";
import { selectInChunks, fetchAllPaged } from "../lib/dbChunk.js";
import { terrainBucket, raceTerrainBucket } from "../lib/raceTerrain.js";
import { loadTeamStrategy, bucketSuitabilities, diffAssignments } from "../lib/raceStrategy.js";
import { pickLatestTeamRace, summarizeTeamRace, trimRecapRows, buildSeasonHistory, buildPrizeBreakdown, buildSponsorPayoutLine } from "../lib/myTeamLatestResult.js";
import { buildTierMaterializationPlan, materializeTierCalendars } from "../lib/tierCalendarMaterializer.js";
import { isOnlineSince, onlineCutoffIso } from "../lib/presenceWindow.js"; // #5385
import { SEASON_RACE_DAY_TARGET } from "../lib/calendarRaceDayTargets.js";
import { fetchLatestGate as fetchLatestLevelCorrectionGate, getDryRunReport as getLevelCorrectionDryRunReport } from "../scripts/marketValueLevelCorrectionApply.js";
import { createValuePreviewService, parseValuePreviewQuery } from "../lib/adminValuePreview.js"; // #5686

// Cache TTLs (ms). Tunable per ADR docs/decisions/cache-adr.md Phase 1.
// Riders: 60s — ownership changes propagate within one polling cycle; explicit
// invalidation on auction-finalize and transfer execution covers the high-
// visibility cases. Races / race-pool / race-points: 10 min — admin-only writes.
const CACHE_TTL = {
  riders: 60_000,
  races: 600_000,
  racePool: 600_000,
  racePoints: 600_000,
  dashboardRecentResults: 60_000,
  dashboardRiderRanking: 60_000,
  dashboardMyLatestResult: 60_000,
  // Divisions-fysiologi-snit ændrer sig kun ved sæsonskift/træning — 10 min er rigeligt.
  physiologyBenchmark: 600_000,
  // #2861: kalenderen er en ren læse-flade over sæsonens program. Indholdet ændrer
  // sig kun når løb oprettes/redigeres eller schedulen genskrives (alle 4 steder
  // invalidere namespacet eksplicit), så 60s er konservativt — det dræber
  // søndagens samtidige load uden at nogen kan opleve en forældet kalender.
  calendar: 60_000,
};

// Load .env from backend root
const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: join(__dirname, "../.env"), quiet: true });

const router = express.Router();

// #3653 — shared capture-and-tag helper for the generic 500-fallback catch
// blocks below. A 500 leaving this router without a Sentry event means Sentry
// is no longer the source of truth for prod errors (see #3578, found 3 days
// late because of this exact gap). Tags each event with route + method for
// triage; pure observability — never changes the response or control flow.
function captureApiRouteError(e, req) {
  captureException(e, {
    tags: {
      route: req?.route?.path || req?.originalUrl || req?.path,
      method: req?.method,
    },
  });
}

// #4446 — grov DoS-guard på HELE API-fladen, mountet før enhver rute.
//
// Nulpunktet før dette: der var ingen global limiter. `requireAuth` laver et
// `supabase.auth.getUser()`-netværkskald pr. request, så enhver — også uden
// gyldigt token — kunne tvinge ét Supabase auth-kald pr. request i det uendelige.
// Det er præcis CWE-770-risikoen, og den ramte alt der ikke lå under /admin.
//
// Samme mønster som adminApiLimiter nedenfor: bevidst et direkte rateLimit()-kald
// og ikke buildLimiter-factory'en, fordi CodeQL's js/missing-rate-limiting ikke
// kan spore factory-byggede limitere. Mountet FØR requireAuth, så nøglen er
// klient-IP (req.user findes først efter auth) — det er det rigtige her, da
// pointen netop er at dæmpe hammering mod selve auth-laget.
//
// 600/min pr. IP er identisk med admin-guarden. En aktiv spiller topper langt
// under 200/min inkl. polling, så to spillere bag samme NAT har stadig rigelig
// plads. De stramme per-rute-limitere gælder uændret oveni. Break-glass:
// RATE_LIMIT_DISABLED=1 slår alle limitere fra.
const apiBaselineLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  skip: () => process.env.RATE_LIMIT_DISABLED === "1",
  handler: (req, res) => {
    // Observabilitet er hele pointen med denne linje. Baselinen er sat 4-20x
    // over målt spidsbelastning (30 sidevisninger/min for HELE spillet, 7
    // samtidige besøg, målt over 14 dage), så en 429 herfra betyder ét af to:
    // enten et løbsk klient-loop (som #4347's hjerteslag mod en død session),
    // eller at spillerbasen er vokset ud af tallet. Begge dele skal vi opdage
    // af os selv og ikke via en spiller der klager. Kun sti uden query-streng
    // logges - aldrig token eller header (hard rule: dump aldrig secret-værdier).
    console.warn(
      `[rate-limit] 429 api-baseline ${req.method} ${req.originalUrl.split("?")[0]}`,
    );
    res.set("Retry-After", "60");
    res.status(429).json({
      // EN fallback (#1068): den spiller-vendte tekst kommer fra frontendens
      // errors:api.rate_request. adminApiLimiter under har stadig en dansk
      // streng — den er i i18n-leak-baselinen og røres ikke her.
      error: "Too many requests in a short time. Wait a moment.",
      errorCode: "rate_request",
      code: "rate_limited",
      limiter: "api-baseline",
      retry_after_seconds: 60,
    });
  },
});
router.use(apiBaselineLimiter);

// Grov DoS-guard på hele /admin-fladen, mountet FØR requireAdmin — nøglen er
// derfor klient-IP, så uautoriseret hammering mod selve auth-laget også dæmpes.
// Bevidst et direkte rateLimit()-kald og ikke buildLimiter-factory'en:
// CodeQL's js/missing-rate-limiting kan ikke spore factory-byggede limitere
// (alerts 130-162), og denne router-mount lukker reglen for alle nuværende og
// fremtidige admin-ruter. De stramme per-rute-limitere (adminWriteLimiter
// m.fl.) gælder uændret oveni; 600/min generer aldrig én legitim admin.
const adminApiLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  skip: () => process.env.RATE_LIMIT_DISABLED === "1",
  handler: (req, res) => {
    res.set("Retry-After", "60");
    res.status(429).json({
      error: "For mange admin-forespørgsler på kort tid. Vent et øjeblik.",
      errorCode: "rate_request",
      code: "rate_limited",
      limiter: "admin-api",
      retry_after_seconds: 60,
    });
  },
});
router.use("/admin", adminApiLimiter);

// #2040 anonym, consent-uafhængig web-telemetri. Offentligt + ikke-autentificeret
// → direkte rateLimit() (ikke buildLimiter-factory'en) så CodeQL
// js/missing-rate-limiting kan spore den. IP-nøgle; storage-less dedup server-side.
const collectLimiter = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `collect:${ipKeyGenerator(req.ip)}`,
  skip: () => process.env.RATE_LIMIT_DISABLED === "1",
  handler: (_req, res) => res.status(429).json({ code: "rate_limited" }),
});
const COLLECT_EVENTS = new Set(["pageview", "engaged"]);
const TRAFFIC_SALT = process.env.TRAFFIC_SALT || "cz-traffic-v1";

// #1101 rider-valuation model (committet JSON). Indlæses én gang ved opstart;
// mangler den (fx før første fit), degraderer valuation-fladerne pænt (null).
let VALUATION_MODEL = null;
try {
  VALUATION_MODEL = JSON.parse(
    readFileSync(join(__dirname, "../lib/riderValuationModel.json"), "utf8")
  );
} catch {
  VALUATION_MODEL = null;
}

// #2428 værdimodel v4 slice 1: modellen bag de v4-baserede LÆSE-flader
// (rytterkortets base_value_preview, værdi-trenden, scouting-gappet og
// admin-previewet).
//
// #5443 (hul fundet ved diff-gennemgang 20/9 aften): denne konstant indlæste
// `riderValuationModelV4.json` direkte ved modul-load og kendte derfor IKKE
// model-kontakten. Uskadeligt så længe app_config står på v4 — men i det
// øjeblik ejeren tænder v5 ville rytterkortet vise en v4-pris ved siden af en
// v5-pris i databasen. Fladerne henter nu modellen gennem
// riderValuationModelSelect.js, med samme valg som søndagskørslen.
//
// HVORFOR CACHET, IKKE PR. REQUEST: det er læse-flader, og et app_config-opslag
// pr. rytterkort-visning er en unødig DB-tur. `loadValuationModelCached` holder
// model-ID'et i ca. et minut og af-duplikerer samtidige opslag. Skrivestierne
// (søndags-refresh, sæson-transition, backfill) cacher IKKE — de læser nøglen
// én gang pr. kørsel.
//
// FAIL-SAFE, uændret kontrakt: kan modellen ikke indlæses (fil mangler før
// første fit), returneres null, og fladerne degraderer præcis som før — null
// base_value_preview, 503 fra GET /admin/rider-valuation-preview-v4.
async function getValuationModel() {
  try {
    return await loadValuationModelCached(supabase);
  } catch (err) {
    // readFlagStage sluger selv app_config-fejl (de giver v4), så det der
    // lander her er en ÆGTE indlæsningsfejl: model-filen mangler, er ugyldig
    // JSON, eller dæmpnings-behandlingen kastede. Det degraderer fire
    // spiller-/admin-flader på én gang og må ikke være tavst.
    captureException(err);
    return null;
  }
}

let RIDER_TYPES_BASELINE = null;
try {
  RIDER_TYPES_BASELINE = JSON.parse(
    readFileSync(join(__dirname, "../lib/riderTypesBaseline.json"), "utf8")
  );
} catch {
  RIDER_TYPES_BASELINE = null;
}

// #3570: ungdoms-baselinen SKAL følge med alle steder api.js selv genberegner
// type/værdi (value-trend) — ellers klassificerer trend-genberegningen unge mod
// voksen-baselinen mens den persisterede base_value er ungdoms-klassificeret,
// og 7/14-dages-deltaet viser et kunstigt spring (#3441-bugklassen).
let RIDER_TYPES_BASELINE_YOUTH = null;
try {
  RIDER_TYPES_BASELINE_YOUTH = JSON.parse(
    readFileSync(join(__dirname, "../lib/riderTypesBaselineYouth.json"), "utf8")
  );
} catch {
  // best-effort: manglende/ulæselig ungdoms-baseline må ikke vælte API-opstart —
  // null ⇒ selectTypesBaseline falder konservativt tilbage til voksen-baselinen
  // (samme degraderings-mønster som RIDER_TYPES_BASELINE-blokken ovenfor).
  RIDER_TYPES_BASELINE_YOUTH = null;
}

// Strategi-rosterens kolonne-projektion (GET /api/races/strategy). Delt konstant
// så projektionen kan kontrakt-testes mod det reelle skema (PGlite-harness,
// raceStrategy.contract.integration.test.js). `riders` har INGEN `overall`-kolonne
// — et select af en ikke-eksisterende kolonne fejler hele queryen og gav tom roster
// → blank strategi-flade (#1840). Hold denne liste = endpointets faktiske select.
export const STRATEGY_ROSTER_COLUMNS = "id, firstname, lastname, primary_type, secondary_type";

// Log to public activity feed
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
  } catch { /* silent — never block main flow */ }
}

// XP amounts for different actions
const XP_REWARDS = {
  bid_placed: 2,
  auction_won: 15,
  auction_sold: 10,
  transfer_offer_sent: 3,
  transfer_accepted: 10,
};

async function awardXP(userId, action) {
  if (!userId || !XP_REWARDS[action]) return;
  const amount = XP_REWARDS[action];
  try {
    // Get current XP and level
    const { data: user } = await supabase.from("users").select("xp, level").eq("id", userId).single();
    if (!user) return;
    const newXp = (user.xp || 0) + amount;
    const newLevel = Math.min(50, Math.floor(newXp / 100) + 1);
    await supabase.from("users").update({ xp: newXp, level: newLevel }).eq("id", userId);
    await supabase.from("xp_log").insert({ user_id: userId, amount, reason: action });
  } catch { /* silent fail */ }
}

async function fetchOwnProxiesByAuctionId(supabaseClient, teamId, auctionIds) {
  if (!auctionIds?.length || !teamId) return {};
  const { data } = await supabaseClient
    .from("auction_proxy_bids")
    .select("auction_id, max_amount")
    .eq("team_id", teamId)
    .in("auction_id", auctionIds);
  const byId = {};
  for (const row of data || []) {
    byId[row.auction_id] = row;
  }
  return byId;
}

// #44: hent ALLE mine aktive proxies på tværs af auktioner. Bruges af gates der
// skal kende worst-case commitment (fx PATCH /proxy, repayLoan, transfer-accept).
// Filtrerer på auction.status active/extended så vi ikke tæller proxies på lukkede
// auktioner.
async function fetchAllMyActiveProxies(supabaseClient, teamId) {
  if (!teamId) return [];
  const { data } = await supabaseClient
    .from("auction_proxy_bids")
    .select("auction_id, max_amount, auction:auction_id(status)")
    .eq("team_id", teamId);
  return (data || [])
    .filter((row) => ["active", "extended"].includes(row.auction?.status))
    .map((row) => ({ auction_id: row.auction_id, max_amount: row.max_amount }));
}

// #44: fetch leading auctions + all proxies + compute worst-case commitment.
// Canonical "hvad skylder denne manager potentielt?"-svar. Bruges af alle
// balance-reducerende endpoints (auction-bid, proxy-set, loan-repay, transfer-accept).
async function fetchTeamCommitment(supabaseClient, teamId) {
  if (!teamId) return { leadingAuctions: [], allMyProxies: [], commitment: 0 };

  const [leadingRes, allProxies] = await Promise.all([
    fetchLeadingMarketAuctions(supabaseClient, teamId),
    fetchAllMyActiveProxies(supabaseClient, teamId),
  ]);

  const leadingAuctions = leadingRes.data || [];
  const commitment = computeWorstCaseCommitment({ leadingAuctions, allMyProxies: allProxies });

  return { leadingAuctions, allMyProxies: allProxies, commitment };
}

async function fetchLeadingMarketAuctions(supabaseClient, teamId) {
  const result = await supabaseClient.rpc("market_leading_auctions_8034", { p_team: teamId });
  if (!["42883", "PGRST202"].includes(result.error?.code)) return result;
  // During rollout the backend can be deployed before the new migration.
  return supabaseClient.from("auctions").select("id, current_price")
    .in("status", ["active", "extended"]).eq("current_bidder_id", teamId);
}



// Supabase admin client
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { global: { fetch: createSupabaseFetchWithRetry() } } // #7675
);

// #203-logik udtrukket til lib/seasonStandingsBootstrap.js (delt med stage-scheduler-cron).
// Test-konti udelukkes fra standings — ellers påvirker de leaderboards for ægte managers.
function ensureSeasonStandings(seasonId) {
  return ensureSeasonStandingsShared(supabase, seasonId);
}

async function createRaceRecord(payload) {
  const { data, error } = await supabase.from("races").insert(payload).select("*").single();

  if (!error) return { data, error: null };

  if (Object.prototype.hasOwnProperty.call(payload, "race_class") && error.message?.includes("race_class")) {
    const fallbackPayload = { ...payload };
    delete fallbackPayload.race_class;
    return await supabase.from("races").insert(fallbackPayload).select("*").single();
  }

  return { data: null, error };
}

// ── Auth middleware ───────────────────────────────────────────────────────────

async function requireAuth(req, res, next) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  // Ingen log her med vilje: vores egen SPA sender ALDRIG et request uden token
  // (authHeaders() returnerer null og kaldet udebliver), så denne gren er stort
  // set kun scannere/probes. Logges den, drukner de interessante 401'ere i støj.
  if (!token) return res.status(401).json({ error: "Unauthorized" });

  // #4369: `error` fra getUser() dækker BÅDE et ægte afvist token og "kunne
  // ikke nå Supabase". Før svarede begge 401, og siden #4350 handler klienten
  // på en 401 (rydder sessionen), så et Supabase-udfald ville logge raske
  // spillere ud. Afgørelsen ligger nu i lib/authTokenVerification.js, hvor den
  // kan unit-testes; her oversættes den kun til et svar.
  const verdict = await verifyBearerToken(supabase, token);

  if (verdict.outcome === "unavailable") {
    // Vi kunne ikke verificere tokenet. Requestet afvises stadig, men med en
    // distinkt kode så klienten ikke læser det som en død session.
    console.warn(
      `[auth] 503 auth_unavailable ${req.method} ${req.originalUrl.split("?")[0]} (${verdict.reason})`,
    );
    const unavailable = AUTH_FAILURE_RESPONSES.unavailable;
    return res.status(unavailable.status).json(unavailable.body);
  }

  if (verdict.outcome !== "authenticated") {
    // #4165: DENNE gren var usynlig i alle tre observations-lag - ingen log,
    // ingen Sentry, og klienten kastede svaret væk. Da en spiller ikke kunne
    // komme ind i planlægningen, kunne udløseren derfor ikke bestemmes
    // bagudrettet. En kort warn-linje gør et afvist token synligt i Railway-
    // loggen. Kun fejl-KODEN logges, aldrig selve token'et eller headeren
    // (hard rule: dump aldrig secret-værdier), og stien uden query-streng.
    console.warn(
      `[auth] 401 invalid_token ${req.method} ${req.originalUrl.split("?")[0]} (${verdict.reason})`,
    );
    const rejected = AUTH_FAILURE_RESPONSES.rejected;
    return res.status(rejected.status).json(rejected.body);
  }

  const user = verdict.user;

  // Fetch team for this user
  // #3722: onboarding opretter holdet asynkront efter signup, så "ingen række
  // endnu" er en LOVLIG tilstand her - IKKE en fejl. .single() svarede med en
  // rigtig PostgREST-fejl (406) i det tilfælde, som druknede målbare 406'ere
  // fra ægte fejl i logstøj (17 × 406 på /rest/v1/teams i ét 700 ms-vindue
  // 14/8, alle fra normal onboarding-timing). .maybeSingle() giver data=null
  // uden fejl når rækken ikke findes endnu — req.team er null i begge
  // tilfælde, så nedstrøms opførsel er uændret.
  const { data: team, error: teamError, status: teamStatus } = await supabase
    .from("teams")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  // #7917: en fejlet læsning er ikke "intet hold". Uden tjekket blev req.team null,
  // og ruterne svarede 400 "No team found" under et databasenedbrud. Kun warn, samme
  // grund som auth_unavailable ovenfor: et nedbrud rammer hvert eneste request.
  if (teamError) {
    console.warn(
      `[auth] 503 team_lookup_failed ${req.method} ${req.originalUrl.split("?")[0]} (${teamError.code || teamStatus})`,
    );
    const lookupFailed = AUTH_FAILURE_RESPONSES.teamLookupFailed;
    return res.status(lookupFailed.status).json(lookupFailed.body);
  }

  req.user = user;
  req.team = team;
  // #621 item 2 — tag eventuelle Sentry-events i resten af request-livscyklen
  // med user.id (UUID, ingen PII). Sentry v8+ Node-SDK scope'r per
  // OpenTelemetry-context, så dette lækker ikke til parallelle requests.
  setSentryUser(user.id);
  next();
}

router.use("/rankings", createRankingFreshnessRouter({ supabase, requireAuth, reportError: captureException })); // #7664
router.use("/rankings", rankingReadWithFallback7664(supabase, createRankingsRouter({ // #7664: kontakt slukket = samme tabeller; fejl i de nye -> de gamle
  supabase: createRankingReadClient(supabase), requireAuth, reportError: withShadowFallbackReport(captureException),
  viewerClient: (authorization) => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    global: { headers: { Authorization: authorization }, fetch: createSupabaseFetchWithRetry() }, // #7917
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }),
}), { captureExceptionFn: captureException }));
router.use("/feature-flags", createFeatureFlagsRouter({ supabase, requireAuth, isViewerBetaTester, reportError: captureException })); // #4948
router.use("/academy/v2", createAcademyV2Router({ supabase, requireAuth, writeLimiter: marketWriteLimiter, isViewerBetaTester, reportError: captureException })); // #8081
router.use(createFirstRaceCardRouter({ supabase, requireAuth, isViewerBetaTester, readLimiter: presencePulseLimiter, reportError: captureException })); // #1140
router.use(createRaceLibraryV2Router({ supabase, requireAuth, isViewerBetaTester, readLimiter: presencePulseLimiter, reportError: captureException })); // #6514
router.use("/push", createPushRouter({ supabase, requireAuth, isViewerBetaTester, readLimiter: presencePulseLimiter, writeLimiter: marketWriteLimiter, reportError: captureException })); // #6590
router.use("/me/spoiler-shield", createSpoilerShieldRouter({ supabase, requireAuth, isViewerBetaTester, readLimiter: presencePulseLimiter, writeLimiter: marketWriteLimiter, reportError: captureException })); // #7859
// #4629: traeningsprogrammer (beta). Monteret HER, foer `/training/:riderId`, saa
// "programs" aldrig matches som et rytter-id.
// #4847: efter et "Train now"-tryk er dagens traeningsfelter laast til aftenopgoerelsen.
const trainNowPlanLock = createTrainNowPlanLock({ supabase, captureExceptionFn: captureException });
router.use("/training/programs", createTrainingProgramsRouter({
  supabase, requireAuth, isViewerBetaTester, writeLimiter: marketWriteLimiter, readLimiter: presencePulseLimiter,
  captureExceptionFn: captureException, planLock: trainNowPlanLock,
}));
// #4847: "Train now" uden bonus. Monteret FOER `/training/:riderId`.
router.use("/training/train-now", createTrainNowRouter({
  supabase, requireAuth, isViewerBetaTester, writeLimiter: marketWriteLimiter, readLimiter: presencePulseLimiter,
  captureExceptionFn: captureException,
  loadDaySpans: loadDayCloseSpans,
  loadActiveSeason: async () => {
    const { data, error } = await supabase.from("seasons").select("id, number").eq("status", "active").maybeSingle();
    if (error) throw new Error(`seasons: ${error.message}`);
    return data ?? null;
  },
}));
// #5944: "Enter races" / "Train only" pr. ungdomstrup.
router.use("/youth-race-opt-out", createYouthRaceOptOutRouter({
  supabase, requireAuth, writeLimiter: marketWriteLimiter, readLimiter: presencePulseLimiter, captureExceptionFn: captureException,
}));
// #6000: traeningsgrupper (beta). Ogsaa foer `/training/:riderId`.
router.use("/training/groups", createTrainingGroupsRouter({
  supabase, requireAuth, isViewerBetaTester, writeLimiter: marketWriteLimiter, readLimiter: presencePulseLimiter,
  captureExceptionFn: captureException, planLock: trainNowPlanLock,
}));
// #4854/#5620: spillerens traeningsregler (beta). Ogsaa foer `/training/:riderId`.
router.use("/training/fatigue-rules", createTrainingFatigueRulesRouter({
  supabase, requireAuth, isViewerBetaTester, writeLimiter: marketWriteLimiter, readLimiter: presencePulseLimiter,
  captureExceptionFn: captureException,
}));

async function requireAdmin(req, res, next) {
  await requireAuth(req, res, async () => {
    const { data: u } = await supabase
      .from("users")
      .select("role")
      .eq("id", req.user.id)
      .single();
    if (u?.role !== "admin") return res.status(403).json({ error: "Admin only" });
    next();
  });
}

router.use("/admin/roadmap", createAdminRoadmapRouter({
  supabase, requireAdmin, writeLimiter: adminWriteLimiter, captureExceptionFn: captureException,
}));
// #6181/#7871: låste salg og den manuelle vej for et fastlåst bytte.
router.use("/admin/sale-escrows", createAdminSaleEscrowsRouter({
  supabase, requireAdmin, writeLimiter: adminWriteLimiter, captureExceptionFn: captureException,
}));

// #3750 · Ejer-only: requireAdmin + OWNER_USER_IDS-allowlist (backend/lib/ownerGate.js).
// Bruges til flader der kun ejeren må se, selv om andre konti har admin-rollen.
async function requireOwner(req, res, next) {
  await requireAdmin(req, res, () => {
    if (!isOwnerUser(req.user?.id)) return res.status(403).json({ error: "Owner only" });
    next();
  });
}

// ── Billing (CZ Pro / Alunta) ─────────────────────────────────────────────────
// Webhook er EKSTERN (Alunta) → INGEN requireAuth; verificeres via delt secret.
// Rå body wired i server.js (express.raw på pathen før express.json).
const billingCheckout = createCheckoutHandler({ supabase });
const billingPortal = createPortalHandler({ supabase });
// #4648: lazy — kaster først ved faktisk kald hvis ALUNTA_API_TOKEN mangler,
// samme mønster som cron.js's modul-niveau aluntaClient.
const aluntaClient = createAluntaClient();
router.post("/billing/alunta-webhook", (req, res) => handleAluntaWebhook({ req, res, supabase, client: aluntaClient }));
router.post("/billing/checkout", requireAuth, billingLimiter, (req, res) => billingCheckout(req, res));
// #2813: self-service opsigelse — signeret auto-login-link til Alunta-portalen.
router.post("/billing/portal", requireAuth, billingLimiter, (req, res) => billingPortal(req, res));
// Offentligt (ikke-sensitivt) — live seat-counter til /pro-siden (#1903).
router.get("/billing/founder-seats", async (req, res) => {
  try {
    res.json(await getFounderSeats(supabase));
  } catch {
    res.sendStatus(500);
  }
});

// ── Pro v1.1-perks (#4649) ────────────────────────────────────────────────────
// Foerste rute der bruger isPro()-helperen til at gate funktionalitet (#2806).
const proRiderHistory = createProRiderHistoryHandler({ supabase });
router.get("/pro/rider-history/:riderId", requireAuth, presencePulseLimiter, (req, res) => proRiderHistory(req, res));

// ── Email unsubscribe (#2725) — one-click opt-out, INGEN requireAuth (link
// lever i selve e-mailen, læses af mailklienter der aldrig er logget ind).
// Handler-logikken bor i lib/emailUnsubRoute.js (samme udtræk-mønster som
// aluntaWebhook.js) for at kunne unit-testes uden api.js's fulde router.
router.get("/email/unsubscribe", (req, res) => handleEmailUnsubscribe({ req, res, supabase }));
router.post("/email/unsubscribe", (req, res) => handleEmailUnsubscribe({ req, res, supabase }));

// ── Resend-webhook (#2853) ────────────────────────────────────────────────────
// EKSTERN (Resend) → INGEN requireAuth; Svix-signaturen ER auth'en. Rå body er
// wired i server.js (express.raw på pathen før express.json), præcis som
// /billing/alunta-webhook. Se backend/lib/resendWebhook.js for signatur-,
// replay- og idempotens-kontrakten.
router.post("/email/resend-webhook", (req, res) =>
  handleResendWebhook({ req, res, supabase, sendWebhookFn: sendOpsWebhookNoMention, getOpsWebhookFn: getOpsWebhook })
);

// Lightweight admin-check til endpoints der betjener BÅDE admin og ikke-admin
// (modsat requireAdmin, som blokerer ikke-admin helt). Bruges nu til at maskere
// rytter-potentiale for ikke-admins (#1162) i GET /riders/:id. (#669-fiktiv-gaten
// brugte den også, men er reverteret ved relaunch-cutover — #1447.)
async function isViewerAdmin(req) {
  if (!req.user?.id) return false;
  const { data: u } = await supabase
    .from("users")
    .select("role")
    .eq("id", req.user.id)
    .single();
  return u?.role === "admin";
}

// Beta-status for den aktuelle viewer (admin ELLER users.is_beta_tester). Bruges
// til at gate beta-funktioner per-bruger uden at eksponere dem for alle. Spejler
// isViewerAdmin. Ét opslag pr. request — beregn én gang og send til flag-kald.
async function isViewerBetaTester(req, { requireRead = false } = {}) {
  if (!req.user?.id) return false;
  const { data: u, error } = await supabase
    .from("users")
    .select("role, is_beta_tester")
    .eq("id", req.user.id)
    .single();
  if (error && requireRead) throw error;
  return u?.role === "admin" || u?.is_beta_tester === true;
}

// #7684: én prognose-kilde. Beta-status slås kun op på stadie beta (se flag-modulet).
function isPotentialEstimateOn(req) {
  return isPotentialEstimateDisplayEnabled(supabase, { viewerIsBeta: () => isViewerBetaTester(req) });
}

// ── Auction config helper ─────────────────────────────────────────────────────

async function getAuctionConfig() {
  const { data } = await supabase.from("auction_timing_config").select("*").eq("id", 1).single();
  return data || DEFAULT_AUCTION_CONFIG;
}

// ── Market pause kill switch ──────────────────────────────────────────────────
// scope = 'auction' (auction-only routes) | 'market' (transfer/swap/loan routes)
// Returns true if the request is allowed; if false the response has already been
// sent with 503. Callers should `if (!await assertMarketOpen(...)) return;`.
async function assertMarketOpen(req, res, scope) {
  const state = await getMarketPauseState(supabase);
  if (scope === "auction" && isAuctionsBlocked(state.level)) {
    res.status(503).json(buildPauseErrorBody({ scope: "auctions", reason: state.reason }));
    return false;
  }
  if (scope === "market" && isMarketBlocked(state.level)) {
    res.status(503).json(buildPauseErrorBody({ scope: "market", reason: state.reason }));
    return false;
  }
  return true;
}

// ── Transfer-freeze guard ─────────────────────────────────────────────────────
// Returns true if the request is allowed; if false the response (403) has already
// been sent. Callers: `if (!assertTeamNotTransferFrozen(req, res)) return;`
// Exported for unit-testing (api.test.js).
export function assertTeamNotTransferFrozen(req, res) {
  if (req.team?.transfer_frozen) {
    res.status(403).json({
      error: "Your team is frozen because its debt is over the division ceiling. Reduce your debt before trading.",
      errorCode: "team_transfer_frozen",
    });
    return false;
  }
  return true;
}

// ── Season-end dobbelt-POST-guard (#2847) ────────────────────────────────────
// Forsøger at claime season-end-behandlingen for `seasonId` via et INSERT med
// PRIMARY KEY på season_id (database/2026-08-18-2847-season-end-idempotency.sql).
// Kun ét kald (concurrent eller gentaget) kan vinde INSERT'et — resten taber med
// 23505 unique_violation og afvises FØR den tunge/irreversible sæson-slut-
// bearbejdning starter. Returns true hvis kaldet vandt claim'et (fortsæt); hvis
// false er responsen allerede sendt (409 dobbelt-POST / 500 DB-fejl).
// Exported for unit-testing (api.test.js).
export async function claimSeasonEndOrReject(supabaseClient, seasonId, res) {
  const { error } = await supabaseClient
    .from("season_end_claims")
    .insert({ season_id: seasonId });
  if (error) {
    if (error.code === "23505") {
      // #3016 (i18n-leak-ratchet): EN-first — admin-panelet oversætter ikke
      // error-strenge (readAdminJson/adminErrorMessage viser data.error rå,
      // se frontend/src/components/admin/shared/useAdminAuth.js), men et NYT
      // dansk fund øger leak-guardens ratchet uden grund.
      res.status(409).json({
        error: "Season end already in progress or already completed",
        errorCode: "season_end_already_claimed",
      });
      return false;
    }
    res.status(500).json({ error: error.message });
    return false;
  }
  return true;
}

// #3014 · en sæson kan have op til 455 løb (S2) — én samlet
// .in("race_id", raceIds) ville URL-encode hele id-listen ind i PostgREST-
// request-linjen og ramme gatewayens ~16 KB URL-længde-cap (SUPABASE_IN_CHUNK_SIZE-
// kommentaren i supabasePagination.js: ~430 UUID'er). Samme fejlklasse som ramte
// assessSeasonEndBlockers lige nedenfor i denne route (#3038/bf5edfcb1). Chunk
// id-listen og summer pending-count per chunk i stedet for at stole på én query.
// Exported for unit-testing (api.test.js).
export async function countPendingRaceResults(supabaseClient, raceIds, { chunkSize = SUPABASE_IN_CHUNK_SIZE } = {}) {
  let pendingCount = 0;
  for (let i = 0; i < raceIds.length; i += chunkSize) {
    const chunk = raceIds.slice(i, i + chunkSize);
    const { count, error } = await supabaseClient
      .from("pending_race_results")
      .select("id", { count: "exact", head: true })
      .in("race_id", chunk)
      .eq("status", "pending");
    if (error) throw error;
    pendingCount += count || 0;
  }
  return pendingCount;
}

// ── Fair-play prisbånd (#3133) — delt fejlsvar ───────────────────────────────
// Bruges af transfer_offers-accept, swap_offers-accept og auktions-oprettelse
// (POST /auctions). `issue` kommer fra getPriceBandViolation/getSwapPriceBandViolation
// i lib/transferPriceBand.js. `codePrefix` afgør errorCode ("transfer" |
// "swap" | "auction_start"); `label` bruges kun i den engelske DA-uafhængige
// fallback-tekst (EN-first jf. #678 — DA leveres af errors:api.<code> på
// frontend). Default OFF (floor_pct=0/cap_multiple=null) betyder denne
// funktion aldrig kaldes med et issue i dag — se readTransferPriceBandConfig.
function buildPriceBandErrorBody(issue, { codePrefix, label }) {
  if (issue.code === "below_price_floor") {
    return {
      error: `This price is too low for a ${label}. At least ${issue.floorPrice.toLocaleString("da-DK")} CZ$ is required (fair-play price floor).`,
      errorCode: `${codePrefix}_price_below_floor`,
      errorParams: { floorPrice: issue.floorPrice },
    };
  }
  return {
    error: `This price is too high for a ${label}. At most ${issue.capPrice.toLocaleString("da-DK")} CZ$ is allowed (fair-play price cap).`,
    errorCode: `${codePrefix}_price_above_cap`,
    errorParams: { capPrice: issue.capPrice },
  };
}

// ── Notification helper ───────────────────────────────────────────────────────

async function notify(userId, type, title, message, relatedId = null, metadata = null) {
  await notifyUserShared({
    supabase,
    userId,
    type,
    title,
    message,
    relatedId,
    metadata,
  });
}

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

// #2174 · Spred et transferNotifications-builder-payload ({ type, title,
// message, metadata }) til notifyTeamOwner/notify. Bygger EN-first + i18n-koder,
// så indbakken følger brugerens sprog konsekvent.
function notifyTeamOwnerBuilt(teamId, payload, relatedId = null) {
  return notifyTeamOwner(teamId, payload.type, payload.title, payload.message, relatedId, payload.metadata);
}

function notifyBuilt(userId, payload, relatedId = null) {
  return notify(userId, payload.type, payload.title, payload.message, relatedId, payload.metadata);
}

async function awardTeamOwnerXP(teamId, action) {
  if (!teamId) return;
  const { data: team } = await supabase
    .from("teams")
    .select("user_id")
    .eq("id", teamId)
    .single();
  if (team?.user_id) {
    await awardXP(team.user_id, action);
  }
}

// ── Marked altid åbent (#1996) ────────────────────────────────────────────────
// Transfervinduet er afskaffet (ejer-direktiv 2026-06-22): markedet er ALTID
// åbent, så der findes ingen "window status"-kilde længere. Handler registreres
// øjeblikkeligt (se marketUtils.getTransferWindowOpen). Den gamle
// getTransferWindowStatus() + flushWindowPendingLoans() (flush ved vindue-åbning)
// er fjernet, så der ikke længere er to modstridende kilder til om markedet er
// åbent. pending_team_id-parkeringen bevares — den genbruges af etapeløb-udskudt-
// skifte (#1995), som flusher ved løbs-finalisering, ikke ved vindue-åbning.

// ── Deadline Day ──────────────────────────────────────────────────────────────

function computeDeadlineDayPhase(closesAt) {
  const secs = (new Date(closesAt) - Date.now()) / 1000;
  if (secs <= 0) return null;
  if (secs <= 1800) return "chaos";
  if (secs <= 7200) return "pressure";
  if (secs <= 86400) return "anticipation";
  return null;
}

// GET /api/deadline-day/status
router.get("/deadline-day/status", requireAuth, async (req, res) => {
  try {
    const [{ data: tw }, { data: cfg }] = await Promise.all([
      supabase.from("transfer_windows").select("status, closes_at").order("created_at", { ascending: false }).limit(1).single(),
      supabase.from("auction_timing_config").select("deadline_day_override").eq("id", 1).single(),
    ]);

    const override = cfg?.deadline_day_override || "auto";
    const closesAt = tw?.closes_at || null;

    if (override === "off") {
      return res.json({ active: false, phase: null, closes_at: closesAt, seconds_remaining: null, override });
    }

    if (override === "on") {
      const phase = closesAt ? (computeDeadlineDayPhase(closesAt) || "pressure") : "pressure";
      const seconds_remaining = closesAt ? Math.max(0, (new Date(closesAt) - Date.now()) / 1000) : null;
      return res.json({ active: true, phase, closes_at: closesAt, seconds_remaining, override });
    }

    // auto: kræver åbent vindue + closes_at sat + indenfor 24 timer
    if (!tw || tw.status !== "open" || !closesAt) {
      return res.json({ active: false, phase: null, closes_at: closesAt, seconds_remaining: null, override });
    }
    const seconds_remaining = (new Date(closesAt) - Date.now()) / 1000;
    if (seconds_remaining <= 0) {
      return res.json({ active: false, phase: null, closes_at: closesAt, seconds_remaining: 0, override });
    }
    const phase = computeDeadlineDayPhase(closesAt);
    if (!phase) {
      return res.json({ active: false, phase: null, closes_at: closesAt, seconds_remaining, override });
    }
    res.json({ active: true, phase, closes_at: closesAt, seconds_remaining, override });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/display-flags — visnings-kontakter klienten skal kende på ALLE sider
// (hentes én gang af Layout, ikke pr. side). Bare booleans, evalueret server-side
// mod viewerens beta-status; klienten læser aldrig app_config selv.
//   rider_best_role_display (#5435): altid true. Flaget er pensioneret (#6853);
//     feltet bliver kun til gamle aabne faner, der ellers slaar tilbage til egen rolle.
//   youth_squad_pages (#5519): U23 team- og Junior team-siderne + menupunkterne.
//   rider_reputation_enabled (#4956): earned rider reputation is visible/readable
//     only when the custom off|shadow|on flag is on; shadow stays false here.
// Fail-safe false (featureStage.js) = dagens visning.
router.get("/display-flags", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const [youthSquadPages, reputationStage] = await Promise.all([
      isYouthSquadPagesEnabled(supabase, { isBetaTester }),
      readReputationStage(supabase),
    ]);
    res.json({
      rider_best_role_display: true,
      youth_squad_pages: youthSquadPages,
      rider_reputation_enabled: isReputationReadEnabled(reputationStage),
    });
  } catch (err) {
    captureException(err);
    // Visnings-kontakt: en fejl må aldrig vælte siden — svar med fail-safe.
    res.json({ rider_best_role_display: true, youth_squad_pages: false, rider_reputation_enabled: false });
  }
});

// GET /api/youth-squads (#5519) — hvem står på holdets U23 team og Junior team.
// Truppen afgøres SERVER-side af effectiveSquad (youthSquadRoster.js), så
// frontend'en aldrig regner en trup ud af en alder selv. Svaret er rytter-id'er
// pr. trup; siden henter selv visnings-felterne (samme projektion som My Team).
// Bag kontakten youth_squad_pages: slukket = 409, som /academy/me.
router.get("/youth-squads", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    if (!(await isYouthSquadPagesEnabled(supabase, { isBetaTester }))) {
      return res.status(409).json({ error: "youth_squad_pages_disabled" });
    }
    const [{ data: riders, error: ridersErr }, seasonNumber] = await Promise.all([
      // pagination-safe: ét holds ryttere (senior-trup + akademi), langt under 1000
      supabase
        .from("riders")
        .select(YOUTH_SQUAD_ROSTER_COLUMNS.join(", "))
        .eq("team_id", req.team.id)
        .eq("is_retired", false),
      getActiveSeasonNumber(),
    ]);
    if (ridersErr) throw new Error(ridersErr.message);
    res.json(buildYouthSquadsPayload(riders ?? [], seasonNumber));
  } catch (err) {
    captureApiRouteError(err, req);
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// RIDERS
// ═══════════════════════════════════════════════════════════════════════════════

// GET /api/riders — search and filter riders
// Cached per (sorted-query). 60s TTL; auction-finalize, transfer/swap execute,
// loan, retirement, and admin override-rider invalidate the namespace.
router.get("/riders", requireAuth, cached({ namespace: "riders", ttlMs: CACHE_TTL.riders }, async (req, res) => {
  const {
    q, team_id, free_agent, u25, min_uci, max_uci,
    sort = "market_value", order = "desc",
    page = 1, limit = 50,
  } = req.query;

  // schema-columns-ok: best_role/best_role_rating tilføjet af database/2026-09-22-5443-best-role-data.sql (#5487, applied); snapshottet er ældre (#4142)
  let query = supabase
    .from("riders")
    .select(`
      id, pcm_id, firstname, lastname, birthdate, market_value,
      salary, is_u25, nationality_code, popularity,
      stat_fl, stat_bj, stat_kb, stat_bk, stat_tt, stat_prl,
      stat_bro, stat_sp, stat_acc, stat_ned, stat_udh, stat_mod,
      stat_res, stat_ftr,
      best_role, best_role_rating,
      team:team_id(id, name)
    `, { count: "exact" })
    .eq("is_retired", false);

  // #1447: ingen pcm_id-filter — efter relaunch (#1105) er fiktive ryttere (pcm_id
  // NULL) den aktive bestand og skal være synlige for alle. #669-gaten reverteret.

  query = applyNameSearch(query, q); // #47: token-set match (fornavn + efternavn)
  if (team_id) query = query.eq("team_id", team_id);
  if (free_agent === "true") query = query.is("team_id", null);
  if (u25 === "true") query = query.eq("is_u25", true);
  // #1101 cutover: min_uci/max_uci-params beholdes for API-kompat, men filtrerer
  // nu på market_value (samme mapping som frontend useRiderFilters).
  if (min_uci) query = query.gte("market_value", parseInt(min_uci));
  if (max_uci) query = query.lte("market_value", parseInt(max_uci));

  // #5435: best_role_rating = den cachede "bedste rolle nu" (riderValueRefresh.js).
  const allowedSort = ["market_value", "stat_bj", "stat_sp", "stat_tt",
                       "stat_fl", "lastname", "birthdate", "best_role_rating"];
  const requestedSort = sort === "uci_points" ? "market_value" : sort;
  const safeSort = allowedSort.includes(requestedSort) ? requestedSort : "market_value";
  query = query
    .order(safeSort, { ascending: order === "asc" })
    .range((page - 1) * limit, page * limit - 1);

  const { data, error, count } = await query;
  if (error) return res.status(500).json({ error: error.message });

  res.json({ riders: data, total: count, page: parseInt(page), limit: parseInt(limit) });
}));

// GET /api/riders/:id — single rider detail
router.get("/riders/:id", requireAuth, async (req, res) => {
  const { data, error } = await supabase
    .from("riders")
    .select(`*, team:team_id(id, name)`)
    .eq("id", req.params.id)
    .single();

  if (error || !data) return res.status(404).json({ error: "Rider not found" });
  // #1447: #669-gaten fjernet — fiktive ryttere (pcm_id NULL) er synlige for alle
  // efter relaunch (#1105). viewerIsAdmin bruges stadig til potentiale-maskering (#1162).
  const viewerIsAdmin = await isViewerAdmin(req);

  // #1162: den sande potentiale forlader aldrig serveren for ikke-admins —
  // klienter får KUN det viewer-maskerede estimat via POST /scouting/estimates.
  // (#2594: potentiale fanges FØR maskeringen — v4-previewet beregnes server-side
  // med den sande potentiale, men kun det færdige TAL forlader serveren.)
  const riderPotentiale = data.potentiale;
  if (!viewerIsAdmin) delete data.potentiale;
  // #3570: archetype_draw (det trukne anlæg, fase 2) er samme oracle-klasse som
  // potentiale — forlader ALDRIG serveren for ikke-admins (API'et kører
  // service_role og omgår kolonne-grants, så maskeringen SKAL ske her).
  if (!viewerIsAdmin) delete data.archetype_draw;

  // #1101/#2594: vedhæft den live-beregnede v4 base_value som PREVIEW (beta-chip).
  // null hvis model mangler eller rytter ingen abilities/alder har.
  const valuationModel = await getValuationModel();
  if (valuationModel) {
    const { data: ab } = await supabase
      .from("rider_derived_abilities")
      .select("*")
      .eq("rider_id", data.id)
      .maybeSingle();
    const seasonNumber = await getActiveSeasonNumber();
    try {
      data.base_value_preview = predictBaseValue(
        { ...data, potentiale: riderPotentiale, age: ageForSeason(data.birthdate, seasonNumber) },
        ab,
        valuationModel,
        { asOf: valuationModel.fitted_at }
      );
    } catch (err) {
      captureException(err);
      data.base_value_preview = null;
    }
  }

  res.json(data);
});

// POST /api/riders/names — batch-opslag af rytternavne (#2244 Slice C follow-up).
// Scouting-centralen skal vise navne for op til ~100 rider-ids (aktive target-jobs
// + shortlists); ét kald i stedet for N enkelt-GETs. Payload er KUN {id, name} —
// potentiale/abilities forlader aldrig serveren her, så ingen admin-maskering nødvendig.
router.post("/riders/names", requireAuth, presencePulseLimiter, async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: "ids must be a non-empty array" });
  }
  if (ids.length > 200) {
    return res.status(400).json({ error: "max 200 ids per request" });
  }
  const validIds = [...new Set(ids.filter((id) => typeof id === "string" && UUID_RE.test(id)))];
  if (validIds.length === 0) return res.json({ riders: [] });

  // #2425: "riders.name" findes ikke — kolonnerne hedder firstname/lastname.
  const { data, error } = await supabase
    .from("riders")
    .select("id, firstname, lastname")
    .in("id", validIds);
  if (error) return res.status(500).json({ error: error.message });

  const riders = (data ?? []).map((r) => ({
    id: r.id,
    name: [r.firstname, r.lastname].filter(Boolean).join(" ") || null,
  }));
  res.json({ riders });
});

// Security-audit 2026-06-12: ruter der interpolerer URL-params ind i PostgREST
// .or()-filterstrenge (riderHistory.js, teamTransferHistory.js) SKAL validere
// param-formatet først — ellers kan en crafted :id injicere ekstra
// filter-betingelser (fx "x,id.gt.<uuid>" → tværgående enumeration).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/riders/:id/history — ejerskab og handelshistorik
router.get("/riders/:id/history", requireAuth, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) {
    return res.status(400).json({ error: "Ugyldigt rytter-id" });
  }
  try {
    const events = await buildRiderHistory(supabase, req.params.id);
    res.json(events);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/fatigue-now — #7801: rytterkortets træthed lige nu (egne ryttere,
// samme kerne som Træningssiden). Slukket kontakt: { enabled: false }.
router.get("/riders/:id/fatigue-now", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Ugyldigt rytter-id" });
  try {
    res.json(await riderCardFatigueNow7801({ supabase, riderId: req.params.id, teamId: req.team?.id ?? null }));
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: "fatigue_now_failed" });
  }
});

// GET /api/riders/:id/interest — Interesse-fanen (#2000): scoutet-af + feed.
// Aggregering + privacy-kontrakt (team-navne kun til ejeren, watchlist altid
// anonym, ejerholdet filtreret ud) i lib/riderInterest.js. Følger/visninger
// dækkes af de eksisterende watchlist-count/view-count-endpoints.
router.get("/riders/:id/interest", requireAuth, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) {
    return res.status(400).json({ error: "Ugyldigt rytter-id" });
  }
  try {
    const [riderRes, scoutRes, watchRes] = await Promise.all([
      supabase.from("riders").select("id, team_id").eq("id", req.params.id).maybeSingle(),
      supabase.from("scout_actions")
        .select("team_id, created_at, team:team_id(id, name), season:season_id(number)")
        .eq("rider_id", req.params.id)
        .order("created_at", { ascending: false }),
      supabase.from("rider_watchlist")
        // #4036: user_id hentes KUN til den interne self-sammenligning nedenfor
        // (er DENNE række vieherens egen?) — den rå værdi lander aldrig i JSON-
        // svaret, kun det afledte self:true/false pr. event (privacy-kontrakt
        // uændret: andres watchlist-medlemskab forbliver anonymt).
        .select("created_at, user_id")
        .eq("rider_id", req.params.id)
        .order("created_at", { ascending: false })
        .limit(20),
    ]);
    if (riderRes.error || scoutRes.error || watchRes.error) {
      // Fejl må ikke ligne "ingen interesse" (samme princip som buildRiderHistory, #1338).
      throw new Error(riderRes.error?.message || scoutRes.error?.message || watchRes.error?.message);
    }
    if (!riderRes.data) return res.status(404).json({ error: "Rytter ikke fundet" });
    const ownerTeamId = riderRes.data.team_id ?? null;
    const isOwner = Boolean(req.team?.id && ownerTeamId === req.team.id);
    res.json(buildRiderInterest({
      scoutRows: scoutRes.data || [], watchRows: watchRes.data || [], isOwner, ownerTeamId,
      viewerTeamId: req.team?.id ?? null, viewerUserId: req.user?.id ?? null,
    }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/teams/:id/transfer-history — komplet handelshistorik for ét hold (#25)
router.get("/teams/:id/transfer-history", requireAuth, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) {
    return res.status(400).json({ error: "Ugyldigt hold-id" });
  }
  try {
    const events = await buildTeamTransferHistory(supabase, req.params.id);
    res.json(events);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/bid-timeline — live bud-historik for seneste auktion (#195)
// Privacy-låst: proxy_max eksponeres ALDRIG. Aktiv auktion returnerer timeline,
// completed auktion returnerer kun final-bud + vinder/sælger.
router.get("/riders/:id/bid-timeline", requireAuth, async (req, res) => {
  try {
    const payload = await buildRiderBidTimeline(supabase, req.params.id);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/development — evne-udviklings-historik til Udvikling-fanen (#2000/#918).
// rider_derived_ability_history er RLS-lukket (service-role-only), så læsning går via
// dette endpoint. Returnerer per-snapshot evnevektorer kronologisk; type-ratingen pr.
// ryttertype beregnes i frontend fra abilities (rating-SSOT). Hentes DESC + reverses:
// limit(200) skal beholde de NYESTE punkter — ASC+limit ville fryse kurven ved
// snapshot nr. 200 og klippe al senere udvikling af (daily-snapshots vokser ubegrænset).
router.get("/riders/:id/development", requireAuth, async (req, res) => {
  try {
    const [stage,isBetaTester] = await Promise.all([
      readFlagStage(supabase, TRAINING_DAILY_RECEIPT_FLAG_KEY), isViewerBetaTester(req),
    ]);
    res.json(await loadDevelopmentReceiptHistory(supabase, req.params.id, {
      dailyReceiptEnabled:evaluateFlagStage(stage,{isBetaTester}),
    }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/value-trend — #2499: værdi-bevægelse skal kunne SES.
// On-demand delta (7/14 dage) beregnet fra rider_derived_ability_history via
// den eksisterende værdimodel (computeRiderValueTrend) — INGEN ny tabel, samme
// RLS-lukkede kilde som Udvikling-fanen ovenfor. Fog-gate (#2499 accept): kun
// total-deltaet returneres, ALDRIG modellens komponenter (abilities/output/vægte).
router.get("/riders/:id/value-trend", requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const [{ data: riderRow, error: riderErr }, { data: history, error: histErr }, { data: abilityRow, error: abilityErr }, seasonNumber] = await Promise.all([
      // #3441: valuation_type SKAL med — "nu"-værdien (riders.base_value) er skrevet
      // med den frosne type (#3345), så den historiske genberegning skal bruge samme
      // frosne type. Uden den falder predictBaseValue tilbage til den friske
      // primary_type, og en type-reklassificering (5/8-backfillen) fremstår som et
      // kunstigt 7/14-dages-spring selvom værdien aldrig har flyttet sig.
      supabase.from("riders").select("base_value, birthdate, potentiale, valuation_type").eq("id", id).maybeSingle(),
      supabase.from("rider_derived_ability_history")
        .select("snapshot_date, abilities")
        .eq("rider_id", id)
        .order("snapshot_date", { ascending: true }),
      // #3325: nuværende ability_caps — typen er potentiale-baseret og tidsuafhængig,
      // så historiske vinduer klassificeres mod DENNE, ikke en historisk snapshot-type.
      supabase.from("rider_derived_abilities").select("ability_caps").eq("rider_id", id).maybeSingle(),
      getActiveSeasonNumber(),
    ]);
    if (riderErr) throw new Error(riderErr.message);
    if (histErr) throw new Error(histErr.message);
    if (abilityErr) throw new Error(abilityErr.message);
    if (!riderRow) return res.status(404).json({ error: "rider not found" });
    const windows = computeRiderValueTrend({
      currentBaseValue: riderRow.base_value,
      rider: { potentiale: riderRow.potentiale, age: ageForSeason(riderRow.birthdate, seasonNumber), caps: abilityRow?.ability_caps, valuation_type: riderRow.valuation_type },
      snapshotsAsc: history || [],
      baseline: RIDER_TYPES_BASELINE,
      // #5443: trenden skal genberegne med DEN model der står i app_config —
      // ellers sammenligner den en v4-genberegning med en v5-værdi i databasen
      // og viser et spring der ikke findes.
      model: await getValuationModel(),
      youthBaseline: RIDER_TYPES_BASELINE_YOUTH,
    });
    res.json({ windows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/level-correction-receipt — #3733 trin 1: den seneste
// niveau-korrektions-kvittering for DENNE rytter, eller null hvis rytteren
// aldrig er blevet korrigeret (eller ejeren ikke har set korrektionen køre).
// RLS begrænser allerede til rytterens ejer (se migrationens owner-policy);
// requireAuth er kun det almindelige "er du logget ind"-lag.
router.get("/riders/:id/level-correction-receipt", requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { data, error } = await supabase
      .from("market_value_level_correction_rider_receipts")
      .select("old_value, new_value, c, applied_at")
      .eq("rider_id", id)
      .order("applied_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      if (error.code === "42P01" || /does not exist|schema cache/i.test(String(error.message || ""))) {
        return res.json({ receipt: null });
      }
      throw new Error(error.message);
    }
    res.json({ receipt: data || null });
  } catch (err) {
    captureApiRouteError(err, req);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/physiology/division-benchmark?division=N — divisions-snit af fysiologien
// (#2000 Fysiologi-fane). Driver "vs division"-bjælkerne + watt-kurve-overlayet.
// Read-only aggregat (ingen game-effekt), cachet pr. division (key = URL+query).
// Population = ikke-pensionerede ryttere på ikke-bank-hold i divisionen — samme felt
// rytteren rent faktisk kører imod (matcher UI-diskriminatoren). En division kan
// overstige 1000 ryttere (Div 3 ~1460 i prod) → rytter-loadet pagineres og
// physiology-.in() chunkes for at undgå PostgRESTs stille 1000-cap + URL-længde.
router.get("/physiology/division-benchmark", requireAuth, cached({ namespace: "physiology-benchmark", ttlMs: CACHE_TTL.physiologyBenchmark }, async (req, res) => {
  const division = Number(req.query.division);
  if (!Number.isInteger(division) || division < 1 || division > 4) {
    return res.status(400).json({ error: "Ugyldig division" });
  }
  try {
    const { data: teams, error: teamErr } = await supabase
      .from("teams").select("id").eq("division", division).eq("is_bank", false);
    if (teamErr) throw new Error(teamErr.message);
    const teamIds = (teams || []).map((t) => t.id);
    if (teamIds.length === 0) return res.json({ division, sampleSize: 0, mean: null });

    // En division kan have >1000 ryttere (Div 3 ~1460 i prod) → PostgREST capper
    // stille ved 1000. Paginer rytter-loadet (stabil .order) så snittet ikke
    // beregnes på en tavst trunkeret delmængde.
    const riderRows = await fetchAllRows(() =>
      supabase.from("riders").select("id").in("team_id", teamIds)
        .or("is_retired.is.null,is_retired.eq.false").order("id"));
    const riderIds = riderRows.map((r) => r.id);
    if (riderIds.length === 0) return res.json({ division, sampleSize: 0, mean: null });

    // Hent fysiologien i chunks: et .in() med ~1500 UUID'er ville sprænge URL-længden.
    // Hver chunk < 1000 rækker (ingen cap-trunkering), batches concat'es før snittet.
    const CHUNK = 200;
    const rows = [];
    for (let i = 0; i < riderIds.length; i += CHUNK) {
      const batch = riderIds.slice(i, i + CHUNK);
      const { data, error: physErr } = await supabase
        .from("rider_physiology_profiles")
        .select(BENCHMARK_FIELDS.join(", "))
        .in("rider_id", batch);
      if (physErr) throw new Error(physErr.message);
      rows.push(...(data || []));
    }

    res.json({ division, sampleSize: rows.length, mean: meanPhysiology(rows) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// ═══════════════════════════════════════════════════════════════════════════════
// RYTTER-HANDLINGER (#1719 fyring/buyout + #1720 kontraktforlængelse)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Manager-handlinger på en ejet rytter. Deler RiderActionModal / RiderManageActions
// på frontend (Min trup + rytter-profilen). De følger samme guard-mønster som
// POST /transfers og POST /auctions: requireAuth + marketWriteLimiter + owner-check
// + retired-check. Akademiryttere har deres EGEN release-flow (academyGraduation.js)
// og afvises af release-guarden — men #2179: kontraktforlængelse kræver IKKE
// op-/nedrykning længere, så extend-quote/extend-contract bruger en separat guard
// der IKKE ekskluderer akademi-ryttere.

// Delt guard: hent en ejet, ikke-pensioneret SENIOR-rytter (ikke-akademi).
// Bruges af release/release-quote — akademi har sit eget release-flow.
// Returnerer { rider } ved succes, eller { error: { status, body } } ved guard-fejl.
async function loadOwnedSeniorRiderForAction(req, riderId) {
  // #5568: birthdate med, så academy-demote-quote kan vælge mål-truppen.
  const { data: rider } = await supabase
    .from("riders")
    .select("id, firstname, lastname, team_id, pending_team_id, is_retired, is_academy, salary, market_value, base_value, prize_earnings_bonus, current_production_value, contract_length, contract_end_season, birthdate")
    .eq("id", riderId)
    .single();
  if (!rider || rider.team_id !== req.team.id) {
    return { error: { status: 403, body: { error: "You don't own this rider", errorCode: "rider_not_owned" } } };
  }
  if (rider.is_retired) {
    return { error: { status: 409, body: { error: "This rider has retired", errorCode: "rider_retired" } } };
  }
  if (rider.is_academy) {
    return { error: { status: 400, body: { error: "Academy riders use the academy release flow", errorCode: "rider_is_academy" } } };
  }
  return { rider };
}

// #3963: en rytter der ligger på en aktiv/udvidet auktion må ikke kunne
// fyres — se getReleaseAuctionConflict (auctionRules.js) for hvorfor. Bruges
// af BÅDE release-quote (preview) og release (selve handlingen), så UI'et
// aldrig lover en fyring den efterfølgende POST alligevel afviser.
async function assertRiderNotOnActiveAuction(riderId) {
  const conflict = getReleaseAuctionConflict({
    riderId,
    activeAuctionRiderIds: await getActiveAuctionRiderIds(supabase, [riderId]),
  });
  if (conflict) {
    return {
      error: {
        status: 409,
        body: {
          error: "This rider is currently on auction and can't be released. Wait for the auction to end first",
          errorCode: "rider_on_auction_release",
        },
      },
    };
  }
  return {};
}

// #4009: delt guard til AKADEMI-fyring — spejler loadOwnedSeniorRiderForAction,
// men kræver is_academy=true i stedet for at afvise det. Før #4009 kunne en
// akademirytter kun forlade akademiet via graduerings-vinduet (kun ryttere ≥22
// med en pending academy_graduation-row, se academyGraduation.js) — en spiller
// der ville fyre en yngre akademirytter måtte først promovere ham til senior
// (midlertidig senior-plads) og SÅ fyre. Ejer-bekræftet 20/8 (#4009): fyring
// skal virke ens for alle ryttere, ikke kun graduerede.
async function loadOwnedAcademyRiderForAction(req, riderId) {
  const { data: rider, error: riderErr } = await supabase
    .from("riders")
    .select("id, firstname, lastname, team_id, is_retired, is_academy, salary, market_value, base_value, prize_earnings_bonus, current_production_value, contract_length, contract_end_season")
    .eq("id", riderId)
    .single();
  if (riderErr) captureException(new Error(`loadOwnedAcademyRiderForAction (${riderId}): ${riderErr.message}`));
  if (!rider || rider.team_id !== req.team.id) {
    return { error: { status: 403, body: { error: "You don't own this rider", errorCode: "rider_not_owned" } } };
  }
  if (rider.is_retired) {
    return { error: { status: 409, body: { error: "This rider has retired", errorCode: "rider_retired" } } };
  }
  if (!rider.is_academy) {
    return { error: { status: 400, body: { error: "This rider isn't in your academy", errorCode: "rider_not_academy" } } };
  }
  return { rider };
}

// #2179: delt guard til kontrakt-FORLÆNGELSE — samme owner/retired-check som
// loadOwnedSeniorRiderForAction, men UDEN akademi-eksklusionen. Akademi-ryttere
// har allerede salary/contract_length/contract_end_season sat ved signing
// (academyIntake.js), og computeContractExtension() er købt-blind for is_academy —
// den genberegner udelukkende ud fra market_value/base_value/contract-felterne.
async function loadOwnedRiderForExtension(req, riderId) {
  const { data: rider } = await supabase
    .from("riders")
    // #2594: current_production_value er løn-basen for genforhandlingen.
    .select("id, firstname, lastname, team_id, is_retired, salary, market_value, base_value, prize_earnings_bonus, current_production_value, contract_length, contract_end_season")
    .eq("id", riderId)
    .single();
  if (!rider || rider.team_id !== req.team.id) {
    return { error: { status: 403, body: { error: "You don't own this rider", errorCode: "rider_not_owned" } } };
  }
  if (rider.is_retired) {
    return { error: { status: 409, body: { error: "This rider has retired", errorCode: "rider_retired" } } };
  }
  return { rider };
}

async function getActiveSeasonNumber() {
  const { data: season } = await supabase
    .from("seasons").select("number").eq("status", "active").maybeSingle();
  return season?.number ?? 1;
}

// #5568: bud-gatens akademi-gren for en ungdomsauktion. Rytteren lander i den
// ungdomstrup hans sæsonalder hører til (academyPlacementSquad, samme valg som
// finalize bruger ved akademi-fallbacken), og det er DEN trups loft der tæller.
// Før sammenlignede gaten alle akademiryttere med det gamle flade akademi-loft,
// så et hold med 8 akademiryttere blev afvist, selv om truppen havde plads.
async function youthAuctionAcademyRoom(teamId, riderId) {
  const destination = await supabase.rpc("auction_youth_squad_8034", { p_rider: riderId });
  if (!destination.error) {
    const squad = destination.data ?? "junior";
    const { data: used, error } = await supabase.rpc("count_team_squad_members", {
      p_team_id: teamId, p_squad: squad, p_exclude_rider_id: riderId,
    });
    if (error || !Number.isInteger(used)) {
      throw new Error(`youthAuctionAcademyRoom: ${error?.message ?? "invalid count"}`);
    }
    return { squad, used, max: SQUAD_CAPS[squad] };
  }
  if (!["42883", "PGRST202"].includes(destination.error.code)) {
    throw new Error(`youthAuctionAcademyRoom: ${destination.error.message}`);
  }
  const [{ data: rider, error }, seasonNumber] = await Promise.all([
    supabase.from("riders").select("birthdate").eq("id", riderId).maybeSingle(),
    getActiveSeasonNumber(),
  ]);
  if (error) throw new Error(`youthAuctionAcademyRoom: ${error.message}`);
  return youthSquadRoom(supabase, { teamId, squad: academyPlacementSquad(rider?.birthdate ?? null, seasonNumber) });
}

// #9158: a young rider on the normal market falls back to his own youth squad
// when the senior squad is full, like a youth auction (#2701). Returns the
// youth squad's room, or null when he has none (season age 23+, unknown) or the
// database does not have the #9158 function yet (the old senior-only gate then
// stays in force, matching the database trigger).
async function marketYouthAuctionRoom(teamId, riderId) {
  const destination = await supabase.rpc("auction_market_youth_squad_9158", { p_rider: riderId });
  if (destination.error) {
    if (["42883", "PGRST202"].includes(destination.error.code)) return null;
    throw new Error(`marketYouthAuctionRoom: ${destination.error.message}`);
  }
  const squad = destination.data;
  if (squad !== "u23" && squad !== "junior") return null;
  const { data: used, error } = await supabase.rpc("count_team_squad_members", {
    p_team_id: teamId, p_squad: squad, p_exclude_rider_id: riderId,
  });
  if (error || !Number.isInteger(used)) {
    throw new Error(`marketYouthAuctionRoom: ${error?.message ?? "invalid count"}`);
  }
  return { squad, used, max: SQUAD_CAPS[squad] };
}

// Youth-squad room for any auction: the youth auction's target squad, or the
// normal-market fallback above.
function auctionYouthRoom(auction, teamId) {
  return auction.is_youth
    ? youthAuctionAcademyRoom(teamId, auction.rider_id)
    : marketYouthAuctionRoom(teamId, auction.rider_id);
}

// #3143: hårdt loft på gentagne kontraktforlængelser. Uden dette kunne en
// manager spamme extend-contract og låse lav løn helt til sæson 11+ (rapporteret
// i Discord for både akademi- og senior-kontrakter). Loftet er
// currentSeason + MAX_EXTENSION_SEASONS_AHEAD — IKKE rytterens eksisterende
// contract_end_season — så gentagne kald aldrig flytter horisonten med sig.
// Delt mellem GET /extend-quote (preview) og POST /extend-contract
// (håndhævelse) så de aldrig kan komme ud af sync. Afviser eksplicit med en
// dedikeret fejlkode i stedet for at clampe stille — mest gennemsigtigt for
// spilleren. Re-pricing ved forlængelse er bevidst UDENFOR scope her (#3143).
function contractExtensionCapError(next, currentSeason) {
  const maxSeason = maxAllowedContractEndSeason(currentSeason);
  if (next.contract_end_season <= maxSeason) return null;
  return {
    status: 409,
    body: {
      error: "This rider's contract can't be extended any further right now",
      errorCode: "contract_extension_cap_reached",
      errorParams: { maxSeason },
    },
  };
}

// GET /api/riders/:id/release-quote — preview af buyout-gebyret før bekræftelse (#1719).
router.get("/riders/:id/release-quote", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedSeniorRiderForAction(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;
  const parkedIssue = getParkedRiderReleaseIssue(rider); // #6181
  if (parkedIssue) return res.status(parkedIssue.status).json(parkedIssue.body);
  const auctionGuard = await assertRiderNotOnActiveAuction(rider.id);
  if (auctionGuard.error) return res.status(auctionGuard.error.status).json(auctionGuard.error.body);
  const releaseDefer = await releaseDeferContext8153(supabase, rider.id); // #8153: null = slukket, svaret som i dag
  if (releaseDefer?.issue) return res.status(releaseDefer.issue.status).json(releaseDefer.issue.body);
  const currentSeason = await resolveContractSeasonNumber(supabase); // #7138
  const fee = computeReleaseBuyoutFee({
    salary: rider.salary,
    contractEndSeason: rider.contract_end_season,
    currentSeason,
  });
  res.json({ fee, balance: req.team.balance ?? 0, affordable: (req.team.balance ?? 0) >= fee, ...(releaseDefer ? { pendingRace: releaseDefer.pendingRace } : {}) });
});

// GET /api/riders/:id/extend-quote — preview af den genforhandlede løn + ny udløbssæson
// (#1720; #2179 akademi-ryttere tilladt uden op-/nedrykning).
router.get("/riders/:id/extend-quote", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedRiderForExtension(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;
  const currentSeason = await resolveContractSeasonNumber(supabase); // #7138: kommende sæson i pausen
  const next = computeContractExtension({ ...rider, currentSeason });
  const capError = contractExtensionCapError(next, currentSeason);
  // #3186: tælleren skal være synlig FØR spilleren handler — udregnet fra
  // rytterens NUVÆRENDE contract_end_season (ikke `next`, som allerede er én
  // forlængelse ind i fremtiden), så den matcher "hvor mange forlængelser er
  // der tilbage lige nu". Sendes med i BEGGE grene (tilladt/afvist), så
  // frontend kan vise "Extensions used: X/3" uden selv at gentage loft-formlen.
  const extensionCap = contractExtensionCapInfo(rider.contract_end_season, currentSeason);
  if (capError) {
    return res.status(capError.status).json({ ...capError.body, extensionCap });
  }
  res.json({
    currentSalary: rider.salary ?? 0,
    newSalary: next.salary,
    contract_end_season: next.contract_end_season,
    contract_length: next.contract_length,
    extensionCap,
  });
});

// GET /api/riders/:id/academy-demote-quote — preview af en akademi-demote
// (senior → ungdom) FØR bekræftelse (#3784/#3805).
//
// #3784 root cause: dialogen brugte en frontend-JS-kopi af løn-formlen
// (marketValues.projectYouthSalary) fodret med rytter-objektet fra siden der
// åbnede dialogen. På rytterprofilen (RiderStatsPage.jsx) SELECT'ede den
// aldrig current_production_value — så formlen faldt tilbage til
// BASE_VALUE_FALLBACK (1000) og viste en løn der intet havde med rytterens
// faktiske produktion at gøre (324 i den rapporterede sag), mens selve
// flyttet (demote() → demoteSalary()) regnede med den ægte, friskhentede
// current_production_value og landede et helt andet sted (5.191). Samme
// rate-tabel, samme formel — forskellen var UDELUKKENDE hvilken data den fik.
// Fix: denne route kalder LIGE PRÆCIS resolveDemoteSalary() — den samme
// funktion demote() selv bruger til at sætte den faktiske løn — på en fuldt
// frisk server-side SELECT. Ingen frontend-kopi af formlen tilbage i
// demote-stien.
//
// #4589: resolveDemoteSalary() arver en EKSISTERENDE kontrakts løn uændret
// (kun en reelt kontraktløs rytter får en frisk akademi-løn beregnet) — se
// academyTransfer.js. Denne quote-route og selve demote() deler funktionen,
// så previewet aldrig kan love en genberegning demote() ikke længere laver.
//
// #3805: samme route leverer racesCleared (kommende løb der reelt ryddes) OG
// racesOngoing (igangværende løb rytteren falder ud af uden at nogen entry
// slettes, se raceEntryCleanup.countOngoingRaceEntries) — SAMME funktioner
// demote() selv bruger, så dialogen aldrig kan love noget andet end det der
// sker.
router.get("/riders/:id/academy-demote-quote", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedSeniorRiderForAction(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;

  // #5748: flyt-dialogen viser konsekvensen for det mål manageren har VALGT
  // (?squad=junior|u23), ikke kun for den naturlige trup. Uden parameteren
  // svarer routen som før. Et ugyldigt mål afvises, så dialogen aldrig viser tal
  // for en trup moveRider() ikke kender.
  const requestedSquad = req.query.squad;
  if (requestedSquad !== undefined && requestedSquad !== "junior" && requestedSquad !== "u23") {
    return res.status(400).json({ error: "invalid_squad", errorCode: "invalid_squad" });
  }

  // #5568: dialogen viste "9 af 8", fordi den talte ALLE akademiryttere mod det
  // gamle flade loft. Nu viser den den trup rytteren faktisk rykker ned i, valgt
  // af demoteTargetSquad (samme funktion som demote() selv), og den trups loft.
  const targetSquad = demoteTargetSquad(rider, await getActiveSeasonNumber(), requestedSquad);
  const [racesCleared, racesOngoing, squadRoom] = await Promise.all([
    countFutureRaceEntries(supabase, rider.id),
    countOngoingRaceEntries(supabase, rider.id),
    youthSquadRoom(supabase, { teamId: req.team.id, squad: targetSquad }),
  ]);

  // #4582: dialogen skal SIGE at kontrakten følger med, ikke kun vise et tal der
  // tilfældigvis er uændret. Uden dette flag måtte frontend gætte ved at
  // sammenligne currentSalary og newSalary — og to ens tal kan lige så godt være
  // et sammenfald som en arvet kontrakt (en kontraktløs rytter KAN lande på sin
  // gamle løn). Flaget kommer fra hasCompleteContract(), SAMME prædikat som
  // resolveDemoteSalary() og demote() selv grener på (academyTransfer.js), på den
  // samme friske server-side SELECT — #3784-lektien udvidet fra tallet til
  // begrundelsen bag tallet. loadOwnedSeniorRiderForAction henter både
  // contract_length og contract_end_season, så prædikatet kan skelne "ingen
  // kontrakt" fra "kolonnen blev ikke hentet" (#3620).
  res.json({
    currentSalary: rider.salary ?? null,
    newSalary: resolveDemoteSalary(rider),
    keepsContract: hasCompleteContract(rider),
    racesCleared,
    racesOngoing,
    targetSquad: squadRoom.squad,
    squadUsed: squadRoom.used,
    squadMax: squadRoom.max,
  });
});

// POST /api/riders/:id/release — fyr en senior-rytter mod et buyout-gebyr (#1719).
// Gebyr trækkes via en atomisk finance-transaktion; blokeres (4xx) hvis balance < gebyr.
// Ved succes frigøres rytteren (team_id = NULL) og kontraktfelterne nulstilles.
router.post("/riders/:id/release", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedSeniorRiderForAction(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;
  // #6181: en solgt rytter, der venter på at skifte hold, er købers; han kan ikke fyres.
  const parkedIssue = getParkedRiderReleaseIssue(rider);
  if (parkedIssue) return res.status(parkedIssue.status).json(parkedIssue.body);
  const auctionGuard = await assertRiderNotOnActiveAuction(rider.id);
  if (auctionGuard.error) return res.status(auctionGuard.error.status).json(auctionGuard.error.body);
  const releaseDefer = await releaseDeferContext8153(supabase, rider.id); // #8153: null = slukket, alt som i dag
  if (releaseDefer?.issue) return res.status(releaseDefer.issue.status).json(releaseDefer.issue.body);

  const { data: season } = await supabase
    .from("seasons").select("id, number").eq("status", "active").maybeSingle();
  // #7138: fyringsgebyret regnes mod kontraktens sæson (kommende sæson i pausen).
  const currentSeason = await resolveContractSeasonNumber(supabase);
  const fee = computeReleaseBuyoutFee({
    salary: rider.salary,
    contractEndSeason: rider.contract_end_season,
    currentSeason,
  });

  const balance = req.team.balance ?? 0;
  if (balance < fee) {
    return res.status(400).json({
      error: "You can't afford the buyout fee for this rider",
      errorCode: "cannot_afford_release",
      errorParams: { fee, balance },
    });
  }
  // #6181: pengelåsen tændt => gebyret må ikke bruge penge låst i førende bud. Slukket = null.
  const releaseLockedFunds = await releaseFeeAvailableResponse6181(supabase, { teamId: req.team.id, balance, fee });
  if (releaseLockedFunds) return res.status(releaseLockedFunds.status).json(releaseLockedFunds.body);

  // #2748 · sælgeren (her: frigiveren) må ikke handle sig under løbs-minimummet
  // (MIN_RIDERS_FOR_RACE) når kontraktudløb + pensionsrisiko ved næste sæsonskifte
  // tælles med. Rytteren der frigives her ekskluderes fra risiko-tællingen (han er
  // allerede talt som "outgoing").
  const releaseTeamState = await getTeamMarketState(supabase, req.team.id);
  // #3097: hent de FAKTISKE at-risk-rytter-rækker (ikke kun et tal), så en
  // eventuel blokerings-fejl kan navngive dem — samme fetch driver både
  // tælling og fejlbesked, så de aldrig kan divergere.
  const releaseAtRiskRiders = await fetchAtRiskRiders(supabase, req.team.id, currentSeason, {
    excludeRiderIds: [rider.id],
  });
  releaseTeamState.at_risk_count = releaseAtRiskRiders.length;
  const releaseMarketGateApplied = await applySellerOutgoingAuctions6181(supabase, releaseTeamState, rider.id, { seasonNumber: currentSeason }); // #6181 PR 5

  const releaseRiskViolation = getSquadRiskViolation(releaseTeamState, { outgoingCount: 1 + (releaseDefer ? await countPendingReleasesForTeam(supabase, req.team.id, { excludeRiderIds: releaseAtRiskRiders.map((r) => r.id) }) : 0) + (releaseMarketGateApplied ? 0 : await countSellerAuctionOutgoing(supabase, req.team.id, { skipRiderIds: [rider.id, ...releaseAtRiskRiders.map((r) => r.id)] })) }); // #2176: only fallback when M3 did not count it
  if (releaseRiskViolation) {
    return res.status(409).json({
      error: `You can't drop below ${releaseRiskViolation.minRiders} riders once contract expiry and retirement risk at the next season change are counted`,
      errorCode: "cannot_release_squad_risk",
      errorParams: buildAtRiskErrorParams(releaseRiskViolation, releaseAtRiskRiders),
    });
  }

  // Frigør rytteren først (concurrency-guard: kun hvis stadig på vores hold) — så
  // vi ikke debiterer gebyret for en rytter en parallel handel allerede flyttede.
  const releaseFeePayment2176 = {
    teamId: req.team.id,
    delta: -fee,
    payload: {
      type: "transfer_out",
      amount: -fee,
      description: `Released ${rider.firstname} ${rider.lastname} (buyout fee)`,
      metadata: {
        code: "tx.riderRelease",
        params: { riderName: `${rider.firstname} ${rider.lastname}` },
      },
      season_id: season?.id ?? null,
      actor_type: FINANCE_ACTOR_TYPE.API,
      actor_id: req.user.id,
      source_path: "api.riders.release",
      reason_code: FINANCE_REASON.RIDER_RELEASE_BUYOUT,
      related_entity_type: FINANCE_RELATED_ENTITY.TRANSFER,
      related_entity_id: rider.id,
    },
  };
  if (releaseDefer?.pendingRace) { // #8153: rytteren koerer et etapeloeb -> bestil; gebyret nu, holdskiftet efter sidste etape
    const ordered = await orderPendingRelease(supabase, { riderId: rider.id, teamId: req.team.id, race: releaseDefer.pendingRace, fee, feePayload: releaseFeePayment2176.payload, orderedBy: req.user.id, atRiskRiders: releaseAtRiskRiders, riderName: `${rider.firstname} ${rider.lastname}` });
    if (ordered.error) return res.status(ordered.error.status).json(ordered.error.body);
    invalidateNamespace("riders");
    return res.json(ordered.data);
  }
  const lockedRelease = await releaseRiderUnderTeamLock(supabase, { riderId: rider.id, teamId: req.team.id, atRiskRiders: releaseAtRiskRiders, marketBeta: await isMarketAtomicPayments2176(supabase), fee, feePayload: releaseFeePayment2176.payload }); // #2176: under holdlåsen, slukket = null
  if (lockedRelease?.error) return res.status(lockedRelease.error.status).json(lockedRelease.error.body);
  const { data: released } = lockedRelease ?? await supabase
    .from("riders")
    .update({
      team_id: null,
      pending_team_id: null,
      salary: null,
      contract_length: null,
      contract_end_season: null,
      acquired_at: null,
    })
    .eq("id", rider.id)
    .eq("team_id", req.team.id)
    .is("pending_team_id", null) // #6181: et salg, der parkerede ham imens, vinder
    .select("id");
  if (!released || released.length === 0) {
    return res.status(409).json({ error: "This rider is no longer on your team", errorCode: "rider_state_changed" });
  }

  // Træk gebyret (kun hvis > 0 — en gratis-kontrakt koster intet). Atomisk RPC.
  if (fee > 0 && !lockedRelease?.paymentHandled) {
    await incrementBalanceWithAudit(supabase, releaseFeePayment2176);
  }

  // Luk evt. aktive transfer-listings for den frigjorte rytter (zombie-guard).
  await supabase
    .from("transfer_listings")
    .update({ status: "withdrawn" })
    .eq("rider_id", rider.id)
    .in("status", ["open", "negotiating"]);

  invalidateNamespace("riders");
  res.json({ success: true, fee, riderId: rider.id });
});

// GET /api/riders/:id/academy-release-quote — preview af buyout-gebyret for en
// AKADEMI-fyring, før bekræftelse (#4009). Samme gebyr-formel som senior-release
// (computeReleaseBuyoutFee — købt-blind for is_academy, regner udelukkende ud
// fra salary/contract_end_season) — fyring skal koste det samme uanset hvor
// rytteren står, ellers ville "promovér, fyr, spar gebyret" blive den nye
// workaround i stedet for "promovér for overhovedet at kunne fyre".
router.get("/riders/:id/academy-release-quote", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedAcademyRiderForAction(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;
  // #3963/#4048: samme delte auktions-guard som senior-release-quote — en
  // rytter der lige er sat på (graduerings-)auktion via academy/graduate
  // action=sell forbliver is_academy=true indtil auktionens finalization, så
  // den samme entity ellers ville matche her.
  const auctionGuard = await assertRiderNotOnActiveAuction(rider.id);
  if (auctionGuard.error) return res.status(auctionGuard.error.status).json(auctionGuard.error.body);
  const currentSeason = await resolveContractSeasonNumber(supabase); // #7138
  const fee = computeReleaseBuyoutFee({
    salary: rider.salary,
    contractEndSeason: rider.contract_end_season,
    currentSeason,
  });
  res.json({ fee, balance: req.team.balance ?? 0, affordable: (req.team.balance ?? 0) >= fee });
});

// POST /api/riders/:id/academy-release — fyr en AKADEMI-rytter mod samme
// buyout-gebyr som senior-release (#4009, ejer-ja 20/8: "det synes jeg man skal
// kunne på alle ryttere"). Før dette kunne en akademirytter KUN forlade
// akademiet via graduerings-vinduet (academy/graduate, kun ryttere ≥22 med en
// pending academy_graduation-row) — workaround var promote-til-senior → fyr,
// hvilket midlertidigt brugte en senior-plads for en rytter manageren slet
// ikke ville beholde.
//
// #3963/#4048-bevidst: en rytter der lige er sat på (graduerings-)auktion via
// academy/graduate action=sell forbliver is_academy=true indtil auktionens
// finalization — samme entity denne rute ellers ville matche. #4048 (merget
// 20/8, timet lige før denne PR) tilføjede assertRiderNotOnActiveAuction til
// senior-release EFTER at en spiller fyrede en rytter midt i sin egen aktive
// auktion og endte som fantom-selv-byder på ham; samme delte guard genbruges
// her i stedet for at duplikere logikken.
router.post("/riders/:id/academy-release", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedAcademyRiderForAction(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;

  const auctionGuard = await assertRiderNotOnActiveAuction(rider.id);
  if (auctionGuard.error) return res.status(auctionGuard.error.status).json(auctionGuard.error.body);

  const { data: season, error: seasonErr } = await supabase
    .from("seasons").select("id, number").eq("status", "active").maybeSingle();
  if (seasonErr) captureException(new Error(`academy-release season lookup (${rider.id}): ${seasonErr.message}`));
  // #7138: fyringsgebyret regnes mod kontraktens sæson (kommende sæson i pausen).
  const currentSeason = await resolveContractSeasonNumber(supabase);
  const fee = computeReleaseBuyoutFee({
    salary: rider.salary,
    contractEndSeason: rider.contract_end_season,
    currentSeason,
  });

  const balance = req.team.balance ?? 0;
  if (balance < fee) {
    return res.status(400).json({
      error: "You can't afford the buyout fee for this rider",
      errorCode: "cannot_afford_release",
      errorParams: { fee, balance },
    });
  }
  // #6181: samme disponibel-saldo-gate som senior-fyringen. Slukket = null.
  const academyLockedFunds = await releaseFeeAvailableResponse6181(supabase, { teamId: req.team.id, balance, fee });
  if (academyLockedFunds) return res.status(academyLockedFunds.status).json(academyLockedFunds.body);

  // Frigør rytteren først (concurrency-guard: kun hvis stadig på vores hold og
  // stadig i akademiet — spejler senior-release), samme fulde kontrakt-nulstilling
  // (inkl. pending_team_id/acquired_at) som resolveGraduation's release-gren
  // IKKE nulstiller (den antager en allerede-afklaret ejerstatus) men senior-
  // release gør — mest forsigtige valg her.
  const academyReleaseFeePayment2176 = {
    teamId: req.team.id,
    delta: -fee,
    payload: {
      type: "transfer_out",
      amount: -fee,
      description: `Released ${rider.firstname} ${rider.lastname} (academy buyout fee)`,
      metadata: {
        code: "tx.riderRelease",
        params: { riderName: `${rider.firstname} ${rider.lastname}` },
      },
      season_id: season?.id ?? null,
      actor_type: FINANCE_ACTOR_TYPE.API,
      actor_id: req.user.id,
      source_path: "api.academy.release",
      reason_code: FINANCE_REASON.RIDER_RELEASE_BUYOUT,
      related_entity_type: FINANCE_RELATED_ENTITY.TRANSFER,
      related_entity_id: rider.id,
    },
  };
  const lockedAcademyRelease = await releaseRiderUnderTeamLock(supabase, { riderId: rider.id, teamId: req.team.id, academy: true, marketBeta: await isMarketAtomicPayments2176(supabase), fee, feePayload: academyReleaseFeePayment2176.payload });
  if (lockedAcademyRelease?.error) return res.status(lockedAcademyRelease.error.status).json(lockedAcademyRelease.error.body);
  const { data: released, error: releaseErr } = lockedAcademyRelease ?? await supabase
    .from("riders")
    .update({
      team_id: null,
      pending_team_id: null,
      is_academy: false,
      salary: null,
      contract_length: null,
      contract_end_season: null,
      acquired_at: null,
    })
    .eq("id", rider.id)
    .eq("team_id", req.team.id)
    .eq("is_academy", true)
    .select("id");
  if (releaseErr) {
    captureException(new Error(`academy-release update (${rider.id}): ${releaseErr.message}`));
    return res.status(500).json({ error: "Something went wrong releasing this rider" });
  }
  if (!released || released.length === 0) {
    return res.status(409).json({ error: "This rider is no longer in your academy", errorCode: "rider_state_changed" });
  }

  if (fee > 0 && !lockedAcademyRelease?.paymentHandled) {
    await incrementBalanceWithAudit(supabase, academyReleaseFeePayment2176);
  }

  // #1906 defense-in-depth (samme mønster som academyGraduation.js's release):
  // ryd fremtidige race_entries så en tidligere demote/promote-tur ikke
  // efterlader en ghost-entry for en rytter der ikke længere er på holdet.
  await clearFutureRaceEntriesSafe({ supabase, riderId: rider.id, label: "academy_manual_release" });
  // #7284: luk rytterens aabne transfer_listings. Pengene er allerede taget, saa en fejl giver ikke 500.
  try {
    await closeTransferListingsForRiders(supabase, [rider.id], "withdrawn");
  } catch (err) {
    captureException(new Error(`academy-release close listings (${rider.id}): ${err.message}`));
  }

  // Best-effort: rytteren kan have en PENDING academy_graduation-row (aldrede
  // ud, stadig i override-vinduet) — resolvér den så academyGraduationSweep
  // ikke senere forsøger at auto-resolve en rytter der allerede er frigjort
  // (samme klasse fejl som resolvePendingGraduationOnSale, #2793). Må ALDRIG
  // vælte selve fyringen — pengene/statusskiftet er allerede gennemført, så en
  // fejl her logges og sluges bevidst (best-effort, samme mønster som
  // resolvePendingGraduationOnSale i academyGraduation.js).
  try {
    // #4484: scopet til den pending række — et opslag på team_id+rider_id alene
    // rammer flere rækker for en rytter med akademi-ophold over to sæsoner, og
    // maybeSingle() svarede da med en fejl der læste som "ingen række".
    const grad = await findPendingGraduation(supabase, { teamId: req.team.id, riderId: rider.id });
    if (grad) {
      await supabase.from("academy_graduation") // best-effort
        .update({ status: "released", resolved_at: new Date().toISOString() })
        .eq("id", grad.id);
    }
  } catch (err) {
    // best-effort: se docblok ovenfor — må ALDRIG vælte selve fyringen.
    console.error(`academy-release: resolve pending graduation failed (${rider.id}):`, err.message);
  }

  invalidateNamespace("riders");
  res.json({ success: true, fee, riderId: rider.id });
});

// POST /api/riders/:id/extend-contract — forlæng kontrakten 1 sæson og genforhandl
// lønnen fra rytterens aktuelle markedsværdi (#1720). Ingen pengebevægelse — kun
// kontraktfelterne opdateres. Returnerer den nye løn så frontend kan vise den.
// #2179: virker nu også direkte på akademi-ryttere — ingen op-/nedrykning krævet.
router.post("/riders/:id/extend-contract", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const result = await loadOwnedRiderForExtension(req, req.params.id);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  const { rider } = result;

  const currentSeason = await resolveContractSeasonNumber(supabase); // #7138: kommende sæson i pausen
  const next = computeContractExtension({ ...rider, currentSeason });

  // #3143: hårdt loft — afvis eksplicit i stedet for at clampe stille (se
  // contractExtensionCapError ovenfor for begrundelsen). #3186: extensionCap
  // sendes med selv her (samme shape som extend-quote), så et evt. race — POST
  // ramte loftet selvom en tidligere hentet quote sagde "tilladt" — stadig
  // giver frontend et frisk tal at vise i stedet for kun fejlteksten.
  const capError = contractExtensionCapError(next, currentSeason);
  if (capError) {
    return res.status(capError.status).json({
      ...capError.body,
      extensionCap: contractExtensionCapInfo(rider.contract_end_season, currentSeason),
    });
  }

  // #2237 · Lag 2 (salary cap) håndhæves nu også her — den eneste manager-initierede
  // løn-forøgelses-vej udenom transfer/auktion (som allerede er dækket af assertSigningAllowed).
  const capBlock = await assertSalaryIncreaseAllowed({
    supabase,
    teamId: req.team.id,
    oldSalary: rider.salary,
    newSalary: next.salary,
  });
  if (capBlock) {
    return res.status(403).json({ error: capBlock.reason, code: capBlock.code, layer: capBlock.layer });
  }

  const { data: updated } = await supabase
    .from("riders")
    .update({
      salary: next.salary,
      contract_length: next.contract_length,
      contract_end_season: next.contract_end_season,
    })
    .eq("id", rider.id)
    .eq("team_id", req.team.id)
    .select("id");
  if (!updated || updated.length === 0) {
    return res.status(409).json({ error: "This rider is no longer on your team", errorCode: "rider_state_changed" });
  }

  invalidateNamespace("riders");
  res.json({
    success: true,
    newSalary: next.salary,
    contract_end_season: next.contract_end_season,
    contract_length: next.contract_length,
    // #3186: den friske tæller efter selve forlængelsen — matcher extend-quote's
    // shape, så et evt. fremtidigt umiddelbart UI-opdatering ikke kræver et ekstra kald.
    extensionCap: contractExtensionCapInfo(next.contract_end_season, currentSeason),
  });
});

// #6855: forlæng flere kontrakter ad gangen ({ items: [{ riderId, seasons }] }).
// Samme regler som extend-contract ovenfor; logikken bor i contractBatchExtension.js.
async function sendBatchExtension(req, res, run, label) {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const result = await run({ supabase, teamId: req.team.id, body: req.body });
    if (result.writeError) captureException(new Error(`${label} (${req.team.id}): ${result.writeError.message}`));
    if (result.status === 200 && run === applyBatchExtension) invalidateNamespace("riders");
    return res.status(result.status).json(result.body);
  } catch (err) {
    captureException(err);
    return res.status(500).json({ error: "Something went wrong extending these contracts" });
  }
}
router.post("/riders/extend-contracts/quote", requireAuth, presencePulseLimiter, (req, res) => sendBatchExtension(req, res, quoteBatchExtension, "extend-contracts quote"));
router.post("/riders/extend-contracts", requireAuth, marketWriteLimiter, (req, res) => sendBatchExtension(req, res, applyBatchExtension, "extend-contracts"));

// ═══════════════════════════════════════════════════════════════════════════════
// SCOUTING (#1138 — progression L1: skjult potentiale, begrænset kapacitet)
// ═══════════════════════════════════════════════════════════════════════════════

// Hjælper: hent aktiv sæson-id + holdets scout-state (ledger → slots + niveauer).
async function loadScoutState(teamId) {
  const { data: season } = await supabase
    .from("seasons").select("id").eq("status", "active").maybeSingle();
  const activeSeasonId = season?.id ?? null;
  const { data: rows, error } = await supabase
    .from("scout_actions").select("rider_id, season_id").eq("team_id", teamId);
  if (error) throw new Error(error.message);
  return { activeSeasonId, state: deriveScoutState(rows, activeSeasonId) };
}

// GET /api/scouting/me — holdets scout-state: slots (total/used/remaining),
// maxLevel og per-rytter niveau. Frontend bruger niveauet til at beregne
// estimat-bredden (display-lag v1).
router.get("/scouting/me", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const [{ state }, scoutSystemEnabled] = await Promise.all([
      loadScoutState(req.team.id),
      isScoutSystemEnabled(req),
    ]);
    // #2244: mens job-modellen er 'on' rapporteres den ved siden af den gamle
    // slots-state (slots-tal er da uændrede/historiske — job-modellen er sandheden).
    const jobModel = scoutSystemEnabled ? await getScoutState(req.team.id, supabase) : null;
    res.json({ ...state, teamId: req.team.id, scoutSystemEnabled, ...(jobModel ? { jobModel } : {}) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/scouting/sort-riders — the browser sends the public IDs matched
// by its normal filters. Only the ordered page IDs leave the scoring path.
router.post("/scouting/sort-riders", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { riderIds, page, pageSize, direction } = req.body ?? {};
  if (!Array.isArray(riderIds) || riderIds.length > 100_000
    || !riderIds.every((id) => typeof id === "string" && UUID_RE.test(id))
    || !Number.isSafeInteger(page) || page < 1 || page > 100_000
    || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50
    || !["asc", "desc"].includes(direction)) {
    return res.status(400).json({ error: "invalid_sort_request" });
  }
  try {
    if (!await isPotentialEstimateOn(req)) return res.status(409).json({ error: "sort_unavailable" });
    const result = await sortScoutedRiderPage(supabase, {
      teamId: req.team.id,
      riderIds: riderIds.map((id) => id.toLowerCase()),
      page, pageSize, ascending: direction === "asc",
    });
    res.set("Cache-Control", "private, no-store");
    return res.json(result);
  } catch (err) {
    captureException(err);
    return res.status(500).json({ error: "rider_sort_failed" });
  }
});

// POST /api/scouting/estimates — viewer-maskerede potentiale-estimater (#1162).
// Body: { riderIds: [uuid, ...] } (max 500). Returnerer pr. rytter det maskerede
// { lo, hi, exact, level } beregnet SERVER-SIDE fra (sand potentiale + viewerens
// scout-niveau + per-manager seed) — den rå riders.potentiale sendes aldrig.
// Egne ryttere + fuldt scoutede er eksakte (lo == hi). Rytter uden potentiale → null.
// VIGTIGT: skal være registreret FØR POST /scouting/:riderId (ellers fanges
// "estimates" som riderId).
router.post("/scouting/estimates", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const ids = Array.isArray(req.body?.riderIds)
    ? [...new Set(req.body.riderIds.filter((id) => typeof id === "string" && id))]
    : [];
  if (ids.length === 0) return res.json({ teamId: req.team.id, maxLevel: SCOUTING_CONFIG.maxLevel, estimates: {} });
  if (ids.length > 500) return res.status(400).json({ error: "too_many_riders", max: 500 });
  try {
    if (await isPotentialEstimateOn(req)) {
      const [views, formerSteps] = await Promise.all([
        buildEstimatesFromViews(supabase, { teamId: req.team.id, riderIds: ids }),
        loadFormerRiderSteps(supabase, { teamId: req.team.id, riderIds: ids }), // #7455
      ]);
      const estimates = applyFormerRiderStepsToEstimates(views, formerSteps);
      return res.json({ teamId: req.team.id, maxLevel: SCOUTING_CONFIG.maxLevel, estimates });
    }
    // #2454: `ability_caps` hentes nu med. Uden dem kunne POTENTIEL RATING slet
    // ikke beregnes for tabel- og kort-fladerne — de fik kun stjerne-enheder, og
    // rating-point-båndet fandtes udelukkende på de to enkelt-rytter-endpoints.
    // Caps forlader stadig ALDRIG serveren (#1162): kun det maskerede bånd gør.
    // #3014 · ids kan have op til 500 rytter-ids (grænsen ovenfor) — 500 UUID'er
    // ≈ 18,5 KB, over PostgRESTs ~16 KB URL-længde-cap. Chunket via fetchAllRowsChunkedIn.
    // #3854 A2: præcisionen følger spejderen bag det seneste kig, samme regel som
    // /riders/:id/scouting-report. Slukket kontakt: holdets stærkeste for alle.
    const [{ state }, reportScouts, riders, abilityRows, seasonNumber, prognosisXp] = await Promise.all([
      loadScoutState(req.team.id),
      loadReportScoutsForRiders(req.team.id, ids, supabase),
      fetchAllRowsChunkedIn(ids, (chunk) => supabase
        .from("riders").select("id, potentiale, birthdate, team_id, is_academy, primary_type, secondary_type").in("id", chunk).order("id")),
      fetchAllRowsChunkedIn(ids, (chunk) => supabase
        .from("rider_derived_abilities").select("*").in("rider_id", chunk).order("rider_id")),
      getActiveSeasonNumber(),
      loadEstimateDevelopmentXp(supabase), // #6110 F1: null = prognosen som foer
    ]);
    const abilitiesByRider = new Map((abilityRows ?? []).map((row) => [row.rider_id, row]));
    const academyPrognoses = await loadAcademyPrognoses(supabase, {
      enabled: (riders ?? []).some((r) => r.team_id === req.team.id && r.is_academy)
        && await isAcademyKnowledgeEnabled(supabase), teamId: req.team.id,
      riders: riders ?? [], abilitiesByRider, seasonNumber, scout: reportScouts.fallback, developmentXp: prognosisXp,
    });
    // #3213: holdets ægte spejder driver rest-båndets gulv (#2244) — uden den
    // faldt beregningen tavst tilbage til DEFAULT_SCOUT for alle hold.
    const currentYear = new Date().getFullYear();
    const estimates = {};
    for (const rider of riders ?? []) {
      if (academyPrognoses.has(rider.id)) {
        estimates[rider.id] = academyEstimate(academyPrognoses.get(rider.id));
        continue;
      }
      const level = state.levels[rider.id] ?? 0;
      // #3854 (ejer 4/12, valg A): egne ryttere vurderes altid af den stærkeste spejder.
      const scout = reportScouts.scoutFor(rider.id, { own: rider.team_id != null && rider.team_id === req.team.id });
      const estimate = buildScoutEstimate(rider, level, req.team.id, SCOUTING_CONFIG, currentYear, scout);
      // #2454/#3746: potentiel prognose for rytterens EGEN rolle, i rating-point
      // og som bånd. Beregnes med præcis samme funktion som Scouting-fanens kort
      // bruger, så de to flader ikke kan vise forskellige bånd for samme rytter.
      // Skjulte estimater (ikke-egen, uscoutet) får INTET bånd — ellers ville
      // #1543's skjulning være omgået via en ny kanal.
      if (estimate && !estimate.hidden && rider.primary_type) {
        const ab = abilitiesByRider.get(rider.id);
        if (ab) {
          // Egne ryttere ses altid på maxLevel — samme regel som buildScoutEstimate.
          const isOwn = rider.team_id != null && rider.team_id === req.team.id;
          const age = ageForSeason(rider.birthdate, seasonNumber);
          const bands = buildTypePrognosisBands({
            nowAbilities: ab,
            age,
            primaryType: rider.primary_type,
            secondaryType: rider.secondary_type,
            potentiale: rider.potentiale,
            level: isOwn ? SCOUTING_CONFIG.maxLevel : level,
            riderId: rider.id,
            teamId: req.team.id,
            scout,
            developmentXp: prognosisXp,
          });
          // #6853: én regel for hvilken rolle der vises (potentialDisplayBand.js).
          const band = displayPotentialBand(bands, rider.primary_type);
          if (band && band.progLo != null) {
            estimate.role = band.key;
            // #6853: klienten viser typeboksen ved tallet.
            estimate.bestRole = true;
            estimate.now = band.now;
            // #3746: `ceil` er en ALIAS for prognose-båndet (samme tal som `prog`)
            // — kun for at holde ældre klient-kald kompatible. Kilden er ikke
            // længere et loft; se `prog` for det navn der matcher betydningen.
            estimate.ceil = { lo: band.progLo, hi: band.progHi };
            estimate.prog = { lo: band.progLo, hi: band.progHi };
            // Overgangs-designet (ejer 18/8): rollens loft vises VED SIDEN AF
            // prognosen, så det gamle tal ikke opleves som slettet. Rå værdi er
            // OK her — loftet er rolle+alder-bestemt, ikke rytter-hemmeligt
            // (se roleCeilRating/buildTypePrognosisBands i scoutingReport.js).
            estimate.loft = band.loft ?? null;
            // #4039: forbi-peak-flaget klienten dæmper loft-visningen med (samme
            // aldringskilde som /development-projection's pastPeak, pastPeakView.js, #2645). Loftet
            // selv forbliver ABSOLUT (ejer-beslutning 20/8) — flaget ændrer kun
            // hvordan det FORKLARES, ikke tallet.
            estimate.pastPeak = pastPeakFromAging(age, agingCfgForXp(prognosisXp)); // #7947
          }
        }
      }
      estimates[rider.id] = estimate;
    }
    res.json({ teamId: req.team.id, maxLevel: state.maxLevel, estimates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══ Overgangs-panelet (trin 7-udrulningen, ejer-design 18/8) ════════════════
// "Udviklingsvisningen er lagt om" — engangspanel på dashboardet efter loft-
// backfillen (#3803). FØR-tallet kommer fra backup-tabellen som backfillen
// fylder inden den skriver (database/2026-08-16-3746-recompute-ability-caps.sql)
// — panelet er altså KUN aktivt når backfillen faktisk har kørt for holdets
// ryttere; før da findes der ingen overgang at forklare, og responsen er
// { active: false } uden fejl (samme gælder hvis tabellen slet ikke findes,
// 42P01). Dismiss er server-persisteret pr. hold (#2439-mønsteret:
// sessionStorage nulstiller sig selv, localStorage følger ikke spilleren på
// tværs af devices); manglende kolonne (42703) er graceful indtil migrationen
// er applied.
const DEV_TRANSITION_BACKUP_TABLE = "rider_caps_3746_backup_20260816";
// #6935: slået fra. FØR-tallet (august-backup) blev blandet med dagens alder/type,
// så panelet kunne vise forkerte før/nu-tal. Rigtig løsning designes bagefter.
const DEV_TRANSITION_PANEL_ENABLED = false;
router.get("/development/transition", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  if (!DEV_TRANSITION_PANEL_ENABLED) return res.json({ active: false });
  try {
    // schema-columns-ok: kolonnen tilføjes af database/2026-08-18-3746-dev-
    // transition-dismiss.sql (applies post-merge under #2642); 42703-graceful indtil da
    const { data: teamRow, error: teamErr } = await supabase
      .from("teams").select("dev_transition_dismissed_at").eq("id", req.team.id).maybeSingle();
    if (teamErr && teamErr.code !== "42703") throw new Error(`teams (transition dismiss): ${teamErr.message}`);
    if (teamRow?.dev_transition_dismissed_at) return res.json({ active: false, dismissed: true });

    const { data: riders, error: rErr } = await supabase
      .from("riders")
      // pagination-safe: ét holds trup er bounded af rostergrænsen (~30 ryttere)
      .select("id, potentiale, firstname, lastname, birthdate, primary_type, secondary_type")
      .eq("team_id", req.team.id);
    if (rErr) throw new Error(`riders (transition): ${rErr.message}`);
    const ids = (riders ?? []).map((r) => r.id);
    if (!ids.length) return res.json({ active: false });

    const { data: backupRows, error: bErr } = await supabase
      .from(DEV_TRANSITION_BACKUP_TABLE)
      .select("rider_id, ability_caps_before, captured_at")
      .in("rider_id", ids);
    if (bErr) {
      // 42P01 = tabellen findes ikke (rå SQL-kode); PGRST205 = PostgREST's
      // schema-cache kender den ikke (det REST-laget reelt svarer). Begge
      // betyder "backfillen er ikke kørt endnu" — panelet er bare inaktivt.
      if (bErr.code === "42P01" || bErr.code === "PGRST205") return res.json({ active: false });
      throw new Error(`caps backup (transition): ${bErr.message}`);
    }
    if (!backupRows?.length) return res.json({ active: false });

    const [{ data: abilityRows, error: abErr }, seasonNumber, scout, prognosisXp] = await Promise.all([
      supabase.from("rider_derived_abilities").select("*").in("rider_id", ids),
      getActiveSeasonNumber(),
      loadScout(req.team.id, supabase),
      loadEstimateDevelopmentXp(supabase), // #6110 F1
    ]);
    if (abErr) throw new Error(`rider_derived_abilities (transition): ${abErr.message}`);

    const beforeById = new Map(backupRows.map((b) => [b.rider_id, b]));
    const abilitiesByRider = new Map((abilityRows ?? []).map((row) => [row.rider_id, row]));
    let capturedAt = null;
    const rows = [];
    for (const rider of riders) {
      const before = beforeById.get(rider.id);
      const ab = abilitiesByRider.get(rider.id);
      if (!before || !ab || !rider.primary_type) continue;
      const age = ageForSeason(rider.birthdate, seasonNumber);
      const rating = ratingFromAbilities(ab, rider.primary_type);
      // FØR = rating-vægtet loft over de gemte caps — præcis det tal den gamle
      // visning kredsede om. NU = det flade rolle-loft (samme formel som
      // backfillen skriver). Prognosen er den NYE information ved siden af.
      const loftFoer = ratingFromAbilities(before.ability_caps_before ?? {}, rider.primary_type);
      const loftNu = roleCeilRating({ age, primaryType: rider.primary_type, secondaryType: rider.secondary_type });
      const bands = buildTypePrognosisBands({
        nowAbilities: ab, age,
        primaryType: rider.primary_type, secondaryType: rider.secondary_type,
        potentiale: rider.potentiale,
        level: SCOUTING_CONFIG.maxLevel, riderId: rider.id, teamId: req.team.id, scout, developmentXp: prognosisXp,
      });
      const band = bands.find((x) => x.key === rider.primary_type) ?? null;
      if (before.captured_at && (!capturedAt || before.captured_at > capturedAt)) capturedAt = before.captured_at;
      rows.push({
        riderId: rider.id,
        name: `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim(),
        rating: rating == null ? null : Math.round(rating),
        loftFoer: loftFoer == null ? null : Math.round(loftFoer),
        loftNu,
        prog: band && band.progLo != null ? { lo: band.progLo, hi: band.progHi } : null,
      });
    }
    if (!rows.length) return res.json({ active: false });
    rows.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    const up = rows.filter((r) => r.loftFoer != null && r.loftNu != null && r.loftNu > r.loftFoer).length;
    const down = rows.filter((r) => r.loftFoer != null && r.loftNu != null && r.loftNu < r.loftFoer).length;
    res.json({ active: true, capturedAt, up, down, total: rows.length, rows });
  } catch (err) {
    captureException(err, { tags: { route: "/development/transition" } });
    res.status(500).json({ error: err.message });
  }
});

router.post("/development/transition/dismiss", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const { error } = await supabase
      .from("teams")
      .update({ dev_transition_dismissed_at: new Date().toISOString() })
      .eq("id", req.team.id);
    if (error && error.code !== "42703") throw new Error(`teams (transition dismiss): ${error.message}`);
    res.json({ ok: true });
  } catch (err) {
    captureException(err, { tags: { route: "/development/transition/dismiss" } });
    res.status(500).json({ error: err.message });
  }
});

// #2244 Fase 3 — job-model kill-switch (samme semantik som race_engine_v2_enabled:
// et binært on/off, IKKE en beta-gate). Mens 'off' fungerer de gamle slots-endpoints
// uændret; når 'on' erstattes POST /scouting/:riderId (slots) af job-modellen, og
// GET /scouting/me rapporterer job-model-state ved siden af slots-state.
// A4b-mønster (#2220): admin-preview før flip — gate = flag 'on' ELLER requester
// er admin, så ejeren kan teste end-to-end i prod mens spillere stadig ser slots.
async function isScoutSystemEnabled(req = null) {
  const stage = await readFlagStage(supabase, "scout_system_enabled");
  if (evaluateFlagStage(stage)) return true;
  if (req) return await isViewerAdmin(req);
  return false;
}

async function resolveActiveSeasonId() {
  const { data: season } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
  return season?.id ?? null;
}

// GET /api/scouting/central — job-model-state for Scouting-central (#2244):
// spejder, aktive opgaver, afsluttede opgaver (shortlist-feed for missioner).
// Ingen potentiale-reads her — getScoutState returnerer kun assignment-rækker
// (rider_id-referencer + resultat-metadata), aldrig rå riders.potentiale.
router.get("/scouting/central", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    if (!(await isScoutSystemEnabled(req))) return res.status(403).json({ error: "scout_system_disabled" });
    // #9160: en ledig spejder tager næste opgave i køen, FØR staten læses, så
    // siden viser den startede opgave som aktiv med det samme.
    const queueEnabled = await isScoutQueueEnabled(supabase);
    // Opus-dom 7/12 (fund 4): en fejl i køen må aldrig vælte siden; sweepet prøver igen.
    if (queueEnabled) {
      try {
        await promoteScoutQueue({ teamId: req.team.id, supabase });
      } catch (err) {
        console.error("[scouting/central] scout queue promotion failed:", err?.message ?? err);
        captureException(err);
      }
    }
    const state = await getScoutState(req.team.id, supabase);
    const [queue, queueMax] = queueEnabled
      ? await Promise.all([loadQueue(req.team.id, supabase), queueMaxFor(req.team.id, supabase)])
      : [[], 0];
    res.json({ teamId: req.team.id, ...state, queueEnabled, queue, queueMax });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/scouting/assignments — start en målrettet opgave eller mission.
// Body: { kind: 'target', riderId } | { kind: 'mission', criteria }.
router.post("/scouting/assignments", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const kind = req.body?.kind;
  try {
    if (!(await isScoutSystemEnabled(req))) return res.status(403).json({ error: "scout_system_disabled" });
    const seasonId = await resolveActiveSeasonId();
    if (!seasonId) return res.status(409).json({ error: "no_active_season" });

    let result;
    if (kind === "target") {
      const riderId = req.body?.riderId;
      if (!riderId) return res.status(400).json({ error: "riderId required" });
      // Opus-dom 7/12 (fund 5): et ugyldigt id er en 400, ikke en FK-fejl (500).
      if (!isUuid(riderId)) return res.status(400).json({ error: "invalid_rider" });
      result = await startTargetAssignment({ teamId: req.team.id, riderId, seasonId }, supabase);
    } else if (kind === "mission") {
      const criteria = req.body?.criteria;
      if (!criteria?.scope) return res.status(400).json({ error: "criteria.scope required" });
      // Opus-dom 7/12 (fund 5): kun kendte felter (scope, value, targetPool) går videre.
      const clean = sanitizeMissionCriteria(criteria);
      if (!clean) return res.status(400).json({ error: "invalid_criteria" });
      result = await startMission({ teamId: req.team.id, criteria: clean, seasonId }, supabase);
    } else {
      return res.status(400).json({ error: "invalid_kind" });
    }

    // #9160: alle spejdere optaget → læg opgaven i kø, hvis spilleren bad om det
    // (body.queue) og kontakten er tændt. Betaling sker først ved start.
    if (!result.ok && result.error === "capacity" && req.body?.queue === true && await isScoutQueueEnabled(supabase)) {
      // Ejer 7/12: 5 i kø, 25 med Pro.
      const queueMax = await queueMaxFor(req.team.id, supabase);
      const queued = await enqueueScoutJob({ teamId: req.team.id, kind, riderId: req.body?.riderId ?? null, criteria: sanitizeMissionCriteria(req.body?.criteria), queueMax }, supabase);
      if (!queued.ok) return res.status(409).json(queued);
      return res.json({ ok: true, queued: true, item: queued.item });
    }
    if (!result.ok) return res.status(409).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/scouting/queue/:id/remove — fjern en ventende opgave (koster intet).
router.post("/scouting/queue/:id/remove", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    if (!(await isScoutSystemEnabled(req))) return res.status(403).json({ error: "scout_system_disabled" });
    if (!(await isScoutQueueEnabled(supabase))) return res.status(403).json({ error: "scout_queue_disabled" });
    const result = await removeQueued({ teamId: req.team.id, id: req.params.id }, supabase);
    if (!result.ok) return res.status(404).json(result);
    res.json(result);
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/scouting/queue/:id/move — flyt en ventende opgave op/ned. Body: { dir: 'up'|'down' }.
router.post("/scouting/queue/:id/move", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    if (!(await isScoutSystemEnabled(req))) return res.status(403).json({ error: "scout_system_disabled" });
    if (!(await isScoutQueueEnabled(supabase))) return res.status(403).json({ error: "scout_queue_disabled" });
    const result = await moveQueued({ teamId: req.team.id, id: req.params.id, dir: req.body?.dir }, supabase);
    if (!result.ok) return res.status(result.error === "not_found" ? 404 : 400).json(result);
    res.json(result);
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/scouting/assignments/:id/cancel — annullér en aktiv opgave. Ingen
// refusion v1 (spec-beslutning).
router.post("/scouting/assignments/:id/cancel", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    if (!(await isScoutSystemEnabled(req))) return res.status(403).json({ error: "scout_system_disabled" });
    const result = await cancelAssignment({ teamId: req.team.id, assignmentId: req.params.id }, supabase);
    if (!result.ok) return res.status(404).json(result);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/scouting/:riderId — brug ét scout-slot på en rytter (indsnævrer
// estimatet ét niveau). Håndhæver slot-kapacitet + maxLevel. Idempotens er
// bevidst FRA: hver handling forbruger et slot (det er ressource-mekanikken).
// #2244: gated bag scout_system_enabled kill-switch — når job-modellen er 'on'
// er slots-modellen afløst; denne route returnerer 410 og henviser til
// POST /scouting/assignments.
router.post("/scouting/:riderId", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const riderId = req.params.riderId;
  try {
    if (await isScoutSystemEnabled(req)) {
      return res.status(410).json({
        error: "slots_model_retired",
        message: "Scouting is now a job-based system — use POST /api/scouting/assignments.",
      });
    }
    const [{ activeSeasonId, state }, scout] = await Promise.all([
      loadScoutState(req.team.id),
      loadScout(req.team.id, supabase),
    ]);
    if (!activeSeasonId) return res.status(409).json({ error: "No active season" });

    // Rytteren skal findes (og ikke være ens egen — egne ryttere vises eksakt).
    const { data: rider } = await supabase
      .from("riders").select("id, team_id, potentiale, birthdate").eq("id", riderId).maybeSingle();
    if (!rider) return res.status(404).json({ error: "Rider not found" });
    if (rider.team_id && rider.team_id === req.team.id) {
      return res.status(400).json({ error: "own_rider", message: "Own riders are already fully known." });
    }

    const currentLevel = state.levels[riderId] ?? 0;
    const guard = canScout(currentLevel, state.slots.remaining);
    if (!guard.ok) return res.status(409).json({ error: guard.reason });

    const { error: insErr } = await supabase
      .from("scout_actions")
      .insert({ team_id: req.team.id, rider_id: riderId, season_id: activeSeasonId });
    if (insErr) throw new Error(insErr.message);
    await recordScoutLooks({ supabase, teamId: req.team.id, riderIds: [riderId] }); // #7685: flag-gated, kaster aldrig

    // Returnér frisk state + nyt maskeret estimat (#1162) så UI'et kan opdatere
    // slots, niveau og stjerne-range uden ekstra round-trip.
    const { state: next } = await loadScoutState(req.team.id);
    const nextLevel = next.levels[riderId] ?? 0;
    const currentYear = new Date().getFullYear();
    res.json({
      ok: true,
      riderId,
      level: nextLevel,
      slots: next.slots,
      maxLevel: next.maxLevel,
      estimate: buildScoutEstimate(rider, nextLevel, req.team.id, SCOUTING_CONFIG, currentYear, scout),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/scouting-report — fuld scouting-rapport (#1543 Fase 1).
// Viewer-maskeret: stjerne-bånd + per-ryttertype loft-BÅND + deterministisk
// verdict. Rå potentiale/ability_caps forlader ALDRIG serveren (#1162) — kun
// bånd fra buildScoutEstimate/buildTypeCeilingBands. Level 0 + ikke-egen →
// { hidden: true } (samme kontrakt som POST /scouting/estimates).
//
// #3334: rapporten viser nu sin KILDE (`scout` + `generatedAt`) — hvilken af
// holdets egne scouts der pt. driver bånd-præcisionen, og hvornår den blev
// beregnet. Ingen ny potentiale-lækage (#2798): `scout` beskriver KUN viewer-
// holdets egen ansatte (samme felter som ScoutingCentralPage.ScoutCard/
// StaffProfilePage allerede viser), aldrig noget om måls skjulte potentiale —
// rapporten er ALTID live-beregnet (ingen snapshot gemmes), så "hvornår" er
// serverens nu-tidspunkt, ikke et cachet genererings-tidspunkt.
router.get("/riders/:id/scouting-report", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const [{ state }, reportScouts, { data: rider, error }] = await Promise.all([
      loadScoutState(req.team.id),
      loadReportScoutsForRiders(req.team.id, [req.params.id], supabase), // #3854 A2
      supabase
        .from("riders")
        // #3345: valuation_type med — predictBaseValue nedenfor læser den FØR
        // primary_type (frosset værdisætning, se riderValuation.js).
        // #3746: secondary_type med — prognose-båndet fremskriver begge roller.
        .select("id, team_id, potentiale, is_academy, birthdate, primary_type, secondary_type, valuation_type, market_value")
        .eq("id", req.params.id)
        .maybeSingle(),
    ]);
    if (error) throw new Error(error.message);
    if (!rider) return res.status(404).json({ error: "Rider not found" });

    const own = rider.team_id != null && rider.team_id === req.team.id;
    // #3854 (ejer 4/12, valg A): egne ryttere vurderes altid af den stærkeste spejder;
    // andres ryttere af spejderen bag seneste kig (kun med kontakten tændt).
    const scout = reportScouts.scoutFor(rider.id, { own });
    const scoutMeta = {
      isDefault: scout.isDefault !== false,
      name: scout.isDefault === false ? scout.name : null,
      tier: scout.isDefault === false ? scout.tier ?? null : null,
      overall: scout.overall ?? null,
      hiredAt: scout.isDefault === false ? scout.hiredAt ?? null : null,
    };
    const generatedAt = new Date().toISOString();

    const level = own ? state.maxLevel : (state.levels[rider.id] ?? 0);
    if (await isPotentialEstimateOn(req)) {
      return res.json(await withFormerRiderDecay(supabase, req.team.id, rider, own, await buildScoutingReportFromView(supabase, { // #7455
        teamId: req.team.id, rider, own, level, maxLevel: state.maxLevel, looks: state.levels[rider.id] ?? 0,
        age: ageForSeason(rider.birthdate, await getActiveSeasonNumber()), scout: scoutMeta, generatedAt,
        bandScout: scout, loadDevelopmentXp: () => loadEstimateDevelopmentXp(supabase), // #6110: prognose pr. ryttertype
      })));
    }
    if (!own && level <= 0) {
      return res.json({ hidden: true, level: 0, maxLevel: state.maxLevel, own: false });
    }

    const { data: ab, error: abErr } = await supabase
      .from("rider_derived_abilities").select("*").eq("rider_id", rider.id).maybeSingle();
    if (abErr) throw new Error(abErr.message);

    const prognosisXp = await loadEstimateDevelopmentXp(supabase); // #6110 F1: null = prognosen som foer
    const academyPrognoses = await loadAcademyPrognoses(supabase, {
      enabled: own && rider.is_academy && await isAcademyKnowledgeEnabled(supabase), teamId: req.team.id,
      riders: [rider], abilitiesByRider: new Map([[rider.id, ab]]),
      seasonNumber: await getActiveSeasonNumber(), scout, developmentXp: prognosisXp,
    });
    const academyPrognosis = academyPrognoses.get(rider.id);
    if (academyPrognosis) {
      const types = academyPrognosis.stage === "final" ? academyPrognosis.types : null;
      return res.json({
        own: true,
        ...academyEstimate(academyPrognosis),
        ...(types?.length ? { types, primaryKey: rider.primary_type } : {}),
      });
    }

    const currentYear = new Date().getFullYear();
    const stars = buildScoutEstimate(rider, level, req.team.id, SCOUTING_CONFIG, currentYear, scout);
    const starsMasked = stars && !stars.hidden ? { lo: stars.lo, hi: stars.hi } : null;

    // Data-gap (#2001-backfill dækker aktive ryttere, men vær defensiv): uden
    // evner kan prognose-bånd ikke beregnes — rapporten degraderer til stjerner alene.
    let types = [];
    let verdict = null;
    if (ab && rider.birthdate) {
      const seasonNumber = await getActiveSeasonNumber();
      const age = ageForSeason(rider.birthdate, seasonNumber);
      // #3746: prognose-bånd afløser loft-båndet — `buildTypePrognosisBands`
      // fremskriver rytterens NUVÆRENDE evner mod peak-alderen under det
      // scoutede potentiale-interval (bias + halvbredde, se scoutingReport.js).
      types = buildTypePrognosisBands({
        nowAbilities: ab, age, primaryType: rider.primary_type, secondaryType: rider.secondary_type,
        potentiale: rider.potentiale, level, riderId: rider.id, teamId: req.team.id, scout, developmentXp: prognosisXp,
      }).map((t) => ({
        ...t,
        // #3746: `ceilLo/ceilHi` er en ALIAS for prognose-båndet (kompatibilitet
        // med ældre klient-kald der stadig læser ceil-navnet) — samme tal som
        // `progLo/progHi`. Kilden er ikke længere et loft.
        ceilLo: t.progLo, ceilHi: t.progHi,
      }));
      const best = types.reduce((a, b) => (b.now > a.now ? b : a), types[0]);
      const bestProg = types.reduce(
        (a, b) => ((b.progLo + b.progHi) > (a.progLo + a.progHi) ? b : a), types[0],
      );
      // #6853: rollen hvis potentiale står som rapportens store tal. Samme regel
      // som tabellerne (potentialDisplayBand.js).
      const displayKey = bestPotentialBand(types, rider.primary_type)?.key ?? null;
      // Forventet værdi fra SYNLIGE evner (ingen potentiale-input → ingen lækage).
      // #2594: v4 kræver alder (sæson-forankret); potentiale strippes EKSPLICIT så
      // det maskerede "expected"-tal ikke lækker skjult potentiale via NPV'en.
      let expected = null;
      const scoutValuationModel = await getValuationModel();
      if (scoutValuationModel) {
        try {
          expected = predictBaseValue(
            { ...rider, potentiale: undefined, age },
            ab,
            scoutValuationModel
          );
        } catch (err) {
          captureException(err);
        }
      }
      verdict = buildVerdict({
        age, own, level, maxLevel: state.maxLevel,
        bestNow: best.now,
        bestCeilMid: (bestProg.progLo + bestProg.progHi) / 2,
      });
      // #3666: kalibreringen er VÆK. `types` sendes nu i visnings-opskriftens egen
      // enhed — samme enhed som evne-tallene og som alt andet i appen. Det var
      // kalibreringen der gjorde dette ene kort til den ene flade med en anden
      // skala end resten (spec §1.1). Ingen ændring af ability_caps/type/potentiale.
      //
      // #3671: `precision` fortæller sandheden om hvad næste scout-niveau
      // faktisk køber. Uden den kan hverken knappen eller teksten vide om
      // spilleren betaler 1.000 CZ$ for en målbar indsnævring eller for ingenting.
      return res.json({
        level, maxLevel: state.maxLevel, own,
        primaryKey: rider.primary_type ?? null,
        ...(displayKey ? { displayKey } : {}),
        stars: starsMasked, types, verdict,
        precision: scoutPrecisionInfo(level, state.maxLevel, scout),
        value: expected != null ? { market: rider.market_value, expected } : null,
        capsMissing: false,
        // #4039: samme forbi-peak-flag som /scouting/estimates — loftet er
        // rytterens, ikke pr. rolle, så det sidder på top-niveau af rapporten.
        pastPeak: pastPeakFromAging(age, agingCfgForXp(prognosisXp)), // #7947
        scout: scoutMeta, generatedAt,
      });
    }
    res.json({
      level, maxLevel: state.maxLevel, own,
      stars: starsMasked, types, verdict, value: null, capsMissing: true,
      scout: scoutMeta, generatedAt,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/riders/:id/development-projection — fuzzy loft-projektion til Udvikling-
// fanen (#2100). Bygger KUN på allerede-publicerede størrelser: nu-rating + det
// maskerede loft-bånd (buildTypeCeilingBands, #1543/#1162) + den OFFENTLIGE alderskurve
// → projektionen tilføjer INGEN ny information og kan ikke inverteres til potentiale.
// Rå potentiale/ability_caps forlader ALDRIG serveren (samme kontrakt som scouting-
// report; ingen potentiale-SELECT her). Level 0 + ikke-egen → { hidden: true }.
router.get("/riders/:id/development-projection", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const [{ state }, scout, { data: rider, error }] = await Promise.all([
      loadScoutState(req.team.id),
      loadScout(req.team.id, supabase),
      supabase
        .from("riders")
        .select("id, team_id, is_academy, birthdate, primary_type")
        .eq("id", req.params.id)
        .maybeSingle(),
    ]);
    if (error) throw new Error(error.message);
    if (!rider) return res.status(404).json({ error: "Rider not found" });

    const own = rider.team_id != null && rider.team_id === req.team.id;
    const level = own ? state.maxLevel : (state.levels[rider.id] ?? 0);
    if (await isPotentialEstimateOn(req)) {
      return res.json(await withFormerRiderDecay(supabase, req.team.id, rider, own, await buildProjectionFromView(supabase, {
        teamId: req.team.id, rider, own, level, maxLevel: state.maxLevel,
        age: scoutBandAge(rider.birthdate, await resolveScoutBandSeasonNumber(supabase)),
      })));
    }
    if (own && rider.is_academy && await isAcademyKnowledgeEnabled(supabase)) {
      return res.json({ own: true, capsMissing: true });
    }
    if (!own && level <= 0) {
      return res.json({ hidden: true, level: 0, maxLevel: state.maxLevel, own: false });
    }

    const { data: ab, error: abErr } = await supabase
      .from("rider_derived_abilities").select("*").eq("rider_id", rider.id).maybeSingle();
    if (abErr) throw new Error(abErr.message);

    // Uden caps eller alder kan loft-bånd/projektion ikke beregnes — degradér ærligt
    // (frontend viser den registrerede kurve uden projektions-lag).
    const caps = ab?.ability_caps && typeof ab.ability_caps === "object" ? ab.ability_caps : null;
    // #6700: saesonalder (SSOT), ikke kalenderaar; saesonpausen haandteres i resolveren.
    const age = scoutBandAge(rider.birthdate, await resolveScoutBandSeasonNumber(supabase));
    if (!caps || !ab || age == null) {
      return res.json({ level, maxLevel: state.maxLevel, own, capsMissing: true });
    }

    const bands = buildTypeCeilingBands({
      nowAbilities: ab, caps, level, riderId: rider.id, teamId: req.team.id, scout,
    });
    // Projektionen tegnes på den fremhævede primærlinje: rytterens primærtype hvis kendt,
    // ellers den højest-ratede type nu (samme valg som frontendens pickChartTypeKeys).
    const primaryRow = bands.find((b) => b.key === rider.primary_type)
      ?? bands.reduce((a, b) => (b.now > a.now ? b : a), bands[0]);
    const projInput = {
      now: primaryRow.now, ceilLo: primaryRow.ceilLo, ceilHi: primaryRow.ceilHi, age,
    };

    return res.json({
      level, maxLevel: state.maxLevel, own, capsMissing: false,
      primaryKey: primaryRow.key,
      now: primaryRow.now,
      ceil: { lo: primaryRow.ceilLo, hi: primaryRow.ceilHi },
      band: projectCeilingBand({ ...projInput, seasons: DISPLAY_SEASONS }),
      timing: ceilingTiming(projInput),
      pastPeak: pastPeakFromAging(age, await loadPastPeakAging(supabase)), // #7947: som motoren
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// TRÆNING (#1163 — progression L2 teaser: sæson-granulær træningsfokus)
// ═══════════════════════════════════════════════════════════════════════════════

// #3762: ÉN indgang for alt der skriver en træningsplan. Fladen sender den nye
// form { dayType, session }; det gamle { focus, intensity } accepteres stadig,
// men LEGALISERES gennem normalizeProgram i stedet for at blive skrevet råt.
//
// Hvorfor legalisere frem for at afvise: en spiller med et cachet bundle skal
// ikke få en 400 midt i en session. Og hvorfor overhovedet: 623 planer i prod
// stod på fokus + hvile, hvor motoren gav 0 vækst — den skrivning skal ikke
// kunne ske igen, uanset hvilken klient der forsøger.
//
//   body          : request-body
//   previousFocus : rytterens hidtidige fokus (bevares hen over en hviledag)
// Returnerer { ok, focus, intensity } eller { ok:false, reason }.
// #7947: `effort` kommer fra effortForWrite; undefined (ikke sendt / kontakten off) = som i dag.
function resolveTrainingWrite(body, previousFocus = null, catalogV3 = false, effort = undefined) {
  const { dayType, session, focus, intensity } = body ?? {};
  if (dayType != null) {
    const out = programForChoice({ dayType, session: session ?? null, previousFocus, catalogV3, effort: effort ?? null, effortLevels: effort !== undefined });
    return out.ok ? { ok: true, focus: out.focus, intensity: out.intensity } : { ok: false, reason: out.reason };
  }
  if (!isValidFocus(focus) && !(catalogV3 && isV3OnlySession(focus))) return { ok: false, reason: "invalid_focus" };
  if (!isValidIntensity(intensity)) return { ok: false, reason: "invalid_intensity" };
  const normalized = normalizeProgram({ focus, intensity }, { catalogV3 });
  return { ok: true, focus: normalized.focus, intensity: normalized.intensity };
}

// #5319: flaget training_catalog_v3 slaas KUN op naar skrivningen roerer en v3-session.
// Ellers er stien bit-identisk med foer, ogsaa uden ekstra opslag.
async function catalogV3ForTrainingWrite(req, previousFocus = null) {
  const body = req.body ?? {};
  if (![body.session, body.focus, previousFocus].some(isV3OnlySession)) return false;
  return isTrainingCatalogV3EnabledForViewer(supabase, () => isViewerBetaTester(req));
}

// Hjælper: hent aktiv sæson (id + number) + holdets træningsstate (ledger → slots + planer).
async function loadTrainingState(teamId) {
  const { data: season } = await supabase
    .from("seasons").select("id, number").eq("status", "active").maybeSingle();
  const activeSeasonId = season?.id ?? null;
  const activeSeasonNumber = season?.number ?? null;
  const { data: rows, error } = await supabase
    .from("training_plans").select("rider_id, season_id, focus, intensity").eq("team_id", teamId);
  if (error) throw new Error(error.message);
  return { activeSeasonId, activeSeasonNumber, state: deriveTrainingState(rows, activeSeasonId) };
}

// GET /api/training/me — holdets træningsstate: slots (total/used/remaining),
// gyldige fokus/intensiteter og per-rytter aktiv plan (kun den aktive sæson).
// #1305-udvidelse: + enabled-flag, todayRun, per-rytter condition+risk+progress.
router.get("/training/me", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const teamId = req.team.id;
    const [
      { activeSeasonId, state }, isBetaTester, stage, raceDayDevelopmentStage, trainingScoreStage,
      mobileTableStage, dailyReceiptStage, decisionCardStage, effortLevelsOn,
    ] = await Promise.all([
      loadTrainingState(teamId),
      isViewerBetaTester(req),
      readFlagStage(supabase, DAILY_TRAINING_FLAG_KEY),
      readFlagStage(supabase, RACE_DAY_DEVELOPMENT_FLAG_KEY),
      // #4851: gater KUN visningen. Motoren skriver rider_training_scores
      // uanset flaget, saa der er historik den dag det taendes.
      readFlagStage(supabase, TRAINING_SCORE_VISIBLE_FLAG_KEY),
      // #3643 (ejer 19/9): gater KUN telefonens visning. Stadie `beta` ⇒ beta-
      // testere ser den nye tabel, alle andre den gamle. Desktop er uberoert.
      readFlagStage(supabase, TRAINING_MOBILE_TABLE_FLAG_KEY),
      readFlagStage(supabase, TRAINING_DAILY_RECEIPT_FLAG_KEY),
      readFlagStage(supabase, TRAINING_DECISION_FLAG_KEY), // #6110 S26
      // #8541: Let/Mellem/Haard. Klienten (profilens Traening-fane, I dag R5) laeser feltet
      // `effortLevels`; det blev aldrig sendt, saa fladerne stod paa de gamle ord med
      // kontakten taendt i prod. Binaert flag, samme opslag som motoren og api-skrivningen.
      isTrainingEffortLevelsEnabled(supabase),
    ]);
    // #6811 P2: et parkeret hold traener ikke (POST svarer 409 team_parked), saa
    // gaten staar lukket her ogsaa: fladen viser "sat paa pause".
    const parked = req.team.parked_at != null;
    const enabled = !parked && evaluateFlagStage(stage, { isBetaTester });
    // #3459 V3 / #4375: racingToday-feltet (trænings-UI'ets løbsdags-badge) leveres
    // KUN når løbsdags-UDVIKLINGEN er on for brugeren. Badgen beskriver præcis D1+D2
    // ("rytteren racer i dag, derfor er dagens pas løbet"), og de to hænger på
    // race_day_development_enabled, IKKE race_day_engine_enabled, som efter #4277
    // kun styrer D3 (recovery-konstanter) + D4 (AI-hold). Samme gate som
    // dailyTrainingEngine.js's raceDayDevelopmentOn, så UI og motor ikke kan komme
    // ud af sync igen. Flag off = feltet udelades helt, ikke bare tomt.
    const raceDayDevelopmentOn = evaluateFlagStage(raceDayDevelopmentStage, { isBetaTester });
    const trainingScoreOn = evaluateFlagStage(trainingScoreStage, { isBetaTester });
    // #3643: en BAR boolean (ikke et udeladt felt som racingToday/trainingScore).
    // Feltet vælger mellem TO visninger der begge findes, så klienten skal kunne
    // se forskel på "gammel visning" og "svar uden flag-felt" — begge er false,
    // og det er med vilje: fail-safe er den visning der står i prod i dag.
    const mobileTable = evaluateFlagStage(mobileTableStage, { isBetaTester });
    const dailyReceiptEnabled = evaluateFlagStage(dailyReceiptStage, { isBetaTester });
    const decisionCard = evaluateFlagStage(decisionCardStage, { isBetaTester }); // #6110 S26: bar boolean

    // Hent ryttere for holdet (ikke-pensionerede) for at bygge condition/progress maps.
    // secondary_type: #3195 — trainability-signalet skal kende BEGGE anlægs-
    // retninger (se focusTrainability-kommentaren i training.js), ellers
    // mislabeles ryttere hvis sekundære type reelt løfter loftet på et fokus.
    const { data: riders } = await supabase
      .from("riders")
      .select("id, primary_type, secondary_type")
      .eq("team_id", teamId)
      .eq("is_retired", false);
    const riderIds = (riders ?? []).map((r) => r.id);

    // #1974/#3195: coarse trainability-signal pr. rytter+fokus, udledt af BEGGE
    // typer (primær+sekundær) via focusTrainability (ingen caps/potentiale-TAL
    // eksponeres — server-hidden per #1162).
    // #1894: smart_default_focus leveres SAMME sted — frontend genberegner ALDRIG
    // type→fokus-reglen selv, den er backend-only (smartDefaultFocus i training.js).
    const trainability = {};
    const smartDefaultFocusByRider = {};
    const primaryTypeByRider = new Map();
    // #5319: signalet foelger samme katalog som viewerens vaelger (v3 kun naar flaget er aabent).
    const viewerCatalogV3 = await isTrainingCatalogV3EnabledForViewer(supabase, () => isViewerBetaTester(req));
    const trainabilityFocuses = viewerCatalogV3 ? V3_TRAINING_FOCUSES : undefined;
    for (const rider of riders ?? []) {
      trainability[rider.id] = focusTrainability(rider.primary_type ?? null, rider.secondary_type ?? null, undefined, trainabilityFocuses);
      // #5319: samme standardfokus som motoren træner (v3: tt/gc på itt_long, ikke Tærskel).
      smartDefaultFocusByRider[rider.id] = smartDefaultSession(rider, { catalogV3: viewerCatalogV3 }).focus;
      primaryTypeByRider.set(rider.id, rider.primary_type ?? null);
    }

    // Today's run-row + condition + progress + holdets ugerytme (#1895 PR 1) —
    // batched (max 5 ekstra queries mod DB).
    const todayDate = copenhagenDateString(new Date());
    // #4851: 30-dages-vinduet profilkortet aggregerer over. Samme kalenderdags-
    // akse som tick_date (Europe/Copenhagen, CALENDAR_RULES §0).
    const trainingScoreSince = copenhagenDateString(
      new Date(Date.now() - TRAINING_SCORE_VIEW.windowDays * 86_400_000),
    );
    // #6490 trin b2: med kontakten tændt kommer rytterne fra kvitteringerne (samme rækker og kolonner).
    const historyFromTicks = activeSeasonId ? await isTrainingHistoryFromTicksEnabled(supabase) : false;
    const [
      todayRunResult, conditionResult, progressResult, weekPlanResult, racingToday, scoreResult, fatigueStreaks, trainingXp,
    ] = await Promise.all([
      activeSeasonId
        ? fetchAllRows(() => (historyFromTicks
            ? supabase.rpc(TRAINING_HISTORY_RUNS_RPC, { p_team_id: teamId, p_since: todayDate })
            : supabase.from("training_day_runs"))
            // #5915: all date activities feed the receipt; keep latestRun for old clients.
            .select("id, season_id, squad, game_day, executed_by, bonus_applied, report, tick_date, created_at")
            .eq("team_id", teamId)
            .eq("tick_date", todayDate)
            .or(`season_id.eq.${activeSeasonId},season_id.is.null`)
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })).then(data => ({ data }))
        : Promise.resolve({ data: [] }),
      riderIds.length
        ? (async () => {
            // #5462: `injury_race_days_left` med, saa traeningsfladen kan skrive
            // "tilbage om N loebsdage" uden selv at kende divisions-aksen. NULL
            // indtil `training_tick_per_race_day` er on — saa falder fladen tilbage
            // til kalenderdage praecis som i dag.
            // schema-columns-ok: injury_race_days_left tilfoejes af
            // database/2026-09-21-5462-injury-race-days.sql, applied post-merge.
            const withRaceDays = await supabase
              .from("rider_condition")
              .select("rider_id, form, fatigue, injured_until, injury_cause, injury_race_days_left")
              .in("rider_id", riderIds);
            // 42703 (ukendt kolonne) i deploy-vinduet foer auto-migrate.yml har koert
            // (#2642, ~3 min): fald tilbage til selecten uden kolonnen, saa
            // form/traethed/skade ikke staar tomt for alle spillere imens.
            if (withRaceDays.error?.code !== "42703") return withRaceDays;
            return supabase
              .from("rider_condition")
              .select("rider_id, form, fatigue, injured_until, injury_cause")
              .in("rider_id", riderIds);
          })()
        : Promise.resolve({ data: [] }),
      riderIds.length
        ? supabase
            .from("rider_derived_abilities")
            .select("*")
            .in("rider_id", riderIds)
        : Promise.resolve({ data: [] }),
      // #1895: holdets rytme (rider_id NULL) + pr-rytter-overrides (rider_id sat)
      // hentes i ét kald, splittes herunder — PR 2 tilføjer riderWeekPlans.
      supabase
        .from("training_week_plans")
        .select("rider_id, days")
        .eq("team_id", teamId),
      // #3459 V3 / #4375: kun query'et når raceDayDevelopmentOn (bit-identisk med
      // før #3459 når flag off - ingen ekstra DB-kald). Selve loaderen er fail-safe
      // (returnerer {} ved fejl), så den kan indgå direkte i Promise.all uden
      // try/catch her.
      raceDayDevelopmentOn ? loadRacingTodayByRider(supabase, teamId, riderIds, new Date()) : Promise.resolve({}),
      // #4851: traeningsscoren, KUN naar visningen er on for brugeren (flag off
      // ⇒ ingen ekstra DB-kald, samme moenster som racingToday ovenfor).
      // team_id-filteret matcher RLS-politikkens egen noegle og rammer
      // idx_rider_training_scores_team_date.
      // PAGINERET: 38 ryttere (30 senior + 8 akademi) x 31 kalenderdage er
      // ~1.180 raekker, OVER PostgRESTs 1.000-raekkers-cap — og historiske
      // raekker fra solgte ryttere bliver liggende under det gamle hold
      // (team_id fryses ved skrivningen), saa tallet vokser kun. Uden
      // paginering ville svaret blive TAVST afkortet og kurven vise et
      // ufuldstaendigt vindue uden et eneste signal om at data manglede.
      // `id` som sekundaer, UNIK sortering: fetchAllRows kraever en stabil
      // raekkefoelge paa tvaers af sider.
      trainingScoreOn && riderIds.length
        ? fetchAllRows(() => supabase
          .from("rider_training_scores")
          .select("id, rider_id, season_id, tick_date, game_day, score, session, was_race_day, contributions")
          .eq("team_id", teamId)
          .gte("tick_date", trainingScoreSince)
          .order("tick_date", { ascending: false })
          .order("id", { ascending: true })).then((data) => ({ data }))
        : Promise.resolve({ data: [] }),
      // #6110 S26: "Dage 70+" til holdtabellen, kun med flaget on (fail-safe, null ved fejl).
      decisionCard ? loadFatigueStreaks(supabase, { riderIds, seasonId: activeSeasonId }) : Promise.resolve(null),
      loadEstimateDevelopmentXp(supabase), // #6110: XP i dag? null = som foer
    ]);

    if (todayRunResult.error) throw new Error(todayRunResult.error.message);
    // #7982: the receipt follows the order the sessions were saved (settled_at); read-only, best-effort.
    const { todayRuns, todayRun } = trainingRunResponse(await attachReceiptSaveOrder7982({ supabase, teamId, runs: todayRunResult.data }));
    const weekPlanRows = weekPlanResult.data ?? [];
    const weekPlan = weekPlanRows.find((r) => r.rider_id == null)?.days ?? null;
    // #1895 PR 2: kun holdets EGNE ryttere — weekPlanRows er allerede scoped til
    // req.team.id (eq("team_id", teamId) ovenfor), så ingen ekstra ejerskabsfiltrering
    // nødvendig her.
    const riderWeekPlans = {};
    for (const row of weekPlanRows) {
      if (row.rider_id != null) riderWeekPlans[row.rider_id] = row.days;
    }

    // Byg condition-map: rider_id → { form, fatigue, injured_until, risk }
    // risk = injuryRisk med planlagt intensitet for dagen.
    const condition = {};
    // #7801: med fatigue_now_7801 er fatigue tallet lige nu, og fatigue_at_start skønnet ved
    // næste etape. Slukket = null og felterne præcis som i dag.
    const fatigueOutlook = await fatigueOutlookForTeam({
      supabase, team: req.team, seasonId: activeSeasonId, conditions: conditionResult.data,
      // #7801: fejlede evneopslaget, læser trætheden selv evnerne frem for standard-restitution.
      abilityByRider: progressResult.error ? null : new Map((progressResult.data ?? []).map((r) => [r.rider_id, r])),
    });
    for (const row of conditionResult.data ?? []) {
      const plan = state.plans[row.rider_id] ?? null;
      const program = resolveProgram(plan, primaryTypeByRider.get(row.rider_id) ?? null);
      const outlook = fatigueOutlook?.get(row.rider_id) ?? null;
      const fatigue = outlook ? outlook.fatigue : row.fatigue;
      // #8054: ukendt træthed lige nu ("—") giver ingen skadesrisiko frem for risikoen ved 0.
      // Fladerne tåler null (højrisiko-markering og dagens beslutning springer rytteren over).
      const risk = outlook && fatigue == null
        ? null
        : injuryRisk({ intensity: program.intensity, fatigue: Number(fatigue ?? 0) });
      condition[row.rider_id] = {
        form: outlook?.form ?? row.form,
        fatigue,
        ...(outlook ? { fatigue_at_start: outlook.fatigueAtStart ?? null } : {}),
        ...(outlook?.fatigueAtStartIsForecast ? { fatigue_at_start_is_forecast: true } : {}),
        injured_until: row.injured_until ?? null,
        // #5462: resterende LOEBSDAGE inkl. i dag. null = skaden ejes af
        // kalenderdagen (flag off, eller skrevet foer flippet).
        injury_race_days_left: row.injury_race_days_left ?? null,
        // #7412: skadechippen forklarer aarsagen (race_crash / training_overload / illness).
        injury_cause: row.injury_cause ?? null,
        risk,
      };
    }

    // Byg progress-map: #2578 lofter og #6110 "x af y XP" under XP (trainingProgressView.js).
    const { progress, capped, xpBar } = trainingProgressView(progressResult.data, trainingXp);

    // #4847: knappens aabne-tilstand ("Koer dagens traening nu"). Feltet udelades
    // HELT naar `training_tick_per_race_day` er off — samme kontrakt som racingToday
    // nedenfor, saa ingen consumer kan forveksle "flag off" med "dagen er ikke lukket".
    const raceDayTickOn = await isTrainingTickPerRaceDayEnabled(supabase, { isBetaTester });
    let dayClose = null;
    if (raceDayTickOn) {
      const windowOpen = trainingWindowOpen(new Date());
      const close = parked ? { closed: false, reason: "team_parked", gameDays: [] } : windowOpen && activeSeasonId
        ? await resolveDayCloseStatus({
          supabase, seasonId: activeSeasonId, now: new Date(),
          divisionId: req.team.league_division_id ?? null,
        })
        : { closed: false, reason: windowOpen ? "no_active_season" : "before_window", gameDays: [] };
      dayClose = {
        open: close.closed,
        reason: close.reason,
        // SAMME transformation som POST /training/run-today: et hold uden
        // division faar [null] (ÉT kalenderdags-tick), ikke hele bestandens
        // loebsdage. Fladen maa ikke love noget andet end knappen koerer.
        gameDays: teamGameDaysFromDayClose({
          teamDivisionId: req.team.league_division_id ?? null,
          gameDays: close.gameDays,
        }),
        opensAtHour: TRAINING_SWEEP_FROM_HOUR,
      };
    }

    res.json({
      ...state, teamId, enabled, betaTester: isBetaTester, todayRun, todayRuns, condition, progress, capped,
      ...(xpBar ? { xp_bar: xpBar } : {}),
      trainability, smartDefaultFocus: smartDefaultFocusByRider, weekPlan, riderWeekPlans,
      ...(dayClose ? { dayClose } : {}),
      // #3643: true ⇒ telefonen tegner den nye løbsdags-tabel; false ⇒ den
      // mobil-visning der står i prod i dag. Se trainingMobileTableFlag.js.
      mobileTable,
      decisionCard,
      // #8541: udelades HELT med kontakten off (klienten kraever `=== true`), saa svaret er som foer.
      ...(effortLevelsOn === true ? { effortLevels: true } : {}),
      ...(fatigueStreaks ? { fatigueDays70: fatigueStreaks } : {}),
      dailyReceiptEnabled,
      // #3459 V3: feltet udelades HELT (ikke bare {}) når flaget er off — spejler
      // hvordan andre gated felter i denne response håndteres, ingen ny consumer
      // kan skelne "flag off" fra "ingen data" på et felt der ikke findes.
      ...(raceDayDevelopmentOn ? { racingToday } : {}),
      // #4851: samme "udelad HELT naar flaget er off"-kontrakt som racingToday.
      // Formen er { <rider_id>: { today, todayIsRaceDay, spark[], avg, best,
      // days, contributions } } — se buildTrainingScoreView.
      ...(trainingScoreOn
        ? { trainingScore: buildTrainingScoreView(scoreResult?.data ?? [], { today: todayDate }) }
        : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/training/run-today — den frivillige knap.
//
// TO STIER, afgjort af `training_tick_per_race_day`:
//
//   `training_tick_per_race_day` OFF, med `daily_training_enabled` ON — den gamle
//     kalenderdags-sti (#1305): ét tick på tick_date,
//     hverken season_id, game_day eller squad skrives.
//
//   flag ON (#4847, ejer 15/9, TRAINING_RULES.md §13.3 beslutning 3) — "Kør dagens
//     træning nu": knappen ÅBNER først når dagens sidste løb er lukket — PRÆCIS
//     samme betingelse som cron-sweepen (kl. 20 dansk tid + ingen åben finalization).
//     Den kører holdets EGNE løbsdage for i dag, i stigende rækkefølge, og er
//     idempotent via mutexen: anden gang giver 409 already_trained_today.
//
// BONUS (#4847 B3, ejer-go 6/9): manager-klik gav TIDLIGERE +25 % (cfg.bonusMult) —
// fjernet FRA SELVE MOTOREN (dailyTraining.js), ikke kun fra løbsdags-stien. Begge
// stier her trænes derfor nu ens; `bonus_applied` i training_day_runs er en legacy/
// audit-kolonne (jf. dailyTrainingEngine.js) uden længere effekt på væksten.
//
// Idempotent: samme dag → 409 already_trained_today.
// `daily_training_enabled` OFF → 409 daily_training_disabled.
// NB (#1479): SKAL stå FØR POST /training/:riderId — ellers matcher Express den
// statiske "run-today"-sti som et :riderId, kalder isValidFocus(undefined) og
// returnerer "invalid_focus", hvilket blokerer knappen helt.
router.post("/training/run-today", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  // #6536 (Codex): et parkeret hold traener ikke, heller ikke paa managerens tryk.
  if (req.team.parked_at != null) return res.status(409).json({ error: "team_parked" });
  try {
    if (await isTrainingConditionPerDateEnabled(supabase)) {
      return res.status(409).json({ error: "normalized_sweep_owns_date" });
    }
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isDailyTrainingEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "daily_training_disabled" });

    const { activeSeasonId, activeSeasonNumber } = await loadTrainingState(req.team.id);
    if (!activeSeasonId) return res.status(409).json({ error: "no_active_season" });

    const raceDayTickOn = await isTrainingTickPerRaceDayEnabled(supabase, { isBetaTester });

    if (raceDayTickOn) {
      // ── Loebsdags-stien ────────────────────────────────────────────────────
      if (!trainingWindowOpen(new Date())) {
        return res.status(409).json({ error: "day_not_closed", reason: "before_window", opensAtHour: TRAINING_SWEEP_FROM_HOUR });
      }
      const close = await resolveDayCloseStatus({
        supabase, seasonId: activeSeasonId, now: new Date(),
        divisionId: req.team.league_division_id ?? null,
      });
      if (!close.closed) {
        return res.status(409).json({ error: "day_not_closed", reason: close.reason, opensAtHour: TRAINING_SWEEP_FROM_HOUR });
      }
      // Holdet uden division har ingen loebsdags-akse — samme definerede svar som
      // sweepen giver: ÉT tick paa den gamle kalenderdags-noegle (gameDay udeladt
      // ⇒ motorens fail-safe-kaskade).
      const gameDays = teamGameDaysFromDayClose({
        teamDivisionId: req.team.league_division_id ?? null,
        gameDays: close.gameDays,
      });
      if (!gameDays.length) {
        return res.status(409).json({ error: "day_not_closed", reason: "no_race_day_today", opensAtHour: TRAINING_SWEEP_FROM_HOUR });
      }

      const reports = [];
      let ranAny = false;
      let lastTickDate = null;
      // #6827: en loebsdag som en anden koersel holder, kaster (409 training_in_progress
      // i catch'en nedenfor) og stopper loekken: ingen senere loebsdage koeres.
      for (const gameDay of gameDays) {
        const r = await runTeamTrainingDay({
          supabase,
          teamId: req.team.id,
          seasonId: activeSeasonId,
          seasonNumber: activeSeasonNumber,
          executedBy: "manager",
          gameDay,
          dateGameDays: gameDays, // #4629: programslot = plads paa denne liste
        });
        lastTickDate = r.tickDate;
        if (!r.alreadyRan) {
          ranAny = true;
          if (r.report) reports.push({ gameDay: r.gameDay, report: r.report });
        }
      }
      if (!ranAny) {
        return res.status(409).json({ error: "already_trained_today", tickDate: lastTickDate });
      }
      // Sidste loebsdags rapport er den frontend viser som "dagens"; hele listen
      // foelger med saa fladen kan vise alle dagens pas naar den bliver bygget (B6).
      return res.json({
        ok: true,
        tickDate: lastTickDate,
        gameDays,
        report: reports[reports.length - 1]?.report ?? null,
        reports,
      });
    }

    const result = await runTeamTrainingDay({
      supabase,
      teamId: req.team.id,
      seasonId: activeSeasonId,
      seasonNumber: activeSeasonNumber,
      executedBy: "manager",
    });

    if (result.alreadyRan) {
      return res.status(409).json({ error: "already_trained_today", tickDate: result.tickDate });
    }

    // #4419 (ejer-beslutning 30/8): træning ændrer KUN evner her. Værdien følger
    // med ved søndagens værdi-job (sundayValueSweep.js, fra kl. 06 dansk tid).
    // Det tidligere refreshChangedRiderValues-kald (#1364, 25/7) er fjernet: det
    // var ældre end søndags-kadencen fra #3448 (6/8) og var den ene vej hvor
    // værdier stadig flyttede sig midt i ugen, kun for de hold der trykkede.

    res.json({ ok: true, tickDate: result.tickDate, report: result.report });
  } catch (err) {
    // #6798: en anden koersel holder reservationen; intet skrevet, proev igen om lidt.
    if (isTrainingReservationHeldError(err)) return res.status(409).json({ error: "training_in_progress" });
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/training/bulk — sæt SAMME fokus+intensitet på flere egne ryttere i
// ÉT request (#1885). Frontend's "anvend på hele truppen" sendte før ét POST pr.
// rytter, hvilket sprængte marketWriteLimiter (30/min) på en fuld trup (30+) →
// de sidste ryttere fik 429 ("det åd den ikke"). Ét batch-request = én rate-enhed
// + én atomisk upsert. SKAL stå FØR POST /training/:riderId så Express ikke
// matcher "bulk" som et :riderId (samme rækkefølge-regel som run-today, #1479).
router.post("/training/bulk", requireAuth, marketWriteLimiter, trainNowPlanLock("plan"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { riderIds, focus, session } = req.body ?? {};
  if (!Array.isArray(riderIds) || riderIds.length === 0) {
    return res.status(400).json({ error: "no_riders" });
  }
  if (riderIds.length > BULK_TRAINING_MAX_RIDERS) {
    return res.status(400).json({ error: "too_many_riders" });
  }
  // #1897 (CodeRabbit): valider element-typer før DB-query. Uden dette ryger en
  // malformet payload (fx [{}, 123]) ned i .in("id", …) mod UUID-kolonnen og
  // fejler som 500 med rå DB-besked i stedet for et rent 400.
  if (!riderIds.every((id) => typeof id === "string" && id)) {
    return res.status(400).json({ error: "invalid_rider_ids" });
  }
  // #1894 variant 3 (bulk smart-focus): focus="smart" er en SERVER-side mode, ikke
  // en gyldig plan-fokus-nøgle. Resolves pr. rytter fra primary_type (smartDefaultFocus)
  // og anvendes KUN på ryttere UDEN eksisterende plan — smart-mode må ALDRIG overskrive
  // en managers eget valg (håndhævet her, ikke i frontend).
  const isSmartMode = focus === "smart" || session === "smart";
  // #3762: samme legalisering som enkelt-rytter-stien. Smart-mode har ingen fast
  // session (den vælges pr. rytter nedenfor), så den springer resolveren over.
  let bulkFocus = null;
  let bulkIntensity = null;
  if (!isSmartMode) {
    const effortWrite = await effortForWrite(supabase, req.body?.effort); // #7947
    if (!effortWrite.ok) return res.status(400).json({ error: effortWrite.reason });
    const resolved = resolveTrainingWrite(req.body, null, await catalogV3ForTrainingWrite(req), effortWrite.effort);
    if (!resolved.ok) return res.status(400).json({ error: resolved.reason });
    bulkFocus = resolved.focus;
    bulkIntensity = resolved.intensity;
  }
  try {
    const { activeSeasonId, state } = await loadTrainingState(req.team.id);
    if (!activeSeasonId) return res.status(409).json({ error: "No active season" });

    const uniqueIds = [...new Set(riderIds)];
    // Ejer-guard: træning er KUN for egne ryttere (akademi inkl. — de indgår i
    // daglig træning). Slå de ejede op i DB og partitionér mod slot-budgettet.
    const ownedSelect = isSmartMode ? "id, primary_type, secondary_type" : "id";
    const { data: ownedRows, error: ownErr } = await supabase
      .from("riders").select(ownedSelect).eq("team_id", req.team.id).in("id", uniqueIds);
    if (ownErr) throw new Error(ownErr.message);
    const ownedSet = new Set((ownedRows ?? []).map(r => r.id));

    const plannedRiderIds = Object.keys(state.plans);
    // Smart-mode: ryttere med eksisterende plan SPRINGES OVER (ikke re-target) —
    // adskiller sig fra normal bulk hvor re-targeting er gratis/tilladt.
    const smartPartition = isSmartMode
      ? partitionSmartBulkTargets({ riderIds: uniqueIds, plannedRiderIds })
      : null;
    const skippedHasPlan = smartPartition?.skippedHasPlan ?? [];

    const { toApply, skippedNotOwned, skippedNoSlots } = partitionBulkTrainingTargets({
      riderIds: isSmartMode ? smartPartition.eligible : uniqueIds,
      ownedRiderIds: ownedSet,
      plannedRiderIds,
      slotsRemaining: state.slots.remaining,
    });

    if (toApply.length > 0) {
      const now = new Date().toISOString();
      let rows;
      if (isSmartMode) {
        const riderById = new Map((ownedRows ?? []).map((r) => [r.id, r]));
        // #5319 (Codex-fund): gem det samme fokus som assistenten viser (v3: tt/gc på itt_long).
        // Flaget slås kun op når det ændrer noget for mindst én rytter (ellers intet ekstra opslag).
        const v3Changes = toApply.some((id) => smartDefaultSession(riderById.get(id), { catalogV3: true }).focus
          !== smartDefaultSession(riderById.get(id)).focus);
        const smartCatalogV3 = v3Changes
          ? await isTrainingCatalogV3EnabledForViewer(supabase, () => isViewerBetaTester(req))
          : false;
        rows = toApply.map(rider_id => {
          // #3762: intensiteten er en EGENSKAB ved sessionen, ikke et frit valg.
          // Smart-mode vælger sessionen pr. rytter, så intensiteten følger med
          // derfra — ellers kunne assistenten skrive et par der ikke findes.
          const smart = smartDefaultSession(riderById.get(rider_id), { catalogV3: smartCatalogV3 });
          return {
            team_id: req.team.id, rider_id, season_id: activeSeasonId,
            focus: smart.focus, intensity: smart.intensity,
            updated_at: now,
          };
        });
      } else {
        rows = toApply.map(rider_id => ({
          team_id: req.team.id, rider_id, season_id: activeSeasonId,
          focus: bulkFocus, intensity: bulkIntensity, updated_at: now,
        }));
      }
      const { error: upErr } = await supabase
        .from("training_plans")
        .upsert(rows, { onConflict: "team_id,rider_id,season_id" });
      if (upErr) throw new Error(upErr.message);
    }

    const { state: next } = await loadTrainingState(req.team.id);
    res.json({
      ok: skippedNotOwned.length === 0 && skippedNoSlots.length === 0,
      applied: toApply.length,
      appliedRiderIds: toApply,
      skipped: { notOwned: skippedNotOwned, noSlots: skippedNoSlots, hasPlan: skippedHasPlan },
      plans: next.plans,
      slots: next.slots,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/training/week-plan — sæt/opdatér holdets ugentlige træningsrytme (#1895
// PR 1). Body: { days }. Rører ALDRIG fokus (bor kun i training_plans). Upsert på
// (team_id) WHERE rider_id IS NULL (partial unique index, database/2026-07-11-
// training-week-plans.sql). SKAL stå FØR POST/DELETE /training/:riderId — ellers
// matcher Express "week-plan" som et :riderId (samme rækkefølge-fælde som
// run-today/bulk ovenfor, #1479).
router.put("/training/week-plan", requireAuth, marketWriteLimiter, trainNowPlanLock("weekPlan"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  if (!isValidWeekPlanDays(req.body?.days)) return res.status(400).json({ error: "invalid_days" });
  // #4629: holdets rytme er en REN intensitets-rytme; programceller fjernes.
  const days = stripProgramFromWeekDays(req.body.days);
  try {
    // Manuel select-then-write i stedet for .upsert(onConflict): PostgREST kan ikke
    // udtrykke WHERE-predikatet på vores PARTIAL unique index (team_id) WHERE
    // rider_id IS NULL via onConflict-parameteren, så ON CONFLICT-inferens ville
    // fejle ("no unique or exclusion constraint matching"). Race mellem to samtidige
    // PUT'er fra samme team er ufarlig: begge ender med samme (team_id, rider_id
    // NULL) target-row-indhold vundet af sidste skriv.
    const { data: existing, error: selErr } = await supabase
      .from("training_week_plans")
      .select("id")
      .eq("team_id", req.team.id)
      .is("rider_id", null)
      .maybeSingle();
    if (selErr) throw new Error(selErr.message);

    const now = new Date().toISOString();
    if (existing) {
      const { error: updErr } = await supabase
        .from("training_week_plans")
        .update({ days, updated_at: now })
        .eq("id", existing.id);
      if (updErr) throw new Error(updErr.message);
    } else {
      const { error: insErr } = await supabase
        .from("training_week_plans")
        .insert({ team_id: req.team.id, rider_id: null, days, updated_at: now });
      if (insErr) throw new Error(insErr.message);
    }
    res.json({ ok: true, weekPlan: days });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/training/week-plan — fjern holdets ugerytme (tilbage til flad
// sæson-intensitet hver dag). Rytterne rammer ALDRIG en manglende row (motoren
// falder tilbage til planIntensity/"normal" i resolveDayIntensity).
router.delete("/training/week-plan", requireAuth, marketWriteLimiter, trainNowPlanLock("weekPlanClear"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const { error: delErr } = await supabase
      .from("training_week_plans")
      .delete()
      .eq("team_id", req.team.id)
      .is("rider_id", null);
    if (delErr) throw new Error(delErr.message);
    res.json({ ok: true, weekPlan: null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/training/week-plan/:riderId — sæt/opdatér ÉN rytters egen ugerytme-
// override (#1895 PR 2). Body: { days }. Vinder over holdets ugerytme for netop
// denne rytter (resolveDayIntensity, training.js). Rører ALDRIG fokus. Upsert på
// (team_id, rider_id) WHERE rider_id IS NOT NULL (partial unique index, samme
// migration som PR 1's team-row). SKAL stå FØR POST/DELETE /training/:riderId —
// ellers matcher Express "week-plan" som et :riderId (samme fælde som ovenfor).
router.put("/training/week-plan/:riderId", requireAuth, marketWriteLimiter, trainNowPlanLock("weekPlan"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const riderId = req.params.riderId;
  if (!isValidWeekPlanDays(req.body?.days)) return res.status(400).json({ error: "invalid_days" });
  // #4629: den gamle intensitets-editor skriver en REN ugerytme. Sender en klient
  // programceller med (session/slots), fjernes de, saa en raekke aldrig baerer en
  // session der modsiger sin intensitet. Uden programdata er `days` uaendret.
  const days = stripProgramFromWeekDays(req.body.days);
  try {
    // Ejerskabs-check — samme mønster som POST /training/:riderId nedenfor:
    // individuel ugeplan er KUN for egne ryttere.
    const { data: rider } = await supabase
      .from("riders").select("id, team_id").eq("id", riderId).maybeSingle();
    if (!rider) return res.status(404).json({ error: "Rider not found" });
    if (rider.team_id !== req.team.id) {
      return res.status(403).json({ error: "not_own_rider", message: "You can only set a weekly plan for your own riders." });
    }

    // Manuel select-then-write — samme begrundelse som team-rytme-routen ovenfor
    // (PostgREST kan ikke udtrykke det partielle unique index via onConflict).
    const { data: existing, error: selErr } = await supabase
      .from("training_week_plans")
      .select("id")
      .eq("team_id", req.team.id)
      .eq("rider_id", riderId)
      .maybeSingle();
    if (selErr) throw new Error(selErr.message);

    const now = new Date().toISOString();
    if (existing) {
      // #4629: en haandredigeret ugerytme er ikke laengere "baseret paa" et
      // program — proveniensen nulstilles. 42703 (kolonnen findes ikke endnu i
      // deploy-vinduet foer auto-migrate.yml): skriv uden den.
      // schema-columns-ok: program_key tilfoejes af database/2026-09-26-4629-training-programs.sql, applied post-merge.
      let { error: updErr } = await supabase
        .from("training_week_plans")
        .update({ days, updated_at: now, program_key: null })
        .eq("id", existing.id);
      if (updErr?.code === "42703") {
        ({ error: updErr } = await supabase
          .from("training_week_plans")
          .update({ days, updated_at: now })
          .eq("id", existing.id));
      }
      if (updErr) throw new Error(updErr.message);
    } else {
      const { error: insErr } = await supabase
        .from("training_week_plans")
        .insert({ team_id: req.team.id, rider_id: riderId, days, updated_at: now });
      if (insErr) throw new Error(insErr.message);
    }
    res.json({ ok: true, riderId, days });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/training/week-plan/:riderId — fjern én rytters egen ugerytme-
// override (tilbage til holdets rytme / sæson-intensitet for netop denne rytter).
router.delete("/training/week-plan/:riderId", requireAuth, marketWriteLimiter, trainNowPlanLock("weekPlanClear"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const riderId = req.params.riderId;
  try {
    const { data: rider } = await supabase
      .from("riders").select("id, team_id").eq("id", riderId).maybeSingle();
    if (!rider) return res.status(404).json({ error: "Rider not found" });
    if (rider.team_id !== req.team.id) {
      return res.status(403).json({ error: "not_own_rider", message: "You can only remove a weekly plan for your own riders." });
    }
    const { error: delErr } = await supabase
      .from("training_week_plans")
      .delete()
      .eq("team_id", req.team.id)
      .eq("rider_id", riderId);
    if (delErr) throw new Error(delErr.message);
    res.json({ ok: true, riderId, days: null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/training/:riderId — sæt/ændr en træningsfokus på en EGEN rytter.
// Body: { focus, intensity }. Ny plan forbruger ét slot; om-målretning af en
// eksisterende plan koster ikke et nyt slot (upsert på (team,rider,season)).
router.post("/training/:riderId", requireAuth, marketWriteLimiter, trainNowPlanLock("plan"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const riderId = req.params.riderId;
  try {
    const { activeSeasonId, state } = await loadTrainingState(req.team.id);
    // #3762: fladen sender { dayType, session }. Det gamle { focus, intensity }-par
    // accepteres stadig — en spiller med et cachet bundle skal ikke få en 400 — men
    // det LEGALISERES, så en kombination der beviseligt intet gør (fx vo2max +
    // hvile, 252 planer i prod) ikke kan skrives igen ad bagvejen.
    // previousFocus bevarer spillerens sidste session hen over en hviledag.
    const previousFocus = state.plans[riderId]?.focus ?? null;
    const effortWrite = await effortForWrite(supabase, req.body?.effort); // #7947
    if (!effortWrite.ok) return res.status(400).json({ error: effortWrite.reason });
    const resolved = resolveTrainingWrite(req.body, previousFocus, await catalogV3ForTrainingWrite(req, previousFocus), effortWrite.effort);
    if (!resolved.ok) return res.status(400).json({ error: resolved.reason });
    const { focus, intensity } = resolved;
    if (!activeSeasonId) return res.status(409).json({ error: "No active season" });

    // Træning er KUN for egne ryttere (du former din egen trup).
    const { data: rider } = await supabase
      .from("riders").select("id, team_id").eq("id", riderId).maybeSingle();
    if (!rider) return res.status(404).json({ error: "Rider not found" });
    if (rider.team_id !== req.team.id) {
      return res.status(403).json({ error: "not_own_rider", message: "You can only train your own riders." });
    }

    const hasPlan = Boolean(state.plans[riderId]);
    const guard = canTrain(hasPlan, state.slots.remaining);
    if (!guard.ok) return res.status(409).json({ error: guard.reason });

    const { error: upErr } = await supabase
      .from("training_plans")
      .upsert(
        { team_id: req.team.id, rider_id: riderId, season_id: activeSeasonId, focus, intensity, updated_at: new Date().toISOString() },
        { onConflict: "team_id,rider_id,season_id" }
      );
    if (upErr) throw new Error(upErr.message);

    const { state: next } = await loadTrainingState(req.team.id);
    res.json({ ok: true, riderId, plan: next.plans[riderId] ?? null, slots: next.slots });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/training/:riderId — fjern en træningsfokus (frigør slottet).
router.delete("/training/:riderId", requireAuth, marketWriteLimiter, trainNowPlanLock("plan"), async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const riderId = req.params.riderId;
  try {
    const { activeSeasonId } = await loadTrainingState(req.team.id);
    if (!activeSeasonId) return res.status(409).json({ error: "No active season" });
    const { error: delErr } = await supabase
      .from("training_plans")
      .delete()
      .eq("team_id", req.team.id).eq("rider_id", riderId).eq("season_id", activeSeasonId);
    if (delErr) throw new Error(delErr.message);
    const { state: next } = await loadTrainingState(req.team.id);
    res.json({ ok: true, riderId, plan: null, slots: next.slots });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ═══ Race Engine v3 (#2224) S5 — PEAK-PLANNER CRUD ═══════════════════════════
//
// Peak-planer (spillerens våben, spec §10 + addendum §2): manageren udpeger op til
// MAX_PEAK_PLANS_PER_SEASON peak-vinduer pr. rytter pr. sæson, hvert rettet mod et
// mål-løb. Serveren AFLEDER window_start/end ved at snappe ~5 dage om løbets
// kalenderdato. Al forretningslogik (max-2, snap, lås-3-dage-før, guards) er ren +
// unit-testet i lib/riderPeakPlans.js; disse routes laver kun I/O + orkestrering.
//
// service_role-klienten bypasser RLS, så ejerskab håndhæves EKSPLICIT i app-kode
// (rider.team_id === req.team.id) — samme mønster som træningsruterne ovenfor.
//
// LAUNCH-GATE: hele fladen gates bag peak_planner_enabled (default OFF). v3-scoring
// er ON i prod, så en oprettet plan ville virke øjeblikkeligt — indtil Planner-UI'et
// + ejer-go må ingen (heller ikke en direkte API-kalder) kunne skabe en peak. Flag
// OFF → GET svarer enabled:false; writes svarer 404 (fladen findes "ikke" endnu).

// "Nu" som CET-kalenderdag-ordinal — samme dag-enhed som motoren og lib'et
// sammenligner peak-vinduer i (racePeakPlans.dateStringToOrdinal).
function peakNowOrdinal() {
  return dateStringToOrdinal(copenhagenDateString(new Date()));
}

// Mål-løbets etape-kalenderdatoer (CET) → snapPeakWindow. Tomt/uplanlagt løb → [].
async function loadRaceStageDates(raceId) {
  const { data, error } = await supabase
    .from("race_stage_schedule").select("scheduled_at").eq("race_id", raceId);
  if (error) throw new Error(`race_stage_schedule (peak window): ${error.message}`);
  const dates = [];
  for (const row of data || []) {
    const ms = Date.parse(row.scheduled_at);
    if (Number.isFinite(ms)) dates.push(toCopenhagenISODate(ms));
  }
  return dates;
}

// Hent en peak-plan + verificér at den kaldende manager ejer rytteren. Returnerer
// { plan } eller { status, error } (404 ukendt / 403 fremmed rytter).
async function loadOwnedPeakPlan(planId, teamId) {
  const { data: plan, error } = await supabase
    .from("rider_peak_plans")
    .select("id, rider_id, season_id, target_race_id, window_start, window_end, locked_at, created_at, rider:rider_id(team_id)")
    .eq("id", planId)
    .maybeSingle();
  if (error) throw new Error(`rider_peak_plans (load): ${error.message}`);
  if (!plan) return { status: 404, error: "plan_not_found" };
  if (plan.rider?.team_id !== teamId) return { status: 403, error: "not_own_rider" };
  return { plan };
}

// Er en plan låst? Stamp locked_at (hård lås) ved DETTE første write-forsøg efter
// tærsklen, så låsen bliver eksplicit/permanent (addendum §2-kandidat). Returnerer
// true hvis kalderen skal afvises med 409.
async function lockGuardForWrite(plan, nowOrd) {
  if (!isPlanLocked(plan, nowOrd)) return false;
  if (plan.locked_at == null) {
    await supabase.from("rider_peak_plans")
      .update({ locked_at: new Date().toISOString() }).eq("id", plan.id);
  }
  return true;
}

// #3018: hvilken division "tilhører" holdet i EN GIVEN sæson? Tre svar, og de er
// forskellige — det var netop sammenblandingen der gav fejlen.
//
//   upcoming  → UKENDT. Op/nedrykning afgøres ved sæsonskiftet, og rangeringen
//               kører på standings der stadig flytter sig. Vi gætter ikke.
//   active    → teams.league_division_id (holdets nuværende placering).
//   completed → den division holdet FAKTISK kørte i den sæson, fra
//               season_standings. Samme retning som #2908 fastslog for
//               sæsonsiden: en afsluttet sæson hører til den GAMLE division, og
//               efter et sæsonskifte er holdets aktuelle division en anden.
//
// Returnerer { divisionId, pending }. divisionId=null betyder "intet løb i denne
// sæson er holdets" (fx et hold der ikke eksisterede i en afsluttet sæson) —
// ærligere end at låne den nuværende division og markere de forkerte løb.
async function resolveTeamDivisionForSeason({ teamId, season, currentDivisionId }) {
  if (!teamDivisionKnownForSeason(season?.status)) return { divisionId: null, pending: true };
  if (season?.status === "active") return { divisionId: currentDivisionId ?? null, pending: false };

  const { data, error } = await supabase
    .from("season_standings").select("league_division_id")
    .eq("season_id", season.id).eq("team_id", teamId).maybeSingle();
  if (error) throw new Error(`season_standings (planner division): ${error.message}`);
  return { divisionId: data?.league_division_id ?? null, pending: false };
}

// Guard: mål-løbet er i holdets kalender = holdets division + aktiv sæson. Ejeren
// planlægger peaks FORUD (før trup-udtagelse), så vi kræver IKKE en race_entries-
// række (division-tilhør er "dit holds løb", addendum §8 Q3-kandidat). Returnerer
// { race } eller { status, error }.
async function loadTargetRaceForPeak(targetRaceId, seasonId, team) {
  const { data: race, error } = await supabase
    .from("races").select("id, season_id, league_division_id, status, stages_completed")
    .eq("id", targetRaceId).maybeSingle();
  if (error) throw new Error(`races (peak target): ${error.message}`);
  if (!race) return { status: 404, error: "race_not_found" };
  if (race.season_id !== seasonId) return { status: 409, error: "race_not_in_season" };
  if (peakTargetRaceStarted(race)) return { status: 409, error: "race_already_started" }; // #5992

  const { data: season, error: seasonErr } = await supabase
    .from("seasons").select("id, status").eq("id", seasonId).maybeSingle();
  if (seasonErr) throw new Error(`seasons (peak target season): ${seasonErr.message}`);

  // #3018: guarden sammenlignede FØR altid mod holdets NUVÆRENDE division, uanset
  // hvilken sæson målet lå i. For en kommende sæson lod det manageren oprette
  // peaks mod sin GAMLE divisions løb (140 af 156 hold skifter pulje ved
  // komprimeringen, målt 26/7) — en plan der peger på løb holdet ikke skal køre.
  // Nu opløses divisionen PR. SÆSON, samme kilde som boardet læser, så det man
  // kan se og det man kan skrive altid er den samme kalender.
  const { divisionId, pending } = await resolveTeamDivisionForSeason({
    teamId: team.id, season, currentDivisionId: team.league_division_id ?? null,
  });
  if (pending) return { status: 409, error: "division_not_settled" };

  if (divisionId == null || race.league_division_id !== divisionId) {
    return { status: 403, error: "race_not_in_calendar" };
  }
  return { race };
}

// Byg svar-payloadens foreslåede build→taper-træningsblok for et mål-løb (ikke-
// destruktivt; accept sker i Planner-slicen). Fokus anbefales ud fra løbets demand.
async function suggestedBlockForRace(targetRaceId) {
  const demandByRace = await loadTargetRaceDemands({ supabase, raceIds: [targetRaceId] });
  const recommendedFocus = recommendFocusForDemand(demandByRace.get(targetRaceId));
  return buildSuggestedTrainingBlock({ recommendedFocus });
}

// #3018: status + start_date hentes med, så kalderen kan afgøre om holdets
// division overhovedet er afgjort for sæsonen (teamDivisionKnownForSeason).
async function activePeakSeason() {
  const { data } = await supabase
    .from("seasons").select("id, number, status, start_date").eq("status", "active").maybeSingle();
  return data ?? null;
}

// #2518: Season Planner skal kunne skifte mellem sæson 1 og 2 (og enhver anden
// eksisterende sæson) — planlægger-fladerne (board, peak-plans-CRUD, spiller-
// kalenderen) opløste FØR kun den aktive sæson (activePeakSeason). Et eksplicit
// ?season_number= (eller season_number i body) slår ANY sæson op via sit
// spiller-vendte nummer (uanset status — 'upcoming' inkl., så S2's kalender kan
// ses/planlægges FØR den starter, jf. #2449). Uden parameteren er adfærden
// UÆNDRET (aktiv sæson), så gamle klienter/tests ikke brydes.
async function resolvePlannerSeason(seasonNumberRaw) {
  const n = Number(seasonNumberRaw);
  if (Number.isFinite(n) && n >= 0) {
    const { data, error } = await supabase
      .from("seasons").select("id, number, status, start_date").eq("number", n).maybeSingle();
    if (error) throw new Error(`seasons (by number): ${error.message}`);
    return data ?? null;
  }
  return activePeakSeason();
}

// ── Assistent-forslag (#2455) + payback/belastning (#3102 PR 2) ──────────────
// Manuelt tilmeldte løb (race_entries.is_auto_filled=false) = rytterens ægte
// løbsprogram — auto-fyldte entries opstår kun tæt på løbsdag og er IKKE et
// manager-program-valg (#1835). Den diskriminator gælder stadig for FORSLAGENE,
// men payback-varslet skal se ALLE entries: en rytter i payback-vinduet stiller
// til start uanset om hans entry er auto-fyldt (hul 1 fra #3093-auditten — en
// manager der lader auto-fill styre programmet fik ingen advarsel). Derfor
// hentes begge sæt i ét opslag: `manual` (forslags-diskriminatoren) og `all`
// (payback + sæson-belastning, #2772).
async function loadRegisteredRaceIds(riderIds, raceIds) {
  const empty = () => ({ manual: new Map(), all: new Map() });
  if (!riderIds.length || !raceIds.length) return empty();
  // #2516: én samlet .in("race_id", allRaceIds) med hele sæsonens 423 løb gav en
  // ~16 KB GET-URL → undici "TypeError: fetch failed" (Sentry CYCLINGZONE-33), og
  // usePlanner sluger 500 som enabled:false — Planneren så "isn't live yet" ud for
  // ALLE. Samme ID_CHUNK-mønster som fetchAllStageProfiles, men fejl KASTER stadig
  // (tavs trunkering ville give forkerte forslag i stedet for en synlig fejl).
  // Rækker pr. chunk = ét holds entries i chunkens løb — langt under PostgRESTs
  // 1000-række-side, så range-pagination er ikke nødvendig her.
  const ID_CHUNK = 200;
  const out = empty();
  const add = (map, riderId, raceId) => {
    if (!map.has(riderId)) map.set(riderId, new Set());
    map.get(riderId).add(raceId);
  };
  for (let i = 0; i < raceIds.length; i += ID_CHUNK) {
    const chunk = raceIds.slice(i, i + ID_CHUNK);
    const { data, error } = await supabase
      .from("race_entries")
      .select("race_id, rider_id, is_auto_filled")
      .in("rider_id", riderIds)
      .in("race_id", chunk);
    if (error) throw new Error(`race_entries (peak suggestions): ${error.message}`);
    for (const row of data || []) {
      add(out.all, row.rider_id, row.race_id);
      if (row.is_auto_filled === false) add(out.manual, row.rider_id, row.race_id);
    }
  }
  return out;
}

// "Nulstil til blank" (issue #2455 krav 2/3) persisteres sæson-scoped på
// riders.peak_suggestions_dismissed_season_id. GRACEFUL DEGRADATION: kolonnen
// er tilføjet i database/2026-07-16-peak-suggestion-dismiss.sql, som ejeren
// anvender manuelt post-merge (feedback_migrations_never_auto_apply_via_mcp)
// — indtil da svarer Postgres 42703 (ukendt kolonne), og vi behandler det som
// "intet er nulstillet endnu" i stedet for en hård fejl.
async function loadPeakSuggestionDismissals(riderIds, seasonId) {
  if (!riderIds.length) return new Set();
  const { data, error } = await supabase
    .from("riders")
    .select("id, peak_suggestions_dismissed_season_id")
    .in("id", riderIds);
  if (error) {
    if (error.code === "42703") return new Set();
    throw new Error(`riders (peak suggestion dismissals): ${error.message}`);
  }
  const out = new Set();
  for (const row of data || []) {
    if (row.peak_suggestions_dismissed_season_id === seasonId) out.add(row.id);
  }
  return out;
}

// Launch-gate MED beta/admin-preview (samme mønster som træning/race-endpoints):
// flag 'on' → alle; flag 'beta' → kun beta-testere/admins (ejeren) — så Planneren
// kan previewes med ÆGTE data FØR den flippes 'on' for alle; off/fravær → ingen.
// Uden dette kunne ejeren kun se featuren via den lokale mock, ikke sit rigtige hold.
async function peakPlannerEnabledFor(req) {
  return isPeakPlannerEnabled(supabase, { isBetaTester: await isViewerBetaTester(req) });
}

// GET /api/peak-plans — holdets peak-planer for EGNE ryttere i sæsonen.
// #2518: ?season_number= vælger sæson (default: aktiv sæson, uændret adfærd).
router.get("/peak-plans", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.json({ enabled: false, plans: [] });
    const season = await resolvePlannerSeason(req.query?.season_number);
    if (!season) return res.json({ enabled: true, season: null, plans: [] });

    const { data: riders, error: ridErr } = await supabase
      .from("riders").select("id").eq("team_id", req.team.id);
    if (ridErr) throw new Error(`riders (peak-plans): ${ridErr.message}`);
    const riderIds = (riders || []).map((r) => r.id);
    if (!riderIds.length) return res.json({ enabled: true, season, maxPerRider: MAX_PEAK_PLANS_PER_SEASON, plans: [] });

    const { data: rows, error: planErr } = await supabase
      .from("rider_peak_plans")
      .select("id, rider_id, season_id, target_race_id, window_start, window_end, locked_at, created_at")
      .eq("season_id", season.id)
      .in("rider_id", riderIds);
    if (planErr) throw new Error(`rider_peak_plans (list): ${planErr.message}`);

    const nowOrd = peakNowOrdinal();
    res.json({
      enabled: true,
      season,
      maxPerRider: MAX_PEAK_PLANS_PER_SEASON,
      plans: (rows || []).map((r) => serializePlan(r, nowOrd)),
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/peak-plans — opret en peak-plan. Body: { rider_id, target_race_id }.
// Serveren afleder vinduet; guards: egen rytter, mål-løb i holdets kalender, maks
// 2 pr. sæson, ét vindue pr. mål-løb.
router.post("/peak-plans", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { rider_id: riderId, target_race_id: targetRaceId, season_number: seasonNumber } = req.body ?? {};
  if (typeof riderId !== "string" || !riderId) return res.status(400).json({ error: "invalid_rider_id" });
  if (typeof targetRaceId !== "string" || !targetRaceId) return res.status(400).json({ error: "invalid_target_race_id" });
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.status(404).json({ error: "not_found" });
    // #2518: season_number lader manageren oprette peaks mod en IKKE-aktiv sæson
    // (fx S2 før den starter) — samme fallback-mønster som GET/board.
    const season = await resolvePlannerSeason(seasonNumber);
    if (!season) return res.status(409).json({ error: "No active season" });

    // Ejerskab: peaks kun for egne ryttere.
    const { data: rider } = await supabase
      .from("riders").select("id, team_id, squad, is_academy").eq("id", riderId).maybeSingle();
    if (!rider) return res.status(404).json({ error: "Rider not found" });
    if (rider.team_id !== req.team.id) return res.status(403).json({ error: "not_own_rider" });
    if (plannerSquadFor(rider) !== "senior") return res.status(409).json({ error: "rider_not_senior_squad" }); // #5992

    const rt = await loadTargetRaceForPeak(targetRaceId, season.id, req.team);
    if (rt.error) return res.status(rt.status).json({ error: rt.error });

    // Eksisterende planer for (rytter, sæson) → max-2 + duplikat-mål-guard.
    const { data: existing, error: exErr } = await supabase
      .from("rider_peak_plans").select("target_race_id")
      .eq("rider_id", riderId).eq("season_id", season.id);
    if (exErr) throw new Error(`rider_peak_plans (count): ${exErr.message}`);
    const existingTargetRaceIds = (existing || []).map((p) => p.target_race_id);
    const guard = canCreatePeakPlan({ existingTargetRaceIds, targetRaceId });
    if (!guard.ok) return res.status(409).json({ error: guard.reason });

    const stageDates = await loadRaceStageDates(targetRaceId);
    const window = snapPeakWindow(stageDates);
    if (!window) return res.status(409).json({ error: "race_not_scheduled" });

    const { data: inserted, error: insErr } = await supabase
      .from("rider_peak_plans")
      .insert({
        rider_id: riderId, season_id: season.id, target_race_id: targetRaceId,
        window_start: window.window_start, window_end: window.window_end,
      })
      .select("id, rider_id, season_id, target_race_id, window_start, window_end, locked_at, created_at")
      .single();
    // UNIQUE(rider,season,target_race) er backstop for max-2/duplikat-racen.
    if (insErr) {
      if (insErr.code === "23505") return res.status(409).json({ error: "duplicate_target" });
      throw new Error(`rider_peak_plans (insert): ${insErr.message}`);
    }

    res.json({
      ok: true,
      plan: serializePlan(inserted, peakNowOrdinal()),
      suggestedTrainingBlock: await suggestedBlockForRace(targetRaceId),
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Loft for ét bulk-kald. En trup kan maksimalt have MAX_PEAK_PLANS_PER_SEASON
// forslag pr. rytter; 60 dækker en fuld trup med god margen og holder samtidig
// batchen inde i én rimelig transaktion.
const BULK_PEAK_PLAN_LIMIT = 60;

// POST /api/peak-plans/bulk — opret flere peak-planer i ÉT kald. Body:
// { plans: [{ rider_id, target_race_id }], season_number? }.
//
// Hvorfor den findes (#3086): assistent-handlingskortet har en "Accept all"-knap,
// og en fuld trup kan have op mod 60 forslag. En klient-løkke over enkelt-POST'en
// ville ramme marketWriteLimiter (30 skriv/minut) midtvejs og efterlade manageren
// med en HALVT accepteret plan — værre end ingen knap. Ét kald, én limiter-token.
//
// Endpointet giver INGEN ny autoritet: hvert element valideres mod præcis de samme
// regler som enkelt-POST'en (egen rytter, mål-løb i holdets sæson-kalender, maks
// pr. rytter, ét vindue pr. mål-løb, løbet skal være skemalagt). Opslagene er bare
// batchet, så antallet af DB-kald er konstant frem for lineært i batch-størrelsen.
//
// Ejerskabsbrud (fremmed rytter) afviser HELE kaldet — det er ikke en tilstand en
// ægte klient kan komme i. Forretningsregler (maks nået, duplikat, uskemalagt løb)
// springer det enkelte element over og rapporteres i `skipped`, så en enkelt
// forældet række ikke koster manageren resten af sin accept.
router.post("/peak-plans/bulk", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { plans: rawPlans, season_number: seasonNumber } = req.body ?? {};
  if (!Array.isArray(rawPlans) || rawPlans.length === 0) return res.status(400).json({ error: "invalid_plans" });
  if (rawPlans.length > BULK_PEAK_PLAN_LIMIT) return res.status(400).json({ error: "too_many_plans" });
  const requested = [];
  for (const p of rawPlans) {
    const riderId = p?.rider_id;
    const targetRaceId = p?.target_race_id;
    if (typeof riderId !== "string" || !riderId) return res.status(400).json({ error: "invalid_rider_id" });
    if (typeof targetRaceId !== "string" || !targetRaceId) return res.status(400).json({ error: "invalid_target_race_id" });
    requested.push({ riderId, targetRaceId });
  }

  try {
    if (!(await peakPlannerEnabledFor(req))) return res.status(404).json({ error: "not_found" });
    const season = await resolvePlannerSeason(seasonNumber);
    if (!season) return res.status(409).json({ error: "No active season" });

    // #3018-reglen, opløst ÉN gang for hele batchen i stedet for pr. element.
    const { divisionId, pending } = await resolveTeamDivisionForSeason({
      teamId: req.team.id, season, currentDivisionId: req.team.league_division_id ?? null,
    });
    if (pending) return res.status(409).json({ error: "division_not_settled" });
    if (divisionId == null) return res.status(403).json({ error: "race_not_in_calendar" });

    const riderIds = [...new Set(requested.map((p) => p.riderId))];
    const raceIds = [...new Set(requested.map((p) => p.targetRaceId))];

    const [ridersRes, racesRes, existingRes, scheduleRes] = await Promise.all([
      supabase.from("riders").select("id, team_id, is_retired, squad, is_academy").in("id", riderIds),
      supabase.from("races").select("id, season_id, league_division_id, status, stages_completed").in("id", raceIds),
      supabase.from("rider_peak_plans").select("rider_id, target_race_id").eq("season_id", season.id).in("rider_id", riderIds),
      supabase.from("race_stage_schedule").select("race_id, scheduled_at").in("race_id", raceIds),
    ]);
    if (ridersRes.error) throw new Error(`riders (bulk peak plans): ${ridersRes.error.message}`);
    if (racesRes.error) throw new Error(`races (bulk peak plans): ${racesRes.error.message}`);
    if (existingRes.error) throw new Error(`rider_peak_plans (bulk existing): ${existingRes.error.message}`);
    if (scheduleRes.error) throw new Error(`race_stage_schedule (bulk peak window): ${scheduleRes.error.message}`);

    const riderById = new Map((ridersRes.data || []).map((r) => [r.id, r]));
    for (const id of riderIds) {
      const rider = riderById.get(id);
      if (!rider) return res.status(404).json({ error: "Rider not found" });
      if (rider.team_id !== req.team.id) return res.status(403).json({ error: "not_own_rider" });
    }

    const raceById = new Map((racesRes.data || []).map((r) => [r.id, r]));
    const stageDatesByRace = new Map();
    for (const row of scheduleRes.data || []) {
      const ms = Date.parse(row.scheduled_at);
      if (!Number.isFinite(ms)) continue;
      if (!stageDatesByRace.has(row.race_id)) stageDatesByRace.set(row.race_id, []);
      stageDatesByRace.get(row.race_id).push(toCopenhagenISODate(ms));
    }

    // Eksisterende mål pr. rytter, som VOKSER mens batchen valideres — ellers
    // kunne to elementer i samme kald tilsammen sprænge maks-grænsen.
    const targetsByRider = new Map(riderIds.map((id) => [id, []]));
    for (const row of existingRes.data || []) {
      if (targetsByRider.has(row.rider_id)) targetsByRider.get(row.rider_id).push(row.target_race_id);
    }

    const rows = [];
    const skipped = [];
    for (const { riderId, targetRaceId } of requested) {
      const race = raceById.get(targetRaceId);
      if (!race || race.season_id !== season.id || race.league_division_id !== divisionId) {
        skipped.push({ rider_id: riderId, target_race_id: targetRaceId, reason: "race_not_in_calendar" });
        continue;
      }
      // #5992: samme to regler som enkelt-POST'en.
      if (peakTargetRaceStarted(race)) {
        skipped.push({ rider_id: riderId, target_race_id: targetRaceId, reason: "race_already_started" });
        continue;
      }
      if (plannerSquadFor(riderById.get(riderId)) !== "senior") {
        skipped.push({ rider_id: riderId, target_race_id: targetRaceId, reason: "rider_not_senior_squad" });
        continue;
      }
      const guard = canCreatePeakPlan({ existingTargetRaceIds: targetsByRider.get(riderId) || [], targetRaceId });
      if (!guard.ok) {
        skipped.push({ rider_id: riderId, target_race_id: targetRaceId, reason: guard.reason });
        continue;
      }
      const window = snapPeakWindow(stageDatesByRace.get(targetRaceId) || []);
      if (!window) {
        skipped.push({ rider_id: riderId, target_race_id: targetRaceId, reason: "race_not_scheduled" });
        continue;
      }
      targetsByRider.get(riderId).push(targetRaceId);
      rows.push({
        rider_id: riderId, season_id: season.id, target_race_id: targetRaceId,
        window_start: window.window_start, window_end: window.window_end,
      });
    }

    let created = 0;
    if (rows.length) {
      const { error: insErr } = await supabase.from("rider_peak_plans").insert(rows);
      if (!insErr) {
        created = rows.length;
      } else if (insErr.code === "23505") {
        // Kapløb mod en samtidig enkelt-POST: UNIQUE(rytter, sæson, mål-løb) er
        // backstop. Fald tilbage til række-for-række, så de gyldige stadig lander
        // i stedet for at hele batchen ruller tilbage på ét duplikat.
        for (const row of rows) {
          const { error } = await supabase.from("rider_peak_plans").insert(row);
          if (!error) created += 1;
          else if (error.code === "23505") skipped.push({ rider_id: row.rider_id, target_race_id: row.target_race_id, reason: "duplicate_target" });
          else throw new Error(`rider_peak_plans (bulk insert row): ${error.message}`);
        }
      } else {
        throw new Error(`rider_peak_plans (bulk insert): ${insErr.message}`);
      }
    }

    res.json({ ok: true, created, skipped });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/peak-plans/:id — om-målret en plan (kun mens den er redigerbar).
// Body: { target_race_id }. Serveren re-snapper vinduet.
router.patch("/peak-plans/:id", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const planId = req.params.id;
  const { target_race_id: targetRaceId } = req.body ?? {};
  if (typeof targetRaceId !== "string" || !targetRaceId) return res.status(400).json({ error: "invalid_target_race_id" });
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.status(404).json({ error: "not_found" });
    const owned = await loadOwnedPeakPlan(planId, req.team.id);
    if (owned.error) return res.status(owned.status).json({ error: owned.error });
    const plan = owned.plan;

    const nowOrd = peakNowOrdinal();
    if (await lockGuardForWrite(plan, nowOrd)) return res.status(409).json({ error: "locked" });

    const rt = await loadTargetRaceForPeak(targetRaceId, plan.season_id, req.team);
    if (rt.error) return res.status(rt.status).json({ error: rt.error });

    // Duplikat-mål mod ANDRE planer for samme rytter/sæson.
    const { data: others, error: othErr } = await supabase
      .from("rider_peak_plans").select("id, target_race_id")
      .eq("rider_id", plan.rider_id).eq("season_id", plan.season_id);
    if (othErr) throw new Error(`rider_peak_plans (others): ${othErr.message}`);
    if ((others || []).some((p) => p.id !== planId && p.target_race_id === targetRaceId)) {
      return res.status(409).json({ error: "duplicate_target" });
    }

    const window = snapPeakWindow(await loadRaceStageDates(targetRaceId));
    if (!window) return res.status(409).json({ error: "race_not_scheduled" });

    const { data: updated, error: updErr } = await supabase
      .from("rider_peak_plans")
      .update({ target_race_id: targetRaceId, window_start: window.window_start, window_end: window.window_end })
      .eq("id", planId)
      .select("id, rider_id, season_id, target_race_id, window_start, window_end, locked_at, created_at")
      .single();
    if (updErr) {
      if (updErr.code === "23505") return res.status(409).json({ error: "duplicate_target" });
      throw new Error(`rider_peak_plans (update): ${updErr.message}`);
    }

    res.json({
      ok: true,
      plan: serializePlan(updated, peakNowOrdinal()),
      suggestedTrainingBlock: await suggestedBlockForRace(targetRaceId),
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/peak-plans/:id — fjern en plan (kun mens den er redigerbar).
router.delete("/peak-plans/:id", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const planId = req.params.id;
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.status(404).json({ error: "not_found" });
    const owned = await loadOwnedPeakPlan(planId, req.team.id);
    if (owned.error) return res.status(owned.status).json({ error: owned.error });

    if (await lockGuardForWrite(owned.plan, peakNowOrdinal())) return res.status(409).json({ error: "locked" });

    const { error: delErr } = await supabase.from("rider_peak_plans").delete().eq("id", planId);
    if (delErr) throw new Error(`rider_peak_plans (delete): ${delErr.message}`);
    res.json({ ok: true, id: planId });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/peak-plans/dismiss-suggestions — "nulstil til blank" (issue #2455
// krav 2/3): manageren afviser assistentens forslag for én rytter EKSPLICIT.
// Persisteres sæson-scoped, så forslaget ikke dukker op igen ved næste besøg
// i DENNE sæson, men naturligt vender tilbage næste sæson. Ingen ægte
// rider_peak_plans-rækker rørt her — forslag var aldrig persisteret (se
// GET .../board + lib/peakSuggestions.js). Graceful degradation: se
// loadPeakSuggestionDismissals-kommentaren (migration anvendes manuelt).
router.post("/peak-plans/dismiss-suggestions", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { rider_id: riderId, season_number: seasonNumber } = req.body ?? {};
  if (typeof riderId !== "string" || !riderId) return res.status(400).json({ error: "invalid_rider_id" });
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.status(404).json({ error: "not_found" });
    const season = await resolvePlannerSeason(seasonNumber);
    if (!season) return res.status(409).json({ error: "No active season" });

    const { data: rider } = await supabase.from("riders").select("id, team_id").eq("id", riderId).maybeSingle();
    if (!rider) return res.status(404).json({ error: "Rider not found" });
    if (rider.team_id !== req.team.id) return res.status(403).json({ error: "not_own_rider" });

    const { error: updErr } = await supabase
      .from("riders").update({ peak_suggestions_dismissed_season_id: season.id }).eq("id", riderId);
    if (updErr && updErr.code !== "42703") throw new Error(`riders (dismiss suggestions): ${updErr.message}`);

    res.json({ ok: true, id: riderId });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/peak-plans/board — aggregat for Season Planner-cockpittet (spec §3/§5).
// Ét kald samler ALT master-canvasset + begge skuffer har brug for: holdets ryttere
// (OVR-input + condition + peaks m. trænings-kvalitets-prognose + status + foreslået
// blok) og den fælles sæson-kalender (løb m. datoer, etape-profiler, demand-vektor,
// rival-neutralisering). OVR + egnethed beregnes KLIENT-side fra abilities+demand
// (holder payloaden lille); tq-prognosen bruger den SAMME motor-konsistente kobling
// som race-motoren (resolvePeakTrainingQualities). Launch-gated (flag OFF → enabled:false).
router.get("/peak-plans/board", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.json({ enabled: false });
    // #2518: ?season_number= vælger S1/S2/... — default aktiv sæson (uændret).
    const season = await resolvePlannerSeason(req.query?.season_number);
    const today = copenhagenDateString(new Date());
    const leadup = RACE_V3_TUNING.PEAK_LEADUP_DAYS;
    // #2518: sæson-vælgeren i UI'et bygges fra denne liste (alle oprettede
    // sæsoner, uanset status) — sendt uanset om DEN VALGTE sæson findes, så
    // "Sæson 2 er endnu ikke oprettet" kan vises sammen med en S1-fane at falde
    // tilbage på. #2600: sæson 0 (åbne-beta-fasens bogførings-sæson, 0 løb) er
    // IKKE en rigtig spillesæson og skal aldrig tilbydes i vælgeren.
    // #2883: kaster nu ved fejl (som resten af handleren) — MANGLENDE fejl-
    // håndtering her degraderede tavst til availableSeasons:[], hvilket skjuler
    // sæson-vælgeren HELT (kun rendret ved length > 1) uden en eneste Sentry-
    // linje. Symptomet ville være ikke-til-at-skelne fra "planneren er låst til
    // den aktive sæson" (tre testere, 25/7).
    const { data: allSeasonsRows, error: seasonsErr } = await supabase
      .from("seasons").select("id, number, status").gt("number", 0).order("number", { ascending: true });
    if (seasonsErr) throw new Error(`seasons (available list): ${seasonsErr.message}`);
    const availableSeasons = (allSeasonsRows || []).map((s) => ({ id: s.id, number: s.number, status: s.status }));
    if (!season) return res.json({ enabled: true, season: null, availableSeasons, maxPerRider: MAX_PEAK_PLANS_PER_SEASON, today, leadupDays: leadup, riders: [], races: [] });

    // #3018: hvilken division hører holdet til i NETOP denne sæson? Kommende
    // sæson → ukendt (afgøres ved sæsonskiftet); aktiv → holdets nuværende;
    // afsluttet → den det faktisk kørte i (season_standings). Samme resolver som
    // skrive-stien, så det man kan se og det man kan skrive er samme kalender.
    const { divisionId: seasonDivisionId, pending: divisionPending } = await resolveTeamDivisionForSeason({
      teamId: req.team.id, season, currentDivisionId: req.team.league_division_id ?? null,
    });
    const divisionSettled = !divisionPending;

    const nowOrd = peakNowOrdinal();

    // ── Holdets ryttere + evner + condition + peaks ───────────────────────────
    // birthdate: kun til assistent-forslagets alders-modulering (#2455) —
    // ALDRIG eksponeret i ridersOut (samme skjul som resten af rytter-fladen).
    const { data: riders, error: ridErr } = await supabase
      .from("riders")
      .select("id, firstname, lastname, nationality_code, primary_type, secondary_type, is_academy, squad, birthdate")
      .eq("team_id", req.team.id)
      .eq("is_retired", false);
    if (ridErr) throw new Error(`riders (planner board): ${ridErr.message}`);
    const riderIds = (riders || []).map((r) => r.id);
    if (!riderIds.length) {
      return res.json({ enabled: true, season, availableSeasons, divisionPending: !divisionSettled, maxPerRider: MAX_PEAK_PLANS_PER_SEASON, today, leadupDays: leadup, riders: [], races: [] });
    }

    // #5321: planlæggeren VISER en rating og skal derfor have hele evne-rækken,
    // ikke kun de evner løbsmotoren bruger. Motoren og visningen deler
    // udtrækket; de bruger hver sin projektion af det (se nedenfor).
    const abilityCols = ["rider_id", ...new Set([...RACE_SIM_ABILITY_KEYS, ...REGISTRY_ABILITY_KEYS])].join(", ");
    const [abilitiesRes, condRes, plansRes] = await Promise.all([
      supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", riderIds),
      supabase.from("rider_condition").select("rider_id, form, fatigue, injured_until").in("rider_id", riderIds),
      supabase.from("rider_peak_plans")
        .select("id, rider_id, season_id, target_race_id, window_start, window_end, locked_at, created_at")
        .eq("season_id", season.id).in("rider_id", riderIds),
    ]);
    if (abilitiesRes.error) throw new Error(`rider_derived_abilities (planner board): ${abilitiesRes.error.message}`);
    if (condRes.error) throw new Error(`rider_condition (planner board): ${condRes.error.message}`);
    if (plansRes.error) throw new Error(`rider_peak_plans (planner board): ${plansRes.error.message}`);

    const abilByRider = new Map();
    // #5321: den RÅ evne-række gemmes ved siden af motorens projektion. Motorens
    // map nulstiller manglende evner (`?? 0`) fordi simulatoren kræver tal;
    // rating-beregningen skal se NULL som NULL, præcis som alle andre flader.
    const ratingRowByRider = new Map();
    for (const row of abilitiesRes.data || []) {
      const ab = {};
      for (const k of RACE_SIM_ABILITY_KEYS) ab[k] = row[k] ?? 0;
      abilByRider.set(row.rider_id, ab);
      ratingRowByRider.set(row.rider_id, row);
    }
    const condByRider = new Map((condRes.data || []).map((c) => [c.rider_id, c]));
    const fatigueNowByRider = await fatigueByRiderNow({ supabase, conditions: condRes.data, teamId: req.team.id }); // #7801

    // Trænings-kvalitets-prognose pr. peak-vindue: samme kobling motoren bruger.
    // loadPeakPlans → ordinaler; resolvePeakTrainingQualities muterer vinduerne
    // in-place med .trainingQuality ud fra de fire optakts-signaler (spec §2).
    const peakPlansByRider = await loadPeakPlans({ supabase, seasonId: season.id, riderIds });
    if (peakPlansByRider.size) {
      await resolvePeakTrainingQualities({
        supabase,
        entrants: riderIds.map((id) => ({ rider_id: id, team_id: req.team.id })),
        peakPlansByRider,
      });
    }
    const tqByRiderRace = new Map();
    for (const [rid, windows] of peakPlansByRider) {
      for (const w of windows) {
        if (w.targetRaceId != null) tqByRiderRace.set(`${rid}:${w.targetRaceId}`, w.trainingQuality ?? null);
      }
    }

    const targetRaceIds = [...new Set((plansRes.data || []).map((p) => p.target_race_id).filter(Boolean))];
    const demandForTargets = await loadTargetRaceDemands({ supabase, raceIds: targetRaceIds });

    // ── Sæson-kalender (genbrug buildCalendarModel) + fulde etape-profiler ─────
    // #5517: seniorkalenderen — ungdomspuljer og ungdomsløb holdes ude (squads.withSeniorSquadScope).
    const [racesRes, divisionsRes] = await Promise.all([
      withSeniorSquadScope((senior) => senior(supabase.from("races")
        .select("id, name, race_type, race_class, stages, status, stages_completed, league_division_id, game_day_start, engine_rules_revision"))
        .eq("season_id", season.id)),
      withSeniorSquadScope((senior) => senior(supabase.from("league_divisions").select("id, tier, pool_index, label")).order("tier").order("pool_index")),
    ]);
    if (racesRes.error) throw new Error(`races (planner board): ${racesRes.error.message}`);
    if (divisionsRes.error) throw new Error(`league_divisions (planner board): ${divisionsRes.error.message}`);
    const raceList = racesRes.data || [];
    const allRaceIds = raceList.map((r) => r.id);

    const [scheduleRows, fullProfiles] = await Promise.all([
      fetchAllScheduleRowsWithGameDay(supabase, allRaceIds),
      // #6207: rute-match-kolonnerne (motorens rute) — demandVector nedenfor er motorens løbsvektor.
      fetchAllStageProfiles(supabase, allRaceIds, ROUTE_MATCH_STAGE_COLUMNS),
    ]);
    // #4245: løbsdage pr. løb = distinkte game_day. Afledt af de allerede hentede
    // scheduleRows, intet ekstra DB-kald. Går med i racesOut nedenfor, så
    // formplanens belastnings-chip læser samme tal som Race Hub'ens — SAMME
    // fallback også (stagesByRaceId), så et delvist backfillet løb ikke viser
    // ét tal her og et andet på Race Hub'en.
    const raceDaysByRaceId = raceDaysByRace(scheduleRows || [], {
      stagesByRaceId: new Map(raceList.map((r) => [r.id, r.stages])),
    });

    const model = buildCalendarModel({
      now: new Date(), // #6959: request-grænsen injicerer uret (lineupFrozen)
      races: raceList,
      scheduleRows,
      profileRows: fullProfiles.map((r) => ({ race_id: r.race_id, stage_number: r.stage_number, profile_type: r.profile_type })),
      divisions: divisionsRes.data || [],
      // #3018: den sæson-opløste division, ikke holdets nuværende. null → intet
      // løb markeres isMine, i stedet for at markere den GAMLE divisions løb som
      // "mine" i en kommende sæson (thelamba 26/7: "planlæggeren viser Division
      // 3's kalender for sæson 2 til et hold der rykker op i Division 2").
      teamDivisionId: seasonDivisionId,
    });

    const profByRace = new Map();
    for (const row of fullProfiles) {
      if (!profByRace.has(row.race_id)) profByRace.set(row.race_id, []);
      profByRace.get(row.race_id).push(row);
    }
    const stripByRace = new Map();
    const demandByRace = new Map();
    const routeVectorByRace = new Map(); // #6207: rute-matchens løbsvektor (routeMatch.js)
    const raceRowById = new Map(raceList.map((r) => [r.id, r]));
    for (const [rid, rows] of profByRace) {
      stripByRace.set(rid, stageProfileStrip(rows));
      demandByRace.set(rid, aggregateDemandVector(rows.map((x) => ({ demand_vector: x.demand_vector }))));
      routeVectorByRace.set(rid, raceRouteVector(rows, routeMatchRevisionFor(raceRowById.get(rid))));
    }

    // Rival-neutralisering: alle sæsonens peak-planer m. holds-tilhør → distinkte
    // rival-hold pr. løb (service_role ser alle holds planer).
    const { data: allSeasonPlans, error: rpErr } = await supabase
      .from("rider_peak_plans")
      .select("target_race_id, rider:rider_id(team_id)")
      .eq("season_id", season.id);
    if (rpErr) throw new Error(`rider_peak_plans (rivals): ${rpErr.message}`);
    const rivalCounts = countRivalPeaks(
      (allSeasonPlans || []).map((p) => ({ target_race_id: p.target_race_id, team_id: p.rider?.team_id ?? null })),
      req.team.id
    );

    const raceById = new Map(model.entries.map((e) => [e.id, e]));

    const ridersOut = (riders || []).map((r) => {
      const cond = condByRider.get(r.id) || {};
      const plans = (plansRes.data || []).filter((p) => p.rider_id === r.id);
      return {
        id: r.id,
        firstname: r.firstname,
        lastname: r.lastname,
        nationality: r.nationality_code ?? null,
        primaryType: r.primary_type ?? null,
        secondaryType: r.secondary_type ?? null,
        isAcademy: !!r.is_academy,
        // #3086: Squad-fanens rytterlinje viser "type · alder". Sæson-alderen er
        // den samme SSOT resten af fladen bruger (#3071/#3081/#3085) — regnet på
        // DEN sæson planlæggeren kigger på, ikke wall-clock. birthdate selv
        // forbliver skjult, som overalt ellers på rytter-fladen.
        age: ageForSeason(r.birthdate, season.number),
        // #5992: trup fra det fælles prædikat. Klienten planlægger kun "senior".
        squad: plannerSquadFor(r),
        abilities: abilByRider.get(r.id) || {},
        // #5321: ratingen leveres FÆRDIGBEREGNET. Planlæggeren regnede den før
        // selv ud af `abilities` ovenfor — og det felt er motorens udsnit, ikke
        // hele evne-rækken, så samme rytter kunne stå med ét tal her og et
        // andet på Mit hold, rytterprofilen, auktionerne og ønskelisten.
        // Kilden er den samme opskrift som alle andre flader (ratingFromAbilities
        // → weights/displayRecipes.ratingForRole).
        rating: ratingFromAbilities(ratingRowByRider.get(r.id) ?? null, r.primary_type ?? null),
        form: cond.form ?? null,
        fatigue: fatigueNowByRider.get(r.id) ?? cond.fatigue ?? null,
        injuredUntil: cond.injured_until ?? null,
        peaks: plans.map((p) => {
          const tq = tqByRiderRace.has(`${r.id}:${p.target_race_id}`) ? tqByRiderRace.get(`${r.id}:${p.target_race_id}`) : null;
          const startOrd = dateStringToOrdinal(p.window_start);
          const recommendedFocus = recommendFocusForDemand(demandForTargets.get(p.target_race_id));
          const targetRace = p.target_race_id ? raceById.get(p.target_race_id) : null;
          return {
            ...serializePlan(p, nowOrd),
            targetRaceName: targetRace ? targetRace.name : null,
            trainingQuality: tq,
            status: peakStatus({ trainingQuality: tq, todayOrdinal: nowOrd, windowStartOrdinal: startOrd, leadupDays: leadup }),
            // #3086/#2905: hvad peaken er værd, i formpoint. `current` er null
            // indtil optakten er redet — så viser UI'et spændet gulv..loft alene
            // (ejer-valg 27/7, option C). Afledt af motorens konstanter, aldrig
            // hardkodet i copy.
            value: peakValueFormPoints({ trainingQuality: tq }),
            paybackCollisions: [], // udfyldes i payback-passet nedenfor
            recommendedFocus,
            suggestedTrainingBlock: buildSuggestedTrainingBlock({ recommendedFocus }),
          };
        }),
      };
    });

    // race_id → etape-datoer ("YYYY-MM-DD" CET) fra den allerede hentede sæson-
    // schedule — bruges af racesOut's peakWindow (hul 2) OG assistent-forslagene
    // nedenfor. Intet ekstra DB-kald.
    const stageDatesByRaceId = new Map();
    for (const row of scheduleRows) {
      const ms = Date.parse(row.scheduled_at);
      if (!Number.isFinite(ms)) continue;
      if (!stageDatesByRaceId.has(row.race_id)) stageDatesByRaceId.set(row.race_id, []);
      stageDatesByRaceId.get(row.race_id).push(toCopenhagenISODate(ms));
    }

    // #5992: startet/kørt pr. løb, samme definition som løbskalenderen.
    const startedByRaceId = new Map(raceList.map((r) => [r.id, peakTargetRaceStarted(r)]));
    const racesOut = model.entries
      .filter((e) => e.date)
      .map((e) => {
        const strip = stripByRace.get(e.id) || [];
        return {
          id: e.id,
          name: e.name,
          raceClass: e.raceClass,
          division: e.division,
          isMine: e.isMine,
          date: e.date,
          started: startedByRaceId.get(e.id) === true,
          // #3102 PR 2 (hul 2): det vindue en peak mod DETTE løb ville få, færdig-
          // snappet med præcis samme snapPeakWindow som skrive-stien — så dropdownen
          // kan vise payback-risiko pr. løb FØR valget uden at klienten har sin egen
          // vindue-formel (to formler for samme tal er #3071-fejlklassen).
          peakWindow: snapPeakWindow(stageDatesByRaceId.get(e.id) || []),
          // #4312: ÆGTE sidste etapedato ("YYYY-MM-DD" CET). Uden den regnede
          // frontenden slutdatoen som `date + (gameDayEnd - gameDayStart)`, altså
          // LØBSDAGE lagt oven i en KALENDERDATO. De to er ikke samme enhed
          // (docs/CALENDAR_RULES.md §1: "game_day kan ALDRIG udledes af
          // scheduled_at"; pakkeren lægger flere hele løbsdage inden i hver
          // kalenderdag, D1 kører 75-103 løbsdage over 27-28 datoer). Målt 27/8:
          // 98 af 206 flerdagsløb i S3 fik forkert slutdato, værst de tre Grand
          // Tours med +13 til +14 dage. Vueltaens mærkat sluttede 4. oktober,
          // en uge efter sæsonen. Samme kilde som peakWindow ovenfor, så de to
          // tal kan ikke drifte fra hinanden. Intet ekstra DB-kald.
          dateEnd: lastStageDate(stageDatesByRaceId.get(e.id)),
          gameDayStart: e.gameDayStart,
          gameDayEnd: e.gameDayEnd,
          stages: e.stages,
          // #4245: LØBSDAGE pr. løb (distinkte game_day), så formplanens belastnings-
          // chip ikke summerer etaper klient-side. Må ALDRIG regnes som gameDayEnd -
          // gameDayStart + 1: det spænd er BINDINGEN (ejer-direktiv 25/8, #4217,
          // docs/CALENDAR_RULES.md §2b + §8), ikke de dage rytteren faktisk kører.
          // Fallback for løb uden game_day-rækker ligger i raceDaysByRace ovenfor.
          raceDays: raceDaysByRaceId.get(e.id) ?? 1,
          terrain: e.terrain,
          terrainProfile: e.terrainProfile, // #6683: løbets dominerende profile_type (ét farvet ikon pr. etapetype)
          stageProfiles: strip,
          profileSummary: raceProfileSummary(strip),
          // #6207: motorens løbsvektor, så planner-skuffens rute-match er samme tal
          // som holdudtagelsen og sæsonmatrixen (fokus-anbefalingen bruger stadig demandByRace).
          demandVector: routeVectorByRace.get(e.id) || null,
          rivalPeakCount: rivalCounts.get(e.id) || 0,
        };
      });

    // ── Assistent-forslag (#2455) ──────────────────────────────────────────────
    // Ejer-ønske 13/7: hver rytter skal have et udfyldt form-program som FORSLAG
    // fra start. Kun ryttere med under assistentens alders-loft ægte peak-planer
    // (og som ikke selv har nulstillet til blank denne sæson) får resterende
    // slots fyldt — RENT beregnet, ALDRIG en rider_peak_plans-række (se
    // lib/peakSuggestions.js's topkommentar for hvorfor). Forsvinder automatisk
    // fra næste board-kald den dag manageren opretter en ægte plan for slottet.
    // #3018: ingen forslag når divisionen ikke er afgjort. Forslagene vælger blandt
    // `isMine`-løb, så de ville enten være tomme (isMine er nu false overalt) eller
    // — hvis nogen senere løsner det filter — anbefale løb i den gamle division.
    // Eksplicit guard frem for at hvile på en tom candidateRaces-liste.
    // #3086: rytterens ægte løbsprogram hentes nu for HELE truppen, ikke kun de
    // ryttere der får forslag — payback-kollisionen (nedenfor) skal kunne beregnes
    // for en rytter der allerede har begge sine peaks sat. Samme ét-hold-scopede
    // query som før, bare med hele rider-listen. #3102 PR 2: `manual` driver
    // forslagene (uændret diskriminator), `all` driver payback + belastning.
    const { manual: registeredByRider, all: allEntriesByRider } = await loadRegisteredRaceIds(riderIds, allRaceIds);

    // #3102 PR 2 (hul 2 + #2772): rytterens fulde løbsprogram (alle entries, auto
    // som manuelle) eksponeres pr. rytter, så klienten kan (a) vise payback-
    // risiko PR. LØB i formplanens dropdown FØR valget (kombineret med løbets
    // færdig-snappede `peakWindow` + `paybackDays` i responsen) og (b) vise
    // sæson-belastning (løbsdage) pr. rytter uden ekstra kald.
    for (const rd of ridersOut) {
      rd.registeredRaceIds = [...(allEntriesByRider.get(rd.id) || [])];
    }

    const suggestRiderIdSet = new Set(
      // #5992: kun seniortruppen får forslag (peak-mål er seniorkalenderens løb).
      divisionSettled ? ridersOut.filter((r) => r.squad === "senior" && r.peaks.length < MAX_PEAK_PLANS_PER_SEASON).map((r) => r.id) : [],
    );
    if (suggestRiderIdSet.size) {
      const suggestRiderIds = [...suggestRiderIdSet];
      const dismissedSet = await loadPeakSuggestionDismissals(suggestRiderIds, season.id);
      const riderById = new Map((riders || []).map((r) => [r.id, r]));

      for (const rd of ridersOut) {
        if (!suggestRiderIdSet.has(rd.id) || dismissedSet.has(rd.id)) continue;

        // Ekskludér løb rytteren allerede har en ÆGTE plan mod (duplicate_target-
        // parallel) + spacing mod de ægte vinduers centre (reservedOrds).
        const realTargetIds = new Set(rd.peaks.map((p) => p.targetRaceId).filter(Boolean));
        const reservedOrds = rd.peaks.map((p) => dateStringToOrdinal(p.windowStart)).filter((o) => o != null);
        const candidateRaces = racesOut
          .filter((r) => r.isMine && r.date && !r.started && !realTargetIds.has(r.id))
          .map((r) => ({ id: r.id, ord: dateStringToOrdinal(r.date), demandVector: r.demandVector }))
          .filter((r) => r.ord != null && r.ord >= nowOrd);

        const suggestions = suggestPeaksForRider({
          rider: { birthdate: riderById.get(rd.id)?.birthdate ?? null },
          abilities: rd.abilities,
          candidateRaces,
          stageDatesByRaceId,
          registeredRaceIds: registeredByRider.get(rd.id) || new Set(),
          existingPeakCount: rd.peaks.length,
          reservedOrds,
          seasonNumber: season.number,
          leadupDays: leadup,
          windowRadiusDays: PEAK_WINDOW_RADIUS_DAYS,
        });

        // #3088/#4212 (ejer-beslutning 28/8): assistenten kan anbefale INTET
        // (yderligere) peak — se peakSuggestions.js's topkommentar for
        // roden. Genbruger samme dismiss-mekanisme (peak_suggestions_
        // dismissed_season_id) som en almindelig forslags-afvisning —
        // "Behold én peak" i skuffen kalder dismiss-suggestions.
        if (shouldRecommendNoPeak({ suggestions, existingPeakCount: rd.peaks.length })) {
          rd.peaks.push(buildNoPeakSuggestion({ riderId: rd.id, seasonId: season.id }));
          continue;
        }

        for (const s of suggestions) {
          const targetRace = raceById.get(s.targetRaceId);
          const recommendedFocus = recommendFocusForDemand(demandByRace.get(s.targetRaceId));
          rd.peaks.push({
            id: `sugg:${rd.id}:${s.targetRaceId}`,
            riderId: rd.id,
            seasonId: season.id,
            targetRaceId: s.targetRaceId,
            targetRaceName: targetRace ? targetRace.name : null,
            windowStart: s.windowStart,
            windowEnd: s.windowEnd,
            lockedAt: null,
            locked: false,
            createdAt: null,
            trainingQuality: null,
            status: "pending",
            value: peakValueFormPoints({ trainingQuality: null }),
            paybackCollisions: [],
            recommendedFocus,
            suggestedTrainingBlock: buildSuggestedTrainingBlock({ recommendedFocus }),
            isSuggestion: true,
            suggestionReason: s.reason,
          });
        }
      }
    }

    // ── Payback-kollisioner (#3086/#2905) ─────────────────────────────────────
    // Den beslutning planlæggeren indtil nu slet ikke understøttede: du betaler
    // for en formtop, og betalingen (PEAK_PAYBACK i de PEAK_PAYBACK_DAYS dage
    // efter vinduet) rammer et løb du også skulle køre. Regnet EFTER forslagene
    // er lagt på, så et endnu-uaccepteret forslag advarer på præcis samme måde
    // som en ægte peak — ellers ville "Accept all" kunne gemme kollisionen.
    //
    // "Løb rytteren er udtaget til" = ALLE entries (manuelle OG auto-fyldte —
    // hul 1 fra #3093: en auto-fyldt rytter stiller også til start i payback-
    // hullet, så varslet skal ikke afhænge af HVEM der satte ham på startlisten)
    // PLUS rytterens øvrige peak-mål, som man per definition har tænkt sig at
    // køre. Et vindues eget mål-løb ligger inde i vinduet og filtreres fra igen
    // nedenfor. Forslags-diskriminatoren (kun manuelle, #1835) er uændret ovenfor.
    const raceOrdById = new Map();
    for (const r of racesOut) {
      const ord = dateStringToOrdinal(r.date);
      if (ord != null) raceOrdById.set(r.id, ord);
    }
    for (const rd of ridersOut) {
      if (!rd.peaks.length) continue;
      const windows = rd.peaks
        .map((p) => ({ targetRaceId: p.targetRaceId ?? null, endOrdinal: dateStringToOrdinal(p.windowEnd) }))
        .filter((w) => w.endOrdinal != null);
      if (!windows.length) continue;

      const raceIdsToCheck = new Set(allEntriesByRider.get(rd.id) || []);
      for (const p of rd.peaks) if (p.targetRaceId) raceIdsToCheck.add(p.targetRaceId);
      const otherRaces = [...raceIdsToCheck]
        .map((raceId) => ({ raceId, ord: raceOrdById.get(raceId) }))
        .filter((x) => x.ord != null);
      if (!otherRaces.length) continue;

      const hits = findPaybackCollisions({ windows, otherRaces })
        .filter((h) => h.raceId !== h.peakTargetRaceId);
      if (!hits.length) continue;

      const byTarget = new Map();
      for (const h of hits) {
        if (!byTarget.has(h.peakTargetRaceId)) byTarget.set(h.peakTargetRaceId, []);
        byTarget.get(h.peakTargetRaceId).push({
          raceId: h.raceId,
          raceName: raceById.get(h.raceId)?.name ?? null,
          daysAfterPeak: h.daysAfterPeak,
        });
      }
      for (const p of rd.peaks) {
        p.paybackCollisions = byTarget.get(p.targetRaceId ?? null) || [];
      }
    }

    res.json({
      enabled: true,
      season,
      availableSeasons,
      // #3018: fortæl UI'et at ingen af løbene kan tilskrives holdet endnu, så det
      // kan vise den ærlige "din division afgøres ved sæsonskiftet"-tilstand i
      // stedet for et tomt bræt (mine-filteret ville ellers matche nul løb).
      divisionPending: !divisionSettled,
      // #5841: samme "forventet"-division som kalenderen (holdets nuværende), kun mens divisionen er uafgjort.
      expectedDivision: divisionPending ? (divisionsRes.data || []).find((d) => d.id === req.team.league_division_id)?.tier ?? null : null,
      maxPerRider: MAX_PEAK_PLANS_PER_SEASON,
      today,
      leadupDays: leadup,
      // #3086: payback-vinduets længde, så UI'et kan sige "koster −14 i 7 dage
      // efter" uden at hardkode motorens konstant i en oversættelses-streng.
      paybackDays: RACE_V3_TUNING.PEAK_PAYBACK_DAYS,
      riders: ridersOut,
      races: racesOut,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/peak-plans/:id/accept-training — skriv den valgte uges rytme fra
// suggestedTrainingBlock til rytterens individuelle training_week_plans (per-rytter
// override, #1895). IKKE-DESTRUKTIVT: sker kun ved eksplicit accept fra skuffen
// ("Auto-plan training"). Body: { week: "build" | "taper" }. Launch-gated.
router.post("/peak-plans/:id/accept-training", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const planId = req.params.id;
  const week = req.body?.week;
  if (week !== "build" && week !== "taper") return res.status(400).json({ error: "invalid_week" });
  try {
    if (!(await peakPlannerEnabledFor(req))) return res.status(404).json({ error: "not_found" });
    const owned = await loadOwnedPeakPlan(planId, req.team.id);
    if (owned.error) return res.status(owned.status).json({ error: owned.error });
    const plan = owned.plan;

    const block = await suggestedBlockForRace(plan.target_race_id);
    const days = block.weekRhythms?.[week];
    if (!isValidWeekPlanDays(days)) return res.status(500).json({ error: "invalid_suggested_days" });

    // Manuel select-then-write: partial unique index kan ikke udtrykkes via onConflict
    // (samme mønster som PUT /training/week-plan/:riderId).
    const { data: existing, error: selErr } = await supabase
      .from("training_week_plans").select("id")
      .eq("team_id", req.team.id).eq("rider_id", plan.rider_id).maybeSingle();
    if (selErr) throw new Error(`training_week_plans (accept select): ${selErr.message}`);
    const now = new Date().toISOString();
    if (existing) {
      const { error: updErr } = await supabase
        .from("training_week_plans").update({ days, updated_at: now }).eq("id", existing.id);
      if (updErr) throw new Error(`training_week_plans (accept update): ${updErr.message}`);
    } else {
      const { error: insErr } = await supabase
        .from("training_week_plans").insert({ team_id: req.team.id, rider_id: plan.rider_id, days, updated_at: now });
      if (insErr) throw new Error(`training_week_plans (accept insert): ${insErr.message}`);
    }
    res.json({ ok: true, riderId: plan.rider_id, week, days, recommendedFocus: block.recommendedFocus });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// ═══ #1307: HOLDUDTAGELSE ════════════════════════════════════════════════════

// GET /api/races/:raceId/selection — kontekst for managerens egen udtagelse.
// enabled=false (flag OFF) → UI skjuler panelet; resten af payload udelades.
router.get("/races/:raceId/selection", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    // #2376: v3-scoring-flaget eksponeres uafhængigt af v2 (selection-UI'et gater
    // free_role-valgmuligheden på DETTE felt) — læses altid, billigt key/value-opslag.
    const raceV3Enabled = await isRaceEngineV3ScoringEnabled(supabase, { isBetaTester });
    const { data: race, error } = await supabase
      .from("races")
      // #2637: stages_completed er nu med — panelet skal kunne se om løbet er "live"
      // (0 < stages_completed < stages), så det kan forhindre TILFØJELSER til en
      // frosset trup client-side (fjernelse er stadig altid tilladt, se PUT /selection).
      // #4701: scheduled_for skal med — getSelectionContext vurderer skadesstatus mod
      // LØBETS startdato, ikke "nu" (raceSelectionReferenceDateStr, riderEligibility.js).
      .select("id, name, race_type, race_class, stages, stages_completed, status, season_id, league_division_id, scheduled_for, squad, engine_rules_revision")
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!race) return res.status(404).json({ error: "race_not_found" });
    if (!enabled) return res.json({ enabled: false, race: { id: race.id, status: race.status }, race_v3_enabled: raceV3Enabled });

    // #1954: pulje-eligibility op-front (samme gate som PUT, lib/raceBinding.teamInRacePool)
    // så UI kan vise et read-only "ikke dit løb"-panel i stedet for at lade en hel
    // opstilling bygges og fejle ved gem med selection_wrong_pool.
    // #5843: trup-bevidst — et U23-/juniorløb matches mod holdets U23-/juniorpulje
    // (race.squad skal derfor med i select'en ovenfor; uden den var alle ungdomsløb
    // "ikke dit løb", og auto-udtagelsen kunne ikke ændres). Seniorløb: uændret.
    const eligible = teamInRaceSquadPool({ team: req.team, race });
    const ctx = await getSelectionContext({ supabase, race, teamId: req.team.id });

    // #5301: har holdet trukket sig? PUT /selection har allerede gaten (409
    // selection_withdrawn, #4306) — men GET fortalte det ikke, så panelet viste en
    // redigerbar opstilling hvis gem altid ville fejle, og Dashboard-nudgen
    // (isSquadSelectionMissing, #3042) bad om en trup til et løb holdet havde meldt
    // fra. Samme opslag som gaten, så visning og gem ikke kan drive fra hinanden.
    const { data: withdrawalRow, error: wErr } = await supabase
      .from("race_withdrawals").select("race_id, withdrawn_reason")
      .eq("race_id", race.id).eq("team_id", req.team.id).maybeSingle();
    if (wErr) return res.status(500).json({ error: wErr.message });
    // #6740: en "did_not_start"-afmelding (holdet blev fjernet ved start) er inaktiv som
    // enhver afmelding (`withdrawn`, så Race Centre, dashboard-påmindelsen og panelet
    // ikke beder om en trup), men teksterne læser `did_not_start` FØRST: det var ikke et
    // frivilligt fravalg, og "deltag igen" findes ikke.
    const didNotStart = withdrawalRow?.withdrawn_reason === DID_NOT_START_REASON;
    const withdrawn = Boolean(withdrawalRow);

    // #2265: binding-info pr. rytter — hvem er allerede optaget i et ANDET løb hvis
    // in-game-dag-vindue overlapper DETTE løbs? Samme datavej som PUT-guarden
    // (loadTeamBindingContext), så panelet kan gråne bundne ryttere op-front i stedet
    // for at lade en opstilling bygges og først fejle ved gem (409 selection_rider_bound).
    // Overlap beregnes server-side; kun {rider_id, bound_race_id, bound_race_name} sendes.
    let boundRiders = [];
    if (eligible) {
      const binding = await loadTeamBindingContext({ supabase, race, teamId: req.team.id });
      const details = mapRiderBindingDetails({
        riderIds: ctx.riders.map((r) => r.id),
        thisWindow: binding.thisWindow,
        otherRaces: binding.otherRaces,
      });
      if (details.size) {
        const boundRaceIds = [...new Set(details.values())];
        const { data: boundRaces, error: nameErr } = await supabase
          .from("races").select("id, name").in("id", boundRaceIds);
        if (nameErr) return res.status(500).json({ error: nameErr.message });
        const nameById = new Map((boundRaces || []).map((r) => [r.id, r.name]));
        boundRiders = [...details.entries()].map(([rider_id, raceId]) => ({
          rider_id, bound_race_id: raceId, bound_race_name: nameById.get(raceId) ?? null,
        }));
      }
    }
    // #6984 M4 + M8: holdlægens ord (kun condition_model_v2; null = intet vises).
    // #7801: lægen lægger selv datoens etaper oveni, så den får morgenens træthed.
    const doctor = eligible ? await loadDoctorReportForSelection({ supabase, race, teamId: req.team.id, riders: ridersAtOpeningFatigue(ctx) }) : null;
    // #6959: trup-låsen (samme regel som taktikken) så panelet kan vise den, også i en pause.
    const lineupLocked = await isRaceLineupLockedNow({ supabase, race, now: new Date() });
    // #6321: klienten skal kende v3-gaten, saa den aldrig afviser et gem serveren accepterer (#4295).
    res.json({ enabled: true, eligible, withdrawn, did_not_start: didNotStart, race, lineup_locked: lineupLocked, ...ctx, bound_riders: boundRiders, race_v3_enabled: raceV3Enabled, doctor, sprint_leader_allowed: raceAllowsCoCaptain(race) });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Hent ALLE race_stage_schedule-rækker for en liste race-ids uden tavs trunkering.
// Det gamle `.in(race_ids.slice(0,1000))` ramte BÅDE id-listens 1000-grænse OG
// PostgREST's 1000-RÆKKERS default-cap (race_stage_schedule har én række pr. etape,
// så en etape-tung sæson sprænger 1000 rækker længe før 1000 løb). En trunkeret
// schedule giver et null binding-vindue → en committed rytter i et overlappende løb
// låses ikke → dobbeltbooking (#1823's 1b-hul). Chunk id-listen + range-paginer hver
// chunk (jf. reference_postgrest_1000_row_cap_in_scripts). Degraderer som før ved fejl.
async function fetchAllScheduleRows(supabase, raceIds) {
  const PAGE = 1000;
  const ID_CHUNK = 300;
  const rows = [];
  for (let i = 0; i < raceIds.length; i += ID_CHUNK) {
    const chunk = raceIds.slice(i, i + ID_CHUNK);
    for (let from = 0; ; from += PAGE) {
      // #3126: .order() på PK (race_id, stage_number) — uden en deterministisk
      // totalordning garanterer Postgres ikke stabil rækkefølge mellem .range()-
      // sider, så rækker kan hoppe mellem sider og forsvinde/duplikeres (samme
      // fejlklasse som #3113-dobbeltbookingen).
      const { data, error } = await supabase
        .from("race_stage_schedule").select("race_id, scheduled_at")
        .in("race_id", chunk)
        .order("race_id", { ascending: true })
        .order("stage_number", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) break;
      rows.push(...(data || []));
      if (!data || data.length < PAGE) break;
    }
  }
  return rows;
}

// Range-pagineret + id-chunked load af race_stage_profiles. race_stage_profiles-rækker
// = løb × etaper, så et fuld-sæson-løb-sæt overstiger PostgREST's 1000-rækkers cap; en
// rå .in() trunkerer TAVST (samme klasse som #1798/#1839). Spejler fetchAllScheduleRows.
async function fetchAllStageProfiles(supabase, raceIds, columns) {
  const PAGE = 1000;
  const ID_CHUNK = 300;
  const rows = [];
  for (let i = 0; i < raceIds.length; i += ID_CHUNK) {
    const chunk = raceIds.slice(i, i + ID_CHUNK);
    for (let from = 0; ; from += PAGE) {
      // #3126: .order() på UNIQUE (race_id, stage_number) — se fetchAllScheduleRows
      // ovenfor for hvorfor et uordnet .range() genindfører #3113-fejlklassen.
      const { data, error } = await supabase
        .from("race_stage_profiles").select(columns)
        .in("race_id", chunk)
        .order("race_id", { ascending: true })
        .order("stage_number", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) break;
      rows.push(...(data || []));
      if (!data || data.length < PAGE) break;
    }
  }
  return rows;
}

// Range-pagineret + id-chunked load af race_stage_schedule MED game_day + stage_number.
// fetchAllScheduleRows ovenfor henter kun (race_id, scheduled_at) til binding-vinduer;
// kalenderen har brug for game_day (in-game-dag = kalender-sandheden) + stage_number.
// Samme cap-sikre mønster (#1823/#1798) så fuld-sæson-schedule ikke trunkeres tavst.
async function fetchAllScheduleRowsWithGameDay(supabase, raceIds) {
  const PAGE = 1000;
  const ID_CHUNK = 300;
  const rows = [];
  for (let i = 0; i < raceIds.length; i += ID_CHUNK) {
    const chunk = raceIds.slice(i, i + ID_CHUNK);
    for (let from = 0; ; from += PAGE) {
      // #3126: .order() på PK (race_id, stage_number) — se fetchAllScheduleRows
      // ovenfor for hvorfor et uordnet .range() genindfører #3113-fejlklassen.
      const { data, error } = await supabase
        .from("race_stage_schedule").select("race_id, stage_number, scheduled_at, game_day")
        .in("race_id", chunk)
        .order("race_id", { ascending: true })
        .order("stage_number", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`race_stage_schedule (calendar): ${error.message}`);
      rows.push(...(data || []));
      if (!data || data.length < PAGE) break;
    }
  }
  return rows;
}

// Holdets entries i ÉN sæsons løb — sæson-scopet via inner-join i stedet for en
// id-liste. #2861 rod-årsag: kalenderen sendte tidligere hele sæsonens race-ids til
// `.in("race_id", raceIds)`. 423 løb (S1) / 455 løb (S2) × 36-tegns UUID = en ~16 KB
// GET-URL, som PostgREST-kanten afviser → undici "TypeError: fetch failed" EFTER ~7,9 s.
// Præcis samme klasse som #2516 (Sentry CYCLINGZONE-33) — og her blev fejlen oven i
// købet slugt (`const { data: entries } = await …` uden error-check), så kalenderen
// brændte ~7,9 s pr. load OG satte entered/leaderSet tavst til false for alle.
//
// Inner-joinet sender ingen id-liste: filteret er `races.season_id`, hvilket måler
// 3,3 ms i Postgres og 57-136 ms over PostgREST. `races!inner()` (tom kolonne-liste)
// bruger relationen som filter uden at hente løbs-kolonner med tilbage.
//
// Service-role bypasser RLS, så team_id-filteret gentages eksplicit (#match-ui-filter).
// Range-pagineret + eksplicit ORDER BY: et holds entries er ryttere × løb og nærmer sig
// PostgRESTs tavse 1000-rækkers cap over en fuld sæson (#1798/#1839-klassen).
async function fetchTeamSeasonRaceEntries(supabase, teamId, seasonId) {
  if (!teamId || !seasonId) return [];
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("race_entries")
      .select("race_id, race_role, races!inner()")
      .eq("team_id", teamId)
      .eq("races.season_id", seasonId)
      .order("race_id", { ascending: true })
      .order("rider_id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`race_entries (calendar): ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

// GET /api/races/calendar — spiller-vendt månedlig løbskalender (#in-game-race-calendar).
//
// AFKOBLET FRA RACE-MOTOREN: i modsætning til /races/distribution er denne læse-sti
// IKKE gated på isRaceEngineV2Enabled. Kalenderen skal kunne renderes selv når
// race_engine_v2_enabled='off' (kill-switch) — den viser hvad der ER planlagt i
// sæsonen, uafhængigt af om simuleringen kører. Gaten her er udelukkende "der findes
// en aktiv sæson med planlagte løb". Selve motorens/schedulerens gates røres ALDRIG.
//
// game_day (in-game-dag-ordinal) er sandheden for hvilken kalenderdag et løb ligger
// på; scheduled_at bruges kun til at udlede CET-datoen for hver game_day. Read-only —
// ingen mutation rammer denne flade.
//
// #2861 (perf): tre parallelle bølger i stedet for fem sekventielle round-trips, og
// et sæson-scopet entry-join i stedet for en 16 KB id-liste. Cachen er per (sæson,
// hold) — kun isMine/leaderSet er hold-specifikke, men response-cachen er
// HTTP-niveau, så nøglen scopes med holdets id.
router.get("/races/calendar", requireAuth, cached({
  namespace: "calendar",
  ttlMs: CACHE_TTL.calendar,
  keyExtras: (req) => String(req.team?.id ?? "none"),
}, async (req, res) => {
  try {
    // #2449/#2518: ?season_number= viser en SPECIFIK sæsons kalender (fx S2 før
    // den er startet, jf. #2276-tier-kaskaden) — default (uden param) er UÆNDRET
    // adfærd (den aktive sæson). availableSeasons driver sæson-vælgeren i UI'et.
    const seasonNumberRaw = req.query?.season_number;
    const seasonNumber = Number(seasonNumberRaw);
    const wantsExplicitSeason =
      Number.isFinite(seasonNumber) && seasonNumberRaw !== undefined && seasonNumberRaw !== "";
    // #5405: `status` hentes med, så handleren kan afgøre om holdets division
    // overhovedet ER afgjort for den viste sæson (teamDivisionKnownForSeason).
    const seasonQuery = supabase
      .from("seasons")
      .select("id, number, status, start_date, race_days_total, race_days_completed");

    // Bølge 1 — sæson-opslaget, sæson-listen og divisions-træet afhænger hverken af
    // hinanden eller af noget andet. De kørte før sekventielt (3 round-trips i serie).
    const [seasonRes, allSeasonsRes, divisionsRes] = await Promise.all([
      wantsExplicitSeason
        ? seasonQuery.eq("number", seasonNumber).maybeSingle()
        : seasonQuery.eq("status", "active").maybeSingle(),
      // #2600: sæson 0 (åbne-beta-fasens bogførings-sæson, 0 løb) er ikke en rigtig
      // spillesæson og skal aldrig tilbydes i kalenderens sæson-vælger.
      supabase.from("seasons").select("id, number, status").gt("number", 0).order("number", { ascending: true }),
      // #5517: kun seniorernes divisions-træ (squads.withSeniorSquadScope).
      withSeniorSquadScope((senior) => senior(supabase.from("league_divisions").select("id, tier, pool_index, label")).order("tier").order("pool_index")),
    ]);
    const { data: season, error: seasonErr } = seasonRes;
    if (seasonErr) throw new Error(`seasons (calendar): ${seasonErr.message}`);
    // #2883: kaster ved fejl (samme fix som board-endpointet — se dets kommentar).
    const { data: allSeasonsRows, error: allSeasonsErr } = allSeasonsRes;
    if (allSeasonsErr) throw new Error(`seasons (available list, calendar): ${allSeasonsErr.message}`);
    if (divisionsRes.error) throw new Error(`league_divisions (calendar): ${divisionsRes.error.message}`);
    const availableSeasons = (allSeasonsRows || []).map((s) => ({ id: s.id, number: s.number, status: s.status }));
    if (!season) {
      return res.json({ season: null, availableSeasons, entries: [], days: [], divisions: [], ownPoolId: req.team?.league_division_id ?? null, divisionPending: false });
    }
    const divisions = divisionsRes.data;

    // #5405 (rapport §3f): holdets NUVÆRENDE pulje beskriver den AKTIVE sæson.
    // For en sæson med status 'upcoming' er op-/nedrykningen ikke afgjort endnu
    // (den sker ved sæsonskiftet), så en "mit holds løb"-markering bygget på den
    // nuværende pulje peger for langt de fleste managers på løb holdet ikke skal
    // køre. Vi gætter ikke: ingen isMine, ingen egen-pulje, og et eksplicit
    // divisionPending-flag så fladen kan sige det rent ud. Samme feltnavn og
    // samme diskriminator som planlægger-endpointet allerede bruger
    // (teamDivisionKnownForSeason, plannerBoard.js / #3018).
    //
    // Gaten ophæver sig selv ved cutoveren uden ny deploy: compressPyramid.js
    // skriver de nye league_division_id FØR transitionen promoverer sæsonen til
    // 'active'. En AKTIV (eller afsluttet) sæsons svar er derfor uændret.
    const divisionPending = !teamDivisionKnownForSeason(season.status);
    // #6875: en AFSLUTTET sæsons pulje er den fra slutstillingen, ikke holdets
    // nuværende (op-/nedrykning). Samme kilde som planlæggeren og boardet
    // (resolveTeamDivisionForSeason); den aktive sæson bruger stadig den nuværende.
    const ownPoolPromise = divisionPending || !req.team?.id
      ? Promise.resolve(null)
      : resolveTeamDivisionForSeason({
        teamId: req.team.id, season, currentDivisionId: req.team.league_division_id ?? null,
      }).then((r) => r.divisionId);

    // Bølge 2 — løbene og holdets entries afhænger begge KUN af season.id. Entry-loadet
    // ventede før på raceIds (og sendte dem som id-liste); joinet gør det unødvendigt.
    const [racesRes, teamEntryRows, teamWithdrawnRaceIds, ownPoolId] = await Promise.all([
      // #5517: seniorkalenderen — ungdomsløb holdes ude (squads.withSeniorSquadScope).
      // #9205: cancelled_at viser aflyste løb. Deploy-vinduet før auto-migrate (#2642):
      // mangler kolonnen, hentes løbene uden den (ingen løb er aflyst endnu).
      (async () => {
        const load = (cols) => withSeniorSquadScope((senior) => senior(supabase
          .from("races")
          .select(cols))
          .eq("season_id", season.id));
        const base = "id, name, race_type, race_class, stages, status, stages_completed, league_division_id, game_day_start";
        const res = await load(`${base}, cancelled_at`);
        if (res.error && String(res.error.message || "").includes("cancelled_at")) return load(base);
        return res;
      })(),
      fetchTeamSeasonRaceEntries(supabase, req.team?.id, season.id),
      // #6514: afmeldte løb (entries bevares ved afmelding) må ikke ligne en udtagelse i kalenderkortet.
      // Fejl-blød: en fejl her maa ikke vaelte hele kalenderen (feltet bruges kun af kalenderkortet).
      req.team?.id
        ? loadWithdrawnRaceIdsForTeam({ supabase, teamId: req.team.id }).catch((err) => {
          captureException(err, { tags: { route: "calendar", step: "withdrawn-races" } });
          return new Set();
        })
        : Promise.resolve(new Set()),
      ownPoolPromise,
    ]);
    if (racesRes.error) throw new Error(`races (calendar): ${racesRes.error.message}`);
    const raceList = racesRes.data || [];
    const raceIds = raceList.map((r) => r.id);

    // Bølge 3 — schedule + profiler er de eneste der reelt kræver raceIds.
    const [scheduleRows, profileRows] = await Promise.all([
      fetchAllScheduleRowsWithGameDay(supabase, raceIds),
      fetchAllStageProfiles(supabase, raceIds, "race_id, stage_number, profile_type"),
    ]);

    // "Mit holds løb" + "din leder"-flag. En leder er sat når holdet har en
    // kaptajn/sprint-kaptajn-entry i løbet.
    const teamEntryRaceIds = new Set();
    const teamLeaderRaceIds = new Set();
    const entryCounts = new Map();
    for (const e of teamEntryRows) {
      teamEntryRaceIds.add(e.race_id);
      entryCounts.set(e.race_id, (entryCounts.get(e.race_id) || 0) + 1);
      if (e.race_role === "captain" || e.race_role === "sprint_captain") teamLeaderRaceIds.add(e.race_id);
    }
    // #7533: én gemt rytter er ikke "Klar". Under startgulvet (MIN_RACE_ENTRIES) stiller
    // holdet ikke op, så kalenderen skal sige "Mangler".
    const teamShortRaceIds = new Set([...entryCounts].filter(([, n]) => n < MIN_RACE_ENTRIES).map(([id]) => id));

    const model = buildCalendarModel({
      now: new Date(), // #6959: request-grænsen injicerer uret (lineupFrozen)
      races: raceList,
      scheduleRows,
      profileRows,
      divisions: divisions || [],
      // #5405: null → buildCalendarModel sætter isMine=false på HVERT løb.
      teamDivisionId: ownPoolId,
      teamEntryRaceIds,
      teamShortRaceIds,
      teamEntryCounts: entryCounts, // #7561
      teamLeaderRaceIds,
      teamWithdrawnRaceIds,
    });

    res.json({
      season: {
        id: season.id,
        number: season.number,
        raceDaysTotal: season.race_days_total ?? null,
        raceDaysCompleted: season.race_days_completed ?? null,
      },
      availableSeasons,
      ownPoolId,
      divisionPending,
      // #5841: holdets nuværende division, vist som "forventet" mens den kommende sæsons division er uafgjort.
      expectedDivision: divisionPending ? (divisions || []).find((d) => d.id === req.team?.league_division_id)?.tier ?? null : null,
      days: model.days,
      divisions: model.divisions,
      entries: model.entries.map(toCalendarWireEntry),
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
}));

// Holdets gemte udtagelser (rider_id + race_role) i en liste egen-pulje-løb. Chunket
// (#1307-mønster, selectInChunks) — en fuld sæson kan runde IN_CHUNK_SIZE=200 løb.
async function fetchTeamRaceEntriesWithRider(supabase, teamId, raceIds) {
  if (!raceIds.length) return [];
  const { data, error } = await selectInChunks({
    supabase, table: "race_entries", columns: "race_id, rider_id, race_role",
    inColumn: "race_id", ids: raceIds, extra: (q) => q.eq("team_id", teamId), orderBy: ["race_id", "rider_id"], // #8797
  });
  if (error) throw new Error(`race_entries (selection/season): ${error.message}`);
  return data;
}

// #1146: GET /api/races/selection/season — read-only aggregat til sæsonmatrixen
// (rytter × løbsdag) i /planning?tab=selection&view=season. Egen-pulje-løb som
// løbsdags-spænd (raceGameDaySpan-semantikken — HARD INVARIANT: display kommer
// KUN herfra, ALDRIG fra bindingWindow, som falder tilbage til CET-ordinaler og
// ville vise ~20000 i UI'et), holdets gemte udtagelser i disse løb, roster m.
// evner + rute-match-demand-vektor (aggregateDemandVector — samme funktion som
// peak-plans/board bruger, så "Route match"-linsen (frontend/src/lib/suitability.js)
// regner på PRÆCIS samme grundlag), trupstørrelse pr. løb (selectionSizeForRace)
// og en game_day→dato-mapping for date-bånd-headeren (buildGameDayDateMap, dækker
// ALLE puljers schedule — som kalenderen — så en hviledag i EGEN pulje stadig kan
// vise en dato, hvis en anden puljes løb kører den game_day).
//
// Read-only: gem sker via PUT /races/selection/bulk (#4316, endnu ikke merged —
// se PR-beskrivelsen). ?season_number= browser en anden sæson read-only (samme
// mønster som kalenderen/#4102).
router.get("/races/selection/season", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ enabled: false });

    const seasonNumberRaw = req.query?.season_number;
    const seasonNumber = Number(seasonNumberRaw);
    const wantsExplicitSeason =
      Number.isFinite(seasonNumber) && seasonNumberRaw !== undefined && seasonNumberRaw !== "";
    const seasonQuery = supabase.from("seasons").select("id, number");
    const [{ data: season, error: seasonErr }, { data: activeSeasonRow, error: activeErr }] = await Promise.all([
      wantsExplicitSeason ? seasonQuery.eq("number", seasonNumber).maybeSingle() : seasonQuery.eq("status", "active").maybeSingle(),
      supabase.from("seasons").select("number").eq("status", "active").maybeSingle(),
    ]);
    if (seasonErr) throw new Error(`seasons (selection/season): ${seasonErr.message}`);
    if (activeErr) throw new Error(`seasons (active check, selection/season): ${activeErr.message}`);
    const ownPoolId = req.team?.league_division_id ?? null;
    if (!season) {
      return res.json({ enabled: true, season: null, ownPoolId, readOnly: false, races: [], riders: [], entries: [], withdrawnRaceIds: [], dayDates: [] });
    }
    const readOnly = activeSeasonRow != null && season.number !== activeSeasonRow.number;

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    const { data: raceRows, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races")
      .select("id, name, race_type, race_class, stages, status, stages_completed, league_division_id, engine_rules_revision"))
      .eq("season_id", season.id));
    if (racesErr) throw new Error(`races (selection/season): ${racesErr.message}`);
    const allRaceIds = (raceRows || []).map((r) => r.id);

    // ALLE puljers schedule (som kalenderen) — kun sådan kan en hviledag i egen pulje
    // få en dato, når det er en ANDEN puljes løb der kører netop den game_day.
    const scheduleRows = await fetchAllScheduleRowsWithGameDay(supabase, allRaceIds);
    const dayDateMap = buildGameDayDateMap(scheduleRows);
    const scheduleByRace = new Map();
    for (const row of scheduleRows) {
      if (!scheduleByRace.has(row.race_id)) scheduleByRace.set(row.race_id, []);
      scheduleByRace.get(row.race_id).push(row);
    }

    const ownRaceRows = (raceRows || []).filter((r) => ownPoolId != null && r.league_division_id === ownPoolId);
    const races = [];
    for (const race of ownRaceRows) {
      const rows = scheduleByRace.get(race.id) || [];
      // HARD INVARIANT (#1146 kontrakt-punkt 2): display-tal KUN fra raceGameDaySpan.
      // Et delvist-backfillet løb (mangler game_day på nogen rækker) → null → skjules,
      // ALDRIG et bindingWindow-fallback-tal (~20000 CET-ordinal) i UI'et.
      const span = raceGameDaySpan(rows);
      if (!span) continue;
      const scheduledDays = new Set(rows.map((r) => r.game_day).filter((d) => Number.isFinite(d)));
      // GT-hviledage (#3470/#4217): huller i spændet uden egen etape den dag.
      const restGameDays = [];
      if (span.end > span.start) {
        for (let gd = span.start; gd <= span.end; gd++) if (!scheduledDays.has(gd)) restGameDays.push(gd);
      }
      const sizeRule = selectionSizeForRace(race);
      races.push({
        id: race.id, name: race.name, raceClass: race.race_class, stages: race.stages ?? 1,
        status: race.status, stagesCompleted: race.stages_completed ?? 0,
        lineupLocked: isRaceLineupLocked({ status: race.status, stagesCompleted: race.stages_completed, firstStageScheduledAt: rows.find((r) => r.stage_number === 1)?.scheduled_at, now: new Date() }),
        gameDayStart: span.start, gameDayEnd: span.end, restGameDays,
        sizeMin: sizeRule.min, sizeMax: sizeRule.max,
        rolesAllowed: raceAllowsCoCaptain(race), // #7239: delt kaptajn / luksushjælper, samme v3-gate som udtagelsespanelet
      });
    }
    races.sort((a, b) => a.gameDayStart - b.gameDayStart || a.name.localeCompare(b.name));
    const ownRaceIds = races.map((r) => r.id);

    // Roster + evner (samme kilder som getSelectionContext, raceSelection.js) +
    // rute-match-demand pr. løb (aggregateDemandVector — delt med peak-plans/board).
    // pagination-safe: ét holds ryttere er maks ~30 (samme grænse som getSelectionContext
    // dokumenterer), langt under PostgREST's 1000-rækkers cap.
    // #4119: synligheds-filteret — sæson-matrixen VISER truppen, den udtager ikke.
    // En solgt rytter med parkeret holdskifte skal blive stående (markeret udgående),
    // ikke forsvinde mens han stadig kører løbet færdigt for dette hold.
    const { data: teamRidersRaw, error: ridersErr } = await applyRosterVisibilityFilter(
      supabase.from("riders").select("id, firstname, lastname, primary_type, secondary_type, pending_team_id").eq("team_id", req.team.id)
    );
    if (ridersErr) throw new Error(`riders (selection/season): ${ridersErr.message}`);
    const teamRiders = teamRidersRaw || [];
    const riderIds = teamRiders.map((r) => r.id);
    const abilityCols = ["rider_id", ...RACE_SIM_ABILITY_KEYS].join(", ");
    const [abilitiesRes, conditionRes, profileRows] = await Promise.all([
      riderIds.length ? supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", riderIds) : Promise.resolve({ data: [] }),
      riderIds.length ? supabase.from("rider_condition").select("rider_id, injured_until").in("rider_id", riderIds) : Promise.resolve({ data: [] }),
      fetchAllStageProfiles(supabase, ownRaceIds, ROUTE_MATCH_STAGE_COLUMNS), // #6207
    ]);
    if (abilitiesRes.error) throw new Error(`rider_derived_abilities (selection/season): ${abilitiesRes.error.message}`);
    if (conditionRes.error) throw new Error(`rider_condition (selection/season): ${conditionRes.error.message}`);
    const abilityByRider = new Map((abilitiesRes.data || []).map((a) => [a.rider_id, a]));
    const conditionByRider = new Map((conditionRes.data || []).map((c) => [c.rider_id, c]));
    const todayStr = copenhagenDateString();

    const profByRace = new Map();
    for (const row of profileRows) {
      if (!profByRace.has(row.race_id)) profByRace.set(row.race_id, []);
      profByRace.get(row.race_id).push(row);
    }
    // #6207: løbets rutevektor fra motoren (routeMatch.js) sendes som race.demandVector;
    // frontendens matrix beregner selv rytter x løb-tallet ud fra den.
    const ownRaceRowById = new Map(ownRaceRows.map((r) => [r.id, r]));
    for (const race of races) {
      const rm = buildRouteMatch({ race: ownRaceRowById.get(race.id), stages: profByRace.get(race.id) || [] });
      race.demandVector = rm.raceVector;
    }

    const riders = teamRiders.map((r) => {
      const ab = abilityByRider.get(r.id);
      return {
        id: r.id,
        name: [r.firstname, r.lastname].filter(Boolean).join(" "),
        primaryType: r.primary_type ?? null,
        secondaryType: r.secondary_type ?? null,
        abilities: ab ? Object.fromEntries(RACE_SIM_ABILITY_KEYS.map((k) => [k, ab[k] ?? null])) : null,
        injured: isRiderInjured(conditionByRider.get(r.id)?.injured_until ?? null, todayStr),
        // #4119: solgt, men kører løbet færdigt for dette hold. Vises, kan ikke udtages.
        outgoing: Boolean(r.pending_team_id),
      };
    });

    const entries = await fetchTeamRaceEntriesWithRider(supabase, req.team.id, ownRaceIds);
    // #5301: matrixen SKAL kende holdets afmeldinger. Entries bevares bevidst ved
    // afmelding (#4306), så uden denne liste udleder matrixen "deltager" af entries
    // alene — og conflictingEntryForRace (seasonMatrix.js) låser så rytterne ude af
    // overlappende løb de faktisk MÅ køre, mens Race Hub-tavlen tillader netop det
    // træk. To flader kan ikke svare forskelligt på samme spørgsmål; entries sendes
    // stadig med, så kolonnen kan VISE den bevarede opstilling som afmeldt.
    const withdrawnRaceIds = await loadWithdrawnRaceIdsForTeam({
      supabase, teamId: req.team.id, raceIds: ownRaceIds,
    });
    // #6740: løb hvor holdet blev fjernet ved start (did_not_start-afmelding). De står
    // også i withdrawnRaceIds (rytterne binder ikke), men matrixen viser "Did not start".
    const didNotStartRaceIds = [];
    if (withdrawnRaceIds.size) {
      const { data: dnsRows, error: dnsErr } = await supabase.from("race_withdrawals")
        .select("race_id").eq("team_id", req.team.id).eq("withdrawn_reason", DID_NOT_START_REASON)
        // pagination-safe: ét holds afmeldinger i egne løb (få pr. sæson).
        .in("race_id", [...withdrawnRaceIds]);
      if (dnsErr) throw new Error(`race_withdrawals (did not start): ${dnsErr.message}`);
      for (const row of dnsRows ?? []) didNotStartRaceIds.push(row.race_id);
    }

    // #6383: Train now-laasen pr. loeb, saa matrixen graaner de laaste ryttere FOER gem
    // (samme regel som udtagelsespanelet, #6139). Kun loeb der endnu har en etape
    // i dag eller senere, og aldrig i en anden saesons read-only-visning.
    const trainNowLockByRace = {};
    const lockableRaceIds = readOnly || !riderIds.length ? [] : ownRaceIds.filter((id) =>
      raceStageDates(scheduleByRace.get(id)).some((date) => date >= todayStr));
    if (lockableRaceIds.length) {
      const locks = await loadTrainNowLocksForRaces({ supabase, raceIds: lockableRaceIds, riderIds, teamId: req.team.id });
      for (const [raceId, lock] of locks) {
        if (lock.riderIds.size) trainNowLockByRace[raceId] = { riderIds: [...lock.riderIds].sort(), pressedAt: lock.pressedAt };
      }
    }

    res.json({
      enabled: true,
      season: { id: season.id, number: season.number },
      ownPoolId,
      readOnly,
      races,
      riders,
      entries: entries.map((e) => ({ raceId: e.race_id, riderId: e.rider_id, raceRole: e.race_role })),
      withdrawnRaceIds: [...withdrawnRaceIds],
      didNotStartRaceIds,
      trainNowLockByRace,
      dayDates: [...dayDateMap.entries()].map(([gameDay, date]) => ({ gameDay, date })),
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub Fase 1 — GET /api/races/distribution?day=N
// Aggregat-læsning til trup-fordeling-board'et: dagens egne-pulje overlap-løb som
// kolonner + holdets trup + binding-map + sæson-tidslinje. Saves går stadig via
// PUT /races/:raceId/selection (guards bevares). flag OFF → enabled:false.
router.get("/races/distribution", requireAuth, async (req, res) => {
  if (!req.team) {
    // #4165: den anden usynlige fejl-gren bag den tomme planlægnings-flade.
    // Warn-linje, IKKE Sentry: onboarding opretter holdet asynkront efter signup
    // (#3722), så "ingen række endnu" er en LOVLIG tilstand - et Sentry-issue pr.
    // forekomst ville være samme falske positiv som #4299. user_id er en UUID
    // uden PII (samme linje som setSentryUser, #621).
    console.warn(`[races/distribution] 400 no_team user=${req.user?.id}`);
    return res.status(400).json({ error: "No team found" });
  }
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    // #2376: v3-scoring-flaget eksponeres uafhængigt af v2 — board'et gater free_role-
    // rollekortet på DETTE felt (dukker automatisk op når ejeren flipper flaget).
    const raceV3Enabled = await isRaceEngineV3ScoringEnabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ enabled: false, race_v3_enabled: raceV3Enabled });

    const { data: season } = await supabase
      .from("seasons").select("id, number, start_date").eq("status", "active").maybeSingle();
    if (!season) return res.json({ enabled: true, season: null, columns: [], timeline: null, race_v3_enabled: raceV3Enabled });

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    // CodeRabbit (#5517): en læsefejl skal være en 500, ikke en tom matrix.
    const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races")
      // #4701: scheduled_for skal med — getSelectionContext (kaldt pr. kolonne nedenfor)
      // vurderer skadesstatus mod LØBETS startdato, ikke "nu".
      .select("id, name, race_type, race_class, stages, stages_completed, status, league_division_id, pool_race:pool_race_id(date_text), scheduled_for, engine_rules_revision"))
      .eq("season_id", season.id));
    if (racesErr) throw new Error(`races (distribution): ${racesErr.message}`);
    const raceIds = (races || []).map((r) => r.id);
    // #1984/#2195 rod-årsag: load MED game_day, så binding-vinduet regnes i in-game-dag-rum —
    // SAMME nøgle-rum som save-guarden (loadTeamBindingContext). Loades det uden game_day (som før),
    // falder raceBindingWindow til CET-kalenderdag-ordinaler, og to løb på samme CET-dato men
    // FORSKELLIGE spil-dage vises fejlagtigt som gensidigt låsende, selv om gem tillader genbrug.
    const schedRows = await fetchAllScheduleRowsWithGameDay(supabase, raceIds);
    const schedByRace = new Map();
    for (const s of schedRows || []) {
      if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
      schedByRace.get(s.race_id).push(s);
    }
    // To vinduer pr. løb: raceTimeWindow (ms) til DISPLAY (hvilke løb er kolonner på den valgte
    // dag) og raceBindingWindow (in-game-dag-rum, jf. game_day ovenfor) til BINDING (bindingMap —
    // hvilke ryttere er låst pga. ægte samme-spil-dag-overlap, #1823). gameDaySpan = det synlige
    // "Race day N"-mærke (#2195), afledt direkte af game_day.
    // #6959: lineup_locked = samme regel som taktikken (etape 1's start passeret ELLER en etape kørt).
    const boardFirstStarts = firstStageStartsFromSchedule(schedRows);
    const boardLockNow = new Date();
    const withWindow = (races || []).map((r) => ({
      ...r,
      window: raceTimeWindow(schedByRace.get(r.id)),
      lineup_locked: isRaceLineupLocked({
        status: r.status, stagesCompleted: r.stages_completed,
        firstStageScheduledAt: boardFirstStarts.get(r.id) ?? null, now: boardLockNow,
      }),
    }));
    const bindingWindowByRace = new Map(raceIds.map((id) => [id, raceBindingWindow(schedByRace.get(id))]));
    const gameDaySpanByRace = new Map(raceIds.map((id) => [id, raceGameDaySpan(schedByRace.get(id))]));

    const dayParam = Number.parseInt(req.query.day, 10);
    // Holdets kolonne-egnede løbsdage (scheduled, egen pulje, har vindue) — så board'et
    // som standard lander på en dag med løb i stedet for et tomt "i dag".
    // #3107: dags-ordinalen er dansk KALENDERDAG (seasonDay.js), ikke en rullende 24t-bøtte.
    const seasonAxis = seasonDayAxis(schedRows, season.start_date);
    const myRaceDays = [...new Set(
      withWindow
        .filter((r) => r.status === "scheduled" && r.window
          && teamInRacePool({ teamDivisionId: req.team.league_division_id, racePoolId: r.league_division_id }))
        .map((r) => seasonDayForTime(r.window.start, seasonAxis?.firstOrdinal))
        .filter((d) => Number.isFinite(d))
    )].sort((a, b) => a - b);

    const { dayWindow, currentDay, focusDay, totalDays, firstOrdinal } = resolveSeasonDay({ season, schedRows, dayParam, myRaceDays });

    const dayCols = buildColumnSet({ races: withWindow, teamDivisionId: req.team.league_division_id, dayWindow });

    const { data: withdrawals } = await supabase
      .from("race_withdrawals").select("race_id, withdrawn_reason").eq("team_id", req.team.id);
    // #6740: en "did_not_start"-afmelding (holdet blev fjernet ved start) frigiver rytterne
    // som enhver afmelding (bindingMap nedenfor), men kolonnen viser "Did not start".
    const { withdrawn: voluntaryWithdrawnSet, didNotStart: didNotStartSet } = splitWithdrawals(withdrawals);
    const withdrawnSet = new Set([...voluntaryWithdrawnSet, ...didNotStartSet]);
    // #7553: et laast loeb uden holdets entries og uden afmelding er ikke holdets kolonne.
    const cols = await teamDistributionColumns({ supabase, teamId: req.team.id, columns: dayCols, withdrawnIds: withdrawnSet });

    // S5 (Lag 3): dominerende terræn pr. kolonne-løb → profil-bevidste rolle-hints
    // (RoleCard). Kun dagens overlap-løb (cols) — lille sæt, genbruger timeline-profilernes
    // fetchAllStageProfiles-mønster. finale_type følger med så jæger-chippen kan vise
    // finale-bevidst udbruds-styrke når der kun er én etape (ellers profilens _default).
    const colRaceIds = cols.map((r) => r.id);
    const colProfiles = await fetchAllStageProfiles(supabase, colRaceIds, "race_id, profile_type, finale_type");
    const profTypesByRace = new Map();
    const finaleByRace = new Map();
    for (const p of colProfiles || []) {
      if (!profTypesByRace.has(p.race_id)) profTypesByRace.set(p.race_id, []);
      profTypesByRace.get(p.race_id).push(p.profile_type);
      // finale_type bruges kun ved 1-etape-løb (én profil) — sæt den fra første profil.
      if (!finaleByRace.has(p.race_id)) finaleByRace.set(p.race_id, p.finale_type ?? null);
    }

    // #3102 PR 2: holdets peak-planer for sæsonen → peaks/payback-overlay pr.
    // løbskort (hvem topper her, hvem betaler payback her). Samme deterministiske
    // dag-enhed som planneren (CET-dag-ordinal), så de to flader aldrig divergerer.
    // #3953: begge kald wrappet i withSupabaseRetry — rene SELECTs, samme
    // request/fejlklasse (peak overlay-hentning ramt af Cloudflare 525-blip
    // 18/8, CYCLINGZONE-4J). Den rå fejl kastes ind i retry-laget (samme mønster
    // som fetchAllRows/achievementEngine); kontekst-præfikset og normaliseringen
    // sker først på den ENDELIGE fejl, så Sentry-grupperingen er uændret.
    let teamRiderRows;
    try {
      teamRiderRows = await withSupabaseRetry(async () => {
        const { data, error } = await supabase
          .from("riders").select("id").eq("team_id", req.team.id).eq("is_retired", false);
        if (error) throw error;
        return data;
      });
    } catch (error) {
      throw new Error(`riders (peak overlay): ${normalizeSupabaseErrorMessage(error.message)}`, { cause: error });
    }
    const teamRiderIds = (teamRiderRows || []).map((r) => r.id);
    let teamPeakPlans = [];
    if (teamRiderIds.length) {
      let planRows;
      try {
        planRows = await withSupabaseRetry(async () => {
          const { data, error } = await supabase
            .from("rider_peak_plans")
            .select("rider_id, target_race_id, window_end")
            .eq("season_id", season.id)
            .in("rider_id", teamRiderIds);
          if (error) throw error;
          return data;
        });
      } catch (error) {
        throw new Error(`rider_peak_plans (peak overlay): ${normalizeSupabaseErrorMessage(error.message)}`, { cause: error });
      }
      teamPeakPlans = (planRows || []).map((p) => ({
        riderId: p.rider_id,
        targetRaceId: p.target_race_id ?? null,
        windowEndOrd: dateStringToOrdinal(p.window_end),
      }));
    }

    // #6740: et startet løb hvor holdet ikke kom med i feltet (fjernet ved start, under
    // gulvet) viste "Lineup locked" med rytterne, som om holdet kørte (Friis 16/10).
    // Best-effort: svigter opslaget, vises kolonnen som før (låst).
    let inFieldByRace = new Map();
    const startedColIds = cols.filter((r) => (r.stages_completed ?? 0) > 0 && !voluntaryWithdrawnSet.has(r.id)
      && !didNotStartSet.has(r.id)).map((r) => r.id);
    if (startedColIds.length) {
      try {
        inFieldByRace = await loadTeamsInStartedField({ supabase, raceIds: startedColIds, teamId: req.team.id });
      } catch (err) {
        captureException(err);
      }
    }

    const columns = [];
    // #7801: alle kolonner i ét kald, saa trætheden lige nu ikke koster en række opslag pr. kolonne.
    const ctxByCol = await getSelectionContextsForRaces({ supabase, races: cols, teamId: req.team.id });
    for (const [colIndex, race] of cols.entries()) {
      const ctx = ctxByCol[colIndex];
      const profTypes = profTypesByRace.get(race.id) || [];
      // Frys (#1825): et igangværende etapeløb (stages_completed>0) har låst trup —
      // board'et viser "Lineup locked" og deaktiverer redigering. bindingWindow bruges
      // til bindingMap så samme-dag-løb regnes som overlappende (#1823).
      // #3041: en race stadig UDEN første etape gennemført kan altid frigive sine auto-
      // udtagne ryttere ved gem (#2637) — så kun de MANUELT udtagne skal binde andre
      // kolonners valg her. Et igangværende løb (frys, #1825) binder derimod ALT, auto
      // som manuelt, for der er intet at frigive fra (truppen er reel).
      const startedHere = (race.stages_completed ?? 0) > 0;
      // #6959: låst = startet ELLER etape 1's start passeret (pause). Et låst løb binder
      // ALT, for truppen kan ikke længere ændres (intet at frigive).
      const lockedHere = race.lineup_locked === true;
      const bindingRiderIds = columnBindingRiderIds({ selection: ctx.selection, startedHere: lockedHere });
      // #3102 PR 2: hvem topper/betaler payback netop her (CET-ordinal for startdagen).
      const raceOrdinal = race.window?.start != null
        ? dateStringToOrdinal(toCopenhagenISODate(race.window.start))
        : null;
      const overlay = raceCardPeakOverlay({ raceId: race.id, raceOrdinal, plans: teamPeakPlans });
      columns.push({
        id: race.id, name: race.name, race_class: race.race_class, race_type: race.race_type,
        stages: race.stages, stages_completed: race.stages_completed ?? 0, status: race.status,
        window: race.window, bindingWindow: bindingWindowByRace.get(race.id),
        // #2195: in-game løbsdag(e) til det synlige "Race day N"-mærke. null-defensiv (skjul mærket).
        game_day: gameDaySpanByRace.get(race.id)?.start ?? null,
        game_day_end: gameDaySpanByRace.get(race.id)?.end ?? null,
        // S5: dominerende terræn (+ finale ved 1-etape) til rolle-hints/jæger-chip.
        primaryProfileType: dominantTerrain(profTypes),
        primaryFinaleType: profTypes.length === 1 ? finaleByRace.get(race.id) ?? null : null,
        size: ctx.size, riders: ctx.riders, selection: ctx.selection,
        sprint_leader_allowed: raceAllowsCoCaptain(race), // #7239: samme v3-gate som udtagelsespanelet
        // #6740: inaktiv for al eksisterende klient-logik (pulje, overlap, binding) ved
        // begge slags afmelding; kolonnens tekst læser did_not_start først.
        withdrawn: withdrawnSet.has(race.id),
        lineup_locked: lockedHere,
        // #7518: "ikke i feltet" taeller kun hvis holdet fandtes foer loebets foerste etape.
        did_not_start: planningDidNotStart({
          started: startedHere, voluntaryWithdrawn: voluntaryWithdrawnSet.has(race.id),
          explicitDidNotStart: didNotStartSet.has(race.id), inField: inFieldByRace.get(race.id),
          teamCreatedAt: req.team.created_at, raceStart: race.window?.start,
        }),
        counts: { selected: ctx.selection?.rider_ids?.length ?? 0, target: ctx.size.max },
        bindingRiderIds,
        // #3102 PR 2: peaks/payback-overlay til løbskortet (rytter-navne slås op
        // klient-side i kolonnens riders — kun id'er + dage over wiren).
        // #6383: Train now-laasen pr. loeb (riderIds + pressedAt) — boardet graaner
        // de laaste ryttere op-front, praecis som udtagelsespanelet (#6139).
        trainNowLock: ctx.trainNowLock,
        peakRiderIds: overlay.peakRiderIds,
        paybackRiders: overlay.paybackRiders,
      });
    }

    const bindingMap = buildBindingMap({
      columns: columns.map((c) => ({ id: c.id, window: c.bindingWindow, riderIds: c.bindingRiderIds })),
      withdrawnIds: withdrawnSet, // Rod A: afmeldte kolonner binder ikke
    });

    // #2256: eksterne bindings — holdets committede entries i løb UDEN FOR dagens kolonner
    // (fx et etapeløb der rækker ind i dagen fra en anden pulje-dag), så brættet også kan
    // gråne ryttere der er optaget uden for brættet. Samme eligibility-datavej som save-
    // guarden (loadEligibleEntries: ghosts/udlånte binder ikke, #1906). Vinduerne er de
    // allerede beregnede in-game-dag-binding-vinduer (bindingWindowByRace).
    const { data: teamEntries, error: teamEntriesErr } = await loadEligibleEntries({
      supabase,
      // ANY_SQUAD: en U23-/juniorentry binder også rytterens løbsdag (#5645).
      squad: ANY_SQUAD,
      paged: true, // #8797 pagination-safe: paged → fetchAllPaged; holdets entries passerer 1.000 rækker
      baseQuery: () => supabase
        .from("race_entries").select("race_id, rider_id, team_id, is_auto_filled").eq("team_id", req.team.id)
        .order("race_id").order("rider_id"),
    });
    if (teamEntriesErr) throw new Error(`race_entries (external bindings): ${teamEntriesErr.message}`);
    // #3041: samme regel som ovenfor for kolonnerne — en auto-udtaget entry i et løb der
    // ikke er startet endnu binder ikke (den viger automatisk ved gem, #2637); kun manuelle
    // entries og allerede startede løb binder. `races` dækker HELE sæsonen (inkl. eksterne).
    // #6959: også løb hvor etape 1's start er passeret (låst trup, intet at frigive).
    const startedRaceIds = new Set(withWindow.filter((r) => r.lineup_locked === true).map((r) => r.id));
    const bindingTeamEntries = filterBindingEntries({ entries: teamEntries || [], startedRaceIds });
    const externalBindings = buildExternalBindings({
      entries: bindingTeamEntries,
      columnIds: new Set(colRaceIds),
      withdrawnIds: withdrawnSet,
      windowByRace: bindingWindowByRace,
      nameByRace: new Map((races || []).map((r) => [r.id, r.name])),
    });

    // #2772: sæson-belastning pr. rytter: antal løb + løbsdage rytteren er tilmeldt
    // henover HELE sæsonen, auto-fyldte inklusive (rytteren stiller til start uanset
    // hvem der satte ham på listen). Afledt af de allerede hentede eligible entries
    // (ghosts/udlånte tæller ikke, #1906) + schedRows (hentet MED game_day ovenfor):
    // intet ekstra DB-kald.
    // #4245: LØBSDAGE = distinkte game_day pr. løb (docs/CALENDAR_RULES.md §0), IKKE
    // etape-antal. To etaper på samme løbsdag er én løbsdag for rytteren. Den gamle
    // regel ("løbsdage = løbets etape-antal") var kun tilfældigt rigtig så længe
    // pakkeren gav hver etape sin egen game_day. Fallback for løb uden game_day-
    // rækker: løbets etapetal (samme kilde som planner-boardet, se raceDaysByRace).
    const raceDaysByRaceId = raceDaysByRace(schedRows || [], {
      stagesByRaceId: new Map((races || []).map((r) => [r.id, r.stages])),
    });
    // #4245 rework: chippens copy siger "tilmeldt denne sæson", men race_entries er
    // ikke sæson-scopet — uden `seasonRaceIds` tælles entries fra tidligere sæsoner
    // med. `raceIds` er allerede sæson-scopet (races er hentet på season_id).
    const seasonLoad = seasonLoadByRider({
      entries: teamEntries || [],
      raceDaysByRaceId,
      seasonRaceIds: new Set(raceIds),
    });

    const timeline = await buildTimeline({
      supabase, races: withWindow, schedByRace,
      teamDivisionId: req.team.league_division_id, currentDay, totalDays, firstOrdinal,
    });

    // #3041: bindingRiderIds er kun et internt hjælpefelt til at bygge bindingMap ovenfor —
    // ikke en del af wire-kontrakten, så det strippes fra hver kolonne før respons.
    const wireColumns = columns.map(({ bindingRiderIds: _bindingRiderIds, ...c }) => c);
    res.json({
      enabled: true, season: { id: season.id, number: season.number }, currentDay, focusDay,
      columns: wireColumns, bindingMap, externalBindings, timeline, race_v3_enabled: raceV3Enabled,
      // #3102 PR 2 / #2772: payback-dybden i formpoint (afledt af motorens
      // konstanter, aldrig hardkodet i copy) + sæson-belastning pr. rytter.
      paybackFormPoints: peakValueFormPoints({}).payback,
      seasonLoadByRider: seasonLoad,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub Fase 5 (#1835 / S6) — GET /api/races/distribution/browse?pool=<id>&day=N
// Read-only "andre divisioner": PCS-style startlister (bruttotrupper) for en valgt
// pulje. Strippet for roller/form/træthed/egnethed + tidsgated (7 dage frem), så man
// kan scoute forventede deltagere uden at læse modstanderens fulde taktik. Ingen
// mutation rammer denne flade (read-only by design).
router.get("/races/distribution/browse", requireAuth, async (req, res) => {
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ enabled: false });

    // Pulje-træ til vælgeren (tier → puljer), genbrugt fra standings-vokabularet.
    // #5517: kun seniorpuljerne (squads.withSeniorSquadScope).
    const { data: pools, error: poolsErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("league_divisions").select("id, tier, pool_index, label")).order("tier").order("pool_index"));
    if (poolsErr) throw new Error(`league_divisions (distribution/browse): ${poolsErr.message}`);
    const poolList = pools || [];

    const { data: season } = await supabase
      .from("seasons").select("id, number, start_date").eq("status", "active").maybeSingle();
    if (!season) return res.json({ enabled: true, season: null, pools: poolList, pool: null, columns: [], timeline: null });

    // Valgt pulje: eksplicit ?pool, ellers managerens egen, ellers første i træet.
    // league_division_id er et heltal, men ?pool kommer som streng → sammenlign som streng.
    const requestedPool = req.query.pool ?? req.team?.league_division_id ?? poolList[0]?.id ?? null;
    const pool = poolList.find((p) => String(p.id) === String(requestedPool)) || null;
    if (!pool) return res.json({ enabled: true, season: { id: season.id, number: season.number }, pools: poolList, pool: null, ownPoolId: req.team?.league_division_id ?? null, columns: [], timeline: null });

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races")
      .select("id, name, race_type, race_class, stages, stages_completed, status, league_division_id, pool_race:pool_race_id(date_text)"))
      .eq("season_id", season.id));
    if (racesErr) throw new Error(`races (distribution/browse): ${racesErr.message}`);
    const raceIds = (races || []).map((r) => r.id);
    const schedRows = await fetchAllScheduleRows(supabase, raceIds);
    const schedByRace = new Map();
    for (const s of schedRows || []) {
      if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
      schedByRace.get(s.race_id).push(s);
    }
    const withWindow = (races || []).map((r) => ({ ...r, window: raceTimeWindow(schedByRace.get(r.id)) }));

    const dayParam = Number.parseInt(req.query.day, 10);
    // Puljens kolonne-egnede løbsdage → board'et åbner på en dag med løb i puljen.
    // #3107: samme kalenderdags-SSOT som hoved-endpointet (var duplikeret 24t-formel).
    const seasonAxis = seasonDayAxis(schedRows, season.start_date);
    const poolRaceDays = [...new Set(
      withWindow
        .filter((r) => r.status === "scheduled" && r.window
          && teamInRacePool({ teamDivisionId: pool.id, racePoolId: r.league_division_id }))
        .map((r) => seasonDayForTime(r.window.start, seasonAxis?.firstOrdinal))
        .filter((d) => Number.isFinite(d))
    )].sort((a, b) => a - b);

    const { dayWindow, currentDay, focusDay, totalDays, firstOrdinal } = resolveSeasonDay({ season, schedRows, dayParam, myRaceDays: poolRaceDays });
    const cols = buildColumnSet({ races: withWindow, teamDivisionId: pool.id, dayWindow });

    // Terræn-glyf pr. kolonne-løb (genbrug stage-profil-mønsteret fra hoved-endpointet).
    const colRaceIds = cols.map((r) => r.id);
    const colProfiles = await fetchAllStageProfiles(supabase, colRaceIds, "race_id, profile_type");
    const profTypesByRace = new Map();
    for (const p of colProfiles || []) {
      if (!profTypesByRace.has(p.race_id)) profTypesByRace.set(p.race_id, []);
      profTypesByRace.get(p.race_id).push(p.profile_type);
    }

    // Tidsgate: kun synlige løb (inden for horisonten) henter startlister.
    const nowMs = Date.now();
    const visibleIds = cols.filter((r) => r.window && startListVisible({ startMs: r.window.start, nowMs })).map((r) => r.id);

    // Bruttotrupper: KUN {team_id, rider_id} fra entries (ingen race_role), navn +
    // nationalitet fra riders (intet form/træthed/egnethed). Hold-navne fra teams.
    const squadsByRace = new Map();
    if (visibleIds.length) {
      // #8797: synlige startlister tilsammen kan passere 1.000 rækker → chunk + paginér.
      const entries = await fetchAllRowsChunkedIn(visibleIds, (chunk) => supabase
        .from("race_entries").select("race_id, team_id, rider_id").in("race_id", chunk).order("race_id").order("rider_id"));
      // #5301: et AFMELDT hold må ikke stå på startlisten. race_entries bevares
      // bevidst ved afmelding (#4306), så denne flade — som er den eneste der viser
      // ANDRE managers' opstillinger — viste et fantom-hold til hele puljen og lod
      // modstanderne lægge taktik efter ryttere der aldrig kom til start
      // (Discord 16/9, egomadsen: Tour du Hedjaz). Filtreres FØR rytter-/holdopslaget,
      // så et løb hvor alle har trukket sig heller ikke koster to tomme kald.
      const withdrawnPairs = await loadWithdrawnPairs({ supabase, raceIds: visibleIds });
      const entryRows = (entries || []).filter(
        (e) => !withdrawnPairs.has(withdrawalKey(e.race_id, e.team_id))
      );
      const ids = [...new Set(entryRows.map((e) => e.rider_id))];
      const teamIds = [...new Set(entryRows.map((e) => e.team_id).filter(Boolean))];
      const [{ data: riders }, { data: teams }] = await Promise.all([
        fetchAllRowsChunkedIn(ids, (chunk) => supabase.from("riders").select("id, firstname, lastname, nationality_code").in("id", chunk).order("id")).then((data) => ({ data })),
        teamIds.length ? supabase.from("teams").select("id, name").in("id", teamIds) : Promise.resolve({ data: [] }),
      ]);
      const ridersById = new Map((riders || []).map((r) => [r.id, r]));
      const teamsById = new Map((teams || []).map((t) => [t.id, t]));
      const entriesByRace = new Map();
      for (const e of entryRows) {
        if (!entriesByRace.has(e.race_id)) entriesByRace.set(e.race_id, []);
        entriesByRace.get(e.race_id).push(e);
      }
      for (const rid of visibleIds) {
        squadsByRace.set(rid, groupGrossSquads({ entries: entriesByRace.get(rid) || [], ridersById, teamsById }));
      }
    }

    const columns = cols.map((race) => {
      const profTypes = profTypesByRace.get(race.id) || [];
      const visible = race.window ? startListVisible({ startMs: race.window.start, nowMs }) : false;
      const until = race.window ? daysUntilStart({ startMs: race.window.start, nowMs }) : null;
      const teams = visible ? (squadsByRace.get(race.id) || []) : [];
      return {
        id: race.id, name: race.name, race_class: race.race_class, race_type: race.race_type,
        stages: race.stages, stages_completed: race.stages_completed ?? 0, status: race.status,
        window: race.window, primaryProfileType: dominantTerrain(profTypes),
        visible, daysUntilStart: until,
        opensInDays: visible || until == null ? 0 : Math.max(0, until - STARTLIST_HORIZON_DAYS),
        teamCount: teams.length, teams,
      };
    });

    const timeline = await buildTimeline({
      supabase, races: withWindow, schedByRace,
      teamDivisionId: pool.id, currentDay, totalDays, firstOrdinal,
    });

    res.json({
      enabled: true, season: { id: season.id, number: season.number },
      pools: poolList, pool, ownPoolId: req.team?.league_division_id ?? null,
      currentDay, focusDay, horizonDays: STARTLIST_HORIZON_DAYS, timeline, columns,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Tidslinje-input: terræn-glyf pr. dag (dominerende profil) + om holdet har løb den dag.
// #3107: `firstOrdinal` gives ind fra kalderens resolveSeasonDay, så tidslinjen og
// ?day=-parameteren PR. DEFINITION deler dags-akse. Tidligere udledte denne funktion sit
// eget anker af sine EGNE løb (et pulje-filtreret undersæt!) med en tredje kopi af den
// rullende 24t-formel — så tidslinje-labelen og dagsvinduet kunne pege på hver sin dag.
async function buildTimeline({ supabase, races, schedByRace, teamDivisionId, currentDay, totalDays, firstOrdinal }) {
  const raceIds = races.map((r) => r.id);
  const profiles = await fetchAllStageProfiles(supabase, raceIds, "race_id, profile_type");
  const profByRace = new Map();
  for (const p of profiles || []) {
    if (!profByRace.has(p.race_id)) profByRace.set(p.race_id, []);
    profByRace.get(p.race_id).push(p.profile_type);
  }
  if (!Number.isFinite(firstOrdinal)) return seasonDayProjection({ totalDays, currentDay, dayProfiles: new Map() });
  const dayProfiles = new Map();
  for (const r of races) {
    const mine = teamInRacePool({ teamDivisionId, racePoolId: r.league_division_id });
    for (const s of schedByRace.get(r.id) || []) {
      const day = seasonDayForTime(s.scheduled_at, firstOrdinal);
      if (!Number.isFinite(day)) continue;
      const prev = dayProfiles.get(day) || { terrainTypes: [], hasMyRace: false, dateText: null };
      prev.terrainTypes.push(...(profByRace.get(r.id) || []));
      if (mine) prev.hasMyRace = true;
      prev.dateText = r.pool_race?.date_text ?? prev.dateText;
      dayProfiles.set(day, prev);
    }
  }
  const projected = new Map();
  for (const [day, v] of dayProfiles) {
    projected.set(day, { dateText: v.dateText, terrain: dominantTerrain(v.terrainTypes), hasMyRace: v.hasMyRace });
  }
  return seasonDayProjection({ totalDays, currentDay, dayProfiles: projected });
}

// PUT /api/races/:raceId/selection — gem managerens udtagelse (6-8 + roller).
router.put("/races/:raceId/selection", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  // #3098: hoistet (let, ikke const-i-try) så catch-blokkens RPC-fallback kan genbruge
  // dem til at genopbygge den navngivne selection_rider_bound-payload — try/catch er
  // to adskilte lexical scopes, så en const inde i try ville IKKE være synlig i catch.
  let race = null;
  let riderIds = [];
  let ctx = null;
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const { data: raceRow, error } = await supabase
      .from("races")
      // #3070: season_id SKAL med — loadTeamBindingContext bruger den til at
      // udelukke forrige-sæsons entries fra binding (game_day er sæson-relativt).
      // #4701: scheduled_for SKAL med — prepareSelectionChange → getSelectionContext
      // vurderer skadesstatus mod LØBETS startdato, ikke "nu".
      .select("id, race_type, race_class, stages, stages_completed, status, league_division_id, season_id, scheduled_for, squad, engine_rules_revision") // #5981: engine_rules_revision (delt kaptajn)
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!raceRow) return res.status(404).json({ error: "race_not_found" });
    race = raceRow;

    // #7153: only voluntary withdrawal can be replaced by a manager before start.
    const { data: withdrawal, error: wErr } = await supabase
      .from("race_withdrawals").select("race_id, withdrawn_reason")
      .eq("race_id", race.id).eq("team_id", req.team.id).maybeSingle();
    if (wErr) return res.status(500).json({ error: wErr.message });
    if (withdrawal?.withdrawn_reason === DID_NOT_START_REASON) return res.status(409).json({ error: "selection_withdrawn" });
    if (withdrawal && await isRaceLineupLockedNow({ supabase, race, now: new Date() })) {
      return res.status(409).json({ error: "selection_withdrawn_locked" });
    }

    // #1146: pulje-binding, body-shape, frys (#1825, begge retninger siden #4534) og
    // validateSelection er udtrukket til prepareSelectionChange (raceSelection.js), delt
    // med bulk-endpointet (PUT /races/selection/bulk) længere nede, samme regler begge veje.
    // #5405: samme funktion bærer nu også sæson-gaten (409 selection_season_not_active) —
    // race.season_id slås op og skal være en AKTIV sæson. Uden den kunne en manager gemme
    // en trup i næste sæsons løb, så snart de er materialiseret (de har status 'scheduled'
    // og 0 kørte etaper og slipper derfor gennem alle de øvrige gates). Gaten ligger i
    // den DELTE funktion, ikke her, så bulk-vejen ikke kan divergere fra den.
    // #2376: free_role_ids accepteres UANSET race_engine_v3_scoring-flagets tilstand —
    // gemmes blot (harmløst; motor-ADFÆRD er v3-gated i raceSimulator.buildTeamContext,
    // ikke selection-kontrakten). UI'et skjuler valgmuligheden bag flaget, men et gem
    // fra en allerede-åben kladde (flippet OFF undervejs) skal ikke fejle.
    const prepared = await prepareSelectionChange({
      supabase, race, teamId: req.team.id, teamDivisionId: req.team.league_division_id, team: req.team, body: req.body, rejoining: !!withdrawal,
      now: new Date(), // #6959: request-grænsen injicerer uret (hard rule 16)
    });
    if (!prepared.ok) {
      return res.status(prepared.status).json(
        prepared.errors ? { error: prepared.error, errors: prepared.errors } : { error: prepared.error }
      );
    }
    const { captainId, sprintCaptainId, hunterId, freeRoleIds, coCaptainId, luxuryHelperId } = prepared; // #5982: luxuryHelperId
    riderIds = prepared.riderIds;
    ctx = prepared.ctx;
    if (withdrawal) {
      const conflicts = await findRejoinConflicts({ supabase, race, teamId: req.team.id, riderIds });
      if (conflicts.length) return res.status(409).json({ error: "selection_rider_bound", conflicts: conflicts.map((c) => ({ ...c, race_name: c.bound_race_name })) });
    }

    // Race-hub Fase 0a: håndhæv overlap-binding — en rytter må ikke være udtaget i
    // et tidsoverlappende løb (et etapeløb binder hele sit vindue).
    // Dette pre-flight-tjek giver den NAVNGIVNE fejl (bound_rider_ids) til UI'et; den
    // hårde garanti ligger i replace_race_selection-RPC'en, der gentager overlap-
    // tjekket UNDER advisory-låsen på holdet (#2256, TOCTOU-hullet mellem læs og lås
    // lukket i database/2026-07-10-replace-race-selection-binding-guard.sql).
    /** @type {any[]} */ let releasable = []; // #7153: released only inside the manager transaction
    const binding = await loadTeamBindingContext({ supabase, race, teamId: req.team.id });
    const bound = findRiderBindingConflicts({ riderIds, thisWindow: binding.thisWindow, otherRaces: binding.otherRaces });
    if (bound.length) {
      // #2637 (Discord-opfølgning på #2599): en rytter der er auto-udtaget til et
      // ENDAGSLØB inden for dette (manuelt valgte) etapeløbs vindue blokerede tidligere
      // ALTID gemningen. En assistent-forslag et andet sted må aldrig vinde over et
      // manuelt valg her — så er konflikten en auto-genereret entry i et løb der IKKE
      // er startet endnu, frigiver vi den automatisk (fjerner KUN den ene rytter fra
      // det konfliktende løb) og fortsætter. Er konflikten derimod en MANUEL entry
      // eller et løb der allerede er i gang, kan vi ikke gætte spillerens hensigt —
      // afvis med en NAVNGIVET fejl (rytter + løb), så spilleren selv kan rydde den.
      // "1 rytter = 1 løb pr. løbsdag" brydes aldrig: enten frigiver vi FØR vi gemmer,
      // eller vi gemmer slet ikke.
      // #3098: delt med RPC-fallbackens catch-blok nedenfor (samme 409-payload begge veje).
      const { resolvable, blocking } = await resolveBindingConflictDetails({ now: new Date(),
        supabase, teamId: req.team.id, boundRiderIds: bound,
        thisWindow: binding.thisWindow, otherRaces: binding.otherRaces, riders: ctx.riders,
      });

      // #2637 (bug 3): navngiv fejlen (rytter + konkret løb) — spilleren kunne tidligere
      // ikke se HVEM/HVOR uden at rekonstruere det fra klientens egne kladder.
      if (blocking.length) {
        return res.status(409).json({ error: "selection_rider_bound", bound_rider_ids: bound, conflicts: blocking });
      }
      releasable = resolvable;

      // Alle konflikter er løsbare (auto-genereret + ikke-startet løb): frigiv dem — kun
      // DEN pågældende rytter fjernes fra det konfliktende auto-udtaget løb — FØR vi
      // gemmer denne udtagelse. replace_race_selection-RPC'en gentager binding-tjekket
      // under advisory-lås (#2256), så en samtidig skrivning kan aldrig bryde invarianten.
      // #6959 (Codex P1): genkontrollér låsen ved skrive-grænsen. Starter løbet under
      // læsningerne ovenfor, må hverken frigivelsen eller gemningen ske. Kildeløbene tjekkes
      // også: er et konfliktløb startet siden klassificeringen, er konflikten blokerende.
      if (resolvable.length) {
        const lockedNow = await loadLockedRaceIds({
          supabase, raceIds: [race.id, ...resolvable.map((r) => r.race_id)], now: new Date(),
        });
        if (lockedNow.has(race.id)) return res.status(409).json({ error: "selection_race_started" });
        const nowBlocking = resolvable.filter((r) => lockedNow.has(r.race_id));
        if (nowBlocking.length) {
          return res.status(409).json({ error: "selection_rider_bound", bound_rider_ids: bound, conflicts: nowBlocking });
        }
      }
    }

    // Recheck target and auto-release sources; the RPC repeats these guards under locks.
    const releasedRaceIds = [...new Set(releasable.map((r) => r.race_id))];
    const finalLocked = await loadLockedRaceIds({ supabase, raceIds: [race.id, ...releasedRaceIds], now: new Date() });
    const sourceLocked = releasedRaceIds.filter((id) => finalLocked.has(id));
    if (finalLocked.has(race.id) || sourceLocked.length) {
      if (!finalLocked.has(race.id)) {
        return res.status(409).json({ error: "selection_rider_bound", bound_rider_ids: bound, conflicts: releasable.filter((r) => sourceLocked.includes(r.race_id)) });
      }
      return res.status(409).json({ error: withdrawal ? "selection_withdrawn_locked" : "selection_race_started" });
    }
    await saveSelection({
      supabase, race, teamId: req.team.id, riderIds, captainId, sprintCaptainId, hunterId, freeRoleIds, coCaptainId, luxuryHelperId,
      managerSave: true, autoReleases: releasable.map((r) => ({ race_id: r.race_id, rider_id: r.rider_id })), now: new Date(),
    });
    // #2599: en manuel udtagelse med ≥1 rytter er en aktiv genindtræden — en evt. tidligere
    // "Ryd dag/alt"-markering for netop dette (race,team)-par er nu forældet. Best-effort:
    // gemningen ovenfor er allerede lykkedes, så en oprydningsfejl her må ALDRIG kunne gøre
    // et vellykket gem til en 500 for spilleren — kun capture'es.
    if (riderIds.length > 0) {
      const { error: clearCleanupErr } = await supabase.from("race_entry_clears")
        .delete().eq("race_id", race.id).eq("team_id", req.team.id);
      if (clearCleanupErr) captureException(new Error(`race_entry_clears cleanup (manual save): ${clearCleanupErr.message}`));
    }
    // #7508: holdet har nu ryttere i løbet → den gamle "Holdudtagelse mangler" for netop dette løb er forældet (best-effort, kaster aldrig).
    if (riderIds.length > 0) await resolveSelectionWarnings({ supabase, userId: req.user.id, raceId: race.id });
    invalidateNamespace("calendar"); // #6514: kalenderens entered-status følger udtagelsen
    res.json({ ok: true });
  } catch (err) {
    if (err?.code === "selection_save_busy") return res.status(503).json({ error: "selection_lookup_failed" });
    // #9231 fund 3: startliste-triggeren afviste en rytter, hvis dag allerede er gjort op.
    if (err?.code === START_LIST_DATE_SETTLED_ERROR) return res.status(409).json({ error: START_LIST_DATE_SETTLED_ERROR });
    if (["selection_withdrawn_locked", "selection_withdrawn"].includes(err?.code)) {
      return res.status(409).json({ error: err.code });
    }
    // #2256: RPC'ens binding-guard tabte kapløbet for os — samme 409 som pre-flight.
    // #3098: RPC'ens EXCEPTION-besked bærer ikke hvilke ryttere/løb der konflikter (kun
    // koden), så pre-flightens NAVNGIVNE 409 ({bound_rider_ids, conflicts}) tabtes her —
    // frontend faldt tilbage til den generiske (ikke-navngivne) i18n-nøgle, selvom den
    // navngivne allerede findes og bruges af pre-flight-vejen. Fix: genkør samme
    // detalje-opslag (loadTeamBindingContext + resolveBindingConflictDetails) mod den
    // AKTUELLE DB-tilstand (transaktionen der fejlede er allerede rullet tilbage, så
    // dette er en frisk læsning, ikke et gæt) og svar med samme payload-form som
    // pre-flight. race/riderIds/ctx er hoistet ovenfor netop til dette formål.
    if (err?.code === "selection_rider_bound") {
      if (race && ctx) {
        try {
          const binding = await loadTeamBindingContext({ supabase, race, teamId: req.team.id });
          const bound = findRiderBindingConflicts({ riderIds, thisWindow: binding.thisWindow, otherRaces: binding.otherRaces });
          if (bound.length) {
            const { resolvable, blocking } = await resolveBindingConflictDetails({ now: new Date(),
              supabase, teamId: req.team.id, boundRiderIds: bound,
              thisWindow: binding.thisWindow, otherRaces: binding.otherRaces, riders: ctx.riders,
            });
            // Samme forrang som pre-flight: navngivne blokerende konflikter først; er ALLE
            // konflikter løsbare (usandsynligt her — pre-flight frigav dem allerede før RPC-
            // kaldet — men muligt hvis en anden samtidig skrivning ramte i selve mellemrummet),
            // navngiv dem alligevel i stedet for at falde tilbage til den generiske fejl.
            const conflicts = blocking.length ? blocking : resolvable;
            if (conflicts.length) {
              return res.status(409).json({ error: "selection_rider_bound", bound_rider_ids: bound, conflicts });
            }
          }
        } catch (lookupErr) {
          // Best-effort navngivning — kan detalje-opslaget ikke genskabes, falder vi tilbage
          // til den generiske 409 nedenfor i stedet for at eskalere til en 500 for spilleren.
          captureException(lookupErr);
        }
      }
      return res.status(409).json({ error: "selection_rider_bound" });
    }
    if (["selection_race_started", "selection_race_not_open"].includes(err?.code)) {
      return res.status(409).json({ error: err.code });
    }
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// #1146: sæsonmatrixens "Gem plan"-knap sender HELE kladdens diff i ét kald i stedet for
// ét PUT /:raceId/selection pr. rørt løb. Ejer-beslutning 25/8 (kommentar #1146): cellen
// ændrer en kladde, ÉN knap gemmer alt — dels fordi marketWriteLimiter kun tillader 30
// skrivninger/60s (40 celler ville fejle midtvejs), dels fordi en LOVLIG swap (en rytter
// flyttes fra løb A til løb B i samme kladde) er rækkefølge-afhængig hvis A og B gemmes i
// to separate kald (B's pre-check ville stadig se A's endnu ikke-slettede entry).
const SELECTION_BULK_MAX = 60;

// PUT /api/races/selection/bulk — atomisk gem af N løbs udtagelse i ÉT kald.
// Ikke brugervendt endnu (intet UI kalder det pr. 27/8) — sæsonmatrixen (#1146) er den
// planlagte forbruger. INGEN ny valideringssemantik: hver ændring genbruger PRÆCIS samme
// regler som PUT /:raceId/selection (prepareSelectionChange, raceSelection.js) — kun
// binding-konflikt-tjekket er udvidet til også at se PEER-ændringer i samme batch (se
// nedenfor), fordi single-endpointets loadTeamBindingContext kun kender ÉT løb ad gangen.
router.put("/races/selection/bulk", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { changes } = req.body || {};
  if (!Array.isArray(changes) || changes.length === 0) {
    return res.status(400).json({ error: "selection_invalid_body" });
  }
  if (changes.length > SELECTION_BULK_MAX) {
    return res.status(400).json({ error: "selection_bulk_too_large", max: SELECTION_BULK_MAX });
  }
  const raceIds = changes.map((c) => c?.raceId);
  if (raceIds.some((id) => typeof id !== "string" || !id)) {
    return res.status(400).json({ error: "selection_invalid_body" });
  }
  // Ét cell-diff pr. løb pr. kald — en dublet raceId er et klient-bug (to modstridende
  // ønsker for samme løb i samme kladde), ikke noget vi kan gætte os til en rækkefølge for.
  if (new Set(raceIds).size !== raceIds.length) {
    return res.status(400).json({ error: "selection_duplicate_race" });
  }

  let raceById = new Map();
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const { data: raceRows, error: racesErr } = await supabase
      .from("races")
      // #4701: scheduled_for SKAL med — prepareSelectionChange → getSelectionContext
      // vurderer skadesstatus mod LØBETS startdato, ikke "nu" (samme regel som
      // single-endpointet ovenfor, så matrixens "Gem plan" ikke afviger).
      .select("id, race_type, race_class, stages, stages_completed, status, league_division_id, season_id, scheduled_for, squad, engine_rules_revision") // #5981: engine_rules_revision (delt kaptajn)
      .in("id", raceIds);
    if (racesErr) return res.status(500).json({ error: racesErr.message });
    raceById = new Map((raceRows || []).map((r) => [r.id, r]));
    for (const raceId of raceIds) {
      if (!raceById.has(raceId)) return res.status(404).json({ error: "race_not_found", race_id: raceId });
    }

    // #7153: preflight for every withdrawal in this atomic manager batch.
    const { data: withdrawnRows, error: wErr } = await supabase
      .from("race_withdrawals").select("race_id, withdrawn_reason")
      .in("race_id", raceIds).eq("team_id", req.team.id);
    if (wErr) return res.status(500).json({ error: wErr.message });
    const withdrawnById = new Map((withdrawnRows || []).map((r) => [r.race_id, r]));
    for (const w of withdrawnRows || []) {
      if (w.withdrawn_reason === DID_NOT_START_REASON) return res.status(409).json({ error: "selection_withdrawn", race_id: w.race_id });
      if (await isRaceLineupLockedNow({ supabase, race: raceById.get(w.race_id), now: new Date() })) {
        return res.status(409).json({ error: "selection_withdrawn_locked", race_id: w.race_id });
      }
    }

    // Pas 1: pr.-løb-validering (samme prepareSelectionChange som single-endpointet, incl.
    // #5405's sæson-gate: et løb i en KOMMENDE sæson afvises med 409
    // selection_season_not_active og navngives med sit race_id, præcis som enhver anden
    // pr.-løb-afvisning i dette pas) + indlæs hvert løbs binding-vindue/andre-løb. INGEN
    // DB-SKRIVNING her — fejler ÉN ændring, afvises HELE kaldet uden at røre race_entries
    // (samme alt-eller-intet-kontrakt som for alle andre afviste løb; dermed
    // allerede garanteret af selve rute-laget; RPC'ens deferred constraint-tjek
    // nedenfor er kun et backstop mod en SAMTIDIG skriver fra en anden session).
    const batchRaceIds = new Set(raceIds);
    const prepared = new Map(); // raceId -> prepareSelectionChange-resultat
    const windowByRace = new Map(); // raceId -> thisWindow
    const otherRacesByRace = new Map(); // raceId -> DB-otherRaces MED batch-fæller udelukket

    for (const change of changes) {
      const race = raceById.get(change.raceId);
      if (withdrawnById.has(race.id)) {
        const conflicts = await findRejoinConflicts({ supabase, race, teamId: req.team.id, riderIds: Array.isArray(change.rider_ids) ? change.rider_ids : [] });
        if (conflicts.length) return res.status(409).json({ error: "selection_rider_bound", race_id: race.id, conflicts: conflicts.map((c) => ({ ...c, race_name: c.bound_race_name })) });
      }
      const result = await prepareSelectionChange({
        supabase, race, teamId: req.team.id, teamDivisionId: req.team.league_division_id, team: req.team, body: change, rejoining: withdrawnById.has(race.id),
        now: new Date(), // #6959
      });
      if (!result.ok) {
        return res.status(result.status).json({
          ...(result.errors ? { error: result.error, errors: result.errors } : { error: result.error }),
          race_id: change.raceId,
        });
      }
      prepared.set(change.raceId, result);

      const binding = await loadTeamBindingContext({ supabase, race, teamId: req.team.id });
      windowByRace.set(change.raceId, binding.thisWindow);
      // Batch-fæller ekskluderes her — deres AKTUELLE (endnu ikke overskrevne) entries må
      // ikke tælle som "optaget"; de valideres i stedet som peer-konflikter nedenfor, mod
      // deres NYE ønskede trup (ikke deres gamle DB-tilstand).
      otherRacesByRace.set(change.raceId, binding.otherRaces.filter((o) => !batchRaceIds.has(o.raceId)));
    }

    // Pas 2: binding-konflikter. To slags, klassificeret af den rene, direkte testede
    // classifyBulkSelectionConflicts (backend/lib/raceSelection.js, udtrukket #4310-
    // refutation FUND 3 — lå tidligere inline her, kun dækket af kildetekst-regex):
    //  · Peer (mod en ANDEN ændring i SAMME kald): altid blokerende — vi kan ikke gætte
    //    hvilket af to samtidige manuelle ønsker der skal vige. Spilleren må selv rydde
    //    kladden. (En ægte swap mellem to celler i SAMME kald er IKKE en peer-konflikt her,
    //    fordi den fjernede rytter simpelthen ikke optræder i den anden celles rider_ids.)
    //  · DB (mod et løb UDENFOR denne batch): klassificeres akkurat som single-endpointet
    //    (#2637) — auto-udtaget + ikke-startet løb frigives automatisk, alt andet afvises
    //    navngivet. Selve resolvable/blocking-opdelingen kræver et DB-opslag
    //    (resolveBindingConflictDetails) og bliver derfor her i route-laget.
    const bulkChanges = changes.map((c) => ({
      raceId: c.raceId, riderIds: prepared.get(c.raceId).riderIds, window: windowByRace.get(c.raceId),
    }));
    const classifications = classifyBulkSelectionConflicts({ changes: bulkChanges, otherRacesByRace });
    const autoReleases = []; // { race_id, rider_id } — udføres INDE i bulk-RPC'en, samme transaktion.

    for (const result of classifications) {
      if (result.kind === "peer_conflict") {
        return res.status(409).json({ error: "selection_rider_bound", race_id: result.race_id, conflicts: result.conflicts });
      }
      if (result.kind === "db_conflict") {
        const raceId = result.race_id;
        const { ctx } = prepared.get(raceId);
        const thisWindow = windowByRace.get(raceId);
        const dbOthers = otherRacesByRace.get(raceId);
        const { resolvable, blocking } = await resolveBindingConflictDetails({ now: new Date(),
          supabase, teamId: req.team.id, boundRiderIds: result.boundRiderIds, thisWindow, otherRaces: dbOthers, riders: ctx.riders,
        });
        if (blocking.length) {
          return res.status(409).json({ error: "selection_rider_bound", race_id: raceId, bound_rider_ids: result.boundRiderIds, conflicts: blocking });
        }
        for (const r of resolvable) autoReleases.push({ race_id: r.race_id, rider_id: r.rider_id });
      }
    }

    // Alt valideret — byg RPC-payloaden (genbruger selectionRoleFor, samme rolle-mapping
    // som single-endpointets saveSelection) og skriv ATOMISK: advisory-lås pr. hold,
    // dobbeltbooking-check udskudt til batchens afslutning (database/2026-08-27-1146-
    // selection-bulk-rpc.sql — samme mønster som apply_race_entry_unit_batch, #3934).
    const rpcChanges = changes.map((c) => {
      const { riderIds, captainId, sprintCaptainId, hunterId, freeRoleIds, coCaptainId, luxuryHelperId } = prepared.get(c.raceId); // #5982: luxuryHelperId
      const freeRoleIdSet = new Set(freeRoleIds);
      return {
        race_id: c.raceId,
        rider_ids: riderIds,
        roles: riderIds.map((riderId) => selectionRoleFor(riderId, { captainId, sprintCaptainId, hunterId, freeRoleIdSet, coCaptainId, luxuryHelperId })),
      };
    });

    // #6959 (Codex P1): bulk forbereder op til 60 løb serielt; genkontrollér låsen for alle
    // løb med ét friskt opslag lige før den atomiske RPC (som ikke kender scheduled_at).
    // Kildeløbene i autoReleases tjekkes med: et konfliktløb der er startet siden
    // klassificeringen gør konflikten blokerende, så rytteren ikke slettes fra et låst løb.
    const lockedNow = await loadLockedRaceIds({
      supabase, raceIds: [...new Set([...changes.map((c) => c.raceId), ...autoReleases.map((r) => r.race_id)])], now: new Date(),
    });
    const firstLocked = changes.find((c) => lockedNow.has(c.raceId));
    if (firstLocked) return res.status(409).json({ error: "selection_race_started", race_id: firstLocked.raceId });
    const lockedSource = autoReleases.filter((r) => lockedNow.has(r.race_id));
    if (lockedSource.length) {
      return res.status(409).json({ error: "selection_rider_bound", conflicts: lockedSource });
    }
    await saveSelectionBulk({ supabase, teamId: req.team.id, changes: rpcChanges, autoReleases, managerSave: true, now: new Date() });

    // #2599-oprydning pr. løb (samme som single-endpointet): en manuel udtagelse med ≥1
    // rytter gør en evt. tidligere "Ryd dag/alt"-markering forældet. Best-effort — gemningen
    // ovenfor er allerede lykkedes, en oprydningsfejl her må aldrig blive en 500.
    for (const change of changes) {
      const { riderIds } = prepared.get(change.raceId);
      if (riderIds.length > 0) {
        const { error: clearErr } = await supabase.from("race_entry_clears")
          .delete().eq("race_id", change.raceId).eq("team_id", req.team.id);
        if (clearErr) captureException(new Error(`race_entry_clears cleanup (bulk save, ${change.raceId}): ${clearErr.message}`));
        await resolveSelectionWarnings({ supabase, userId: req.user.id, raceId: change.raceId }); // #7508 (best-effort, kaster aldrig)
      }
    }

    invalidateNamespace("calendar"); // #6514
    res.json({ ok: true, saved: changes.length });
  } catch (err) {
    if (err?.code === "selection_save_busy") return res.status(503).json({ error: "selection_lookup_failed" });
    // #9231 fund 3: startliste-triggeren afviste en rytter, hvis dag allerede er gjort op.
    if (err?.code === START_LIST_DATE_SETTLED_ERROR) return res.status(409).json({ error: START_LIST_DATE_SETTLED_ERROR });
    if (["selection_withdrawn_locked", "selection_withdrawn"].includes(err?.code)) {
      return res.status(409).json({ error: err.code });
    }
    // #2256/#4283-mønsteret: RPC'ens deferred binding-backstop tabte kapløbet for os (en
    // SAMTIDIG skriver fra en anden session, i mellemrummet mellem vores pre-flight ovenfor
    // og denne transaktions commit). Ingen forsøg på at genskabe HVILKET løb/rytter her —
    // pre-flighten ovenfor er den primære, navngivne vej; dette er kun nået hvis en anden
    // skriver ramte i selve TOCTOU-vinduet, og en frisk 409 lader klienten selv gen-hente
    // og prøve igen.
    if (err?.code === "selection_rider_bound") {
      try {
       for (const change of changes) {
        const conflicts = await findRejoinConflicts({ supabase, race: raceById.get(change.raceId), teamId: req.team.id, riderIds: change.rider_ids });
        if (conflicts.length) return res.status(409).json({ error: "selection_rider_bound", race_id: change.raceId, conflicts: conflicts.map((c) => ({ ...c, race_name: c.bound_race_name })) });
       }
      } catch (lookupErr) { captureException(lookupErr); }
      return res.status(409).json({ error: "selection_rider_bound" });
    }
    // #2074/#4310: RPC'ens egen forward-guard (database/2026-08-27-1146-selection-bulk-
    // rpc.sql) fangede et løb der blev frosset/afsluttet MELLEM app-lagets prepareSelectionChange
    // ovenfor og denne transaktions commit — samme fejlkode som prepareSelectionChange
    // bruger for den almindelige (ikke-TOCTOU) sti.
    if (err?.code === "selection_race_started") {
      return res.status(409).json({ error: "selection_race_started" });
    }
    // RPC'ens anden forward-guard-regel (status <> 'scheduled'): loebet blev FINALISERET i
    // TOCTOU-vinduet. Samme 409-kontrakt som de tre oevrige call-sites (:5011, :5329,
    // raceSelection.js:132) — ikke en serverfejl.
    if (err?.code === "selection_race_not_open") {
      return res.status(409).json({ error: "selection_race_not_open" });
    }
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// #7535: planlaegningssidens Handlinger-menu. Assistentens forslag til mange loeb (laeser kun) og
// afmelding af mange loeb (alt eller intet). Reglerne bor i lib/planningBulkActions7535.js.
const planningBulkCtx7535 = { supabase, isViewerBetaTester, captureException, invalidateNamespace };
router.post("/races/selection/auto/propose", requireAuth, marketWriteLimiter, planningBulkRoute7535(proposeAssistantSquads7535, planningBulkCtx7535));
router.post("/races/withdrawals/bulk", requireAuth, marketWriteLimiter, planningBulkRoute7535(withdrawRacesBulk7535, planningBulkCtx7535));
// #7535 (ejervalg 16/11): "Belastning" i trup-tabellen som ord (laeser kun). Se lib/planningExpectedLoad7535.js.
router.get("/races/:raceId/expected-load", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const out = await loadExpectedLoad7535({ supabase, teamId: req.team.id, raceId: req.params.raceId });
    res.status(out.status).json(out.body);
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: "expected_load_failed" });
  }
});

// POST /api/races/:raceId/selection/auto — #2180 one-click "auto-udtag" (indbakke-
// knappen på 36t-varslet, selectionWarningSweep.js). Assistenten bygger + gemmer
// holdets trup for DETTE løb med samme motor som Race Hub's dag-scopede "Auto-
// udfyld" (POST /races/distribution/regenerate, assignTeamAcrossRaces) — bare
// skalet ned til ét løb, så managerens ANDRE løb den dag ikke røres.
//
// Rører ALDRIG en manager-kurateret trup: blokerer med 409 hvis holdet allerede
// har MINDST ÉN manuel entry for løbet (is_auto_filled=false — samme "mangler
// udtagelse"-diskriminator som varsel-sweepet og regenerate-endpointets
// mode=missing). Et rent auto-udfyldt felt (fra den stille time-sweep) MÅ gerne
// overskrives — det er netop den situation knappen findes til.
router.post("/races/:raceId/selection/auto", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const { data: race, error } = await supabase
      .from("races")
      // #4701: scheduled_for skal med — skadesstatus for kandidat-poolen nedenfor
      // vurderes mod LØBETS startdato, ikke "nu".
      .select("id, name, race_type, race_class, stages, stages_completed, status, league_division_id, season_id, scheduled_for, squad")
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!race) return res.status(404).json({ error: "race_not_found" });
    if (race.status !== "scheduled") return res.status(409).json({ error: "selection_race_not_open" });
    // Frys (#1825): et igangværende etapeløb må ikke få sit startfelt genskrevet.
    // #6959: frosset = kørt ELLER etape 1's start passeret (samme regel som taktikken).
    if (await isRaceLineupLockedNow({ supabase, race, now: new Date() })) return res.status(409).json({ error: "selection_race_started" });
    // #5843: trup-bevidst pulje-match (ungdomsløb mod holdets U23-/juniorpulje).
    if (!teamInRaceSquadPool({ team: req.team, race })) {
      return res.status(409).json({ error: "selection_wrong_pool" });
    }

    const { data: withdrawal, error: wErr } = await supabase
      .from("race_withdrawals").select("race_id")
      .eq("race_id", race.id).eq("team_id", req.team.id).maybeSingle();
    if (wErr) return res.status(500).json({ error: wErr.message });
    // Et bevidst fravalg (afmeldt) er ikke "mangler udtagelse" — assistenten skal
    // ikke tilmelde holdet igen uden om manageren.
    if (withdrawal) return res.status(409).json({ error: "selection_withdrawn" });
    // #5944: "Train only" — assistenten udtager ikke truppen, heller ikke via knappen.
    if (await isTeamSquadTrainOnly(supabase, { teamId: req.team.id, squad: raceSquadOf(race) })) {
      return res.status(409).json({ error: TRAIN_ONLY_SELECTION_ERROR });
    }

    const { data: existingEntries, error: entErr } = await supabase
      .from("race_entries").select("rider_id, is_auto_filled")
      .eq("race_id", race.id).eq("team_id", req.team.id);
    if (entErr) return res.status(500).json({ error: entErr.message });
    if ((existingEntries || []).some((e) => e.is_auto_filled === false)) {
      return res.status(409).json({ error: "selection_already_exists" });
    }

    // #2579/#2637: delt eligibility-filter + skade-udelukkelse — samme regler som
    // raceRunner.fillMissingTeamEntries og regenerate-endpointet (Spec 6.5, #1306).
    const [{ data: teamRiders, error: ridersErr }, { data: stageProfiles, error: profErr }] = await Promise.all([
      // #6964: alder afgør ungdomsløb (seasonNumber slår aldersgaten til; seniorløb: undefined).
      applyRiderEligibilityFilter(supabase.from("riders").select("id").eq("team_id", req.team.id), { squad: raceSquadOf(race), seasonNumber: await loadRaceSeasonNumber({ supabase, race }) }),
      supabase.from("race_stage_profiles")
        .select(ROUTE_MATCH_STAGE_COLUMNS) // #6207: assistenten scorer på motorens rute
        .eq("race_id", race.id).order("stage_number", { ascending: true }),
    ]);
    if (ridersErr) return res.status(500).json({ error: ridersErr.message });
    if (profErr) return res.status(500).json({ error: profErr.message });
    // #4847/#6139 (I3): samme "Train now"-laas som PUT/bulk — en rytter der traenede kan
    // hverken fjernes fra loebet eller saettes ind; holdets oevrige ryttere er frie.
    const autoLock = await loadRaceTrainNowLock({ supabase, raceId: race.id,
      riderIds: [...(teamRiders || []).map((r) => r.id), ...(existingEntries || []).map((e) => e.rider_id)] });
    if ((existingEntries || []).some((e) => autoLock.riderIds.has(e.rider_id))) {
      return res.status(409).json({ error: "selection_train_now_locked" });
    }
    const autoLeaving8153 = await loadLeavingRiderIds8153(supabase); // #8153: bestilt frigivelse -> ikke til senere loeb
    // #9231 (ejer 6/12): autofyld kan kun hente ryttere med aaben dato paa alle loebets etapedatoer.
    const autoSettled9231 = await loadRaceSettledRiderIds({ supabase, raceId: race.id, riderIds: (teamRiders || []).map((r) => r.id) });
    const teamRiderIds = (teamRiders || []).map((r) => r.id).filter((id) => !autoLock.riderIds.has(id) && !autoLeaving8153.has(id) && !autoSettled9231.has(id));
    if (!teamRiderIds.length) return res.status(409).json({ error: "selection_no_eligible_riders" });

    const abilityCols = ["rider_id", ...RACE_SIM_ABILITY_KEYS].join(", ");
    const [{ data: abilities, error: abErr }, { data: conditions, error: condErr }] = await Promise.all([
      supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", teamRiderIds),
      supabase.from("rider_condition").select("rider_id, fatigue, injured_until").in("rider_id", teamRiderIds),
    ]);
    if (abErr) return res.status(500).json({ error: abErr.message });
    if (condErr) return res.status(500).json({ error: condErr.message });
    const abById = new Map((abilities || []).map((a) => [a.rider_id, a]));
    // #7801: træthed ved løbets første etapestart (som assistenten ved løbsstart), ikke efter uret.
    const fatNow = await fatigueByRiderForRaces({ supabase, conditions, abilityByRider: abById, teamId: req.team.id, races: [{ id: race.id, stages: stageProfiles }] });
    const fatById = fatNow.byRace?.get(race.id) ?? fatNow.fatById;
    // #4701: reference-dato = løbets EGEN startdato, ikke "nu" — assistenten må gerne
    // fylde en rytter ind der er skadet i dag, men rask inden dette løb starter.
    const todayStr = raceSelectionReferenceDateStr(race, copenhagenDateString());
    // #3896: kanonisk skades-predikat (riderEligibility.isRiderInjured).
    const injuredIds = new Set(
      (conditions || []).filter((c) => isRiderInjured(c.injured_until, todayStr)).map((c) => c.rider_id)
    );
    const candidateRiders = teamRiderIds
      .map((id) => ({ rider_id: id, abilities: abById.get(id), fatigue: fatById.get(id) ?? 0 }))
      .filter((r) => r.abilities && !injuredIds.has(r.rider_id));

    // #1845/#3070: samme binding-kontekst som PUT /selection — udelukker ryttere der
    // allerede er committet i et af holdets ANDRE, tidsoverlappende løb (1 rytter =
    // 1 løb pr. løbsdag). S3-strategien (aChain/captains) genbruges som samme
    // præference-lag som Race Hub's regenerate-knap, så assistenten er konsistent.
    const binding = await loadTeamBindingContext({ supabase, race, teamId: req.team.id });
    const strategy = await loadTeamStrategy({ supabase, teamId: req.team.id, rosterIds: new Set(teamRiderIds) });

    const picks = pickAutoSelection({
      candidateRiders, race, stages: stageProfiles || [],
      thisWindow: binding.thisWindow, lockedWindows: binding.otherRaces, strategy,
    });
    if (!picks.length) return res.status(409).json({ error: "selection_no_eligible_riders" });

    // #6959 (Codex P1): genkontrollér låsen ved skrive-grænsen med frisk ur og frisk
    // races-række. Starter løbet (etape 1's tid passeres) mens der regnes ovenfor, må
    // truppen ikke skrives om. Første skrivning er race_entry_clears-oprydningen herunder.
    const { data: raceNow, error: raceNowErr } = await supabase
      .from("races").select("id, status, stages_completed").eq("id", race.id).maybeSingle();
    if (raceNowErr) return res.status(500).json({ error: raceNowErr.message });
    if (!raceNow || raceNow.status !== "scheduled") return res.status(409).json({ error: "selection_race_not_open" });
    if (await isRaceLineupLockedNow({ supabase, race: raceNow, now: new Date() })) {
      return res.status(409).json({ error: "selection_race_started" });
    }

    // #2599: en eksplicit auto-udtagelse supersederer en evt. tidligere "Ryd dag/alt"-
    // markering for netop dette (race,team)-par (samme regel som manuel gem/regenerate).
    const { error: clearCleanupErr } = await supabase.from("race_entry_clears")
      .delete().eq("race_id", race.id).eq("team_id", req.team.id);
    if (clearCleanupErr) captureException(new Error(`race_entry_clears cleanup (auto-select): ${clearCleanupErr.message}`));

    const rows = picks.map((p) => ({
      race_id: race.id, rider_id: p.rider_id, team_id: req.team.id, race_role: p.race_role, is_auto_filled: true,
      // #5246: managerens egen knap, ikke assistentens late-fill.
      auto_filled_source: AUTO_FILL_SOURCES.MANAGER_AUTO,
    }));
    // #9231 fund 3 (Codex P1 på #9247): atomisk erstatning (replace_team_race_entries). Afviser
    // startliste-triggeren en rytter, står holdets tidligere startliste urørt. Før migrationen
    // er kørt, bruges den gamle slet-og-indsæt.
    const { error: insErr, stage } = await replaceTeamRaceEntries({ supabase, teamId: req.team.id, raceId: race.id, rows });
    if (insErr && stage === "delete") return res.status(500).json({ error: insErr.message });
    if (insErr) {
      // #9231 fund 3: startliste-triggeren (afregnet dato, eller datoen afregnes netop nu).
      const dateCode = startListDateErrorCode(insErr);
      if (dateCode === START_LIST_DATE_SETTLED_ERROR) return res.status(409).json({ error: dateCode });
      if (dateCode) return res.status(503).json({ error: "selection_lookup_failed" });
      // #3420: DB-backstoppet (no_rider_double_booking) er den sidste linje hvis
      // loadTeamBindingContext ovenfor alligevel skulle overse en konflikt — giv
      // samme navngivne 409 som PUT /selection i stedet for en opak 500 (#3098).
      if (isRiderDayInvariantViolation(insErr)) {
        captureException(new Error(`race_entries auto-select: DB-invariant (#3420) afviste insert — ${insErr.message}`));
        return res.status(409).json({ error: "selection_rider_bound" });
      }
      return res.status(500).json({ error: insErr.message });
    }

    await resolveSelectionWarnings({ supabase, userId: req.user.id, raceId: race.id }); // #7508: holdet er udtaget (best-effort, kaster aldrig)
    invalidateNamespace("calendar"); // #6514
    res.json({
      ok: true,
      rider_ids: picks.map((p) => p.rider_id),
      captain_id: picks.find((p) => p.race_role === "captain")?.rider_id ?? null,
      sprint_captain_id: picks.find((p) => p.race_role === "sprint_captain")?.rider_id ?? null,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// ═══ Race v3 (#2224), slice S3 (#2034): STAGE-ROLLER + EFFORT PR. ETAPE ═══════
//
// I MODSÆTNING til /selection (frosset når stages_completed>0, #1825) er dette
// endpoint BEVIDST tilladt mens løbet er LIVE — taktik-skift undervejs for
// KOMMENDE etaper er hele pointen (#2034). Frysningen ovenfor gælder STARTFELTET
// (race_entries — hvem der er udtaget), ikke fremtidige etapers roller/effort.
// Kun løbets FÆRDIGGØRELSE (status='completed') lukker for redigering; kørte
// etaper (stage_number <= stages_completed) er ALTID skrivebeskyttede (håndhævet
// i raceStageRolesApi.js, ikke her).

// #6095: rollevælgerens "kun denne etape / resten af løbet". Manglende nøgle = off.
const RACE_ROLE_SCOPE_CHOICE_FLAG_KEY = "race_role_scope_choice";

// GET /api/races/:raceId/stage-roles — kontekst til managerens taktik-panel.
// #8298: flag og rating i det faelles taktikpanel. Lagt paa her (ikke i getStageRolesContext),
// saa dens frosne digest (#7801) er uaendret. Holdets egne ryttere: intet fog of war-problem.
// En fejl giver blot null-felter; taktikken virker som foer.
async function withNationAndRating8298(riders) {
  const list = Array.isArray(riders) ? riders : [];
  const ids = list.map((r) => r.rider_id).filter(Boolean);
  if (!ids.length) return list;
  // pagination-safe: ids er holdets udtagne ryttere til ÉT løb (truppens loft, højst ~10 rækker).
  const { data, error } = await supabase.from("riders").select("id, nationality_code, best_role_rating").in("id", ids);
  if (error) {
    captureException(error, { tags: { route: "stage-roles", part: "nation-rating-8298" } });
    return list.map((r) => ({ ...r, nationality_code: null, rating: null }));
  }
  const byId = new Map((data || []).map((r) => [r.id, r]));
  return list.map((r) => {
    const row = byId.get(r.rider_id);
    return {
      ...r,
      nationality_code: row?.nationality_code ?? null,
      rating: typeof row?.best_role_rating === "number" ? row.best_role_rating : null,
    };
  });
}

router.get("/races/:raceId/stage-roles", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const enabled = await isRaceEngineV3ScoringEnabled(supabase);
    const { data: race, error } = await supabase
      .from("races")
      .select("id, status, stages, stages_completed, squad, scheduled_for, engine_rules_revision, season_id")
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!race) return res.status(404).json({ error: "race_not_found" });

    const [ctx, roleScopeStage, isBetaTester] = await Promise.all([
      getStageRolesContext({ supabase, race, teamId: req.team.id }),
      readFlagStage(supabase, RACE_ROLE_SCOPE_CHOICE_FLAG_KEY),
      isViewerBetaTester(req),
    ]);
    res.json({
      enabled,
      // #6095: "kun denne etape / resten af løbet" i rollevælgeren (beta først).
      role_scope_choice: evaluateFlagStage(roleScopeStage, { isBetaTester }),
      // #7977: same capability as lineup selection and PUT validation, not roster presence.
      special_roles_allowed: raceAllowsCoCaptain(race),
      // #6095: pr. etape; klienten sender dem retur som base_versions ved gem.
      stage_versions: ctx.stage_versions,
      // #4632: fladen skal kunne rendre de rigtige trin uden at kende
      // multiplikatorerne. FOG OF WAR: kun enum-vaerdier ud, aldrig tal.
      valid_efforts: VALID_EFFORTS_FIVE_STEP,
      stages_completed: ctx.stages_completed,
      // #5945: stiller holdet op? starts:false = under startgulvet (min) og kan ikke fyldes op.
      start_outlook: ctx.start_outlook,
      stage_count: ctx.stage_count,
      riders: await withNationAndRating8298(ctx.riders),
      overrides: ctx.overrides,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/races/:raceId/stage-roles — gem/erstat manager-overrides for redigerbare etaper.
router.put("/races/:raceId/stage-roles", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const now = new Date();
    const { data: race, error } = await supabase
      .from("races")
      .select("id, status, stages, stages_completed, engine_rules_revision, season_id")
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) throw error;
    if (!race) return res.status(404).json({ error: "race_not_found" });

    const { overrides = [], stages, base_versions: baseVersions } = req.body || {};
    if (!Array.isArray(overrides)) return res.status(400).json({ error: "stage_roles_invalid_body" });
    if (race.status === "completed") return res.status(409).json({ error: "stage_roles_race_completed", errors: ["stage_roles_race_completed"] });

    const ctx = await getStageRolesContext({ supabase, race, teamId: req.team.id, now });
    // #6095: skriv kun de etaper klienten har ændret, aldrig en startet etape, og
    // aldrig hvis etapen er ændret et andet sted siden klienten indlæste den.
    const scope = resolveWriteScope({
      stages, baseVersions, overrides,
      stageCount: ctx.stage_count, stagesCompleted: ctx.stages_completed,
      timeLockedStages: ctx.timeLockedStages, currentVersions: ctx.stage_versions,
    });
    if (!scope.ok) {
      const status = scope.error === "stage_roles_conflict" ? 409 : 400;
      return res.status(status).json({ error: scope.error, errors: [scope.error] });
    }
    const result = validateStageRoleOverrides({
      overrides: scope.overrides,
      coCaptainAllowed: raceAllowsCoCaptain(race), // #5981
      raceCompleted: race.status === "completed",
      stageCount: ctx.stage_count,
      stagesCompleted: ctx.stages_completed,
      teamRiderIds: ctx.teamRiderIds,
      baseRoleByRider: ctx.baseRoleByRider,
      abandonedRiderIds: ctx.abandonedRiderIds,
    });
    if (!result.ok) {
      const status = result.errors[0] === "stage_roles_race_completed" ? 409 : 400;
      return res.status(status).json({ error: result.errors[0], errors: result.errors });
    }

    const capability = await loadTacticsStageCapability7864({ supabase, teamId: req.team.id, raceId: race.id });
    if (capability.available && scope.stages.length) {
      await writeTacticsStages7864({ supabase, teamId: req.team.id, raceId: race.id, mode: "roles", now: null,
        plans: scope.stages.map((stage_number) => ({ stage_number,
          expected_entries: entrySnapshot7864(ctx.baseRoleByRider),
          expected_roles: roleSnapshot7864(ctx.overrides, stage_number),
          roles: roleSnapshot7864(scope.overrides, stage_number),
        })),
      });
    } else if (!capability.available) {
      await saveStageRoleOverrides({ supabase, raceId: race.id, teamRiderIds: ctx.teamRiderIds, stages: scope.stages, overrides: scope.overrides, now });
    }
    res.json({ ok: true });
  } catch (err) {
    const failure = tacticsSaveFailure7864(err, captureException);
    res.status(failure.status).json(failure.body);
  }
});

// ═══ F3 taktik-ordrer v1 (#4030/#3855): race_team_orders pr. (team, race, stage) ═══
//
// Ejer-beslutning 21/8: race_team_orders er ENESTE sandhed for rolle + effort +
// udbrud pr. etape; race_stage_roles (ovenfor) udfases efter v4-flippet — indtil
// da lever begge endpoints side om side (ingen dobbeltskrivning: nyt UI skriver
// KUN hertil). T2: lås ved etapestart (race_stage_schedule.scheduled_at), kørte
// etaper altid låst. T4: ingen række = neutrale defaults (adapteren fylder ud —
// motoren kræver aldrig ordrer). Håndhævelse i raceTeamOrdersApi.js.

// GET /api/races/:raceId/team-orders — holdets ordrer for ALLE etaper + lås-meta.
router.get("/races/:raceId/team-orders", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const { data: race, error } = await supabase
      .from("races")
      .select("id, status, stages, stages_completed, engine_rules_revision")
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!race) return res.status(404).json({ error: "race_not_found" });

    const ctx = await getTeamOrdersContext({ supabase, race, teamId: req.team.id });
    let capability = { available: false, savedStages: [] };
    try {
      capability = await loadTacticsStageCapability7864({ supabase, teamId: req.team.id, raceId: race.id });
    } catch (err) {
      // Optional metadata must not remove existing orders from any read surface.
      captureException(err);
    }
    const now = new Date();
    const stages = [];
    for (let sn = 1; sn <= ctx.stage_count; sn++) {
      const scheduledAt = ctx.scheduleByStage.get(sn) ?? null;
      stages.push({
        stage_number: sn,
        scheduled_at: scheduledAt,
        locked: isStageLocked({ stageNumber: sn, stagesCompleted: ctx.stages_completed, scheduledAt, now }),
      });
    }
    res.json({
      stage_count: ctx.stage_count,
      stages_completed: ctx.stages_completed,
      race_completed: ctx.race_completed,
      // #4632: samme kontrakt som stage-roles-endpointet — enum-vaerdier, ingen tal.
      valid_efforts: VALID_EFFORTS_FIVE_STEP,
      stages,
      // T4 på læsesiden: fraværende etaper i `orders` betyder neutral default —
      // frontend rendrer selv neutralTeamOrder()-formen for dem.
      orders: ctx.orders,
      atomic_stage_save: capability.available,
      saved_stage_numbers: capability.savedStages,
      riders: [...ctx.baseRoleByRider].map(([rider_id, race_role]) => ({ rider_id, race_role })),
      // #4246: rollens standardordre. Kortet viser "Standard: <rolle>. I dag:
      // <afvigelse>" ved at sammenholde en gemt etape-ordre med denne.
      default_order: ctx.default_order,
      // #6462: toget er kun standard paa flade etaper under loebets revision
      // (gemt, ellers den motoren binder ved foerste claim). Fladen spejler det.
      sprint_train_flat_only: sprintTrainFlatOnlyForRace(race),
      // #7003: etapeplanen langs ruten (flag + s5_profiles_v3). Kun en boolean.
      stage_plan_enabled: stagePlanRevisionOk(race)
        && await isStagePlanEnabled(supabase, { isBetaTester: (await isViewerBetaTester(req)) === true }),
      // #7855: troejejagtens opgaver kan vaelges (kontakten + loebet koerer med dem). Kun en boolean.
      jersey_hunt_7855: stagePlanRevisionOk(race) && await jerseyHunt7855OpenForRace({ supabase, race }),
      // #8828: "Angrib paa"-stederne pr. etape med rutens fingeraftryk, kun naar loebet tager imod dem. Ellers false.
      long_attack_7884: stagePlanRevisionOk(race) && await longAttack7884OpenForRaceApi({ supabase, race }) ? await loadLongAttack7884Places({ supabase, raceId: race.id }) : false,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/races/:raceId/team-orders/:stageNumber — gem/erstat ÉN etapes ordre.
router.put("/races/:raceId/team-orders/:stageNumber", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const now = new Date();
    const stageNumber = Number(req.params.stageNumber);
    const { data: race, error } = await supabase
      .from("races")
      .select("id, status, stages, stages_completed, engine_rules_revision")
      .eq("id", req.params.raceId)
      .maybeSingle();
    if (error) throw error;
    if (!race) return res.status(404).json({ error: "race_not_found" });

    const ctx = await getTeamOrdersContext({ supabase, race, teamId: req.team.id });
    const overrideRows = await loadStageRoleRows({ supabase, raceId: race.id, stageNumber, baseRoleByRider: ctx.baseRoleByRider });
    // #7003: planen tages kun imod naar flag og revision tillader den.
    const stagePlan = orderHasStagePlan(req.body) && stagePlanRevisionOk(race)
      && Number.isInteger(stageNumber) && stageNumber >= 1 && stageNumber <= ctx.stage_count
      && await isStagePlanEnabled(supabase, { isBetaTester: (await isViewerBetaTester(req)) === true })
      ? await loadStagePlanContext({ supabase, raceId: race.id, stageNumber, baseRoleByRider: ctx.baseRoleByRider, jerseyHunt7855: await jerseyHunt7855OpenForRace({ supabase, race }), longAttack7884: await longAttack7884OpenForRaceApi({ supabase, race }), overrideRows }) // #7855, #8828
      : null;
    const roleByRider = await loadStageRoleByRider({ supabase, raceId: race.id, stageNumber, baseRoleByRider: ctx.baseRoleByRider, overrideRows }); // #7003
    const result = validateTeamOrder({
      order: req.body || {},
      stagePlan,
      roleByRider,
      raceCompleted: ctx.race_completed,
      stageNumber,
      stageCount: ctx.stage_count,
      stagesCompleted: ctx.stages_completed,
      scheduledAt: ctx.scheduleByStage.get(stageNumber) ?? null,
      teamRiderIds: ctx.teamRiderIds,
      profileType: ctx.profileTypeByStage.get(stageNumber) ?? null, // #7317
      now,
    });
    if (!result.ok) {
      const code = result.errors[0];
      const status = code === "team_orders_race_completed" || code === "team_orders_stage_locked" || code === "long_attack_route_changed" ? 409 : 400; // #8828
      return res.status(status).json({ error: code, errors: result.errors });
    }

    const capability = await loadTacticsStageCapability7864({ supabase, teamId: req.team.id, raceId: race.id });
    let saved;
    if (capability.available) {
      saved = normalizeTeamOrder(req.body);
      await writeTacticsStages7864({ supabase, teamId: req.team.id, raceId: race.id, mode: "orders", now: null,
        plans: [{ stage_number: stageNumber, expected_entries: entrySnapshot7864(ctx.baseRoleByRider), expected_roles: roleSnapshot7864(overrideRows, stageNumber), order: saved }],
      });
    } else {
      saved = await saveTeamOrder({ supabase, teamId: req.team.id, raceId: race.id, stageNumber, order: req.body, now });
    }
    res.json({ ok: true, order: saved });
  } catch (err) {
    const failure = tacticsSaveFailure7864(err, captureException);
    res.status(failure.status).json(failure.body);
  }
});

// #7864: authenticated team scope, route-specific drafts; no overwrite of saved exceptions.
router.post("/races/:raceId/tactics-fill", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const now = new Date();
    const { data: race, error } = await supabase.from("races")
      .select("id, status, stages, stages_completed, engine_rules_revision, season_id").eq("id", req.params.raceId).maybeSingle();
    if (error) throw error;
    if (!race) return res.status(404).json({ error: "race_not_found" });
    const receipt = await fillRaceTactics7864({ supabase, race, teamId: req.team.id, body: req.body,
      isBetaTester: (await isViewerBetaTester(req)) === true, now, writeNow: null });
    res.json({ ok: true, ...receipt });
  } catch (err) {
    const failure = tacticsSaveFailure7864(err, captureException);
    res.status(failure.status).json(failure.body);
  }
});

// GET /api/races/:raceId/timeline?stage=N — #2410 (event-log S1), spec §2.4.
// Spillervendt: RLS bærer adgangskontrollen (race_stage_timelines_read, samme
// model som race_stage_moments_read — SELECT for alle authenticated) — kræver
// derfor blot en autentificeret bruger, IKKE et hold (spejler ikke stage-roles'
// req.team-krav, som er ejer-scopet taktik-data). Frontend-afspillere (Race
// Centre/løbsfilm) scrubber over `events`.
router.get("/races/:raceId/timeline", requireAuth, async (req, res) => {
  try {
    const stageNumber = Number(req.query.stage);
    if (!Number.isInteger(stageNumber) || stageNumber < 1) {
      return res.status(400).json({ error: "stage_query_param_required" });
    }
    const { data, error } = await supabase
      .from("race_stage_timelines")
      .select("timeline_version, stage_number, events, created_at")
      .eq("race_id", req.params.raceId)
      .eq("stage_number", stageNumber)
      .maybeSingle();
    if (error) {
      // #2410: samme graceful-degradation-vindue som persistStageTimelines'
      // skrivesti (raceRunner.js) — migrationen applies manuelt post-merge
      // (#2642-rammer), så tabellen kan mangle. En manglende tabel skal 404'e
      // for spilleren (ingen tidslinje endnu), ikke 500'e.
      if (error.code === "42P01") return res.status(404).json({ error: "timeline_not_found" });
      return res.status(500).json({ error: error.message });
    }
    if (!data) return res.status(404).json({ error: "timeline_not_found" });
    const visible = await ownDayFormEvents(supabase, { events: data.events, raceId: req.params.raceId, stageNumber, teamId: req.team?.id }); // #7725
    const events = withEventPlaces(visible); // #6350: gemte etaper fortæller også hvor det skete
    // #6350: ?story=1 tilføjer løbshistorien (kontrakt: docs/superpowers/specs/2026-10-14-race-story-contract.md).
    let story = null; // en fejl i historien må aldrig tage tidslinjen med sig
    if (req.query.story === "1") try {
      // Målresultatet afgør udbrydernes udfald med samme svar som mærkerne (#6350 review).
      const resultRows = await fetchAllRows(() => supabase.from("race_results").select("rider_id, rank, result_type, stage_number, finish_time")
        .eq("race_id", req.params.raceId).in("result_type", ["stage", "gc"]).or(`stage_number.eq.${stageNumber},stage_number.is.null`).order("id"));
      story = buildRaceStory({ events, timelineVersion: data.timeline_version, ...storyInputsFromResults(resultRows, stageNumber) });
    } catch (storyErr) { captureException(storyErr); }
    res.json({ timeline_version: data.timeline_version, stage_number: data.stage_number, events, created_at: data.created_at ?? null, ...(story ? { story } : {}) });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// (POST /api/races/lineup/move udgået 28/6: flyt er nu en ren kladde-operation i board'et —
// fjern fra kilde + tilføj til mål lokalt, persistér binding-sikkert via "Gem ændringer".
// `move_race_entry`-RPC'en ligger uberørt i DB som ubrugt levn, kan ryddes i en senere migration.)

// Race Hub Fase 1 — POST /api/races/:raceId/withdrawal (afmeld). Frivillig deltagelse:
// holdet trækker sig fra løbet (auto-no-show ved afvikling). Pulje-guard + scheduled-guard.
router.post("/races/:raceId/withdrawal", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });
    const { data: race, error } = await supabase
      .from("races").select("id, status, stages_completed, league_division_id, squad").eq("id", req.params.raceId).maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!race) return res.status(404).json({ error: "race_not_found" });
    if (race.status !== "scheduled") return res.status(409).json({ error: "selection_race_not_open" });
    // Frys (#1825): afmelding midt i et igangværende etapeløb ville ændre startfeltet.
    // #6959: også når etape 1's start er passeret (pause), ikke kun efter en kørt etape.
    if (await isRaceLineupLockedNow({ supabase, race, now: new Date() })) return res.status(409).json({ error: "selection_race_started" });
    if (!teamInRaceSquadPool({ team: req.team, race })) {
      return res.status(409).json({ error: "selection_wrong_pool" });
    }
    // #6959 (Codex P1): frisk lås-tjek ved skrivegrænsen.
    if ((await loadLockedRaceIds({ supabase, raceIds: [race.id], now: new Date() })).has(race.id)) {
      return res.status(409).json({ error: "selection_race_started" });
    }
    const { error: upErr } = await supabase
      .from("race_withdrawals").upsert({ race_id: race.id, team_id: req.team.id }, { onConflict: "race_id,team_id" });
    if (upErr) return res.status(500).json({ error: upErr.message });
    invalidateNamespace("races");
    invalidateNamespace("calendar"); // #6514: kalenderkortet bærer holdets afmeldt-status
    res.json({ ok: true, withdrawn: true });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/races/:raceId/withdrawal — gen-deltag (fjern afmelding).
router.delete("/races/:raceId/withdrawal", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    // Frys (#1825): gen-deltagelse i et igangværende etapeløb ville ændre startfeltet.
    // #5301: season_id + id skal med — loadTeamBindingContext nedenfor kræver begge
    // (sæson-filteret i #3070 er ikke valgfrit).
    const { data: race } = await supabase
      .from("races").select("id, status, stages_completed, season_id").eq("id", req.params.raceId).maybeSingle();
    if (race && await isRaceLineupLockedNow({ supabase, race, now: new Date() })) return res.status(409).json({ error: "selection_race_started" }); // #6959

    // #5301: gen-deltag kan dobbeltbooke. Afmeldingen NULLer entries' binding_span
    // (race_entries_binding_span + trg_race_withdrawals_resync_binding), så holdet
    // lovligt kan bruge de samme ryttere i et overlappende løb imens. Fjernes
    // afmeldingen, genberegner trigger'en spanet på de BEVAREDE entries (#4306) — og
    // rammer så exclusion-constrainten med en rå Postgres-fejl uden nogen forklaring
    // til spilleren. Vi måler konflikten FØR sletningen, med præcis samme maskineri
    // som PUT /selection's egen gate (loadTeamBindingContext + mapRiderBindingDetails),
    // så gen-deltag og gem ikke kan være uenige om hvad der binder.
    // Logikken bor i findRejoinConflicts (raceWithdrawal.js) — ikke inline her — så
    // den kan EKSEKVERES i test mod en mocket supabase. En kilde-scanning kan kun
    // bevise at koden indeholder det rigtige, ikke at den gør det rigtige.
    if (race) {
      // Navngivet, ikke bare et antal: spilleren skal kunne se HVEM han først må
      // fjerne fra HVILKET løb — ellers er 409'en lige så ubrugelig som den rå
      // DB-fejl den erstatter.
      const conflicts = await findRejoinConflicts({ supabase, race, teamId: req.team.id });
      if (conflicts.length) return res.status(409).json({ error: "rejoin_rider_bound", conflicts });
    }

    // #6959 (Codex P1): findRejoinConflicts laver flere opslag; genkontrollér låsen lige før sletningen.
    if (race && (await loadLockedRaceIds({ supabase, raceIds: [race.id], now: new Date() })).has(race.id)) {
      return res.status(409).json({ error: "selection_race_started" });
    }
    const { error: delErr } = await supabase
      .from("race_withdrawals").delete().eq("race_id", req.params.raceId).eq("team_id", req.team.id);
    if (delErr) return res.status(500).json({ error: delErr.message });
    invalidateNamespace("races");
    invalidateNamespace("calendar"); // #6514
    res.json({ ok: true, withdrawn: false });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub Fase 1 — POST /api/races/distribution/regenerate?day=N&mode=missing|all
// "Auto-udfyld igen" for holdet, scoped til dagens overlap-løb. Genbruger den rene
// binding-bevidste assignTeamAcrossRaces; ALLE committede entries i løb der ikke
// regenereres låses så de ikke dobbeltbookes. Skriver picks som is_auto_filled=true.
//   mode=missing (default): springer manuelt-udtagne kolonner over (bevarer dem).
//   mode=all:               overskriver også manuelle kolonner med assistentens forslag.
// Frys (#1825): igangværende etapeløb (stages_completed>0) springes ALTID over.
router.post("/races/distribution/regenerate", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const mode = req.query.mode === "all" ? "all" : "missing";

    const { data: season } = await supabase.from("seasons").select("id, start_date").eq("status", "active").maybeSingle();
    if (!season) return res.status(409).json({ error: "no_active_season" });

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      // #4701: scheduled_for skal med — injuredIds-kandidatpoolen nedenfor vurderes mod
      // regenerings-DAGENS løbsdato, ikke "nu" (raceSelectionReferenceDateStr).
      .from("races").select("id, race_class, race_type, stages, stages_completed, status, league_division_id, scheduled_for")).eq("season_id", season.id));
    if (racesErr) throw new Error(`races (distribution/regenerate): ${racesErr.message}`);
    const raceIds = (races || []).map((r) => r.id);
    // #1984/#2195: load MED game_day, så autofill-bindingen regnes i in-game-dag-rum — SAMME
    // nøgle-rum som save-guarden. Uden game_day (CET-ordinal) ville autofill nægte at placere en
    // rytter i to løb på samme CET-dato men forskellige spil-dage, selv om manuel gem tillader det.
    const schedRows = await fetchAllScheduleRowsWithGameDay(supabase, raceIds);
    const schedByRace = new Map();
    for (const s of schedRows || []) {
      if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
      schedByRace.get(s.race_id).push(s);
    }
    // ms til display (buildColumnSet), in-game-dag-rum til binding (jf. game_day ovenfor, #1823).
    const windowByRace = new Map(raceIds.map((id) => [id, raceTimeWindow(schedByRace.get(id))]));
    const bindingWindowByRace = new Map(raceIds.map((id) => [id, raceBindingWindow(schedByRace.get(id))]));
    // #6959: start passeret = frosset, også uden kørt etape (samme regel som taktikken).
    const regenFirstStarts = firstStageStartsFromSchedule(schedRows);
    const regenLockNow = new Date();
    const withWindow = (races || []).map((r) => ({
      ...r,
      window: windowByRace.get(r.id),
      lineup_locked: isRaceLineupLocked({
        status: r.status, stagesCompleted: r.stages_completed,
        firstStageScheduledAt: regenFirstStarts.get(r.id) ?? null, now: regenLockNow,
      }),
    }));
    const { dayWindow } = resolveSeasonDay({ season, schedRows, dayParam: Number.parseInt(req.query.day, 10) });
    const cols = buildColumnSet({ races: withWindow, teamDivisionId: req.team.league_division_id, dayWindow });
    if (!cols.length) return res.json({ ok: true, regenerated: 0, skipped: 0, mode });

    const { data: wRows } = await supabase.from("race_withdrawals").select("race_id").eq("team_id", req.team.id);
    const withdrawn = new Set((wRows || []).map((w) => w.race_id));

    // Holdets entries i sæsonens løb (ALLE trupper, pagineret): bruges til (a) manuel-
    // detektion i mode=missing, (b) låsning af committede ryttere i løb der ikke
    // regenereres, (c) at slippe ryttere der flyttes mellem dagens løb (#5789).
    const allEntries = await loadTeamSeasonEntries({ supabase, teamId: req.team.id, seasonId: season.id });
    const manualRaceIds = new Set(allEntries.filter((e) => e.is_auto_filled === false).map((e) => e.race_id));

    // Regenererings-target: dagens kolonner minus afmeldte, minus igangværende (frys),
    // og i mode=missing minus manuelt-udtagne (de bevares + låses). Pure helper (testet).
    const { target, skipped } = partitionRegenTargets({ cols, withdrawnIds: withdrawn, manualRaceIds, mode });
    if (!target.length) return res.json({ ok: true, regenerated: 0, skipped, mode });
    // #6006/#6139 (I3): en rytter der traenede (Train now) er afgjort for dagen — regenerering
    // maa hverken fjerne ham fra et loeb eller saette ham ind. Andre ryttere er frie.
    const regenLocks = await loadTrainNowLocksForRaces({ supabase, raceIds: target.map((r) => r.id) });
    if (allEntries.some((e) => regenLocks.get(e.race_id)?.riderIds.has(e.rider_id))) {
      return res.status(409).json({ error: "selection_train_now_locked" });
    }


    // #2579: delt eligibility-filter (i stedet for den tidligere duplikerede
    // akademi/pensioneret-kæde) — udelukker OGSÅ en rytter der er solgt men
    // hvis holdskifte er parkeret (pending_team_id) pga. et aktivt etapeløb hos
    // dette hold, så regenereringen ikke re-udtager en allerede-solgt rytter.
    const { data: teamRiders } = await applyRiderEligibilityFilter(
      supabase.from("riders").select("id").eq("team_id", req.team.id)
    );
    const teamRiderIds = withoutLeavingRiders8153(teamRiders, await loadLeavingRiderIds8153(supabase)).map((r) => r.id); // #8153
    const abilityCols = ["rider_id", ...RACE_SIM_ABILITY_KEYS].join(", ");
    const [{ data: abilities }, { data: conditions }] = await Promise.all([
      supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", teamRiderIds),
      supabase.from("rider_condition").select("rider_id, fatigue, injured_until").in("rider_id", teamRiderIds),
    ]);
    const abById = new Map((abilities || []).map((a) => [a.rider_id, a]));
    const fatById = openingFatigueMap(conditions); // #7801: pr. løb ved etapestart, se assignRaces
    // #2637/#3896: skadede ryttere (kanonisk isRiderInjured) må ALDRIG auto-udtages —
    // spejler raceRunner.fillMissingTeamEntries (spec 6.5, #1306) og raceEntryGenerator-sweepet.
    // Dette endpoint er spillerens EGEN "auto-udfyld"-knap; manglede samme guard.
    // #4701: reference-dato = den REGENERÉREDE dags egen løbsdato, ikke "nu" — target
    // deler alle samme board-dag, så mindste scheduled_for blandt dem er dagens dato
    // (konservativ: aldrig senere end nogen af dagens faktiske løb).
    const todayStr = target.reduce((min, r) => {
      const ref = raceSelectionReferenceDateStr(r, copenhagenDateString());
      return min === null || ref < min ? ref : min;
    }, null) ?? copenhagenDateString();
    const injuredIds = new Set(
      (conditions || []).filter((c) => isRiderInjured(c.injured_until, todayStr)).map((c) => c.rider_id)
    );
    const riders = teamRiderIds
      .map((id) => ({ rider_id: id, abilities: abById.get(id), fatigue: fatById.get(id) ?? 0 }))
      .filter((r) => r.abilities && !injuredIds.has(r.rider_id));

    const { data: profs } = await supabase.from("race_stage_profiles")
      .select(ROUTE_MATCH_STAGE_COLUMNS).in("race_id", target.map((r) => r.id)); // #6207
    const stagesByRace = new Map();
    for (const p of profs || []) {
      if (!stagesByRace.has(p.race_id)) stagesByRace.set(p.race_id, []);
      stagesByRace.get(p.race_id).push(p);
    }
    for (const arr of stagesByRace.values()) arr.sort((a, b) => (a.stage_number || 0) - (b.stage_number || 0));

    // Lås ALLE committede ryttere i løb der IKKE regenereres (binding-vinduer): andre
    // dages overlap (1b-fix), igangværende, og — i mode=missing — de manuelt-skippede.
    // Rod A (#1823): afmeldte løb låser IKKE (rytterne er frie) → med i excludeRaceIds.
    // #5789: bindingWindowByRace dækker kun seniorløbene (#5517). En entry i et U23-/
    // juniorløb samme løbsdag skal OGSÅ låse rytteren — hent vinduer for holdets øvrige
    // løb i sæsonen (allEntries er sæson-scopet, så game_day-rummet blandes aldrig, #3070).
    const extraRaceIds = raceIdsMissingWindow({ entries: allEntries, windowByRace: bindingWindowByRace });
    const lockWindowByRace = extraRaceIds.length
      ? withEntryRaceWindows({
          windowByRace: bindingWindowByRace,
          scheduleRows: await fetchAllScheduleRowsWithGameDay(supabase, extraRaceIds),
        })
      : bindingWindowByRace;
    const lockedWindows = lockedWindowsFromEntries({
      entries: allEntries, windowByRace: lockWindowByRace,
      excludeRaceIds: new Set([...target.map((r) => r.id), ...withdrawn]),
    });

    // S3: holdets strategi som deterministisk præference-lag. Ingen row → null (uændret).
    const strategy = await loadTeamStrategy({ supabase, teamId: req.team.id, rosterIds: new Set(teamRiderIds) });

    const { byRace: fatByRace } = await fatigueByRiderForRaces({ supabase, conditions, abilityByRider: abById, teamId: req.team.id, // #7801
      races: target.map((r) => ({ id: r.id, stages: stagesByRace.get(r.id) })) });
    // #9231 (dirigent 6/12): en rytter afregnet paa en af loebets datoer kan ikke udtages.
    const regenSettled = new Map(await Promise.all(target.map(async (r) => [r.id,
      await loadRaceSettledRiderIds({ supabase, raceId: r.id, riderIds: riders.map((x) => x.rider_id) })])));
    const assignRaces = target.map((r) => ({
      race_id: r.id, window: bindingWindowByRace.get(r.id), stages: stagesByRace.get(r.id) || [],
      sizeRule: selectionSizeForRace(r), // #6139 + #9231
      excludedRiderIds: new Set([...(regenLocks.get(r.id)?.riderIds ?? []), ...(regenSettled.get(r.id) ?? [])]),
      fatigueByRider: fatByRace?.get(r.id), // #7801
    }));
    // #6132: kanoniske brugte dage (også hos et tidligere hold) og andre holds entries.
    lockedWindows.push(...await loadRegenerateBindingLocks({ supabase, seasonId: season.id, teamId: req.team.id,
      targetRaceIds: target.map((r) => r.id), riderIds: riders.map((r) => r.rider_id) }));
    const picksByRace = assignTeamAcrossRaces({ riders, races: assignRaces, lockedWindows, strategy });

    // #5789: skrivningen (frys-guard #2074, slip af ryttere der flyttes mellem dagens
    // løb, delete-så-insert pr. løb, navngiven #3420-fejl) bor i raceHubAutofill.js.
    // #6132: afvises et insert, genskabes holdets hele eksisterende måludtagelse.
    const { regenerated } = await writeRegeneratedLineupsPreservingTarget({
      supabase, teamId: req.team.id, target, picksByRace, existingEntries: allEntries,
      write: async (args) => await writeRegeneratedLineups({
        ...args, clock: () => new Date(),
        // #2599: spilleren har selv bedt om auto-fill/udfyld-manglende — det supersederer en
        // tidligere "Ryd dag/alt" for netop disse (race,team)-par, så clear-markeringen slettes
        // FØR skrivningen. #6959 (Codex P1): kun for løb der faktisk skrives efter den friske
        // lås-kontrol; et løb der startede under beregningen beholder sin markering.
        beforeWrite: async (raceIds) => {
          const { error: clearCleanupErr } = await supabase.from("race_entry_clears")
            .delete().eq("team_id", req.team.id).in("race_id", raceIds);
          if (clearCleanupErr) throw new Error(`race_entry_clears cleanup: ${clearCleanupErr.message}`);
        },
      }),
    });
    invalidateNamespace("calendar"); // #6514
    res.json({ ok: true, regenerated, skipped, mode });
  } catch (err) {
    // #9231 fund 3: en afvist eller optaget dato er ingen systemfejl.
    if (err.code === START_LIST_DATE_SETTLED_ERROR) return res.status(409).json({ error: START_LIST_DATE_SETTLED_ERROR });
    if (err.code === "selection_save_busy") return res.status(503).json({ error: "selection_lookup_failed" });
    captureException(err);
    if (err.code === "selection_rider_bound") return res.status(409).json({ error: "selection_rider_bound" });
    res.status(500).json({ error: err.message });
  }
});

// Race Hub Fase 1 — GET /api/races/distribution/clear-preview?scope=all (#3061)
// Konsekvens-forhåndsvisning til "Clear all"-bekræftelsesdialogen: hvilke af holdets
// planlagte (ikke-startede) løb resten af sæsonen ville blive ramt, MED hvert løbs ægte
// starttidspunkt (til en sand nedtælling, ikke en kalenderdato). Read-only — rører intet.
// Kun scope=all understøttes (det er den eneste "ryd alt"-handling #3061 dækker; "Ryd dag"
// beholder sin simple bekræftelse, da den ikke er kilden til den observerede prod-hændelse).
router.get("/races/distribution/clear-preview", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    // {data,error} destruktureres begge: en tavst droppet fejl her ville vise en TOM
    // konsekvens-liste, og dialogen ville dermed berolige manageren om at intet rammes
    // netop når vi ikke kan se hvad der rammes. Fail loud i stedet.
    const { data: season, error: seasonErr } = await supabase
      .from("seasons").select("id").eq("status", "active").maybeSingle();
    if (seasonErr) throw new Error(`clear-preview seasons: ${seasonErr.message}`);
    if (!season) return res.json({ ok: true, races: [] });

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races").select("id, name, stages_completed, status, league_division_id")).eq("season_id", season.id));
    if (racesErr) throw new Error(`clear-preview races: ${racesErr.message}`);

    const cols = (races || []).filter((r) =>
      r.status === "scheduled" &&
      teamInRacePool({ teamDivisionId: req.team.league_division_id, racePoolId: r.league_division_id }));
    if (!cols.length) return res.json({ ok: true, races: [] });

    const raceIds = cols.map((r) => r.id);
    const schedRows = await fetchAllScheduleRowsWithGameDay(supabase, raceIds);
    const schedByRace = new Map();
    for (const s of schedRows || []) {
      if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
      schedByRace.get(s.race_id).push(s);
    }
    const windowByRace = new Map(raceIds.map((id) => [id, raceTimeWindow(schedByRace.get(id))]));

    const { races: preview } = buildClearPreview({ cols, windowByRace });
    res.json({ ok: true, races: preview });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub Fase 1 — POST /api/races/distribution/clear?day=N&scope=day|all (#2599)
// Eksplicit "Ryd dag" / "Ryd alt" — UI'et kræver en bekræftelses-dialog før kaldet.
// I MODSÆTNING til en tom PUT /selection (som fortsat betyder "auto-udtag mig", uændret)
// rydder dette ALLE entries for målet (inkl. manuelle — det er netop pointen med den
// bekræftede handling) OG skriver en race_entry_clears-markering pr. (race,team), så
// hverken den periodiske entry-generator-sweep (kører hver time + ved hvert deploy) eller
// sæson-transitionen fylder dem ud igen. Markeringen slettes automatisk igen når
// spilleren enten udtager manuelt (raceSelection.js) eller selv beder om auto-fill/
// udfyld-manglende (regenerate-endpointet ovenfor) — først da fylder generatoren ud igen.
//   scope=day (default): kun dagens (overlappende) løb — samme kolonne-sæt som regenerate.
//   scope=all:            ALLE holdets planlagte (ikke-startede) løb resten af sæsonen.
// Frys (#1825): igangværende etapeløb (stages_completed>0) springes ALTID over.
router.post("/races/distribution/clear", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const scope = req.query.scope === "all" ? "all" : "day";

    const { data: season } = await supabase.from("seasons").select("id, start_date").eq("status", "active").maybeSingle();
    if (!season) return res.status(409).json({ error: "no_active_season" });

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races").select("id, race_class, race_type, stages, stages_completed, status, league_division_id")).eq("season_id", season.id));
    if (racesErr) throw new Error(`races (distribution/clear): ${racesErr.message}`);

    let cols;
    if (scope === "all") {
      // Ryd alt: alle holdets planlagte (ikke-startede) løb resten af sæsonen, uanset dag.
      cols = (races || []).filter((r) =>
        r.status === "scheduled" &&
        teamInRacePool({ teamDivisionId: req.team.league_division_id, racePoolId: r.league_division_id }));
    } else {
      // Ryd dag: samme dag-scopede kolonne-sæt som regenerate ovenfor.
      const raceIds = (races || []).map((r) => r.id);
      const schedRows = await fetchAllScheduleRowsWithGameDay(supabase, raceIds);
      const schedByRace = new Map();
      for (const s of schedRows || []) {
        if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
        schedByRace.get(s.race_id).push(s);
      }
      const windowByRace = new Map(raceIds.map((id) => [id, raceTimeWindow(schedByRace.get(id))]));
      const withWindow = (races || []).map((r) => ({ ...r, window: windowByRace.get(r.id) }));
      const { dayWindow } = resolveSeasonDay({ season, schedRows, dayParam: Number.parseInt(req.query.day, 10) });
      cols = buildColumnSet({ races: withWindow, teamDivisionId: req.team.league_division_id, dayWindow });
    }
    if (!cols.length) return res.json({ ok: true, cleared: 0, skipped: 0, scope });

    // Pure helper (testet): kun frys (#1825) undtager et løb — en bekræftet ryd-handling
    // fjerner ALT, inkl. manuelt udtagne.
    // #6959: ryd er en trup-ændring og låses af samme regel som taktikken (start passeret).
    // #6959 (Codex P1): låsen læses frisk (status, stages_completed og etape 1's start) lige
    // før sletningen; cols er fra starten af requesten og kan være forældet.
    const lockedNow = await loadLockedRaceIds({ supabase, raceIds: cols.map((r) => r.id), now: new Date() });
    const { target, skipped } = partitionClearTargets({ cols: cols.map((r) => ({ ...r, lineup_locked: lockedNow.has(r.id) })) });
    if (!target.length) return res.json({ ok: true, cleared: 0, skipped, scope });

    const targetIds = target.map((r) => r.id);
    const { error: delErr } = await supabase.from("race_entries")
      .delete().eq("team_id", req.team.id).in("race_id", targetIds);
    if (delErr) throw new Error(`race_entries delete (clear): ${delErr.message}`);

    const markerRows = targetIds.map((race_id) => ({ race_id, team_id: req.team.id }));
    const { error: markErr } = await supabase.from("race_entry_clears")
      .upsert(markerRows, { onConflict: "race_id,team_id" });
    if (markErr) throw new Error(`race_entry_clears upsert: ${markErr.message}`);

    invalidateNamespace("calendar"); // #6514
    res.json({ ok: true, cleared: targetIds.length, skipped, scope });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub S3 — GET /api/races/strategy
// Holdets strategi + roster + suitability pr. terræn-bucket + kommende løb (til mål-løb).
router.get("/races/strategy", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ enabled: false });

    // Roster (løbs-berettigede ryttere) + abilities. NB: `riders` har INGEN `overall`-
    // kolonne — et select med en ikke-eksisterende kolonne fejler hele queryen og gav
    // tom roster → fladen kortsluttede til empty-state (#1840 hotfix). Surfacér fejl
    // loud i stedet for tavst tom (samme klasse som verify-før-claim).
    // #2616: delt eligibility-filter (samme som PR #2610's write-/udtagelses-stier) —
    // udelukker OGSÅ en rytter der er solgt men hvis holdskifte er parkeret
    // (pending_team_id), så strategi-roster/a_chain/kaptajn-prioriteter er konsistente
    // med udtagelses-flowet i stedet for at vise en allerede-solgt rytter som valgbar.
    const { data: riders, error: ridersErr } = await applyRiderEligibilityFilter(
      supabase.from("riders").select(STRATEGY_ROSTER_COLUMNS).eq("team_id", req.team.id)
    );
    if (ridersErr) throw new Error(`riders (strategy roster): ${ridersErr.message}`);
    const rosterIds = new Set((riders || []).map((r) => r.id));
    const riderIdList = [...rosterIds];
    const abilityCols = ["rider_id", ...RACE_SIM_ABILITY_KEYS].join(", ");
    const { data: abilities } = riderIdList.length
      ? await supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", riderIdList)
      : { data: [] };
    const abById = new Map((abilities || []).map((a) => [a.rider_id, a]));

    // Strategi (normaliseret mod roster).
    const strategy = await loadTeamStrategy({ supabase, teamId: req.team.id, rosterIds });

    // Sæsonens stage-profiler → bucket-suitability pr. rytter + kommende løb til mål-løb.
    const { data: season } = await supabase.from("seasons").select("id, start_date").eq("status", "active").maybeSingle();
    let suitabilities = {};
    let upcoming = [];
    if (season) {
      // #5517: seniorløbene (squads.withSeniorSquadScope).
      const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
        .from("races").select("id, name, race_class, stages, stages_completed, status, league_division_id, engine_rules_revision"))
        .eq("season_id", season.id));
      if (racesErr) throw new Error(`races (strategy): ${racesErr.message}`);
      const myRaces = (races || []).filter((r) =>
        teamInRacePool({ teamDivisionId: req.team.league_division_id, racePoolId: r.league_division_id }));
      const raceIds = myRaces.map((r) => r.id);
      const profs = raceIds.length
        ? await fetchAllStageProfiles(supabase, raceIds, ROUTE_MATCH_STAGE_COLUMNS) // #6207
        : [];
      const raceById = new Map(myRaces.map((r) => [r.id, r]));
      const stageProfiles = (profs || []).map((p) => ({
        bucket: terrainBucket(p.profile_type),
        vector: stageRouteVector(p, routeMatchRevisionFor(raceById.get(p.race_id))),
      }));
      suitabilities = bucketSuitabilities({
        stageProfiles,
        riders: riderIdList.map((id) => ({ rider_id: id, abilities: abById.get(id) })).filter((r) => r.abilities),
      });
      const profsByRace = new Map();
      for (const p of profs || []) {
        if (!profsByRace.has(p.race_id)) profsByRace.set(p.race_id, []);
        profsByRace.get(p.race_id).push(p);
      }
      // Kommende = ikke afsluttet. "Completed" = status='completed' ELLER alle etaper kørt.
      // Rå felter returneres; frontend afleder display-status via sin egen deriveRaceStatus (DRY).
      const isCompleted = (r) => r.status === "completed" || (r.stages_completed ?? 0) >= (r.stages || 1);
      upcoming = myRaces
        .filter((r) => !isCompleted(r))
        .map((r) => ({
          id: r.id, name: r.name, race_class: r.race_class,
          status: r.status, stages: r.stages, stages_completed: r.stages_completed ?? 0,
          bucket: raceTerrainBucket(profsByRace.get(r.id) || []),
          is_target: strategy.targetRaceIds.has(r.id),
        }));
    }

    res.json({
      enabled: true,
      roster: (riders || []).map((r) => ({
        id: r.id, name: [r.firstname, r.lastname].filter(Boolean).join(" "),
        primaryType: r.primary_type ?? null, secondaryType: r.secondary_type ?? null,
        suitabilities: suitabilities[r.id] || {},
      })),
      a_chain: strategy.aChain,
      captain_priorities: strategy.captainPriorities,
      role_rules: strategy.roleRules,
      target_race_ids: [...strategy.targetRaceIds],
      upcoming,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub S3 — PUT /api/races/strategy. Gemmer strategi (upsert) + erstatter rolle-regler.
// Skriver IKKE entries (preview/regenerate er separate handlinger). Ukendte rider/race-ids
// droppes tavst mod holdets roster + sæsonens løb (robust mod roster/kalender-ændringer).
router.put("/races/strategy", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const body = req.body || {};
    const aChainIn = body.a_chain, capIn = body.captain_priorities, targetIn = body.target_race_ids, rulesIn = body.role_rules;
    if (aChainIn != null && !Array.isArray(aChainIn)) return res.status(400).json({ error: "strategy_invalid_body" });
    if (targetIn != null && !Array.isArray(targetIn)) return res.status(400).json({ error: "strategy_invalid_body" });
    if (capIn != null && (typeof capIn !== "object" || Array.isArray(capIn))) return res.status(400).json({ error: "strategy_invalid_body" });
    if (rulesIn != null && (typeof rulesIn !== "object" || Array.isArray(rulesIn))) return res.status(400).json({ error: "strategy_invalid_body" });

    // #2616: delt eligibility-filter (jf. GET /races/strategy ovenfor + PR #2610) —
    // en solgt-pending rytter må ikke kunne lægges i a_chain/kaptajn-prioriteter.
    const { data: riders } = await applyRiderEligibilityFilter(
      supabase.from("riders").select("id").eq("team_id", req.team.id)
    );
    const rosterIds = new Set((riders || []).map((r) => r.id));
    const { data: season } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
    let raceIds = new Set();
    if (season) {
      // #5517: seniorløbene (squads.withSeniorSquadScope).
      // CodeRabbit (#5517): en tavst tom liste her ville filtrere ALLE mål-løb ud af den
      // gemte strategi — en læsefejl skal afbryde gemningen, ikke tømme den.
      const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase.from("races").select("id, league_division_id")).eq("season_id", season.id));
      if (racesErr) throw new Error(`races (strategy save): ${racesErr.message}`);
      raceIds = new Set((races || [])
        .filter((r) => teamInRacePool({ teamDivisionId: req.team.league_division_id, racePoolId: r.league_division_id }))
        .map((r) => r.id));
    }
    const filterRoster = (arr) => (Array.isArray(arr) ? arr : []).filter((id) => rosterIds.has(id));
    const aChain = filterRoster(aChainIn);
    const captain_priorities = {};
    for (const [bucket, list] of Object.entries(capIn || {})) captain_priorities[bucket] = filterRoster(list);
    const target_race_ids = (Array.isArray(targetIn) ? targetIn : []).filter((id) => raceIds.has(id));

    const VALID = new Set(["always_captain", "always_sprint_captain_if_present"]);
    const ruleRows = Object.entries(rulesIn || {})
      .filter(([rid, rule]) => rosterIds.has(rid) && VALID.has(rule))
      .map(([rider_id, role_rule]) => ({ team_id: req.team.id, rider_id, role_rule }));

    const { error: upErr } = await supabase.from("team_race_strategy").upsert(
      { team_id: req.team.id, a_chain: aChain, captain_priorities, target_race_ids, updated_at: new Date().toISOString() },
      { onConflict: "team_id" });
    if (upErr) return res.status(500).json({ error: upErr.message });

    const { error: delErr } = await supabase.from("team_rider_role_rules").delete().eq("team_id", req.team.id);
    if (delErr) return res.status(500).json({ error: delErr.message });
    if (ruleRows.length) {
      const { error: insErr } = await supabase.from("team_rider_role_rules").insert(ruleRows);
      if (insErr) return res.status(500).json({ error: insErr.message });
    }
    res.json({ ok: true });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// Race Hub S3 — POST /api/races/strategy/preview. Live preview-diff: kør generatoren mod
// holdets kommende, ikke-startede, ikke-manuelle løb under den FORESLÅEDE strategi (i body,
// samme form som PUT) og differ mod nuværende entries. Skriver intet.
router.post("/races/strategy/preview", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isRaceEngineV2Enabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "selection_flag_disabled" });

    const { data: season } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
    if (!season) return res.json({ ok: true, diff: {} });

    // #5517: seniorløbene (squads.withSeniorSquadScope).
    const { data: races, error: racesErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races").select("id, race_class, race_type, stages, stages_completed, status, league_division_id")).eq("season_id", season.id));
    if (racesErr) throw new Error(`races (strategy preview): ${racesErr.message}`);
    const myRaces = (races || []).filter((r) =>
      r.status === "scheduled" &&
      teamInRacePool({ teamDivisionId: req.team.league_division_id, racePoolId: r.league_division_id }));
    const raceIds = myRaces.map((r) => r.id);
    if (!raceIds.length) return res.json({ ok: true, diff: {} });

    // #1984/#2195: game_day-rum til binding (som save-guard + autofill), ikke CET-ordinal.
    const schedRows = await fetchAllScheduleRowsWithGameDay(supabase, raceIds);
    const schedByRace = new Map();
    for (const s of schedRows || []) {
      if (!schedByRace.has(s.race_id)) schedByRace.set(s.race_id, []);
      schedByRace.get(s.race_id).push(s);
    }
    const bindingWindowByRace = new Map(raceIds.map((id) => [id, raceBindingWindow(schedByRace.get(id))]));

    // #2616: delt eligibility-filter (jf. GET/PUT /races/strategy ovenfor + PR #2610).
    const { data: riders } = await applyRiderEligibilityFilter(
      supabase.from("riders").select("id").eq("team_id", req.team.id)
    );
    const teamRiderIds = (riders || []).map((r) => r.id);
    const abilityCols = ["rider_id", ...RACE_SIM_ABILITY_KEYS].join(", ");
    const [{ data: abilities }, { data: conditions }, { data: allEntries }] = await Promise.all([
      supabase.from("rider_derived_abilities").select(abilityCols).in("rider_id", teamRiderIds),
      supabase.from("rider_condition").select("rider_id, fatigue").in("rider_id", teamRiderIds),
      // #8797: holdets entries i al historik passerer 1.000 rækker → paginér.
      fetchAllRows(() => supabase.from("race_entries").select("race_id, rider_id, race_role, is_auto_filled").eq("team_id", req.team.id)
        .order("race_id").order("rider_id")).then((data) => ({ data })),
    ]);
    const abById = new Map((abilities || []).map((a) => [a.rider_id, a]));
    const fatById = openingFatigueMap(conditions); // #7801: pr. løb ved etapestart, se assignRaces
    const riderObjs = teamRiderIds
      .map((id) => ({ rider_id: id, abilities: abById.get(id), fatigue: fatById.get(id) ?? 0 }))
      .filter((r) => r.abilities);

    const profs = await fetchAllStageProfiles(supabase, raceIds, ROUTE_MATCH_STAGE_COLUMNS); // #6207
    const stagesByRace = new Map();
    for (const p of profs || []) {
      if (!stagesByRace.has(p.race_id)) stagesByRace.set(p.race_id, []);
      stagesByRace.get(p.race_id).push(p);
    }
    for (const arr of stagesByRace.values()) arr.sort((a, b) => (a.stage_number || 0) - (b.stage_number || 0));

    // Target = kommende, ikke-startede, ikke-manuelle løb. Manuelle/startede → lockedWindows.
    const manualRaceIds = new Set((allEntries || []).filter((e) => e.is_auto_filled === false).map((e) => e.race_id));
    const target = myRaces.filter((r) => (r.stages_completed ?? 0) === 0 && !manualRaceIds.has(r.id) && bindingWindowByRace.get(r.id));
    const lockedWindows = lockedWindowsFromEntries({
      entries: allEntries || [], windowByRace: bindingWindowByRace, excludeRaceIds: new Set(target.map((r) => r.id)),
    });

    // Normalisér foreslået strategi mod roster + sæson-løb.
    const rosterIds = new Set(teamRiderIds);
    const filterRoster = (arr) => (Array.isArray(arr) ? arr : []).filter((id) => rosterIds.has(id));
    const capIn = req.body?.captain_priorities || {};
    const captainPriorities = {};
    for (const [b, list] of Object.entries(capIn)) captainPriorities[b] = filterRoster(list);
    const proposedStrategy = {
      aChain: filterRoster(req.body?.a_chain),
      captainPriorities,
      roleRules: Object.fromEntries(Object.entries(req.body?.role_rules || {}).filter(([rid]) => rosterIds.has(rid))),
      targetRaceIds: new Set((Array.isArray(req.body?.target_race_ids) ? req.body.target_race_ids : []).filter((id) => raceIds.includes(id))),
    };

    const { byRace: fatByRace } = await fatigueByRiderForRaces({ supabase, conditions, abilityByRider: abById, teamId: req.team.id, // #7801
      races: target.map((r) => ({ id: r.id, stages: stagesByRace.get(r.id) })) });
    const assignRaces = target.map((r) => ({
      race_id: r.id, window: bindingWindowByRace.get(r.id), stages: stagesByRace.get(r.id) || [],
      sizeRule: selectionSizeForRace(r),
      fatigueByRider: fatByRace?.get(r.id), // #7801
    }));
    const proposed = assignTeamAcrossRaces({ riders: riderObjs, races: assignRaces, lockedWindows, strategy: proposedStrategy });

    const current = {};
    for (const e of allEntries || []) {
      if (!target.find((r) => r.id === e.race_id)) continue;
      if (!current[e.race_id]) current[e.race_id] = [];
      current[e.race_id].push({ rider_id: e.rider_id, race_role: e.race_role });
    }
    const diff = diffAssignments({ current, proposed });
    res.json({ ok: true, diff });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// AUCTIONS
// ═══════════════════════════════════════════════════════════════════════════════

// GET /api/auctions — list active auctions
router.get("/auctions", requireAuth, async (req, res) => {
  const { status = "active" } = req.query;

  // schema-columns-ok: riders.best_role/best_role_rating tilføjet af database/2026-09-22-5443-best-role-data.sql (#5487, applied); snapshottet er ældre (#4142)
  // #8797: status=completed passerer 1.000 auktioner → paginér (id som unik andennøgle).
  const { data, error } = await fetchAllPaged(() => supabase
    .from("auctions")
    .select(`
      id, starting_price, current_price, calculated_end, actual_end,
      status, extension_count, created_at, is_guaranteed_sale,
      rider:rider_id(id, firstname, lastname, market_value, prize_earnings_bonus, is_u25,
        best_role, best_role_rating,
        rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
      seller:seller_team_id(id, name),
      current_bidder:current_bidder_id(id, name)
    `)
    .eq("status", status)
    .order("calculated_end", { ascending: true }).order("id"));

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// POST /api/auctions — start new auction
// GET /api/auctions/window — det vindue og spænd en sælger må vælge sluttidspunkt
// i (#2884). Kun de fire vindues-timer og grænserne; ingen admin-felter lækkes.
// Sælgeren kan ikke gætte hvornår markedet er åbent, og vælgeren skal kunne
// gråtone natten uden at hardkode tal der driver fra configen.
router.get("/auctions/window", requireAuth, async (req, res) => {
  const cfg = await getAuctionConfig();
  const pick = (key) => cfg?.[key] ?? DEFAULT_AUCTION_CONFIG[key];
  res.json({
    weekday_open_hour: pick("weekday_open_hour"),
    weekday_close_hour: pick("weekday_close_hour"),
    weekend_open_hour: pick("weekend_open_hour"),
    weekend_close_hour: pick("weekend_close_hour"),
    min_hours: CUSTOM_END_MIN_HOURS,
    max_hours: CUSTOM_END_MAX_HOURS,
    timezone: "Europe/Copenhagen",
  });
});

router.post("/auctions", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  if (!(await assertMarketOpen(req, res, "auction"))) return;

  const { rider_id, starting_price, min_increment = 1, flash_auction = false, ends_at = null } = req.body;
  if (!rider_id) return res.status(400).json({ error: "rider_id required" });

  // #2884: sælgeren kan vælge et konkret sluttidspunkt i stedet for at arve den
  // globale varighed. Flash-auktioner har deres egen faste længde (30 min), så
  // kombinationen afvises frem for at ignorere det valgte tidspunkt i stilhed.
  if (ends_at && flash_auction) {
    return res.status(400).json({ error: "Flash auctions run for a fixed 30 minutes and can't take a custom end time", errorCode: "flash_custom_end_conflict" });
  }

  // #4004: seneste transfer_windows-række (Deadline Day-gaten for
  // flash-auktioner) og sæson-transitions-grænsen (sæsonskifte-guarden
  // nedenfor) hentes parallelt — de er IKKE længere samme opslag: målingen
  // mod prod 21/8 viste at transfer_windows.closes_at er død data (begge
  // rækker status='closed'/closes_at=NULL siden 22/6), så guarden er omlagt
  // til fetchSeasonTransitionBoundary (seasonTransitionBoundary.js). Begge er
  // best-effort/fail-open: en fejlet opslag betyder blot ingen aktiv gate,
  // ikke en 500.
  const [{ data: latestTransferWindow }, seasonTransitionBoundary] = await Promise.all([
    supabase
      .from("transfer_windows")
      .select("status, closes_at")
      .order("created_at", { ascending: false })
      .limit(1)
      .single(), // best-effort: se kommentar ovenfor
    fetchSeasonTransitionBoundary(supabase),
  ]);

  // Flash auction guard: only allowed during Deadline Day
  if (flash_auction) {
    const { data: ddCfg } = await supabase.from("auction_timing_config").select("deadline_day_override").eq("id", 1).single(); // best-effort: samme fail-open-adfærd som ovenfor
    const override = ddCfg?.deadline_day_override || "auto";
    let ddActive = false;
    if (override === "on") {
      ddActive = true;
    } else if (override !== "off" && latestTransferWindow?.status === "open" && latestTransferWindow?.closes_at) {
      const secs = (new Date(latestTransferWindow.closes_at) - Date.now()) / 1000;
      ddActive = secs > 0 && secs <= 86400;
    }
    if (!ddActive) return res.status(403).json({ error: "Flash auctions are only available during Deadline Day", errorCode: "flash_deadline_day_only" });
  }

  // Verify rider belongs to this team
  const { data: rider } = await supabase
    .from("riders")
    .select("id, firstname, lastname, team_id, pending_team_id, is_retired, is_academy, market_value")
    .eq("id", rider_id)
    .single();

  if (!rider) return res.status(404).json({ error: "Rider not found" });

  // #1447: #669-auktions-gaten fjernet — efter relaunch (#1105) er fiktive ryttere
  // den aktive bestand og skal kunne auktioneres/handles af alle managere.

  // Block: retired / academy (not own) / rider awaits transfer to a previous auction winner.
  // #3650 (ejer-direktiv 17/8): egne akademi-ryttere må NU sættes på auktion —
  // #1824's is_academy-GUARD er lempet til kun at ramme riders der IKKE ejes af
  // den anmodende manager (getAuctionStartIssue fanger det med requestingTeamId),
  // så et AI-/frit akademi-prospekt stadig ikke slipper forbi den human-only
  // ejer-check nedenfor.
  const auctionStartIssue = getAuctionStartIssue({ rider, requestingTeamId: req.team.id });
  if (auctionStartIssue) {
    if (auctionStartIssue.code === "rider_retired") {
      return res.status(409).json({ error: "This rider has retired and can't be put up for auction", errorCode: "rider_retired_auction" });
    }
    if (auctionStartIssue.code === "rider_is_academy") {
      return res.status(400).json({ error: "Academy riders can't be auctioned. Graduate them to your senior squad first.", errorCode: "rider_is_academy" });
    }
    return res.status(409).json({ error: "This rider was won at auction and is awaiting transfer to the new team", errorCode: "rider_pending_transfer_auction" });
  }
  const auctionPendingReleaseIssue = await getPendingReleaseTradeIssue(supabase, rider.id); // #8153
  if (auctionPendingReleaseIssue) return res.status(auctionPendingReleaseIssue.status).json(auctionPendingReleaseIssue.body);

  // Allow auction if:
  // 1. Rider is on manager's own team, OR
  // 2. Rider is a free agent (no team_id)
  // Block if rider belongs to another manager's team OR an AI-controlled team.
  // 2026-06-30: AI-trupper er nu divisions-skalerede (op til 24 stærke ryttere i
  // div 1-2, se aiTeamGenerator.js) — de må IKKE kunne auktioneres/vindes af en
  // manager (ellers headhuntes hele opgraderingen med det samme). Tidligere tillod
  // denne gate eksplicit AI-ejede ryttere ("AI/unowned rider") — det er nu lukket.
  if (rider.team_id && rider.team_id !== req.team.id) {
    const { data: owningTeam } = await supabase
      .from("teams")
      .select("is_ai, is_bank, user_id")
      .eq("id", rider.team_id)
      .single();
    if (owningTeam?.is_ai || owningTeam?.is_bank) {
      return res.status(403).json({ error: "AI-owned riders can't be put up for auction.", errorCode: "ai_rider_no_auction" });
    }
    if (owningTeam && owningTeam.user_id) {
      return res.status(403).json({ error: "This rider belongs to another manager", errorCode: "rider_other_manager" });
    }
  }

  // Check no active auction for this rider
  const { data: existing } = await supabase
    .from("auctions")
    .select("id")
    .eq("rider_id", rider_id)
    .in("status", ["active", "extended"])
    .maybeSingle();

  if (existing) {
    return res.status(409).json({ error: "Rider already has an active auction" });
  }

  // #1089 symmetrisk: en rytter manageren selv har TILBUDT i et åbent
  // swap-tilbud kan ikke sættes på auktion — træk byttetilbuddet tilbage først.
  // Ryttere der blot er ØNSKET i andres swap-tilbud blokeres bevidst ikke
  // (ellers kunne enhver låse andres ryttere ude af auktionsmarkedet).
  const { data: openSwapsForRider } = await supabase
    .from("swap_offers")
    .select("offered_rider_id")
    .eq("offered_rider_id", rider_id)
    .in("status", OPEN_SWAP_STATUSES);
  const swapIssue = getAuctionStartSwapIssue({
    riderId: rider_id,
    openSwapOfferedRiderIds: (openSwapsForRider || []).map(s => s.offered_rider_id),
  });
  if (swapIssue) {
    return res.status(409).json({ error: "This rider is offered in an open swap. Withdraw the swap offer before starting an auction", errorCode: "rider_in_open_swap_auction" });
  }

  const riderValue = Math.max(calculateRiderMarketValue(rider), 1);
  const isOwnRider = Boolean(rider.team_id) && rider.team_id === req.team.id;

  // #2748 · sælgeren må ikke sætte sin EGEN rytter på auktion hvis det, kombineret
  // med kontraktudløb + pensionsrisiko ved næste sæsonskifte, ville bringe holdet
  // under løbs-minimummet (MIN_RIDERS_FOR_RACE). Tjekkes ved OPRETTELSE (ikke ved
  // finalisering) — pengene er ikke flyttet endnu, og det er her manageren reelt
  // kan fortryde.
  let auctionAtRiskRiders2176 = [];
  if (isOwnRider) {
    const auctionSeasonNumber = await getActiveSeasonNumber();
    const auctionSellerState = await getTeamMarketState(supabase, req.team.id);
    // #3097: hent de FAKTISKE at-risk-rytter-rækker (ikke kun et tal), så en
    // eventuel blokerings-fejl kan navngive dem — samme fetch driver både
    // tælling og fejlbesked, så de aldrig kan divergere.
    const auctionAtRiskRiders = await fetchAtRiskRiders(supabase, req.team.id, auctionSeasonNumber, {
      excludeRiderIds: [rider.id],
    });
    auctionAtRiskRiders2176 = auctionAtRiskRiders;
    auctionSellerState.at_risk_count = auctionAtRiskRiders.length;
    const auctionMarketGateApplied = await applySellerOutgoingAuctions6181(supabase, auctionSellerState, rider.id, { seasonNumber: auctionSeasonNumber }); // #6181 PR 5

    const auctionRiskViolation = getSquadRiskViolation(auctionSellerState, { outgoingCount: 1 + (auctionMarketGateApplied ? 0 : await countSellerAuctionOutgoing(supabase, req.team.id, { skipRiderIds: [rider.id, ...auctionAtRiskRiders.map((r) => r.id)] })) }); // #2176
    if (auctionRiskViolation) {
      return res.status(409).json({
        error: `You can't drop below ${auctionRiskViolation.minRiders} riders once contract expiry and retirement risk at the next season change are counted`,
        errorCode: "cannot_auction_squad_risk",
        errorParams: buildAtRiskErrorParams(auctionRiskViolation, auctionAtRiskRiders),
      });
    }
  }

  const priceIssue = getAuctionStartPriceIssue({ startingPrice: starting_price, riderValue, isOwnRider });
  if (priceIssue) {
    if (priceIssue.code === "invalid_start_price") {
      return res.status(400).json({ error: "Ugyldig startpris", errorCode: "invalid_start_price" });
    }
    const formatted = riderValue.toLocaleString("da-DK");
    if (priceIssue.code === "own_price_out_of_range") {
      return res.status(400).json({ error: `Starting price must be between 0 and the rider's Value (${formatted} CZ$)`, errorCode: "start_price_own_range", errorParams: { value: riderValue } });
    }
    return res.status(400).json({ error: `Starting price must at least match the rider's Value (${formatted} CZ$)`, errorCode: "start_price_min_value", errorParams: { value: riderValue } });
  }

  const price = (starting_price === null || starting_price === undefined || starting_price === "")
    ? riderValue
    : Number(starting_price);

  // #3133: fair-play prisbånd på EGEN rytters startpris (spiller-til-spiller —
  // bank/AI-salg har sit eget gulv ovenfor og er ikke omfattet, jf. issue).
  // Default OFF (floor_pct=0/cap_multiple=null) → ingen adfærdsændring i dag.
  if (isOwnRider) {
    const auctionPriceBandConfig = await readTransferPriceBandConfig(supabase);
    const auctionPriceBandIssue = getPriceBandViolation({
      price,
      marketValue: riderValue,
      ...auctionPriceBandConfig,
    });
    if (auctionPriceBandIssue) {
      return res.status(400).json(buildPriceBandErrorBody(auctionPriceBandIssue, { codePrefix: "auction_start", label: "auction starting price" }));
    }
  }

  const auctionCfg = await getAuctionConfig();

  // #2884: et valgt sluttidspunkt bruges som det står — der akkumuleres ikke
  // aktive timer. Uden et valg falder vi tilbage til den globale varighed.
  if (ends_at) {
    // #7220 (ejer 25/10): en fri-transfer-rytter kan heller ikke med et valgt
    // sluttidspunkt sælges på under FREE_AGENT_MIN_DURATION_HOURS.
    const endIssue = getCustomAuctionEndIssue(ends_at, new Date(), auctionCfg, rider.team_id ? {} : { minHours: FREE_AGENT_MIN_DURATION_HOURS });
    if (endIssue) {
      if (endIssue.code === "invalid_end_time") {
        return res.status(400).json({ error: "Invalid end time", errorCode: "auction_end_invalid" });
      }
      if (endIssue.code === "end_too_soon") {
        return res.status(400).json({ error: `An auction must run for at least ${endIssue.minHours} hour`, errorCode: "auction_end_too_soon", errorParams: { minHours: endIssue.minHours } });
      }
      if (endIssue.code === "end_too_late") {
        return res.status(400).json({ error: `An auction can't run for more than ${endIssue.maxHours} hours`, errorCode: "auction_end_too_late", errorParams: { maxHours: endIssue.maxHours } });
      }
      // Timerne sendes praeformaterede ("08:00"), saa errors.json-strengen er
      // identisk for server- og klient-stien og spilleren ser samme ordlyd
      // uanset hvor fejlen fanges (#2884).
      const padHour = (h) => `${String(h).padStart(2, "0")}:00`;
      return res.status(400).json({
        error: `Auctions can only end while the market is open, between ${padHour(endIssue.openHour)} and ${padHour(endIssue.closeHour)}`,
        errorCode: "auction_end_outside_window",
        errorParams: { openHour: padHour(endIssue.openHour), closeHour: padHour(endIssue.closeHour) },
      });
    }
  }

  // #4004: free-agent-auktion (ingen ejer bag rytteren) uden et valgt
  // sluttidspunkt får samme 12t-gulv som de automatiske free-agent-flows
  // (academyGraduation.js/youthMarket.js) — se FREE_AGENT_MIN_DURATION_HOURS.
  // Et valgt ends_at er allerede holdt mod samme gulv ovenfor, og flash (fast
  // 30 min) afvises for fri-transfer-ryttere, så gulvet gælder altid (#7220).
  if (flash_auction && !rider.team_id) {
    return res.status(400).json({ error: `An auction must run for at least ${FREE_AGENT_MIN_DURATION_HOURS} hour`, errorCode: "auction_end_too_soon", errorParams: { minHours: FREE_AGENT_MIN_DURATION_HOURS } });
  }
  const calculatedEnd = flash_auction
    ? new Date(Date.now() + 30 * 60 * 1000)
    : ends_at
      ? new Date(ends_at)
      : calculateAuctionEnd(new Date(), auctionCfg, rider.team_id ? {} : { minHours: FREE_AGENT_MIN_DURATION_HOURS });

  // #4004: hård guard — se getAuctionSeasonBoundaryIssue (auctionEngine.js) +
  // seasonTransitionBoundary.js for ankeret (sæson-transitionen, ikke
  // transfer-vinduet — omlagt 21/8 efter prod-måling viste vinduets
  // closes_at var død data). Rammer alle tre sluttids-veje
  // (flash/custom/default), da calculatedEnd er fælles for dem.
  const boundaryIssue = getAuctionSeasonBoundaryIssue(calculatedEnd, seasonTransitionBoundary);
  if (boundaryIssue) {
    // Locale-neutral DD/MM HH:mm i dansk tid — samme princip som padHour()
    // ovenfor (auction_end_outside_window): ingen sprogafhængig dato-tekst,
    // så errors.json-strengen kan være identisk på tværs af locale.
    const boundaryDate = new Date(boundaryIssue.boundary);
    const boundaryText = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Copenhagen", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(boundaryDate).replace(",", "");
    return res.status(400).json({
      error: `Auctions can't end after the season change (${boundaryText})`,
      errorCode: "auction_end_crosses_season_transition",
      errorParams: { boundaryAt: boundaryText },
    });
  }

  const initialBidderId = getAuctionInitialBidderId({
    riderTeamId: rider.team_id,
    managerTeamId: req.team.id,
  });

  let creationWarnings = [];
  if (initialBidderId) {
    const [leadingAuctions, teamState] = await Promise.all([
      fetchLeadingMarketAuctions(supabase, initialBidderId),
      getTeamMarketState(supabase, initialBidderId),
    ]);
    const activeLeading = leadingAuctions.data || [];
    // #9158: a young rider may take a youth-squad seat when senior is full.
    const openingYouthRoom = await marketYouthAuctionRoom(initialBidderId, rider.id);
    const noRoom = getAuctionBidRoomBlock({ isYouth: Boolean(openingYouthRoom), teamState,
      academyCount: openingYouthRoom?.used ?? 0, academySlots: openingYouthRoom?.max,
      activeLeadingCount: activeLeading.length,
      activeLeadingSeniorCount: activeLeading.filter(row => (row.reservation_squad ?? "senior") === "senior").length });
    if (noRoom?.code === "no_eligible_room_bid") {
      return res.status(400).json({
        error: `No room in the ${openingYouthRoom.squad === "junior" ? "junior" : "U23"} team (${noRoom.maxAcademy}/${noRoom.maxAcademy}) or your senior squad (${noRoom.maxRiders}/${noRoom.maxRiders}). Sell a rider before you bid.`,
        errorCode: "no_eligible_room_bid",
        errorParams: { maxAcademy: noRoom.maxAcademy, maxRiders: noRoom.maxRiders, squad: openingYouthRoom.squad },
      });
    }
    if (noRoom) return res.status(400).json({ error: "No room for another rider", errorCode: "squad_full_bid", maxRiders: noRoom.maxRiders });
    // #6181 PR 5: taendt kraever startbuddet penge (worst case) OG plads, ikke kun en advarsel.
    const startGate = await auctionStartCommitmentResponse6181(supabase, { teamId: initialBidderId, teamState, price,
      youthSeatAvailable: Boolean(openingYouthRoom && openingYouthRoom.used < openingYouthRoom.max) });
    if (startGate) return res.status(startGate.status).json(startGate.body);
    const proxiesByAuctionId = await fetchOwnProxiesByAuctionId(
      supabase,
      initialBidderId,
      activeLeading.map(row => row.id),
    );
    const totalCommitment = computeReservedBalance({
      leadingAuctions: activeLeading,
      proxiesByAuctionId,
    }) + price;
    if ((Number(teamState.balance) || 0) < totalCommitment) {
      return res.status(400).json({ error: "The starting bid exceeds your available balance, including active auction leads", errorCode: "start_bid_exceeds_balance" });
    }

    // Squad-cap er ikke længere en hard block (#29) — håndhæves ved vindue-luk via squadEnforcement.
    creationWarnings = getAuctionBidWarnings({
      teamState,
      activeLeadingCount: activeLeading.length,
    });
  }

  const auctionData2176 = {
      rider_id,
      // Active auction UI/history still uses seller_team_id as the initiator.
      // The shared finalizer resolves the actual economic seller from rider.team_id.
      seller_team_id: req.team.id,
      starting_price: price,
      current_price: price,
      current_bidder_id: initialBidderId,
      min_increment,
      calculated_end: calculatedEnd.toISOString(),
      is_flash: flash_auction,
    };
  let created2176 = null;
  if (await isMarketAtomicPayments2176(supabase)) {
    const attempt = await supabase.rpc("create_market_auction_2176", { p_auction: auctionData2176, p_expected_owner: rider.team_id ?? null, p_min_riders: SELLER_SQUAD_FLOOR, p_at_risk_rider_ids: sellerFloorRiskIds(auctionAtRiskRiders2176) });
    if (attempt.error) created2176 = { data: null, error: attempt.error };
    else if (attempt.data?.status === "created") created2176 = { data: attempt.data.auction, error: null };
    else if (attempt.data?.status === "seller_squad_floor") return res.status(409).json({ error: `You can't drop below ${MIN_RIDERS_FOR_RACE} riders once contract expiry and retirement risk at the next season change are counted`, errorCode: "cannot_auction_squad_risk", errorParams: buildAtRiskErrorParams({ minRiders: MIN_RIDERS_FOR_RACE }, auctionAtRiskRiders2176) });
    else if (attempt.data?.status === "rider_state_changed") return res.status(409).json({ error: "This rider is no longer on your team", errorCode: "rider_state_changed" });
    else if (attempt.data?.status !== "legacy") throw new Error("create_market_auction_2176: invalid receipt");
  }
  const { data: auction, error } = created2176 ?? await supabase.from("auctions").insert(auctionData2176).select().single();


  if (error) {
    // Unique-violation på uniq_auctions_one_active_per_rider betyder en parallel
    // request (typisk dobbeltklik) lige nåede at oprette auktion på samme rytter
    // mellem vores SELECT-tjek ovenfor og denne INSERT. Returner samme 409 som
    // SELECT-tjekket, så frontend ser én konsistent fejl.
    const startGateError = await marketGateResponse6181(supabase, error, { kind: "start", teamId: initialBidderId }); // #6181 PR 5
    if (startGateError) return res.status(startGateError.status).json(startGateError.body);
    if (error.code === "23505") {
      return res.status(409).json({ error: "Rider already has an active auction" });
    }
    return res.status(500).json({ error: error.message });
  }
  // #4211: rytterens transferliste staar paa pause, mens auktionen koerer.
  await safePauseTransferListingsForAuction(supabase, { riderId: rider_id });

  if (initialBidderId) {
    await supabase.from("auction_bids").insert({
      auction_id: auction.id,
      team_id: initialBidderId,
      amount: price,
      bid_time: new Date().toISOString(),
      triggered_extension: false,
    });
  }

  // Log to activity feed
  await logActivity("auction_started", {
    team_id: req.team.id,
    team_name: req.team.name,
    rider_id: rider.id,
    rider_name: `${rider.firstname} ${rider.lastname}`,
    amount: price,
  });

  notifyNewAuction({
    riderName: `${rider.firstname} ${rider.lastname}`,
    riderValue: rider.market_value,
    sellerName: req.team.name,
    startPrice: price,
    endsAt: calculatedEnd.toISOString(),
  }).catch(() => {});

  // Notify watchlist users that this rider is up for auction
  const riderFullName = `${rider.firstname} ${rider.lastname}`;
  ;(async () => {
    const { data: watchers } = await supabase
      .from("rider_watchlist").select("user_id")
      .eq("rider_id", rider_id).neq("user_id", req.user.id);
    if (watchers?.length) {
      await Promise.all(watchers.map(w => Promise.all([
        notifyBuilt(w.user_id, transferNotif.buildWatchlistAuctionNotification({
          riderName: riderFullName, startPrice: price, riderId: rider_id,
        }), auction.id).catch(() => {}),
        // Discord DM (gated by the watchlist_rider_auction pref); DM by userId.
        notifyWatchlistRiderAuction({
          userId: w.user_id,
          riderName: riderFullName,
          endsAt: calculatedEnd.toISOString(),
        }).catch(() => {}),
      ])));
    }
  })().catch(() => {});

  res.status(201).json({
    auction,
    message: `Auktion startet — slutter ${calculatedEnd.toLocaleString("da-DK")}`,
    warnings: creationWarnings,
  });
});

// POST /api/auctions/:id/bid — place a bid
router.post("/auctions/:id/bid", requireAuth, bidLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  if (!(await assertMarketOpen(req, res, "auction"))) return;
  if (!assertTeamNotTransferFrozen(req, res)) return;

  const { amount, proxy_max } = req.body;
  if (!amount) return res.status(400).json({ error: "amount required" });
  // #3495: getAuctionBidIssue nedenfor validerer amount via en LOKAL
  // Number(amount)-kopi, men den koercerede værdi blev aldrig givet tilbage —
  // ruten insatte/opdaterede tidligere det RÅ req.body.amount (kunne i teorien
  // være en streng Postgres selv ville numerisk-parse anderledes end vores
  // egen normalisering). numericAmount er nu single source of truth for både
  // valideringen og selve skrivningen.
  const numericAmount = Number(amount);
  if (!Number.isInteger(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({ error: "Bid amount must be a positive whole number", errorCode: "invalid_bid_amount" });
  }
  // Resolve the money gate before a bid can be committed. Unknown must not select legacy.
  const marketStage = await readMarketFlag2176(supabase, "market_commitment_6181");
  const marketScopedBeta = marketStage === "beta";
  const marketGateOn = marketScopedBeta || marketStage === "on" || marketStage === true;

  // Fetch auction
  const { data: auction } = await supabase
    .from("auctions")
    .select("*, rider:rider_id(firstname, lastname, team_id)")
    .eq("id", req.params.id)
    .single();

  if (!auction) return res.status(404).json({ error: "Auction not found" });
  if (!["active", "extended"].includes(auction.status)) {
    return res.status(400).json({ error: "Auction is not active" });
  }
  // #3110: manglede errorCode her — klienten faldt tilbage til den rå,
  // uoversatte streng i stedet for den lokaliserede errors:api.auction_expired
  // (samme kode som DB-trigger-grenen længere nede i denne handler bruger).
  if (isAuctionExpired(auction.calculated_end)) {
    return res.status(400).json({ error: "Auction has ended", errorCode: "auction_expired" });
  }

  // #194 race-confirm: hvis client sendte expected_current_price og det er stale,
  // returnér 409 så frontend kan vise confirm-modal med ny pris/min-bud.
  if (isExpectedPriceStale(req.body.expected_current_price, auction.current_price)) {
    return res.status(409).json({
      error: "price_changed",
      currentPrice: auction.current_price,
      minimumBid: getMinimumAuctionBid(auction.current_price, {
        hasActiveBid: Boolean(auction.current_bidder_id),
      }),
    });
  }

  // Allow bidding on own auction ONLY for AI/free rider auctions
  // Block bidding on own auction if selling your own team's rider
  if (auction.seller_team_id === req.team.id) {
    const { data: auctionRider } = await supabase
      .from("riders").select("team_id").eq("id", auction.rider_id).single();
    if (auctionRider?.team_id === req.team.id) {
      return res.status(400).json({ error: "You can't bid on your own rider", errorCode: "cannot_bid_own_rider" });
    }
  }
  // #44: worst-case commitment EXKL. denne auktion. Hvis manageren allerede leder
  // denne auktion eller har en proxy på den, ekskluderer vi det bidrag — det
  // tæller med via proxyMax-parameteren til getAuctionBidIssue.
  const [{ leadingAuctions: allLeading, allMyProxies }, teamState] = await Promise.all([
    fetchTeamCommitment(supabase, req.team.id),
    getTeamMarketState(supabase, req.team.id),
  ]);
  const leadingExceptThis = allLeading.filter((row) => row.id !== auction.id);
  const proxiesExceptThis = allMyProxies.filter((p) => p.auction_id !== auction.id);
  const reservedBalance = computeWorstCaseCommitment({
    leadingAuctions: leadingExceptThis,
    allMyProxies: proxiesExceptThis,
  });
  const bidIssue = getAuctionBidIssue({
    amount: numericAmount,
    proxyMax: proxy_max,
    currentPrice: auction.current_price,
    currentBidderId: auction.current_bidder_id,
    teamBalance: req.team.balance,
    reservedBalance,
  });

  if (bidIssue?.code === "bid_below_minimum") {
    return res.status(400).json({
      error: `Bid must be at least ${bidIssue.minimumBid.toLocaleString()} CZ$`,
      errorCode: "bid_below_minimum",
      errorParams: { min: bidIssue.minimumBid },
    });
  }

  if (bidIssue?.code === "insufficient_available_balance") {
    const availableBalance = computeAvailableBalance({
      teamBalance: req.team.balance,
      commitment: reservedBalance,
    });
    return res.status(400).json({
      error: `Du har ${availableBalance.toLocaleString("da-DK")} CZ$ tilbage efter eksisterende bud`,
      errorCode: "insufficient_balance_after_bids",
      errorParams: { available: availableBalance },
    });
  }

  // Bagudkompat: aktivLedingExceptCurrent bruges af getAuctionBidWarnings nedenfor.
  const activeLeadingExceptCurrent = leadingExceptThis;
  const alreadyLeadingThisAuction = auction.current_bidder_id === req.team.id;

  // #1694: HARD block når truppen er fuld — efter #16 (vinduet afskaffet) afviser
  // finalize over-cap-vindere hardt, så bud-gaten skal matche (reservér én plads pr.
  // ført auktion). Et forsvars-bud på en auktion man allerede fører blokeres aldrig.
  // #2701: youth-auktioner blokeres kun hvis BÅDE akademi og senior er fulde (ung
  // rytter er egnet til begge). Akademi-tælling kun hentet for youth (undgå ekstra
  // query på senior-auktioner). #5568: tællingen og loftet er rytterens MÅL-trup
  // (U23 eller junior), ikke hele akademiet mod et fladt tal.
  // #9158: a young rider on the normal market has the same youth fallback.
  const academyRoom = await auctionYouthRoom(auction, req.team.id);
  const squadBlock = getAuctionBidRoomBlock({
    isYouth: Boolean(auction.is_youth || academyRoom),
    teamState,
    academyCount: academyRoom?.used ?? 0,
    academySlots: academyRoom?.max,
    activeLeadingCount: activeLeadingExceptCurrent.length,
    activeLeadingSeniorCount: activeLeadingExceptCurrent.filter(row => (row.reservation_squad ?? "senior") === "senior").length,
    alreadyLeadingThisAuction,
  });
  if (squadBlock?.code === "no_eligible_room_bid") {
    return res.status(400).json({
      error: `No room in the ${academyRoom.squad === "junior" ? "junior" : "U23"} team (${squadBlock.maxAcademy}/${squadBlock.maxAcademy}) or your senior squad (${squadBlock.maxRiders}/${squadBlock.maxRiders}). Sell a rider before you bid.`,
      errorCode: "no_eligible_room_bid",
      errorParams: { maxAcademy: squadBlock.maxAcademy, maxRiders: squadBlock.maxRiders, squad: academyRoom.squad },
    });
  }
  if (squadBlock?.code === "squad_full_bid") {
    return res.status(400).json({
      error: `Your squad is full (${squadBlock.maxRiders} riders). Sell a rider before you bid on a new one.`,
      errorCode: "squad_full_bid",
      errorParams: { maxRiders: squadBlock.maxRiders },
    });
  }

  // #29: ud over hard-blokken ovenfor viser vi stadig en warning for grænse-tilfælde
  // (fx forsvars-bud der lige rammer cap'en) som UI kan overbringe efter buddet.
  const bidWarnings = getAuctionBidWarnings({
    teamState,
    activeLeadingCount: activeLeadingExceptCurrent.length,
    alreadyLeadingThisAuction,
  });

  // S-02e · Hard-block ved aktivt lag 2 (salary cap) eller lag 3 (signing-restriktion).
  const signingBlock = await assertSigningAllowed({
    supabase,
    buyerTeamId: req.team.id,
    riderId: auction.rider_id,
    purchasePrice: numericAmount,
  });
  if (signingBlock) {
    return res.status(403).json({ error: signingBlock.reason, code: signingBlock.code, layer: signingBlock.layer });
  }

  // #257: capture leader BEFORE the bid so we can later check whether the
  // bid+cascade actually changed who's leading. Extension is applied once
  // after cascade settles, only if leader changed.
  let previousLeader = auction.current_bidder_id;
  let tieBreakContext = null;
  const bidTime = new Date();
  const bidCfg = await getAuctionConfig();

  // Record bid (triggered_extension flag may be set later by
  // applyLeaderShiftExtension if this bid ends up causing the extension).
  // #269: BEFORE INSERT trigger reject_late_auction_bid afviser bids hvor
  // bid_time >= auctions.calculated_end (race-vinduet mellem fetch-expiry-check
  // og INSERT). Oversæt P0001-fejlen til 400 "Auktionen er udløbet".
  const { data: acceptedBidContext, error: bidInsertError } = marketGateOn
    ? await supabase.rpc('place_auction_bid_6181', {
        p_auction_id:auction.id, p_team_id:req.team.id, p_amount:numericAmount, p_bid_time:bidTime.toISOString(),
      })
    : await supabase.from("auction_bids").insert({
    auction_id: auction.id,
    team_id: req.team.id,
    amount: numericAmount,
    bid_time: bidTime.toISOString(),
    triggered_extension: false,
  });
  if (bidInsertError) {
    if (isLateBidTriggerError(bidInsertError)) {
      return res.status(400).json({ error: "The auction has ended", errorCode: "auction_expired" });
    }
    const bidGate = await marketGateResponse6181(supabase, bidInsertError, { kind: "bid", teamId: req.team.id, auctionId: auction.id }); // #6181 PR 5
    if (bidGate) return res.status(bidGate.status).json(bidGate.body);
    return res.status(500).json({ error: "Bud kunne ikke gemmes", errorCode: "bid_save_failed" });
  }
  if (marketGateOn) {
    tieBreakContext = readBidContext6181(acceptedBidContext);
    previousLeader = tieBreakContext.previousLeader;
  }
  // #6181 PR 5: taendt har M3-triggeren allerede sat pris og foerer under laasen.
  // #3132: identitets-telemetri for værdibærende handling (fair-play-bevis).
  // Fire-and-forget, fail-open — må aldrig blokere resten af bud-flowet.
  recordIdentityEvent(supabase, {
    userId: req.user.id,
    teamId: req.team.id,
    eventType: "auction_bid",
    entityId: auction.id,
    req,
  });

  // Update auction (price + leader only — no extension yet).
  await syncBidLeader6181(supabase, { auctionId: auction.id, amount: numericAmount, teamId: req.team.id,
    openingAtStartPrice: !auction.current_bidder_id && numericAmount === Number(auction.current_price) });

  // Store proxy max-loft if provided with the bid
  const numericProxyMax = Number(proxy_max);
  let proxyGate = null; // #6181 PR 5: M3 kan afvise autobuddet; buddet staar, spilleren faar besked til sidst
  if (Number.isFinite(numericProxyMax) && numericProxyMax > numericAmount) {
    const { error: bidProxyError } = await supabase.from("auction_proxy_bids").upsert(
      { auction_id: auction.id, team_id: req.team.id, max_amount: numericProxyMax },
      { onConflict: "auction_id,team_id" }
    );
    proxyGate = await marketGateResponse6181(supabase, bidProxyError, { kind: "proxy", teamId: req.team.id, auctionId: auction.id });
  }

  // #1740: outbid-notifikationen til den forrige fører er FLYTTET til EFTER
  // proxy-cascaden (se nedenfor). Hvis den forrige fører har et autobud der
  // genvinder føringen, skal de IKKE få en falsk "du er overbudt"-besked. Vi
  // sender derfor først efter cascaden har settlet, og kun hvis de reelt endte
  // overbudt og cascaden ikke allerede har notificeret dem.

  // Only notify seller if they're a real human manager selling their own rider
  // Don't spam seller with every bid on AI/free rider auctions
  if (auction.rider?.team_id === auction.seller_team_id) {
    await notifyTeamOwnerBuilt(
      auction.seller_team_id,
      transferNotif.buildBidReceivedNotification({
        bidderName: req.team.name,
        amount: numericAmount,
        riderName: `${auction.rider.firstname} ${auction.rider.lastname}`,
        riderId: auction.rider_id,
      }),
      auction.id
    );
  }

  // Award XP for bidding
  const { data: bidUser } = await supabase.from("users").select("id").eq("id", (await supabase.from("teams").select("user_id").eq("id", req.team.id).single()).data?.user_id).single();
  if (bidUser) awardXP(bidUser.id, "bid_placed").catch(() => {});

  // Resolve proxy counter-bids — auto-bid on behalf of managers with max-loft
  let cascadeResult = null;
  try {
    cascadeResult = await resolveProxyBids({
      supabase,
      auctionId: auction.id,
      bidTime,
      bidCfg,
      notifyTeamOwner,
      notifyOutbidDM: notifyOutbid,
      // #1091: ved bud PRÆCIS på den hidtidige fører's proxy-loft beholder
      // føreren føringen (tie-break) — cascaden skal kende lederen før buddet.
      previousLeader,
      actorTeamId: req.team.id, // #5919: ingen DM til holdet der selv byder
      ...(marketGateOn ? { canAffordAutoBidFn: marketScopedBeta ? canAffordAutoBidScoped2176 : canAffordAutoBid6181, databaseOwnsLeaderSync: true, tieBreakContext } : {}), // #6181 PR 5
    });
  } catch (e) {
    console.error("[resolveProxyBids] failed for auction", auction.id, e);
  }

  // #1740: send outbid-notif til den forrige fører EFTER cascaden. Kun hvis de
  // reelt endte overbudt (er ikke den endelige fører) OG cascaden ikke allerede
  // har notificeret dem (fx via et tie-break/counter-bid). Et autobud der genvandt
  // føringen → previousLeader === finalLeaderId → ingen besked (fixer #1740).
  // Fallback: hvis cascaden fejlede (cascadeResult === null) sender vi den
  // oprindelige besked baseret på den umiddelbare post-bid-tilstand (req.team fører).
  const finalLeaderId = cascadeResult
    ? cascadeResult.finalLeaderId
    : req.team.id;
  const alreadyNotified = cascadeResult?.outbidNotified ?? new Set();
  if (
    previousLeader &&
    previousLeader !== req.team.id &&
    previousLeader !== finalLeaderId &&
    !alreadyNotified.has(previousLeader)
  ) {
    await notifyTeamOwnerBuilt(
      previousLeader,
      transferNotif.buildAuctionOutbidNotification({
        bidderName: req.team.name,
        amount: numericAmount,
        riderName: `${auction.rider.firstname} ${auction.rider.lastname}`,
        riderId: auction.rider_id,
      }),
      auction.id
    );
    notifyOutbid({
      riderName: `${auction.rider.firstname} ${auction.rider.lastname}`,
      newBid: numericAmount,
      bidderName: req.team.name,
      teamId: previousLeader,
    }).catch((e) => console.error("[notifyOutbid] failed", { auctionId: auction.id, error: e.message }));
  }

  // #257: extend only if the cascade left someone OTHER than previousLeader
  // in the lead. If A had a proxy that counter-beats B's manual bid,
  // current_bidder_id is back to A == previousLeader → no extension.
  let extensionApplied = false;
  let extensionEnd = null;
  try {
    const result = await applyLeaderShiftExtension({
      supabase,
      auctionId: auction.id,
      previousLeader,
      bidTime,
      bidCfg,
    });
    extensionApplied = result.extensionApplied;
    extensionEnd = result.newEnd;
  } catch (e) {
    console.error("[applyLeaderShiftExtension] failed for auction", auction.id, e);
  }

  // Re-fetch final price so response reflects post-cascade state (relevant
  // when cascade pushed price above the manual bid).
  const { data: finalAuction } = await supabase
    .from("auctions")
    .select("current_price")
    .eq("id", auction.id)
    .single();

  res.json({
    success: true,
    bid_placed: proxyGate ? true : undefined,
    new_price: finalAuction?.current_price ?? numericAmount,
    extended: extensionApplied,
    new_end: extensionApplied && extensionEnd ? extensionEnd.toISOString() : undefined,
    warnings: proxyGate ? [...bidWarnings, { code: "proxy_rejected", ...proxyGate.body }] : bidWarnings,
  });
});

// GET /api/auctions/:id/proxy — fetch my proxy bid for this auction
router.get("/auctions/:id/proxy", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { data } = await supabase
    .from("auction_proxy_bids")
    .select("max_amount, created_at")
    .eq("auction_id", req.params.id)
    .eq("team_id", req.team.id)
    .single();
  res.json({ proxy: data || null });
});

// PATCH /api/auctions/:id/proxy — set or update my proxy max-loft
router.patch("/auctions/:id/proxy", requireAuth, bidLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  if (!(await assertMarketOpen(req, res, "auction"))) return;
  if (!assertTeamNotTransferFrozen(req, res)) return;

  const numericMax = Number(req.body.max_amount);
  if (!Number.isFinite(numericMax) || numericMax <= 0) {
    return res.status(400).json({ error: "Ugyldigt max-loft", errorCode: "invalid_proxy_max" });
  }
  const marketStage = await readMarketFlag2176(supabase, "market_commitment_6181");
  const marketScopedBeta = marketStage === "beta";
  const marketGateOn = marketScopedBeta || marketStage === "on" || marketStage === true;

  const { data: auction } = await supabase
    .from("auctions")
    .select("id, current_price, current_bidder_id, status, calculated_end, seller_team_id, rider_id, extension_count, created_at, is_youth, rider:rider_id(firstname, lastname, team_id)")
    .eq("id", req.params.id)
    .single();

  if (!auction) return res.status(404).json({ error: "Auction not found" });
  if (!["active", "extended"].includes(auction.status)) {
    return res.status(400).json({ error: "Auction is not active" });
  }
  // #3110: samme manglende errorCode som bud-endpointet — se kommentar der.
  if (isAuctionExpired(auction.calculated_end)) {
    return res.status(400).json({ error: "Auction has ended", errorCode: "auction_expired" });
  }
  // Block setting proxy on own rider auction (mirror bid-endpoint guard)
  if (auction.seller_team_id === req.team.id) {
    const { data: auctionRider } = await supabase
      .from("riders").select("team_id").eq("id", auction.rider_id).single();
    if (auctionRider?.team_id === req.team.id) {
      return res.status(400).json({ error: "You can't set an auto-bid on your own rider", errorCode: "cannot_proxy_own_rider" });
    }
  }

  const minRequired = getMinimumAuctionBid(auction.current_price, {
    hasActiveBid: Boolean(auction.current_bidder_id),
  });
  if (numericMax < minRequired) {
    return res.status(400).json({
      error: `Max limit must be at least ${minRequired.toLocaleString()} CZ$`,
      errorCode: "proxy_below_minimum",
      errorParams: { min: minRequired },
    });
  }
  const openingBidAmount = getProxyOpeningBidAmount({
    proxyMax: numericMax,
    currentPrice: auction.current_price,
    currentBidderId: auction.current_bidder_id,
    isLeading: auction.current_bidder_id === req.team.id,
  });

  // #44: gate proxy_max mod available balance. Worst case = MAX(current_price, proxy_max)
  // hvis manageren leder denne auktion, ellers proxy_max. otherCommitment ekskluderer
  // alle andre auktioner manageren er involveret i (leading + ikke-leading proxies).
  const [{ leadingAuctions, allMyProxies }, teamState] = await Promise.all([
    fetchTeamCommitment(supabase, req.team.id),
    openingBidAmount !== null ? getTeamMarketState(supabase, req.team.id) : Promise.resolve(null),
  ]);
  const otherCommitment = computeWorstCaseCommitment({
    leadingAuctions: leadingAuctions.filter((row) => row.id !== req.params.id),
    allMyProxies: allMyProxies.filter((p) => p.auction_id !== req.params.id),
  });
  const proxyIssue = getProxyMaxIssue({
    proxyMax: numericMax,
    currentPrice: auction.current_price,
    isLeading: auction.current_bidder_id === req.team.id,
    teamBalance: req.team.balance,
    otherCommitment,
  });
  if (proxyIssue?.code === "insufficient_available_balance"
      && !isLoweredProxy6181({ marketGateOn: marketGateOn && (!marketScopedBeta || await isMarketProtectionEnabled2176(supabase, { teamId: req.team.id, auctionId: auction.id })), proxies: allMyProxies, auctionId: req.params.id, nextMax: numericMax })) { // #6181: saenket loft frigiver kun penge
    return res.status(400).json({
      error: `Du har ${proxyIssue.availableBalance.toLocaleString("da-DK")} CZ$ tilbage efter eksisterende bud og autobud`,
      errorCode: "insufficient_balance_after_proxy",
      errorParams: { available: proxyIssue.availableBalance },
    });
  }

  // #1694: et autobud der placerer et åbningsbud (openingBidAmount !== null) gør
  // manageren til fører → reservér en plads, samme hard-cap som direkte bud. Et
  // autobud sat MENS man allerede fører (openingBidAmount === null) højner kun
  // loftet og fylder ingen ny plads, så det gates ikke.
  // #3826: brug samme delte helper som POST /auctions/:id/bid (getAuctionBidRoomBlock),
  // som tilføjer akademi-fallbacken for ungdomsauktioner. Uden den kunne en manager
  // med fuld seniortrup men ledig akademiplads afgive et almindeligt bud, men ikke
  // sætte et proxy-loft på samme auktion.
  if (openingBidAmount !== null) {
    // #5568: samme mål-trup-tælling som POST /auctions/:id/bid.
    const proxyAcademyRoom = await auctionYouthRoom(auction, req.team.id);
    const otherLeads = leadingAuctions.filter(row => row.id !== req.params.id);
    const squadBlock = getAuctionBidRoomBlock({
      isYouth: Boolean(auction.is_youth || proxyAcademyRoom),
      teamState,
      academyCount: proxyAcademyRoom?.used ?? 0,
      academySlots: proxyAcademyRoom?.max,
      activeLeadingCount: otherLeads.length,
      activeLeadingSeniorCount: otherLeads.filter(row => (row.reservation_squad ?? "senior") === "senior").length,
      alreadyLeadingThisAuction: false,
    });
    if (squadBlock?.code === "no_eligible_room_bid") {
      return res.status(400).json({
        error: `No room in the ${proxyAcademyRoom.squad === "junior" ? "junior" : "U23"} team (${squadBlock.maxAcademy}/${squadBlock.maxAcademy}) or your senior squad (${squadBlock.maxRiders}/${squadBlock.maxRiders}). Sell a rider before you bid.`,
        errorCode: "no_eligible_room_bid",
        errorParams: { maxAcademy: squadBlock.maxAcademy, maxRiders: squadBlock.maxRiders, squad: proxyAcademyRoom.squad },
      });
    }
    if (squadBlock?.code === "squad_full_bid") {
      return res.status(400).json({
        error: `Your squad is full (${squadBlock.maxRiders} riders). Sell a rider before you bid on a new one.`,
        errorCode: "squad_full_bid",
        errorParams: { maxRiders: squadBlock.maxRiders },
      });
    }

    const signingBlock = await assertSigningAllowed({
      supabase,
      buyerTeamId: req.team.id,
      riderId: auction.rider_id,
      purchasePrice: openingBidAmount,
    });
    if (signingBlock) {
      return res.status(403).json({ error: signingBlock.reason, code: signingBlock.code, layer: signingBlock.layer });
    }
  }

  let legacyOpening = !marketGateOn && openingBidAmount !== null;
  const atomicProxyBidTime = marketGateOn || legacyOpening ? new Date() : null;
  const upsertLegacyProxy = () => supabase.from("auction_proxy_bids").upsert(
    { auction_id: req.params.id, team_id: req.team.id, max_amount: numericMax },
    { onConflict: "auction_id,team_id" }
  );
  let { data: acceptedProxyContext, error: proxyUpsertError } = marketGateOn
    ? await supabase.rpc("set_auction_proxy_context_6181", {
        p_auction_id: req.params.id, p_team_id: req.team.id, p_max_amount: numericMax,
        p_opening_amount: openingBidAmount, p_bid_time: atomicProxyBidTime.toISOString(),
      })
    : legacyOpening
      ? await supabase.rpc("set_legacy_proxy_opening_bid_8034", {
          p_auction_id: req.params.id, p_team_id: req.team.id, p_max_amount: numericMax,
          p_opening_amount: openingBidAmount, p_bid_time: atomicProxyBidTime.toISOString(),
        })
      : await upsertLegacyProxy();
  if (legacyOpening && proxyUpsertError?.code === "PGRST202") {
    // Backend can briefly lead the SQL deployment. Keep the previous flow
    // solely when PostgREST confirms the new RPC could not have executed.
    legacyOpening = false;
    ({ error: proxyUpsertError } = await upsertLegacyProxy());
  }
  if (proxyUpsertError) {
    if (isLateBidTriggerError(proxyUpsertError)) {
      return res.status(400).json({ error: "The auction has ended", errorCode: "auction_expired" });
    }
    const proxyGate = await marketGateResponse6181(supabase, proxyUpsertError, { kind: "proxy", teamId: req.team.id, auctionId: req.params.id }); // #6181 PR 5
    if (proxyGate) return res.status(proxyGate.status).json(proxyGate.body);
    return res.status(500).json({ error: "Autobud kunne ikke gemmes", errorCode: "proxy_save_failed" });
  }

  const proxyBidTime = atomicProxyBidTime ?? new Date();
  const proxyBidCfg = await getAuctionConfig();
  // #257: capture leader before opening bid so post-cascade extension check
  // can detect whether this proxy actually disrupted the standing leader.
  const tieBreakContext = marketGateOn ? readBidContext6181(acceptedProxyContext) : null;
  const previousLeader = marketGateOn ? tieBreakContext.previousLeader : auction.current_bidder_id;
  let bidWarnings = [];
  if (openingBidAmount !== null) {
    bidWarnings = getAuctionBidWarnings({
      teamState,
      activeLeadingCount: leadingAuctions.filter((row) => row.id !== req.params.id).length,
      alreadyLeadingThisAuction: false,
    });

    if (!marketGateOn && !legacyOpening) {
      const { error } = await supabase.from("auction_bids").insert({
        auction_id: auction.id, team_id: req.team.id, amount: openingBidAmount,
        bid_time: proxyBidTime.toISOString(), triggered_extension: false, is_proxy: true,
      });
      if (error) {
        if (isLateBidTriggerError(error)) return res.status(400).json({ error: "The auction has ended", errorCode: "auction_expired" });
        const openingGate = await marketGateResponse6181(supabase, error, { kind: "proxy", teamId: req.team.id, auctionId: auction.id });
        if (openingGate) return res.status(openingGate.status).json(openingGate.body);
        return res.status(500).json({ error: "Autobud kunne ikke placeres", errorCode: "proxy_place_failed" });
      }
    }
    await syncBidLeader6181(supabase, { auctionId: auction.id, amount: openingBidAmount, teamId: req.team.id,
      openingAtStartPrice: !auction.current_bidder_id && openingBidAmount === Number(auction.current_price) });

    const riderName = `${auction.rider?.firstname || "Ukendt"} ${auction.rider?.lastname || "rytter"}`.trim();
    // #1740: outbid-notif til den forrige fører flyttes til EFTER cascaden — et
    // autobud sat MENS man ikke fører placerer et åbningsbud, men den forrige
    // fører kan have et autobud der straks genvinder føringen. Sender vi her,
    // får de en falsk "du er overbudt"-besked.
    if (auction.rider?.team_id === auction.seller_team_id && auction.seller_team_id !== req.team.id) {
      // #6801: noegle + parametre (modtagerens sprog) i stedet for hardkodet dansk.
      const autoBidSellerNotice = buildKeyedNotification({
        titleCode: "notif.transfer.bidReceived.title",
        messageCode: "notif.autoBidPlaced.message",
        messageParams: { bidderName: req.team.name, amount: openingBidAmount, riderName },
        metadata: { riderId: auction.rider_id },
      });
      await notifyTeamOwner(auction.seller_team_id, "bid_received", autoBidSellerNotice.title, autoBidSellerNotice.message, auction.id, autoBidSellerNotice.metadata);
    }
    awardXP(req.user.id, "bid_placed").catch(() => {});
  }
  let proxyCascadeResult = null;
  try {
    proxyCascadeResult = await resolveProxyBids({
      supabase,
      auctionId: req.params.id,
      bidTime: proxyBidTime,
      bidCfg: proxyBidCfg,
      notifyTeamOwner,
      notifyOutbidDM: notifyOutbid,
      // #1091: tie-break — hvis dette autobuds opening bid lander præcis på den
      // hidtidige fører's proxy-loft, beholder føreren føringen.
      previousLeader,
      actorTeamId: req.team.id, // #5919: ingen DM til holdet der selv sætter autobud
      ...(marketGateOn ? { canAffordAutoBidFn: marketScopedBeta ? canAffordAutoBidScoped2176 : canAffordAutoBid6181, databaseOwnsLeaderSync: true, tieBreakContext } : {}), // #6181 PR 5
    });
  } catch (e) {
    console.error("[resolveProxyBids] failed for auction", req.params.id, e);
  }

  // #1740: send outbid-notif til den forrige fører EFTER cascaden — kun hvis et
  // åbningsbud blev placeret (openingBidAmount !== null), de reelt endte overbudt
  // (ikke den endelige fører) og cascaden ikke allerede har notificeret dem.
  if (openingBidAmount !== null && previousLeader && previousLeader !== req.team.id) {
    const proxyFinalLeaderId = proxyCascadeResult
      ? proxyCascadeResult.finalLeaderId
      : req.team.id;
    const proxyAlreadyNotified = proxyCascadeResult?.outbidNotified ?? new Set();
    if (previousLeader !== proxyFinalLeaderId && !proxyAlreadyNotified.has(previousLeader)) {
      const riderName = `${auction.rider?.firstname || "Ukendt"} ${auction.rider?.lastname || "rytter"}`.trim();
      const autoBidOutbidNotice = buildKeyedNotification({
        titleCode: "notif.transfer.auctionOutbid.title",
        messageCode: "notif.autoBidPlaced.message",
        messageParams: { bidderName: req.team.name, amount: openingBidAmount, riderName },
        metadata: { riderId: auction.rider_id },
      });
      await notifyTeamOwner(previousLeader, "auction_outbid", autoBidOutbidNotice.title, autoBidOutbidNotice.message, auction.id, autoBidOutbidNotice.metadata);
    }
  }

  // #257: only extend if cascade left a different leader than before.
  if (openingBidAmount !== null) {
    try {
      await applyLeaderShiftExtension({
        supabase,
        auctionId: req.params.id,
        previousLeader,
        bidTime: proxyBidTime,
        bidCfg: proxyBidCfg,
      });
    } catch (e) {
      console.error("[applyLeaderShiftExtension] failed for auction", req.params.id, e);
    }
  }

  res.json({
    success: true,
    max_amount: numericMax,
    placed_bid: openingBidAmount !== null,
    bid_amount: openingBidAmount ?? undefined,
    warnings: bidWarnings,
  });
});

// DELETE /api/auctions/:id/proxy — remove my proxy bid
router.delete("/auctions/:id/proxy", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  await supabase
    .from("auction_proxy_bids")
    .delete()
    .eq("auction_id", req.params.id)
    .eq("team_id", req.team.id);
  res.json({ success: true });
});

// POST /api/auctions/:id/finalize — complete one auction via shared finalizer
router.post("/auctions/:id/finalize", requireAdmin, adminWriteLimiter, async (req, res) => {
  const result = await finalizeAuctionById({
    supabase,
    auctionId: req.params.id,
    notifyTeamOwner,
    discordNotify: (args) => notifyAuctionWon(args).catch(() => {}),
    logActivity,
    awardXP: awardTeamOwnerXP,
  });

  if (!result.ok) {
    if (result.code === "not_found") {
      return res.status(404).json({ error: "Auction not found" });
    }
    if (result.code === "already_completed") {
      return res.status(400).json({ error: "Already completed" });
    }
    return res.status(400).json({ error: "Auction is not active" });
  }

  if (result.code === "squad_full") {
    return res.json({ success: false, reason: "squad_full" });
  }

  // Rider ownership changed; drop cached /api/riders responses immediately.
  invalidateNamespace("riders");
  res.json({ success: true, result });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TRANSFERS
// ═══════════════════════════════════════════════════════════════════════════════

// ── Transfer System V2 ────────────────────────────────────────────────────────
// Supports: direct offers on any rider (no listing required), unlimited
// negotiation rounds, private between buyer/seller only.

// GET /api/transfers/feed — #5257: ÉN samlet, offentlig liste over alle
// rytterskifter i spillet (auktioner, direkte handler, bytter), nyeste øverst.
//
// Kun offentlige felter: hold, rytter, dato, type og beløb — nøjagtig det
// GET /api/teams/:id/transfer-history allerede viser for et vilkårligt hold.
// Ingen user_id, ingen e-mail, ingen beskeder. Al validering af query-params
// (inkl. UUID-guard på ?team= før det når et filter) sker i
// parseTradeFeedQuery, se lib/tradeListFeed.js.
// presencePulseLimiter (120/min): dette er en spiller-drevet LÆSNING (fanen
// åbnes, "Vis flere" trykkes), ikke en skrivning. Et loft skal der være — ruten
// kører op til seks queries pr. kald (#530's rate-limit-ratchet).
router.get("/transfers/feed", requireAuth, presencePulseLimiter, async (req, res) => {
  const parsed = parseTradeFeedQuery(req.query);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, errorCode: parsed.errorCode });
  }
  try {
    const payload = await buildGlobalTradeFeed(supabase, parsed.params);
    res.json(payload);
  } catch (err) {
    captureException(err, { tags: { route: "GET /transfers/feed" } });
    res.status(500).json({ error: err.message });
  }
});

// GET /api/transfers — market listings + my offers
router.get("/transfers", requireAuth, async (req, res) => {
  const { status = "open" } = req.query;
  const autoAccept = await isAutoAcceptEnabled(supabase, { userId: req.user.id });
  const { data, error } = await supabase
    .from("transfer_listings")
    .select(`id, asking_price, status, created_at, ${autoAccept ? "auto_accept_price," : ""}
      rider:rider_id(id, firstname, lastname, market_value, prize_earnings_bonus, current_production_value, is_u25, nationality_code, birthdate, salary, primary_type, secondary_type,
        rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
      seller:seller_team_id(id, name)`)
    .in("status", autoAccept && status === "open" ? ["open", "negotiating"] : [status])
    .order("created_at", { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.set("Cache-Control", "private, no-store");
  res.vary("Authorization");
  res.json(autoAccept ? await projectAutoAcceptListings2176(supabase, data || [], { userId: req.user.id }) : data);
});

// POST /api/transfers — list own rider for sale
// #19: salgs-listinger kan oprettes uanset transfervindue. Selve handlen
// (køb/accept) flyttes pengemæssigt ved aftale, men rytter-registreringen sker
// først ved vindue-åbning (se transferExecution.js deferRegistration).
router.post("/transfers", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!assertTeamNotTransferFrozen(req, res)) return;
  const { rider_id, asking_price } = req.body;
  // #3495: denne route havde INGEN server-side validering/coercion af
  // asking_price (i modsætning til PATCH-stierne nedenfor, som begge kører
  // getListingPriceUpdateIssue) — en malformed/streng-formateret pris ville
  // enten blive insat rå eller fejle med et uklart 500 fra DB-driveren i
  // stedet for et rent 400. Samme positivt-heltal-invariant som PATCH.
  const numericAskingPrice = Number(asking_price);
  if (!Number.isInteger(numericAskingPrice) || numericAskingPrice <= 0) {
    return res.status(400).json({ error: "Asking price must be a positive whole number", errorCode: "invalid_asking_price" });
  }
  const { data: rider } = await supabase
    .from("riders").select("id, team_id, pending_team_id, firstname, lastname, is_retired, is_academy").eq("id", rider_id).single();
  if (!rider || rider.team_id !== req.team.id)
    return res.status(403).json({ error: "Du ejer ikke denne rytter", errorCode: "rider_not_owned" });
  if (rider.is_retired)
    return res.status(409).json({ error: "This rider has retired and can't be listed for sale", errorCode: "rider_retired_listing" });
  const parkedListingIssue = getParkedRiderTradeIssue(rider); // #6181
  if (parkedListingIssue) return res.status(parkedListingIssue.status).json(parkedListingIssue.body);
  const listingPendingReleaseIssue = await getPendingReleaseTradeIssue(supabase, rider.id); // #8153
  if (listingPendingReleaseIssue) return res.status(listingPendingReleaseIssue.status).json(listingPendingReleaseIssue.body);
  // #3650 (ejer-løfte i Discord 11/8): akademiryttere må NU listes direkte —
  // #1824's is_academy-GUARD er fjernet HER (blokerer stadig auktion, se POST
  // /auctions). Ingen manuel graduation krævet længere: salget graduerer
  // rytteren atomisk ved handlens gennemførelse (executeTransferOffer sætter
  // is_academy=false), samme mønster som en graduate-sælg-auktion
  // (academyGraduation.js createGraduateAuction) allerede bruger — rytteren
  // forbliver is_academy=true (og tæller stadig mod loftet i sælgerens
  // ungdomstrup, squads.js SQUAD_CAPS, #5568) indtil
  // handlen rent faktisk lukkes.

  // #247: maks én aktiv listing pr. rytter. Tjekkes først her, og DB-niveau
  // partial unique index (uniq_transfer_listings_one_active_per_rider) fanger
  // race-vinduer.
  const { data: existingListing } = await supabase
    .from("transfer_listings")
    .select("id")
    .eq("rider_id", rider_id)
    .in("status", ["open", "negotiating"])
    .maybeSingle();
  if (existingListing) {
    return res.status(409).json({ error: "This rider is already listed on the transfer market", errorCode: "rider_already_listed" });
  }
  // #4211: en rytter paa aktiv auktion kan ikke saettes paa transferlisten.
  if (getListingOnAuctionIssue({ riderId: rider_id, activeAuctionRiderIds: await getActiveAuctionRiderIds(supabase, [rider_id]) })) {
    return res.status(409).json({ error: "This rider is on auction right now. You can list it once the auction has ended.", errorCode: "rider_on_auction_listing" });
  }

  const { data, error } = await supabase
    .from("transfer_listings")
    .insert({ rider_id, seller_team_id: req.team.id, asking_price: numericAskingPrice })
    .select().single();
  if (error) {
    // 23505 = unique_violation fra uniq_transfer_listings_one_active_per_rider
    // ved race mellem SELECT-tjek og INSERT (typisk dobbeltklik).
    if (error.code === "23505") {
      return res.status(409).json({ error: "This rider is already listed on the transfer market", errorCode: "rider_already_listed" });
    }
    return res.status(500).json({ error: error.message });
  }

  // Notify watchlist users that this rider is listed for transfer
  const riderFullName = `${rider.firstname} ${rider.lastname}`;
  const listingId = data.id;
  ;(async () => {
    const { data: watchers } = await supabase
      .from("rider_watchlist").select("user_id")
      .eq("rider_id", rider_id).neq("user_id", req.user.id);
    if (watchers?.length) {
      await Promise.all(watchers.map(w =>
        notifyBuilt(w.user_id, transferNotif.buildWatchlistListedNotification({
          riderName: riderFullName, askingPrice: numericAskingPrice, riderId: rider_id,
        }), listingId).catch(() => {})
      ));
    }
  })().catch(() => {});

  res.status(201).json(data);
});

// DELETE /api/transfers/:id — remove own listing
router.delete("/transfers/:id", requireAuth, marketWriteLimiter, async (req, res) => {
  const { data: listing } = await supabase
    .from("transfer_listings")
    .select("seller_team_id, status")
    .eq("id", req.params.id)
    .maybeSingle();
  const issue = getListingCancelIssue(listing, { teamId: req.team.id });
  if (issue) {
    const message = {
      not_found: "Listing findes ikke",
      not_owner: "Ikke din liste",
      already_closed: "Listingen er allerede lukket",
    }[issue.code];
    const errorCode = {
      not_found: "listing_not_found",
      not_owner: "listing_not_owner",
      already_closed: "listing_already_closed",
    }[issue.code];
    const status = issue.code === "already_closed" ? 400 : 403;
    return res.status(status).json({ error: message, errorCode });
  }
  // 'withdrawn' matcher status-enum'en (open|negotiating|sold|withdrawn) og parallelt
  // mønster i transfer_offers/swap_offers withdraw-flows. 'closed' er ikke i CHECK-
  // enum'en og fejlede silently i prod (#270 follow-up: silent CHECK violation).
  const { error: updateErr } = await supabase
    .from("transfer_listings")
    .update({ status: "withdrawn" })
    .eq("id", req.params.id);
  if (updateErr) return res.status(500).json({ error: updateErr.message });
  res.json({ success: true });
});

// PATCH /api/transfers/bulk-price — redigér asking_price på FLERE egne listinger i
// ét kald (#2451). Frontend'ens bulk-prisredigering ("+10% på alle markerede")
// ville ellers ramme marketWriteLimiter (30/min) efter ~30 markerede ryttere —
// ét request for hele batchen tæller kun som ét write mod limiteren. Genbruger
// SAMME validering pr. listing som enkelt-PATCH'en nedenfor (getListingPriceUpdateIssue),
// så reglerne (ejer + open/negotiating + positivt heltal) aldrig kan divergere.
// Delvist held igennem er tilladt: hver listing valideres uafhængigt, og svaret
// lister både opdaterede og fejlede id'er så UI'en kan vise præcis hvad der landede.
// MÅ stå FØR PATCH /transfers/:id — ellers matcher :id-routen "bulk-price" som id.
const BULK_PRICE_MAX_ITEMS = 100;
router.patch("/transfers/bulk-price", requireAuth, marketWriteLimiter, async (req, res) => {
  const updates = Array.isArray(req.body?.updates) ? req.body.updates : null;
  if (!updates || updates.length === 0) {
    return res.status(400).json({ error: "No listings selected", errorCode: "bulk_price_empty" });
  }
  if (updates.length > BULK_PRICE_MAX_ITEMS) {
    return res.status(400).json({
      error: `Max ${BULK_PRICE_MAX_ITEMS} listings per call`,
      errorCode: "bulk_price_too_many",
      errorParams: { max: BULK_PRICE_MAX_ITEMS },
    });
  }

  const ids = updates.map((u) => u?.id).filter(Boolean);
  const { data: listings, error: fetchError } = await supabase
    .from("transfer_listings")
    .select("id, seller_team_id, status")
    .in("id", ids);
  if (fetchError) return res.status(500).json({ error: fetchError.message });
  const listingById = new Map((listings || []).map((l) => [l.id, l]));

  const updated = [];
  const failed = [];
  for (const u of updates) {
    const askingPrice = Number(u?.asking_price);
    const listing = u?.id ? listingById.get(u.id) : null;
    const issue = getListingPriceUpdateIssue(listing, { teamId: req.team.id, askingPrice });
    if (issue) {
      failed.push({ id: u?.id, errorCode: {
        not_found: "listing_not_found",
        not_owner: "listing_not_owner",
        already_closed: "listing_already_closed",
        invalid_price: "invalid_asking_price",
      }[issue.code] });
      continue;
    }
    const { data, error } = await supabase
      .from("transfer_listings")
      .update({ asking_price: askingPrice })
      .eq("id", u.id)
      .select()
      .single();
    if (error) failed.push({ id: u.id, errorCode: "update_failed" });
    else updated.push(data);
  }

  res.json({ updated, failed });
});

// PATCH /api/transfers/:id — redigér asking_price på egen listing (#1185).
// Før skulle rytteren fjernes + genoprettes for at ændre prisen. Genbruger
// ejerskabs-/status-reglerne fra DELETE-flowet (getListingCancelIssue) plus
// pris-validering via getListingPriceUpdateIssue. Aktive offers påvirkes ikke
// — et tilbud forhandles videre på offer_amount, ikke asking_price.
router.patch("/transfers/:id", requireAuth, marketWriteLimiter, async (req, res) => {
  const askingPrice = Number(req.body?.asking_price);
  const { data: listing } = await supabase
    .from("transfer_listings")
    .select("seller_team_id, status")
    .eq("id", req.params.id)
    .maybeSingle();
  const issue = getListingPriceUpdateIssue(listing, { teamId: req.team.id, askingPrice });
  if (issue) {
    const message = {
      not_found: "Listing findes ikke",
      not_owner: "Ikke din liste",
      already_closed: "Listingen er allerede lukket",
      invalid_price: "Prisen skal være et positivt heltal",
    }[issue.code];
    const errorCode = {
      not_found: "listing_not_found",
      not_owner: "listing_not_owner",
      already_closed: "listing_already_closed",
      invalid_price: "invalid_asking_price",
    }[issue.code];
    const status = ["already_closed", "invalid_price"].includes(issue.code) ? 400 : 403;
    return res.status(status).json({ error: message, errorCode });
  }
  const { data, error } = await supabase
    .from("transfer_listings")
    .update({ asking_price: askingPrice })
    .eq("id", req.params.id)
    .select()
    .single();
  const listingPriceError = getListingPriceUpdateErrorResponse(error); // #2176
  if (listingPriceError) return res.status(listingPriceError.status).json(listingPriceError.body);
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// #3940: fælles guard, brugt ved BÅDE "accept" og "accept_counter" på et
// transfer-tilbud. En rytter der i mellemtiden er kommet på en aktiv auktion
// må ikke accepteres via transfer (samme regel som ved tilbuds-oprettelse,
// #1748 (a), linje ~6457). executeTransferOffer har stadig sin egen TOCTOU-
// guard ved confirm/execute (sidste værn hvis auktionen starter EFTER accept),
// men her gives sælgeren/køberen øjeblikkelig, ikke-stille feedback i stedet
// for at opdage kollisionen først ved confirm-forsøget. Returnerer true hvis
// tilladt; false hvis blokeret (svaret er allerede sendt), samme kontrakt som
// assertMarketOpen/assertTeamNotTransferFrozen.
async function assertTransferOfferNotOnAuction(supabase, riderId, res) {
  const conflict = getTransferAuctionConflict({
    riderId,
    activeAuctionRiderIds: await getActiveAuctionRiderIds(supabase, [riderId]),
  });
  if (conflict) {
    res.status(409).json({
      error: "This rider is on an active auction. Bid on the auction instead of making a transfer offer.",
      errorCode: "rider_on_auction_transfer",
    });
    return false;
  }
  return true;
}

// #3940: samme mønster for et swap-tilbud. Genbruger getSwapAuctionConflict
// (samme funktion swap-oprettelsen bruger, #1089, linje ~6988).
async function assertSwapOfferNotOnAuction(supabase, swap, res) {
  const { data: conflictAuctions } = await supabase
    .from("auctions")
    .select("rider_id")
    .in("rider_id", [swap.offered_rider_id, swap.requested_rider_id])
    .in("status", ACTIVE_AUCTION_STATUSES);
  const conflict = getSwapAuctionConflict({
    offeredRiderId: swap.offered_rider_id,
    requestedRiderId: swap.requested_rider_id,
    activeAuctionRiderIds: (conflictAuctions || []).map((a) => a.rider_id),
  });
  if (conflict) {
    if (conflict.code === "offered_rider_on_auction") {
      res.status(409).json({ error: "Your offered rider is in an active auction and can't be offered in a swap until the auction has ended", errorCode: "offered_rider_on_auction" });
    } else {
      res.status(409).json({ error: "The target rider is in an active auction and can't be part of a swap until the auction has ended", errorCode: "requested_rider_on_auction" });
    }
    return false;
  }
  return true;
}

// POST /api/transfers/offer — direct offer on any rider (no listing needed)
// #19: tilbud kan sendes uanset transfervindue. Ved bekræftelse betales der med
// det samme, men rytter-registreringen udskydes til vinduet åbner (lukket vindue).
router.post("/transfers/offer", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!(await assertMarketOpen(req, res, "market"))) return;
  if (!assertTeamNotTransferFrozen(req, res)) return;
  const { rider_id, message } = req.body;
  // Security-hardening (2026-06-20): parsér beløbet til et heltal FØR validering.
  // Tidligere blev offer_amount brugt råt; en streng/decimal slap igennem `!offer_amount`
  // og gav ustabile sammenligninger (`> balance`). Vi normaliserer til et positivt heltal.
  const offer_amount = Number.parseInt(req.body.offer_amount, 10);
  if (!rider_id) return res.status(400).json({ error: "rider_id and offer_amount are required", errorCode: "offer_rider_amount_required" });
  if (!Number.isInteger(offer_amount) || offer_amount < 1)
    return res.status(400).json({ error: "Invalid amount", errorCode: "invalid_offer_amount" });

  const { data: rider } = await supabase
    .from("riders").select("id, team_id, pending_team_id, firstname, lastname, is_retired").eq("id", rider_id).single();
  if (!rider || !rider.team_id) return res.status(404).json({ error: "Rytter ikke fundet eller har intet hold", errorCode: "rider_not_found_or_no_team" });
  if (rider.is_retired) return res.status(409).json({ error: "Rytteren er pensioneret og kan ikke handles", errorCode: "rider_retired_trade" });
  const parkedOfferIssue = getParkedRiderTradeIssue(rider); // #6181
  if (parkedOfferIssue) return res.status(parkedOfferIssue.status).json(parkedOfferIssue.body);
  const offerPendingReleaseIssue = await getPendingReleaseTradeIssue(supabase, rider.id); // #8153
  if (offerPendingReleaseIssue) return res.status(offerPendingReleaseIssue.status).json(offerPendingReleaseIssue.body);
  if (rider.team_id === req.team.id) return res.status(400).json({ error: "You can't bid on your own rider", errorCode: "cannot_bid_own_rider" });

  const { data: sellerTeam } = await supabase
    .from("teams")
    .select("is_bank, is_ai")
    .eq("id", rider.team_id)
    .single();
  // 2026-06-30: tjekkede tidligere kun is_bank — is_ai-ejede ryttere (de almindelige
  // AI-modstander-hold) slap igennem, selvom fejlbeskeden allerede sagde "AI riders".
  if (sellerTeam?.is_bank || sellerTeam?.is_ai) {
    return res.status(400).json({ error: "AI riders can't receive direct offers.", errorCode: "ai_rider_no_direct_offer" });
  }

  // #1748 (a): én anskaffelsesvej ad gangen. En rytter på en aktiv auktion må
  // ikke samtidig kunne købes via transfer — ellers kan samme rytter både vindes
  // på auktionen OG købes via transfer. Bid på auktionen i stedet.
  const transferAuctionConflict = getTransferAuctionConflict({
    riderId: rider_id,
    activeAuctionRiderIds: await getActiveAuctionRiderIds(supabase, [rider_id]),
  });
  if (transferAuctionConflict) {
    return res.status(409).json({
      error: "This rider is on an active auction. Bid on the auction instead of making a transfer offer.",
      errorCode: "rider_on_auction_transfer",
    });
  }

  const autoAcceptOfferIssue = await getOfferAutoAcceptIssue(supabase, { riderId: rider_id, offerAmount: offer_amount, buyerTeamId: req.team.id }); // #2176
  if (autoAcceptOfferIssue) return res.status(autoAcceptOfferIssue.status).json(autoAcceptOfferIssue.body);

  // Check buyer balance
  const buyerState = await getTeamMarketState(supabase, req.team.id);
  if (offer_amount > buyerState.balance)
    return res.status(400).json({ error: "You can't afford this offer", errorCode: "cannot_afford_offer" });

  // Check squad size limits for buyer.
  // #1996: markedet er altid åbent → intet transfervindue-buffer, altid hard-cap.
  const squadViolation = getIncomingSquadViolation(buyerState, {
    softCapBuffer: 0,
  });
  if (squadViolation)
    return res.status(400).json({
      error: `Dit hold er fyldt (${squadViolation.effectiveCap} ryttere — Div ${buyerState.division || 3} cap ${squadViolation.maxRiders}${squadViolation.softCapBuffer ? ` + ${squadViolation.softCapBuffer} buffer i transfervinduet` : ""})`,
      errorCode: squadViolation.softCapBuffer ? "squad_full_buffer" : "squad_full",
      errorParams: { effectiveCap: squadViolation.effectiveCap, division: buyerState.division || 3, maxRiders: squadViolation.maxRiders, buffer: squadViolation.softCapBuffer },
    });

  // S-02e · Hard-block ved aktivt lag 2 (salary cap) eller lag 3 (signing-restriktion).
  const signingBlock = await assertSigningAllowed({
    supabase,
    buyerTeamId: req.team.id,
    riderId: rider_id,
    purchasePrice: offer_amount,
  });
  if (signingBlock) {
    return res.status(403).json({ error: signingBlock.reason, code: signingBlock.code, layer: signingBlock.layer });
  }

  const { data, error } = await supabase
    .from("transfer_offers")
    .insert({
      rider_id,
      seller_team_id: rider.team_id,
      buyer_team_id: req.team.id,
      offer_amount,
      message: message || null,
      status: "pending",
      round: 1,
    })
    .select().single();
  if (error) return res.status(500).json({ error: error.message });

  await notifyTeamOwnerBuilt(rider.team_id, transferNotif.buildTransferOfferReceivedNotification({
    buyerName: req.team.name, amount: offer_amount,
    riderName: `${rider.firstname} ${rider.lastname}`, riderId: rider.id,
  }), data.id);

  notifyTransferOffer({
    riderName: `${rider.firstname} ${rider.lastname}`,
    offerAmount: offer_amount,
    buyerName: req.team.name,
    teamId: rider.team_id,
  }).catch((e) => console.error("[notifyTransferOffer] failed", { offerId: data.id, error: e.message }));

  res.status(201).json(data);
});

// GET /api/transfers/my-offers — my sent and received offers
router.get("/transfers/my-offers", requireAuth, async (req, res) => {
  // Only return offers where this team is buyer OR seller
  // Other teams' offers on same rider are NOT visible
  const [sentRes, receivedRes] = await Promise.all([
    supabase.from("transfer_offers")
      .select(`id, offer_amount, counter_amount, status, round, message, buyer_confirmed, seller_confirmed, created_at, updated_at,
        rider:rider_id(id, firstname, lastname, market_value, prize_earnings_bonus, current_production_value, nationality_code, salary, contract_length, contract_end_season, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
        seller:seller_team_id(id, name)`)
      .eq("buyer_team_id", req.team.id)
      .is("buyer_archived_at", null)
      .order("updated_at", { ascending: false }),
    supabase.from("transfer_offers")
      .select(`id, offer_amount, counter_amount, status, round, message, buyer_confirmed, seller_confirmed, created_at, updated_at,
        rider:rider_id(id, firstname, lastname, market_value, prize_earnings_bonus, current_production_value, nationality_code, salary, contract_length, contract_end_season, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
        buyer:buyer_team_id(id, name)`)
      .eq("seller_team_id", req.team.id)
      .is("seller_archived_at", null)
      .order("updated_at", { ascending: false }),
  ]);
  const [archivedSentRes, archivedReceivedRes] = await Promise.all([
    supabase.from("transfer_offers")
      .select(`id, offer_amount, counter_amount, status, round, message, buyer_confirmed, seller_confirmed, created_at, updated_at,
        rider:rider_id(id, firstname, lastname, market_value, prize_earnings_bonus, current_production_value, nationality_code, salary, contract_length, contract_end_season, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
        seller:seller_team_id(id, name)`)
      .eq("buyer_team_id", req.team.id)
      .not("buyer_archived_at", "is", null)
      .order("buyer_archived_at", { ascending: false }),
    supabase.from("transfer_offers")
      .select(`id, offer_amount, counter_amount, status, round, message, buyer_confirmed, seller_confirmed, created_at, updated_at,
        rider:rider_id(id, firstname, lastname, market_value, prize_earnings_bonus, current_production_value, nationality_code, salary, contract_length, contract_end_season, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
        buyer:buyer_team_id(id, name)`)
      .eq("seller_team_id", req.team.id)
      .not("seller_archived_at", "is", null)
      .order("seller_archived_at", { ascending: false }),
  ]);
  // #8927: "Sælger under minimum"-mærket (seller_squad_critical) er fjernet. Roster-
  // gulvet blev sat til 0 den 5/6, så mærket kunne aldrig vises, men optællingen af
  // alle sælgeres ryttere ramte PostgREST-loftet på 1.000 rækker (CYCLINGZONE-BN).
  const offerGroups = {
    sent: sentRes.data || [],
    received: receivedRes.data || [],
    archivedSent: archivedSentRes.data || [],
    archivedReceived: archivedReceivedRes.data || [],
  };
  res.set("Cache-Control", "private, no-store");
  res.vary("Authorization");
  res.json(await projectAutoAcceptOffers2176(supabase, offerGroups, req.team.id));
});

// PATCH /api/transfers/offers/:id — accept, reject, counter, confirm, cancel, or withdraw
router.patch("/transfers/offers/:id", requireAuth, marketWriteLimiter, async (req, res) => {
  const { action, counter_amount, message } = req.body;

  // Market pause: allow only cleanup actions (withdraw/reject/cancel/archive) when paused.
  if (isActionBlockedDuringMarketPause(action)) {
    if (!(await assertMarketOpen(req, res, "market"))) return;
  }

  const { data: offer } = await supabase
    .from("transfer_offers")
    .select(`*, rider:rider_id(id, firstname, lastname, team_id, market_value)`)
    .eq("id", req.params.id).single();

  if (!offer) return res.status(404).json({ error: "Tilbud ikke fundet", errorCode: "offer_not_found" });

  const isSeller = offer.seller_team_id === req.team.id;
  const isBuyer = offer.buyer_team_id === req.team.id;
  if (!isSeller && !isBuyer) return res.status(403).json({ error: "Ikke involveret i dette tilbud", errorCode: "not_involved_offer" });

  if (action === "archive") {
    if (!["accepted", "rejected", "withdrawn"].includes(offer.status)) {
      return res.status(400).json({ error: "Kun afsluttede tilbud kan arkiveres", errorCode: "only_closed_offers_archivable" });
    }

    const archiveField = isSeller ? "seller_archived_at" : "buyer_archived_at";
    await supabase.from("transfer_offers")
      .update({ [archiveField]: new Date().toISOString() })
      .eq("id", offer.id);

    return res.json({ success: true, action: "archived" });
  }

  // The SQL trigger and final claim repeat this current boundary under locks.
  if (["counter", "accept", "accept_counter"].includes(action)) {
    const boundaryAmount = action === "counter" ? counter_amount : offer.counter_amount || offer.offer_amount;
    const boundaryIssue = await getOfferAutoAcceptIssue(supabase, { riderId: offer.rider_id, offerAmount: boundaryAmount, buyerTeamId: offer.buyer_team_id });
    if (boundaryIssue) return res.status(boundaryIssue.status).json(boundaryIssue.body);
  }

  // ACCEPT — seller accepts buyer's offer → awaiting buyer confirmation
  if (action === "accept" && isSeller && offer.status === "pending") {
    const price = offer.counter_amount || offer.offer_amount;

    // #3940: rytteren må ikke kunne accepteres via transfer mens han står på
    // en aktiv auktion, se assertTransferOfferNotOnAuction-kommentaren ovenfor.
    if (!(await assertTransferOfferNotOnAuction(supabase, offer.rider_id, res))) return;

    // #3133: fair-play prisbånd — håndhæves HER (server-side), ikke kun i UI
    // (jf. #2803). Default OFF (floor_pct=0/cap_multiple=null via app_config)
    // → getPriceBandViolation returnerer altid null i dag, ingen adfærdsændring.
    const transferPriceBandConfig = await readTransferPriceBandConfig(supabase);
    const transferPriceBandIssue = getPriceBandViolation({
      price,
      marketValue: offer.rider.market_value,
      ...transferPriceBandConfig,
    });
    if (transferPriceBandIssue) {
      return res.status(400).json(buildPriceBandErrorBody(transferPriceBandIssue, { codePrefix: "transfer", label: "player trade" }));
    }

    // Soft balance check — final check happens at confirmation
    const { data: buyer } = await supabase.from("teams").select("balance").eq("id", offer.buyer_team_id).single();
    if (!buyer || buyer.balance < price)
      return res.status(400).json({ error: "The buyer can't afford this", errorCode: "buyer_cannot_afford" });

    const boundaryWrite = await checkAutoAcceptMutation(supabase.from("transfer_offers").update({
      status: "awaiting_confirmation",
      seller_confirmed: true,
      buyer_confirmed: false,
    }).eq("id", offer.id));
    if (boundaryWrite) return res.status(boundaryWrite.status).json(boundaryWrite.body);

    await notifyTeamOwnerBuilt(offer.buyer_team_id, transferNotif.buildTransferOfferAcceptedNotification({
      sellerName: req.team.name, riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      price, riderId: offer.rider.id,
    }), offer.id);

    notifyTransferResponse({
      riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      accepted: true,
      teamId: offer.buyer_team_id,
    }).catch((e) => console.error("[notifyTransferResponse:accepted] failed", { offerId: offer.id, error: e.message }));

    // #3132: identitets-telemetri ved sælgers indledende accept (lægger tilbuddet
    // i afventende bekræftelse). Den faktiske værdioverførsel sker først ved
    // "confirm" (se result.action === "accepted" nedenfor) — den er også
    // instrumenteret, så begge trin i to-trins-flowet har et bevisspor.
    // Fire-and-forget, fail-open — må aldrig blokere svaret til klienten.
    recordIdentityEvent(supabase, {
      userId: req.user.id,
      teamId: req.team.id,
      eventType: "transfer_accepted",
      entityId: offer.id,
      req,
    });

    return res.json({ success: true, action: "awaiting_confirmation", price });
  }

  // REJECT — seller rejects
  if (action === "reject" && isSeller) {
    await supabase.from("transfer_offers").update({ status: "rejected" }).eq("id", offer.id);
    await notifyTeamOwnerBuilt(offer.buyer_team_id, transferNotif.buildTransferOfferRejectedNotification({
      riderName: `${offer.rider.firstname} ${offer.rider.lastname}`, riderId: offer.rider.id,
    }), offer.id);
    notifyTransferResponse({
      riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      accepted: false,
      teamId: offer.buyer_team_id,
    }).catch((e) => console.error("[notifyTransferResponse:rejected] failed", { offerId: offer.id, error: e.message }));
    return res.json({ success: true, action: "rejected" });
  }

  // COUNTER — seller sends counteroffer
  if (action === "counter" && isSeller && counter_amount) {
    const boundaryWrite = await checkAutoAcceptMutation(supabase.from("transfer_offers").update({
      status: "countered",
      counter_amount,
      message: message || offer.message,
      round: (offer.round || 1) + 1,
    }).eq("id", offer.id));
    if (boundaryWrite) return res.status(boundaryWrite.status).json(boundaryWrite.body);
    await notifyTeamOwnerBuilt(offer.buyer_team_id, transferNotif.buildTransferCounterNotification({
      counterName: req.team.name, riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      counterAmount: counter_amount, riderId: offer.rider.id,
    }), offer.id);
    notifyTransferResponse({
      riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      accepted: false,
      teamId: offer.buyer_team_id,
      counterAmount: counter_amount,
    }).catch((e) => console.error("[notifyTransferResponse:countered] failed", { offerId: offer.id, error: e.message }));
    return res.json({ success: true, action: "countered", counter_amount });
  }

  // ACCEPT COUNTER — buyer accepts seller's counteroffer → awaiting seller confirmation
  if (action === "accept_counter" && isBuyer && offer.status === "countered") {
    const price = offer.counter_amount;

    // #3940: samme auktions-konflikt-guard som "accept". Modbuddet må ikke
    // accepteres mens rytteren står på en aktiv auktion.
    if (!(await assertTransferOfferNotOnAuction(supabase, offer.rider_id, res))) return;

    // #3133: samme prisbånd-håndhævelse som "accept" — en counter-offer låser
    // prisen lige så bindende som den oprindelige accept.
    const transferCounterBandConfig = await readTransferPriceBandConfig(supabase);
    const transferCounterBandIssue = getPriceBandViolation({
      price,
      marketValue: offer.rider.market_value,
      ...transferCounterBandConfig,
    });
    if (transferCounterBandIssue) {
      return res.status(400).json(buildPriceBandErrorBody(transferCounterBandIssue, { codePrefix: "transfer", label: "player trade" }));
    }

    const { data: buyer } = await supabase.from("teams").select("balance").eq("id", req.team.id).single();
    if (!buyer || buyer.balance < price)
      return res.status(400).json({ error: "You can't afford this", errorCode: "cannot_afford" });

    // S-02e · Hard-block ved aktivt lag 2/3 (genkontrol — sat kan have ændret sig siden offer).
    const signingBlock = await assertSigningAllowed({
      supabase,
      buyerTeamId: req.team.id,
      riderId: offer.rider_id,
      purchasePrice: price,
    });
    if (signingBlock) {
      return res.status(403).json({ error: signingBlock.reason, code: signingBlock.code, layer: signingBlock.layer });
    }

    // #6463: betinget på at modbuddet STADIG er åbent (sælgeren kan have trukket det tilbage).
    const claim = await claimCounterForAccept({ supabase, offerId: offer.id, patch: {
      status: "awaiting_confirmation",
      buyer_confirmed: true,
      seller_confirmed: false,
    } });
    if (!claim.ok) {
      const boundaryIssue = await getOfferAutoAcceptIssue(supabase, { riderId: offer.rider_id, offerAmount: price, buyerTeamId: offer.buyer_team_id });
      if (boundaryIssue) return res.status(boundaryIssue.status).json(boundaryIssue.body);
      return res.status(claim.status).json({ error: claim.error, errorCode: claim.errorCode });
    }

    await notifyTeamOwnerBuilt(offer.seller_team_id, transferNotif.buildTransferCounterAcceptedNotification({
      buyerName: req.team.name, riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      price, riderId: offer.rider.id,
    }), offer.id);

    return res.json({ success: true, action: "awaiting_confirmation", price });
  }

  // CONFIRM — the party that hasn't confirmed yet confirms the deal
  if (action === "confirm" && offer.status === "awaiting_confirmation") {
    const result = await confirmTransferOffer({
      supabase,
      offerId: offer.id,
      confirmingTeamId: req.team.id,
      notifyTeamOwner,
      logActivity,
      notifyDiscordHistory: notifyTransferCompleted,
      auditCtx: { actorType: FINANCE_ACTOR_TYPE.API, actorId: req.user.id },
    });

    if (!result.ok) {
      // Forward the structured { code, params } from transferExecution so EN
      // players get a localized message instead of the raw DA `error` (#678).
      return res.status(result.status).json({
        error: result.error,
        errorCode: result.code,
        ...(result.errorParams ? { errorParams: result.errorParams } : {}),
      });
    }

    // Executed transfer changes rider ownership; drop /api/riders cache.
    // "accepted" is returned by executeTransferOffer when both sides confirmed
    // AND the transfer window was open. "confirmed_partial" / "window_pending"
    // do not yet move the rider, so cache stays.
    if (result.action === "accepted") {
      invalidateNamespace("riders");

      // #3132: identitets-telemetri på det tidspunkt værdien FAKTISK flytter
      // (begge parter bekræftet + transfer-vindue åbent) — ikke kun ved den
      // indledende "accept" (der blot lægger tilbuddet i afventende tilstand).
      // Fire-and-forget, fail-open — må aldrig blokere svaret til klienten.
      recordIdentityEvent(supabase, {
        userId: req.user.id,
        teamId: req.team.id,
        eventType: "transfer_accepted",
        entityId: offer.id,
        req,
      });
    }

    return res.json({
      success: true,
      action: result.action,
      ...(result.price ? { price: result.price } : {}),
    });
  }

  // CANCEL — either party can cancel only before both parties have accepted.
  if (action === "cancel" && offer.status === "awaiting_confirmation") {
    if (getTransferCancelIssue(offer)) {
      return res.status(400).json({ error: "Handlen er accepteret af begge parter og kan ikke annulleres af manager", errorCode: "deal_locked_both_confirmed" });
    }
    await supabase.from("transfer_offers").update({ status: "withdrawn" }).eq("id", offer.id);
    const otherTeamId = isSeller ? offer.buyer_team_id : offer.seller_team_id;
    await notifyTeamOwnerBuilt(otherTeamId, transferNotif.buildTransferCancelledNotification({
      actorName: req.team.name, riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      riderId: offer.rider.id,
    }), offer.id);
    return res.json({ success: true, action: "cancelled" });
  }
  if (action === "cancel" && getTransferCancelIssue(offer)) {
    return res.status(400).json({ error: "Handlen er accepteret af begge parter og kan ikke annulleres af manager", errorCode: "deal_locked_both_confirmed" });
  }

  // NEW OFFER — buyer sends new amount (counter to counter)
  if (action === "new_offer" && isBuyer && counter_amount) {
    // #6463: kun et ÅBENT modbud kan besvares med et nyt bud. Betinget på status,
    // så et forældet kort ikke kan genåbne et tilbagetrukket eller afsluttet tilbud.
    if (offer.status !== "countered") {
      return res.status(409).json({ error: "The counter offer is no longer open", errorCode: "counter_offer_not_open" });
    }
    const newOfferAutoAcceptIssue = await getOfferAutoAcceptIssue(supabase, { riderId: offer.rider_id, offerAmount: counter_amount, buyerTeamId: offer.buyer_team_id }); // #2176
    if (newOfferAutoAcceptIssue) return res.status(newOfferAutoAcceptIssue.status).json(newOfferAutoAcceptIssue.body);
    const { data: reopened, error: reopenError } = await supabase.from("transfer_offers").update({
      offer_amount: counter_amount,
      counter_amount: null,
      status: "pending",
      message: message || offer.message,
      round: (offer.round || 1) + 1,
    }).eq("id", offer.id).eq("status", "countered").select("id");
    if (reopenError) return res.status(500).json({ error: reopenError.message });
    if (!reopened?.length) {
      return res.status(409).json({ error: "The counter offer is no longer open", errorCode: "counter_offer_not_open" });
    }
    await notifyTeamOwnerBuilt(offer.seller_team_id, transferNotif.buildTransferNewBidNotification({
      buyerName: req.team.name, amount: counter_amount,
      riderName: `${offer.rider.firstname} ${offer.rider.lastname}`, riderId: offer.rider.id,
    }), offer.id);
    return res.json({ success: true, action: "new_offer", offer_amount: counter_amount });
  }

  // WITHDRAW — buyer withdraws a pending or countered offer
  if (action === "withdraw" && isBuyer && ["pending", "countered"].includes(offer.status)) {
    await supabase.from("transfer_offers").update({ status: "withdrawn", updated_at: new Date().toISOString() }).eq("id", offer.id);
    await notifyTeamOwnerBuilt(offer.seller_team_id, transferNotif.buildTransferWithdrawnNotification({
      buyerName: req.team.name, riderName: `${offer.rider.firstname} ${offer.rider.lastname}`,
      riderId: offer.rider.id,
    }), offer.id);
    return res.json({ success: true, action: "withdrawn" });
  }

  // WITHDRAW COUNTER — seller withdraws their own open counteroffer (#6463)
  if (action === "withdraw_counter") {
    const result = await withdrawCounterOffer({ supabase, offer, teamId: req.team.id });
    if (!result.ok) return res.status(result.status).json({ error: result.error, errorCode: result.errorCode });
    await notifyTeamOwnerBuilt(offer.buyer_team_id, buildCounterOfferWithdrawnNotification({
      sellerName: req.team.name, riderName: `${offer.rider.firstname} ${offer.rider.lastname}`, riderId: offer.rider.id,
    }), offer.id);
    return res.json({ success: true, action: "counter_withdrawn" });
  }

  return res.status(400).json({ error: "Ugyldig handling", errorCode: "invalid_action" });
});

// POST /api/transfers/:id/offer — legacy route (listing-based offer)
// #19: tilbud kan sendes uanset transfervindue (betal ved aftale, registrér ved åbning).
router.post("/transfers/:id/offer", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!(await assertMarketOpen(req, res, "market"))) return;

  const { offer_amount, message } = req.body;
  const { data: listing } = await supabase
    .from("transfer_listings")
    .select("*, rider:rider_id(id, firstname, lastname, team_id, pending_team_id)")
    .eq("id", req.params.id).single();
  if (!listing || listing.status !== "open")
    return res.status(404).json({ error: "Listing ikke fundet", errorCode: "listing_unavailable" });
  const parkedListingOfferIssue = getParkedRiderTradeIssue(listing.rider); // #6181
  if (parkedListingOfferIssue) return res.status(parkedListingOfferIssue.status).json(parkedListingOfferIssue.body);
  const listingOfferPendingReleaseIssue = await getPendingReleaseTradeIssue(supabase, listing.rider_id ?? listing.rider?.id); // #8153
  if (listingOfferPendingReleaseIssue) return res.status(listingOfferPendingReleaseIssue.status).json(listingOfferPendingReleaseIssue.body);
  if (listing.seller_team_id === req.team.id)
    return res.status(400).json({ error: "You can't bid on your own listing", errorCode: "cannot_bid_own_listing" });
  const { data: listingSeller } = await supabase
    .from("teams")
    .select("is_bank")
    .eq("id", listing.seller_team_id)
    .single();
  if (listingSeller?.is_bank)
    return res.status(400).json({ error: "AI riders can't receive direct offers. Start or bid on an auction instead.", errorCode: "ai_rider_no_direct_offer" });
  // #1748 (a): én anskaffelsesvej ad gangen — blokér tilbud på en rytter der er
  // på en aktiv auktion (samme gate som direkte-tilbud-ruten ovenfor).
  const listingAuctionConflict = getTransferAuctionConflict({
    riderId: listing.rider_id,
    activeAuctionRiderIds: await getActiveAuctionRiderIds(supabase, [listing.rider_id]),
  });
  if (listingAuctionConflict)
    return res.status(409).json({
      error: "This rider is on an active auction. Bid on the auction instead of making a transfer offer.",
      errorCode: "rider_on_auction_transfer",
    });
  const listingAutoAcceptIssue = await getOfferAutoAcceptIssue(supabase, { listing, offerAmount: offer_amount, buyerTeamId: req.team.id }); // #2176
  if (listingAutoAcceptIssue) return res.status(listingAutoAcceptIssue.status).json(listingAutoAcceptIssue.body);
  const listingBuyerState = await getTeamMarketState(supabase, req.team.id);
  if (offer_amount > listingBuyerState.balance)
    return res.status(400).json({ error: "You can't afford this offer", errorCode: "cannot_afford_offer" });
  // #1996: markedet er altid åbent → intet transfervindue-buffer, altid hard-cap.
  const listingSquadViolation = getIncomingSquadViolation(listingBuyerState, {
    softCapBuffer: 0,
  });
  if (listingSquadViolation)
    return res.status(400).json({
      error: `Dit hold er fyldt (${listingSquadViolation.effectiveCap} ryttere — Div ${listingBuyerState.division || 3} cap ${listingSquadViolation.maxRiders}${listingSquadViolation.softCapBuffer ? ` + ${listingSquadViolation.softCapBuffer} buffer i transfervinduet` : ""})`,
      errorCode: listingSquadViolation.softCapBuffer ? "squad_full_buffer" : "squad_full",
      errorParams: { effectiveCap: listingSquadViolation.effectiveCap, division: listingBuyerState.division || 3, maxRiders: listingSquadViolation.maxRiders, buffer: listingSquadViolation.softCapBuffer },
    });
  const { data, error } = await supabase.from("transfer_offers")
    .insert({
      listing_id: listing.id,
      rider_id: listing.rider_id,
      seller_team_id: listing.seller_team_id,
      buyer_team_id: req.team.id,
      offer_amount, message: message || null, status: "pending", round: 1,
    }).select().single();
  if (error) return res.status(500).json({ error: error.message });
  await notifyTeamOwnerBuilt(listing.seller_team_id, transferNotif.buildTransferOfferReceivedNotification({
    buyerName: req.team.name, amount: offer_amount,
    riderName: `${listing.rider.firstname} ${listing.rider.lastname}`, riderId: listing.rider.id,
  }), data.id);
  res.status(201).json(data);
});




// #2176 auto-accept: POST /transfers/:id/auto-accept + PUT /transfers/:id/auto-accept-price (bag auto_accept_enabled).
registerAutoAcceptRoutes(router, { supabase, requireAuth, marketWriteLimiter, assertMarketOpen, assertTeamNotTransferFrozen, getAuctionConfig, getActiveSeasonNumber, logActivity, buildPriceBandErrorBody, notifyBuilt });

// ── Swap Offers ───────────────────────────────────────────────────────────────

// GET /api/transfers/swaps — my swap offers (sent + received)
router.get("/transfers/swaps", requireAuth, async (req, res) => {
  const fields = `id, cash_adjustment, counter_cash, status, message,
    proposing_confirmed, receiving_confirmed, created_at, updated_at,
    proposing_archived_at, receiving_archived_at,
    offered:offered_rider_id(id, firstname, lastname, market_value, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
    requested:requested_rider_id(id, firstname, lastname, market_value, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})),
    proposing:proposing_team_id(id, name),
    receiving:receiving_team_id(id, name)`;

  // #3492: arkiverede byttetilbud skilles fra de aktive, præcis som
  // transfer_offers gør det i /transfers/my-offers ovenfor. Uden opdelingen
  // voksede Forhandlinger-fanen monotont med døde rækker.
  const [sentRes, receivedRes, archivedSentRes, archivedReceivedRes] = await Promise.all([
    supabase.from("swap_offers").select(fields)
      .eq("proposing_team_id", req.team.id)
      .not("status", "eq", "withdrawn")
      .is("proposing_archived_at", null)
      .order("updated_at", { ascending: false }),
    supabase.from("swap_offers").select(fields)
      .eq("receiving_team_id", req.team.id)
      .not("status", "eq", "withdrawn")
      .is("receiving_archived_at", null)
      .order("updated_at", { ascending: false }),
    supabase.from("swap_offers").select(fields)
      .eq("proposing_team_id", req.team.id)
      .not("proposing_archived_at", "is", null)
      .order("proposing_archived_at", { ascending: false }),
    supabase.from("swap_offers").select(fields)
      .eq("receiving_team_id", req.team.id)
      .not("receiving_archived_at", "is", null)
      .order("receiving_archived_at", { ascending: false }),
  ]);
  res.json({
    sent: sentRes.data || [],
    received: receivedRes.data || [],
    archivedSent: archivedSentRes.data || [],
    archivedReceived: archivedReceivedRes.data || [],
  });
});

// POST /api/transfers/swaps — propose a swap
// #19: byttehandler kan foreslås uanset transfervindue (betal kontant-delta ved
// aftale, registrér rytterskiftet ved vindue-åbning).
router.post("/transfers/swaps", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!(await assertMarketOpen(req, res, "market"))) return;
  if (!assertTeamNotTransferFrozen(req, res)) return;

  const { offered_rider_id, requested_rider_id, cash_adjustment = 0, message } = req.body;
  if (!offered_rider_id || !requested_rider_id)
    return res.status(400).json({ error: "offered_rider_id and requested_rider_id are required", errorCode: "swap_rider_ids_required" });

  const [offeredRes, requestedRes] = await Promise.all([
    supabase.from("riders").select("id, team_id, firstname, lastname, is_retired").eq("id", offered_rider_id).single(),
    supabase.from("riders").select("id, team_id, firstname, lastname, is_retired").eq("id", requested_rider_id).single(),
  ]);
  const offered = offeredRes.data;
  const requested = requestedRes.data;

  if (!offered || offered.team_id !== req.team.id)
    return res.status(400).json({ error: "Your offered rider doesn't belong to your team", errorCode: "offered_rider_not_owned" });
  if (offered.is_retired)
    return res.status(409).json({ error: "Din tilbudte rytter er pensioneret og kan ikke handles", errorCode: "offered_rider_retired" });
  if (!requested || !requested.team_id)
    return res.status(404).json({ error: "Target rider not found or has no team", errorCode: "target_rider_not_found" });
  if (requested.is_retired)
    return res.status(409).json({ error: "The target rider has retired and can't be traded", errorCode: "target_rider_retired" });
  const swapPendingReleaseIssue = (await getPendingReleaseTradeIssue(supabase, offered_rider_id)) ?? (await getPendingReleaseTradeIssue(supabase, requested_rider_id)); // #8153
  if (swapPendingReleaseIssue) return res.status(swapPendingReleaseIssue.status).json(swapPendingReleaseIssue.body);
  if (requested.team_id === req.team.id)
    return res.status(400).json({ error: "Du kan ikke bytte med dig selv", errorCode: "cannot_swap_self" });
  const { data: requestedTeam } = await supabase
    .from("teams")
    .select("is_bank, is_ai")
    .eq("id", requested.team_id)
    .single();
  // 2026-06-30: tjekkede tidligere kun is_bank — samme is_ai-hul som direct-offer-gaten.
  if (requestedTeam?.is_bank || requestedTeam?.is_ai)
    return res.status(400).json({ error: "AI riders can't take part in direct swaps.", errorCode: "ai_rider_no_swap" });

  // #1089: dobbelt-salgs-guard — en rytter på aktiv auktion kan ikke samtidig
  // indgå i en byttehandel (samme rytter ville kunne sælges to gange).
  const { data: conflictAuctions } = await supabase
    .from("auctions")
    .select("rider_id")
    .in("rider_id", [offered_rider_id, requested_rider_id])
    .in("status", ACTIVE_AUCTION_STATUSES);
  const auctionConflict = getSwapAuctionConflict({
    offeredRiderId: offered_rider_id,
    requestedRiderId: requested_rider_id,
    activeAuctionRiderIds: (conflictAuctions || []).map(a => a.rider_id),
  });
  if (auctionConflict) {
    if (auctionConflict.code === "offered_rider_on_auction") {
      return res.status(409).json({ error: "Your offered rider is in an active auction and can't be offered in a swap until the auction has ended", errorCode: "offered_rider_on_auction" });
    }
    return res.status(409).json({ error: "The target rider is in an active auction and can't be part of a swap until the auction has ended", errorCode: "requested_rider_on_auction" });
  }

  if (cash_adjustment > 0) {
    const proposingState = await getTeamMarketState(supabase, req.team.id);
    if (proposingState.balance < cash_adjustment)
      return res.status(400).json({ error: "You can't afford the requested cash payment", errorCode: "cannot_afford_cash_adjustment" });
  }

  const { data, error } = await supabase.from("swap_offers").insert({
    offered_rider_id,
    requested_rider_id,
    proposing_team_id: req.team.id,
    receiving_team_id: requested.team_id,
    cash_adjustment,
    message: message || null,
    status: "pending",
  }).select().single();
  if (error) return res.status(500).json({ error: error.message });

  await notifyTeamOwnerBuilt(requested.team_id, transferNotif.buildSwapProposedNotification({
    proposerName: req.team.name,
    offeredName: `${offered.firstname} ${offered.lastname}`,
    requestedName: `${requested.firstname} ${requested.lastname}`,
    cash: cash_adjustment, riderId: requested.id,
  }), data.id);

  res.status(201).json(data);
});

// PATCH /api/transfers/swaps/:id — accept, reject, counter, confirm, cancel, withdraw
router.patch("/transfers/swaps/:id", requireAuth, marketWriteLimiter, async (req, res) => {
  const { action, counter_cash, message } = req.body;

  // Market pause: allow only cleanup actions (withdraw/reject/cancel/archive) when paused.
  if (isActionBlockedDuringMarketPause(action)) {
    if (!(await assertMarketOpen(req, res, "market"))) return;
  }

  const { data: swap } = await supabase
    .from("swap_offers")
    // #3133: market_value på begge ryttere med, så fair-play-prisbåndet kan
    // tjekke den SAMLEDE værdi (rytter + cash_adjustment) ved accept.
    .select(`*, offered:offered_rider_id(id, firstname, lastname, team_id, market_value),
      requested:requested_rider_id(id, firstname, lastname, team_id, market_value)`)
    .eq("id", req.params.id).single();

  if (!swap) return res.status(404).json({ error: "Byttehandel ikke fundet", errorCode: "swap_not_found" });

  const isProposing  = swap.proposing_team_id === req.team.id;
  const isReceiving  = swap.receiving_team_id === req.team.id;
  if (!isProposing && !isReceiving)
    return res.status(403).json({ error: "Ikke involveret i denne byttehandel", errorCode: "not_involved_swap" });

  // ARCHIVE — #3492: spejler transfer_offers-grenen i PATCH /transfers/offers/:id.
  // Samme tilstands-gate (kun afsluttede tilbud) og samme per-side kontrakt:
  // hver manager arkiverer KUN sin egen visning, modparten beholder sin.
  if (action === "archive") {
    if (!["accepted", "rejected", "withdrawn"].includes(swap.status)) {
      return res.status(400).json({ error: "Kun afsluttede byttehandler kan arkiveres", errorCode: "only_closed_swaps_archivable" });
    }

    const archiveField = isProposing ? "proposing_archived_at" : "receiving_archived_at";
    // #2974: fejlen bindes. En tavst fejlet arkivering ville svare "arkiveret"
    // til klienten, hvorefter rækken dukker op igen ved næste load — præcis den
    // "knappen gør ingenting"-oplevelse #3492 handler om.
    const { error: swapArchiveError } = await supabase.from("swap_offers")
      .update({ [archiveField]: new Date().toISOString() })
      .eq("id", swap.id);
    if (swapArchiveError) return res.status(500).json({ error: swapArchiveError.message });

    return res.json({ success: true, action: "archived" });
  }

  // ACCEPT — receiving team accepts → awaiting proposing confirmation
  if (action === "accept" && isReceiving && swap.status === "pending") {
    // #3940: ingen af de to ryttere må accepteres via bytte mens de står på en
    // aktiv auktion, se assertSwapOfferNotOnAuction-kommentaren ovenfor.
    if (!(await assertSwapOfferNotOnAuction(supabase, swap, res))) return;

    // #3133: fair-play prisbånd på SAMLET værdi (begge ryttere + cash_adjustment).
    // Default OFF (floor_pct=0/cap_multiple=null) → ingen adfærdsændring i dag.
    const swapAcceptBandConfig = await readTransferPriceBandConfig(supabase);
    const swapAcceptBandIssue = getSwapPriceBandViolation({
      offeredMarketValue: swap.offered.market_value,
      requestedMarketValue: swap.requested.market_value,
      cashAdjustment: swap.cash_adjustment,
      ...swapAcceptBandConfig,
    });
    if (swapAcceptBandIssue) {
      return res.status(400).json(buildPriceBandErrorBody(swapAcceptBandIssue, { codePrefix: "swap", label: "swap" }));
    }

    await supabase.from("swap_offers").update({
      status: "awaiting_confirmation",
      receiving_confirmed: true,
      proposing_confirmed: false,
    }).eq("id", swap.id);

    await notifyTeamOwnerBuilt(swap.proposing_team_id, transferNotif.buildSwapAcceptedNotification({
      accepterName: req.team.name,
      offeredName: `${swap.offered.firstname} ${swap.offered.lastname}`,
      requestedName: `${swap.requested.firstname} ${swap.requested.lastname}`,
      cash: swap.cash_adjustment,
    }), swap.id);

    // #3132: identitets-telemetri ved den modtagende parts indledende accept
    // (lægger byttehandlen i afventende bekræftelse). Den faktiske
    // værdioverførsel sker først ved "confirm" (se result.action === "accepted"
    // nedenfor) — den er også instrumenteret, så begge trin i to-trins-flowet
    // har et bevisspor. Fire-and-forget, fail-open — må aldrig blokere svaret.
    recordIdentityEvent(supabase, {
      userId: req.user.id,
      teamId: req.team.id,
      eventType: "swap_accepted",
      entityId: swap.id,
      req,
    });

    return res.json({ success: true, action: "awaiting_confirmation" });
  }

  // REJECT — receiving team rejects
  if (action === "reject" && isReceiving) {
    await supabase.from("swap_offers").update({ status: "rejected" }).eq("id", swap.id);
    await notifyTeamOwnerBuilt(swap.proposing_team_id, transferNotif.buildSwapRejectedNotification({
      rejecterName: req.team.name,
    }), swap.id);
    return res.json({ success: true, action: "rejected" });
  }

  // COUNTER — receiving team counters a pending offer
  if (action === "counter" && isReceiving && swap.status === "pending" && counter_cash !== undefined) {
    await supabase.from("swap_offers").update({
      status: "countered",
      counter_cash,
      message: message || swap.message,
      updated_at: new Date().toISOString(),
    }).eq("id", swap.id);
    await notifyTeamOwnerBuilt(swap.proposing_team_id, transferNotif.buildSwapCounterNotification({
      counterName: req.team.name,
      offeredName: `${swap.offered.firstname} ${swap.offered.lastname}`,
      requestedName: `${swap.requested.firstname} ${swap.requested.lastname}`,
      counterCash: counter_cash,
    }), swap.id);
    return res.json({ success: true, action: "countered", counter_cash });
  }

  // COUNTER-COUNTER — proposing team counters back after receiving a counter
  if (action === "counter" && isProposing && swap.status === "countered" && counter_cash !== undefined) {
    await supabase.from("swap_offers").update({
      status: "pending",
      cash_adjustment: counter_cash,
      counter_cash: null,
      message: message || swap.message,
      updated_at: new Date().toISOString(),
    }).eq("id", swap.id);
    await notifyTeamOwnerBuilt(swap.receiving_team_id, transferNotif.buildSwapCounterNotification({
      counterName: req.team.name,
      offeredName: `${swap.offered.firstname} ${swap.offered.lastname}`,
      requestedName: `${swap.requested.firstname} ${swap.requested.lastname}`,
      counterCash: counter_cash,
    }), swap.id);
    return res.json({ success: true, action: "re_countered", counter_cash });
  }

  // ACCEPT COUNTER — proposing team accepts receiver's counter → awaiting receiving confirmation
  if (action === "accept_counter" && isProposing && swap.status === "countered") {
    const effectiveCash = swap.counter_cash;

    // #3940: samme auktions-konflikt-guard som "accept". Modbuddet må ikke
    // accepteres mens en af rytterne står på en aktiv auktion.
    if (!(await assertSwapOfferNotOnAuction(supabase, swap, res))) return;

    // #3133: samme prisbånd-håndhævelse som "accept" — en modtaget counter_cash
    // låser den SAMLEDE værdi lige så bindende som den oprindelige cash_adjustment.
    const swapCounterBandConfig = await readTransferPriceBandConfig(supabase);
    const swapCounterBandIssue = getSwapPriceBandViolation({
      offeredMarketValue: swap.offered.market_value,
      requestedMarketValue: swap.requested.market_value,
      cashAdjustment: effectiveCash,
      ...swapCounterBandConfig,
    });
    if (swapCounterBandIssue) {
      return res.status(400).json(buildPriceBandErrorBody(swapCounterBandIssue, { codePrefix: "swap", label: "swap" }));
    }

    if (effectiveCash > 0) {
      const { data: proposingTeam } = await supabase.from("teams").select("balance").eq("id", req.team.id).single();
      if (!proposingTeam || proposingTeam.balance < effectiveCash)
        return res.status(400).json({ error: "You can't afford this counter-offer", errorCode: "cannot_afford_counter" });
    }
    await supabase.from("swap_offers").update({
      status: "awaiting_confirmation",
      proposing_confirmed: true,
      receiving_confirmed: false,
    }).eq("id", swap.id);
    await notifyTeamOwnerBuilt(swap.receiving_team_id, transferNotif.buildSwapCounterAcceptedNotification({
      accepterName: req.team.name,
    }), swap.id);
    return res.json({ success: true, action: "awaiting_confirmation" });
  }

  // CONFIRM — the party that hasn't confirmed yet
  if (action === "confirm" && swap.status === "awaiting_confirmation") {
    const result = await confirmSwapOffer({
      supabase,
      swapId: swap.id,
      confirmingTeamId: req.team.id,
      notifyTeamOwner,
      notifyDiscordHistory: notifySwapCompleted,
      auditCtx: { actorType: FINANCE_ACTOR_TYPE.API, actorId: req.user.id },
    });

    if (!result.ok) {
      // Forward the structured { code, params } from transferExecution so EN
      // players get a localized message instead of the raw DA `error` (#678).
      return res.status(result.status).json({
        error: result.error,
        errorCode: result.code,
        ...(result.errorParams ? { errorParams: result.errorParams } : {}),
      });
    }

    // Executed swap moves two riders between teams; drop /api/riders cache.
    if (result.action === "accepted") {
      invalidateNamespace("riders");

      // #3132: identitets-telemetri på det tidspunkt værdien FAKTISK flytter
      // (begge parter bekræftet) — ikke kun ved den indledende "accept" (der
      // blot lægger byttehandlen i afventende tilstand). Fire-and-forget,
      // fail-open — må aldrig blokere svaret til klienten.
      recordIdentityEvent(supabase, {
        userId: req.user.id,
        teamId: req.team.id,
        eventType: "swap_accepted",
        entityId: swap.id,
        req,
      });
    }

    return res.json({ success: true, action: result.action });
  }

  // CANCEL — either party can cancel only before both parties have accepted.
  if (action === "cancel" && swap.status === "awaiting_confirmation") {
    if (getSwapCancelIssue(swap)) {
      return res.status(400).json({ error: "Byttehandlen er accepteret af begge parter og kan ikke annulleres af manager", errorCode: "swap_locked_both_confirmed" });
    }
    await supabase.from("swap_offers").update({ status: "withdrawn" }).eq("id", swap.id);
    const otherTeamId = isProposing ? swap.receiving_team_id : swap.proposing_team_id;
    await notifyTeamOwnerBuilt(otherTeamId, transferNotif.buildSwapPulledOutNotification({
      actorName: req.team.name,
    }), swap.id);
    return res.json({ success: true, action: "cancelled" });
  }
  if (action === "cancel" && getSwapCancelIssue(swap)) {
    return res.status(400).json({ error: "Byttehandlen er accepteret af begge parter og kan ikke annulleres af manager", errorCode: "swap_locked_both_confirmed" });
  }

  // WITHDRAW — proposing team withdraws a pending OR countered offer.
  // #3669: "countered" manglede i fra-tilstandene, så et forhandlet bytte ikke
  // kunne afvises — SwapCard'ets "Afvis"-knap på countered+isProposing sender
  // netop `withdraw`, og routen svarede "Ugyldig handling". Fra-tilstandene
  // ejes nu af getSwapWithdrawIssue (samme par som transfer_offers-routens
  // withdraw). Modparten notificeres: efter et modbud VENTER modtageren på
  // svar, og uden besked forsvandt modbuddet bare fra deres skærm.
  if (action === "withdraw" && !getSwapWithdrawIssue(swap, { teamId: req.team.id })) {
    await supabase.from("swap_offers")
      .update({ status: "withdrawn", updated_at: new Date().toISOString() })
      .eq("id", swap.id);
    await notifyTeamOwnerBuilt(swap.receiving_team_id, transferNotif.buildSwapPulledOutNotification({
      actorName: req.team.name,
    }), swap.id);
    return res.json({ success: true, action: "withdrawn" });
  }

  return res.status(400).json({ error: "Ugyldig handling", errorCode: "invalid_action" });
});

// POST /api/admin/override-rider — manually move a rider to a team
router.post("/admin/override-rider", requireAdmin, adminWriteLimiter, async (req, res) => {
  const { rider_id, team_id } = req.body;
  if (!rider_id) return res.status(400).json({ error: "rider_id required" });
  // #3620: contract_end_season med — uden kolonnen læser contractOnAcquirePatch
  // en `undefined` og regenererer en eksisterende kontrakt i stedet for at arve den.
  // #3582: team_id med — bevægelses-loggen skal vide hvem rytteren blev flyttet FRA.
  const { data: rider } = await supabase.from("riders").select("firstname, lastname, salary, base_value, prize_earnings_bonus, current_production_value, contract_end_season, team_id").eq("id", rider_id).single();
  if (!rider) return res.status(404).json({ error: "Rytter ikke fundet" });
  // #1309: kontrakt-on-acquire — ved admin-tildeling til et hold sættes kontrakt
  // hvis rytteren er kontraktløs (salary=null), så invarianten "ejede har altid løn" holdes.
  let contractPatch = {};
  if (team_id) {
    // #3989: teams-opslaget hentede kun `division` til løn-satsen, som nu er
    // global. Kun sæsonnummeret er tilbage at slå op.
    //
    // Fejlen SKAL håndteres: sæsonnummeret bestemmer kontraktens udløbssæson,
    // og et tavst fald tilbage til 1 ville skrive en allerede-udløbet kontrakt
    // uden at nogen opdagede det.
    // #7138: kommende sæson i pausen; et opslagsfejl kastes og bliver til 500.
    let contractSeason;
    try {
      contractSeason = await resolveContractSeasonNumber(supabase);
    } catch (seasonError) {
      captureException(seasonError);
      return res.status(500).json({ error: seasonError.message });
    }
    contractPatch = contractOnAcquirePatch(rider, contractSeason);
  }
  // #2264: admin-flyt er altid en SENIOR-flytning (frigivelse eller senior-trup).
  // is_academy nulstilles, ellers strander rytteren som "akademi-rytter uden hold"
  // — vises i markedet men afvises af auktions-gaten (rider_is_academy).
  // #6920: squad med (seniorSquadPatch), ellers beholder en ungdomsrytter
  // squad='u23'/'junior' og optager en ungdomsplads uden at være i akademiet.
  const { error } = await supabase.from("riders")
    .update({ team_id: team_id || null, pending_team_id: null, ...seniorSquadPatch(), acquired_at: team_id ? new Date().toISOString() : null, ...contractPatch }).eq("id", rider_id);
  if (error) return res.status(500).json({ error: error.message });
  const teamRes = team_id ? await supabase.from("teams").select("name").eq("id", team_id).single() : null;
  const teamName = teamRes?.data?.name || "fri agent";
  invalidateNamespace("riders");
  // #3582: bevægelses-log — den ENESTE admin-drevne ejerskabs-mutationsvej.
  // Best-effort, kaster aldrig (se modul-header) — awaites for at holde
  // rækkefølgen deterministisk, men blokerer aldrig svaret unødigt længe.
  // #6504: hold -> intet hold logges af DB-triggeren trg_record_rider_team_exit
  // (reason release, actor system) i samme transaktion som UPDATE'en. Her skrives
  // derfor kun hold -> hold og fri -> hold; en egen række ved frigivelse gav dubletter.
  if (!(rider.team_id && !team_id)) {
    await recordRiderOwnershipEvent(supabase, {
      riderId: rider_id,
      riderFirstname: rider.firstname,
      riderLastname: rider.lastname,
      fromTeamId: rider.team_id,
      toTeamId: team_id || null,
      reason: RIDER_OWNERSHIP_REASON.ADMIN,
      relatedEntityType: "manual",
      actorType: "admin",
      actorId: req.user?.id ?? null,
    });
  }
  res.json({ success: true, message: `${rider.firstname} ${rider.lastname} flyttet til ${teamName}` });
});

// POST /api/admin/riders/:id/retirement — mark rider retired/active
router.post("/admin/riders/:id/retirement", requireAdmin, adminWriteLimiter, async (req, res) => {
  const isRetired = req.body?.is_retired === true;
  const { data: rider } = await supabase
    .from("riders")
    .select("id, firstname, lastname")
    .eq("id", req.params.id)
    .single();
  if (!rider) return res.status(404).json({ error: "Rytter ikke fundet" });

  const updatePayload = { is_retired: isRetired };
  if (isRetired) {
    updatePayload.pending_team_id = null;
  }
  const { error } = await supabase
    .from("riders")
    .update(updatePayload)
    .eq("id", rider.id);
  if (error) return res.status(500).json({ error: error.message });

  // /api/riders filters on is_retired=false; retirement flips visibility.
  invalidateNamespace("riders");
  res.json({
    success: true,
    message: `${rider.firstname} ${rider.lastname} er ${isRetired ? "pensioneret" : "aktiveret igen"}`,
  });
});

// POST /api/admin/import-results (Excel-upload) fjernet 2026-06-12 (#1180 pkt 3,
// jf. #1179-kill-listen) — manuel resultat-upload døde med egen race-motor.
// PCM-importen (/admin/import-results-pcm) fjernet 2026-10-24 (#7082).

// POST /api/admin/approve-results — approve pending race result submission
router.post("/admin/approve-results", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { pending_id } = req.body;
    if (!pending_id) return res.status(400).json({ error: "pending_id required" });

    const { data: sub, error: subError } = await supabase
      .from("pending_race_results")
      .select("race_id, status")
      .eq("id", pending_id)
      .single();
    if (subError) return res.status(500).json({ error: subError.message });
    if (!sub) return res.status(404).json({ error: "Submission not found" });
    if (sub.status && sub.status !== "pending") {
      return res.status(400).json({ error: "Submission is already reviewed" });
    }

    const { data: race, error: raceError } = await supabase
      .from("races")
      .select("id, name, season_id, race_type, race_class")
      .eq("id", sub.race_id)
      .single();
    if (raceError) return res.status(500).json({ error: raceError.message });
    if (!race) return res.status(404).json({ error: "Løb ikke fundet" });

    const { data: rows, error: rowsError } = await supabase
      .from("pending_race_result_rows")
      .select("*, rider:rider_id(team_id, firstname, lastname, team:team_id(name))")
      .eq("pending_id", pending_id);
    if (rowsError) return res.status(500).json({ error: rowsError.message });
    if (!rows?.length) return res.status(400).json({ error: "No rows found" });

    let racePoints = [];
    if (race.race_class) {
      const { data: pts, error: racePointsError } = await supabase
        .from("race_points")
        .select("result_type, rank, points")
        .eq("race_class", race.race_class);
      if (racePointsError) return res.status(500).json({ error: racePointsError.message });
      racePoints = pts || [];
    }

    const pointsLookup = buildRacePointsLookup({ racePoints, raceType: race.race_type });
    const insertRows = buildRaceResultsFromPending({
      pendingRows: rows,
      pointsLookup,
      raceId: race.id,
    });

    const result = await applyRaceResults({
      supabase,
      race,
      resultRows: insertRows,
      ensureSeasonStandings,
      updateStandings,
    });

    const { error: pendingUpdateError } = await supabase
      .from("pending_race_results")
      .update({
        status: "approved",
        reviewed_at: new Date().toISOString(),
        reviewed_by: req.user.id,
      })
      .eq("id", pending_id);
    if (pendingUpdateError) return res.status(500).json({ error: pendingUpdateError.message });

    await logActivity("race_results_approved", {
      meta: {
        race_id: race.id,
        race_name: race.name,
        season_id: race.season_id,
        rows_imported: result.rowsImported,
      },
    });

    // Race approval updates UCI points on riders + race status; drop both caches.
    invalidateNamespace("riders");
    invalidateNamespace("races");
    invalidateNamespace("calendar");
    res.json({
      success: true,
      rows_imported: result.rowsImported,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});


// ── Notifications ─────────────────────────────────────────────────────────────

// GET /api/notifications
router.get("/notifications", requireAuth, async (req, res) => {
  const { data, error } = await supabase
    .from("notifications")
    .select("*")
    .eq("user_id", req.user.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// PATCH /api/notifications/:id/read
router.patch("/notifications/:id/read", requireAuth, presencePulseLimiter, async (req, res) => {
  await supabase.from("notifications")
    .update({ is_read: true })
    .eq("id", req.params.id)
    .eq("user_id", req.user.id);
  res.json({ success: true });
});

// PATCH /api/notifications/read-all
router.patch("/notifications/read-all", requireAuth, presencePulseLimiter, async (req, res) => {
  await supabase.from("notifications")
    .update({ is_read: true })
    .eq("user_id", req.user.id);
  res.json({ success: true });
});

// GET /api/inbox/pending — pending decisions ("Skal handles")
router.get("/inbox/pending", requireAuth, async (req, res) => {
  if (!req.team) {
    return res.json({
      transfer_offers: [],
      swap_offers: [],
      loan_offers: [],
      counts: { transfer_offers: 0, swap_offers: 0, loan_offers: 0, total: 0 },
    });
  }

  try {
    const result = await getPendingInboxItems({ supabase, teamId: req.team.id });
    // #6962: næste ugentlige opdateringer til Dashboard "Næste træk". Best-effort:
    // en fejl her må aldrig fælde pending-listen.
    let next_updates = null;
    try {
      const academyIntakeScheduled = (await isAcademyEnabled(supabase)) && !(await isAcademyIntakePullEnabled(supabase));
      next_updates = buildNextScheduledUpdates({ now: new Date(), academyIntakeScheduled });
    } catch { /* best-effort: next_updates er kun pynt paa kortet; pending-listen skal altid svare */ }
    res.json({ ...result, next_updates });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ── Teams ─────────────────────────────────────────────────────────────────────

// GET /api/teams/:id — team details with squad
router.get("/teams/:id", requireAuth, async (req, res) => {
  const { data: team, error } = await supabase
    .from("teams")
    .select("id, name, division, sponsor_income, is_ai")
    .eq("id", req.params.id)
    .single();
  if (error || !team) return res.status(404).json({ error: "Hold ikke fundet" });

  const { data: riders } = await supabase
    .from("riders")
    .select(`id, firstname, lastname, market_value, salary, is_u25, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})`)
    .eq("team_id", req.params.id)
    .order("market_value", { ascending: false });

  res.json({ ...team, riders: riders || [] });
});

// GET /teams/:id/manager-status — #4873: last_seen/is_online for HOLDETS
// manager (kan være et andet hold end ens eget, fx TeamProfilePage). Root
// cause for at statussen faldt fra "Online now" til "Never" for andre
// spilleres hold: database/2026-05-22-rls-permissive-policy-lockdown.sql:65-69
// fjernede med rette "Public read basic user info" (P1 PII-leak — email +
// discord_id + consent_preferences lækkede til alle authenticated brugere) og
// beholdt kun "Users can read own profile" (auth.uid()=id). Men
// TeamProfilePage.jsx læste FØR dette last_seen via en rå frontend-Supabase-
// join (`manager:user_id(last_seen)`), som nu rammer samme RLS-default-deny
// for ALLE andre brugeres rækker — embedded join'et blev tavst null, og
// OnlineBadge (korrekt implementeret, se dens egne tests) falder kun til
// "Never" når lastSeen er falsy. last_seen er IKKE PII på niveau med
// email/discord_id — den vises allerede offentligt via ManagerProfilePage
// (samme felt, hentet service-role via GET /managers/:teamId ovenfor, som
// derfor aldrig ramte bugget). Denne route giver samme smalle, ikke-PII felt
// til TeamProfilePage uden at genåbne den brede policy.
router.get("/teams/:id/manager-status", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Ugyldigt hold-id" });
  try {
    const { data: team, error: teamError } = await supabase.from("teams")
      .select("user_id").eq("id", req.params.id).maybeSingle();
    if (teamError) throw teamError;
    if (!team) return res.status(404).json({ error: "Hold ikke fundet" });
    // AI-styrede hold har user_id=null (samme guard som GET /managers/:teamId).
    if (!team.user_id) return res.json({ last_seen: null, is_online: false });
    const { data: user, error: userError } = await supabase.from("users")
      .select("last_seen").eq("id", team.user_id).maybeSingle();
    if (userError) throw userError;
    const lastSeen = user?.last_seen || null;
    const isOnline = isOnlineSince(lastSeen);
    res.json({ last_seen: lastSeen, is_online: isOnline });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// #1264: GET /teams/my er fjernet — den blev skygget af GET /teams/:id
// (registreret først, :id="my" → 404) og var dermed død kode. Intet
// frontend-kald bruger den; klienter læser holdet via PUT-responsen nedenfor
// eller /api/me/onboarding-progress.

// PUT /api/teams/my — create or update the current user's team profile
router.put("/teams/my", requireAuth, marketWriteLimiter, async (req, res) => {
  try {
    const result = await upsertOwnTeamProfile({
      supabase,
      userId: req.user.id,
      existingTeam: req.team,
      name: req.body?.name,
      managerName: req.body?.manager_name,
    });

    req.team = result.team;

    // #679: persist first-touch acquisition source on the FIRST team-create
    // (signup). Best-effort + fire-and-forget — must never block or fail signup.
    if (result.created) {
      // #8101: kun en rigtig oprettelse måles som "Opret hold"; profil-gem på
      // samme rute måles for sig uden alarm. Ingen databasekald, kaster aldrig.
      markActionTiming(res, "team_create");
      const attributionRow = buildSignupAttributionRow(req.user, req.body?.attribution);
      if (attributionRow) {
        supabase
          .from("signup_attribution")
          .upsert(attributionRow, { onConflict: "user_id", ignoreDuplicates: true })
          .then(({ error }) => {
            if (error) console.error("[attribution] persist fejlede:", error.message);
          });
      }

      // #3132: bevisgrundlag for fremtidige fair-play-sager (#2776 kunne ikke
      // efterforskes fordi ingen IP-historik fandtes). Fire-and-forget, fail-open —
      // må ALDRIG blokere eller forsinke signup.
      recordIdentityEvent(supabase, {
        userId: req.user.id,
        teamId: result.team?.id || null,
        eventType: "signup",
        req,
        firstSeenAt: attributionRow?.first_seen_at || req.body?.attribution?.first_seen_at,
        timezoneOffsetMinutes: req.body?.attribution?.timezone_offset_minutes,
      });

      // Gab 2 (docs/audits/2026-08-03-product-gap-review.md, #2822): giv hvert
      // nyt hold én garanteret notifikation ved oprettelse, så indbakken aldrig
      // er strukturelt tom fra dag 1 — se begrundelsen i
      // notificationService.buildWelcomeNotification. Fire-and-forget, må
      // ALDRIG blokere eller forsinke signup (samme princip som attribution +
      // identity-event ovenfor).
      if (result.team?.id) {
        notifyTeamOwnerBuilt(result.team.id, buildWelcomeNotification())
          .catch((e) => {
            console.error("[welcome-notification] fejlede:", { teamId: result.team.id, error: e?.message || e });
            captureException(e, { tags: { flow: "notifications", stage: "welcome" }, teamId: result.team.id });
          });
      }
    }

    res.status(result.created ? 201 : 200).json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message || "Kunne ikke gemme holdprofil" });
  }
});

// POST /api/collect — anonym, consent-uafhængig web-telemetri (#2040). Storage-less
// dedup via visit_hash; bots flagges men tælles. Fire-and-forget; må aldrig fejle
// for klienten. INGEN PII gemmes (ingen rå IP/UA, intet bruger-id).
//
// #4320: gemmer også kanal-kontekst (referrer + UTM). referrer_host udledes
// SERVER-side af den rå referrer frem for at blive modtaget fra klienten, så
// værten altid er udledt med samme regel og ikke kan sættes vilkårligt udefra.
router.post("/collect", collectLimiter, async (req, res) => {
  res.status(204).end(); // svar straks; resten er best-effort
  try {
    const { event, path: evPath, deviceType } = req.body || {};
    if (!COLLECT_EVENTS.has(event)) return;
    const ua = req.headers["user-agent"] || "";
    const ip = req.ip || "";
    const channel = sanitizeCollectChannel(req.body);
    await supabase.from("traffic_events").insert({
      event,
      path: typeof evPath === "string" ? evPath.slice(0, 200) : null,
      device: typeof deviceType === "string" ? deviceType.slice(0, 20) : null,
      is_bot: isBotUserAgent(ua),
      visit_hash: computeVisitHash({ ip, ua, day: dayString(), secret: TRAFFIC_SALT }),
      ...channel,
    });
  } catch (e) {
    console.error("[collect] insert fejlede:", e?.message);
  }
});

// GET /api/admin/metrics — førsteparts engagement-scorecard (#2040). Grupperer
// traffic_events pr. visit i SQL (traffic_visit_rollup) + tæller signups fra
// player_events. Bot-ekskluderet headline; bot-andel synlig separat.
router.get("/admin/metrics", requireAdmin, async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
    const since = new Date(Date.now() - days * 86400_000).toISOString();

    const { data: visitRows, error: vErr } = await supabase.rpc("traffic_visit_rollup", { since_ts: since });
    if (vErr) throw vErr;
    const traffic = aggregateTraffic(visitRows || []);

    const { count: signups } = await supabase
      .from("player_events")
      .select("*", { count: "exact", head: true })
      .eq("event_name", "signup")
      .gte("created_at", since);

    // #4320: kanal-funnellen. Signup-siden hentes fra signup_attribution (ikke
    // player_events), fordi det er den eneste kilde der bærer kanal-felter, og
    // fordi den er consent-uafhængig ligesom traffic_events. De to tællinger
    // kan derfor afvige lidt fra `signups` ovenfor, som er consent-gated.
    const { data: signupRows, error: sErr } = await supabase
      .from("signup_attribution")
      .select("utm_source, referrer")
      .gte("signed_up_at", since);
    if (sErr) throw sErr;
    const channelFunnel = aggregateChannelFunnel(visitRows || [], signupRows || []);

    res.json({
      days,
      traffic,
      signups: signups || 0,
      channelFunnel,
      attributedSignups: (signupRows || []).length,
    });
  } catch (e) {
    console.error("[admin/metrics] fejl:", e?.message);
    res.status(500).json({ error: "metrics_failed" });
  }
});

// GET /api/admin/attribution — read-only acquisition dashboard for #679. The
// signup_attribution table is service_role-only (RLS, no policies), so the client
// can't read it directly — this admin endpoint is the only door. Returns channel
// aggregates over ALL signups plus a paginated, newest-first detail list with the
// team name joined in (no FK signup_attribution → teams, so we map via user_id).
router.get("/admin/attribution", requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    // Aggregates cover the whole table; pull only the channel columns to keep it
    // light. The detail table below is paginated independently.
    const { data: allRows, error: aggErr } = await supabase
      .from("signup_attribution")
      .select("utm_source, utm_medium, referrer");
    if (aggErr) throw aggErr;
    const aggregates = aggregateAttribution(allRows || []);

    const { data: rows, error: rowsErr } = await supabase
      .from("signup_attribution")
      .select(
        "user_id, utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer, landing_path, first_seen_at, signed_up_at"
      )
      .order("signed_up_at", { ascending: false })
      .range(offset, offset + limit - 1);
    if (rowsErr) throw rowsErr;

    const userIds = (rows || []).map(r => r.user_id);
    let teamByUser = {};
    if (userIds.length) {
      // #3014 · limit clamper til 500 — 500 UUID'er ≈ 18,5 KB, over PostgRESTs
      // ~16 KB URL-længde-cap. Chunket for at holde den margin.
      const teams = await fetchAllRowsChunkedIn(userIds, (chunk) => supabase
        .from("teams")
        .select("user_id, name, manager_name, division")
        .in("user_id", chunk)
        .order("user_id"));
      teamByUser = Object.fromEntries((teams || []).map(t => [t.user_id, t]));
    }

    const detail = (rows || []).map(r => {
      const team = teamByUser[r.user_id] || null;
      return {
        ...r,
        team_name: team?.name || null,
        manager_name: team?.manager_name || null,
        division: team?.division ?? null,
      };
    });

    res.json({ rows: detail, total: aggregates.total, limit, offset, aggregates });
  } catch (error) {
    res.status(500).json({ error: error.message || "Kunne ikke hente attribution-data" });
  }
});

// GET /api/admin/retention — retention-scorecard v2 (#2360, afløser #135):
// D1/D7/D30 pr. signup-uge-kohorte for RIGTIGE managere. Gater #1279's
// GO/NO-GO for betalt marketing.
//
// Henter rå aktivitets-rows via RPC get_retention_scorecard_activity (real-manager-
// filter + MAX(player_events.created_at) pr. user gjort i SQL, se
// database/2026-07-11-retention-scorecard-v2-rpc.sql) og lader Node gøre selve
// cohort-bucketing/eligibility-beregningen (backend/lib/retentionScorecard.js,
// unit-testet uden DB). MAX-aggregering skal ske i SQL og IKKE ved at hente rå
// player_events-rows til klienten: PostgREST-aggregater er slået fra på dette
// projekt, og en naiv select ville tavst trunkeres til 1000 rows (player_events
// har 90k+ rows for blot 8 ugers rigtige managere) og give forkert (for gammel)
// last_activity for aktive brugere.
router.get("/admin/retention", requireAdmin, async (req, res) => {
  try {
    const weeksParam = parseInt(req.query.weeks, 10);
    const weeks = Number.isFinite(weeksParam) ? Math.min(Math.max(weeksParam, 1), 52) : 8;
    const now = new Date();

    const { data: rows, error: rpcErr } = await supabase.rpc("get_retention_scorecard_activity", { p_weeks: weeks });
    if (rpcErr) throw rpcErr;

    const users = (rows || []).map(r => ({ id: r.user_id, created_at: r.signup_at, last_seen: r.last_activity }));
    const result = computeRetentionCohorts(users, new Map(), { now, weeks });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message || "Kunne ikke hente retention-data" });
  }
});

// ── Samlet vækst-dashboard (#3196, ejer-direktiv 31/7 — subsumerer #2089) ────
// growth_metric_snapshots er service_role-only (RLS uden policies, se
// database/2026-08-03-growth-snapshots-3196.sql) — disse tre endpoints er den
// ENESTE dør ind til historikken/kunde-/NPS-data. Skrives af
// backend/cron.js runGrowthSnapshotCron + backfilles én gang af
// backend/scripts/backfill-growth-snapshots.js.

// GET /api/admin/growth/snapshots — DAU/WAU/MAU/D1/D7/D30 + abonnement/LTV/NPS
// TREND over valgt periode (7/30/90 dage). Tom tabel (før første cron-kørsel
// eller backfill) håndteres YNDEFULDT af frontend — IKKE her: vi returnerer
// blot en tom snapshots-liste, og AdminGrowthPage falder tilbage til
// get_sprint_metrics (ad hoc, "kun i dag") med en tydelig "ingen historik endnu"-note.
router.get("/admin/growth/snapshots", requireAdmin, async (req, res) => {
  try {
    const daysParam = parseInt(req.query.days, 10);
    const days = [7, 30, 90].includes(daysParam) ? daysParam : 30;
    const now = new Date();
    const { today } = growthSnapshotDates(now);
    const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

    const { data, error } = await supabase
      .from("growth_metric_snapshots")
      .select("*")
      .gte("snapshot_date", since)
      .order("snapshot_date", { ascending: true });
    if (error) throw error;

    const snapshots = data || [];
    res.json({
      days,
      todayUtc: today,
      snapshots,
      unfinishedDates: unfinishedGrowthSnapshotDates(snapshots, since, today),
    });
  } catch (error) {
    captureException(error);
    res.status(500).json({ error: error.message || "Kunne ikke hente vækst-snapshots" });
  }
});

// GET /api/admin/growth/sprint-metrics — ad hoc DAU/WAU/MAU/D7 + signup-kohorte-
// retention (#4870, afløser to direkte .rpc()-kald fra browseren).
//
// Hvorfor et endpoint og ikke et RPC-kald fra frontend: get_sprint_metrics(text)
// og get_cohort_retention(int) er SECURITY DEFINER over auth.users +
// player_events. Så længe `authenticated` havde EXECUTE, kunne ENHVER indlogget
// spiller ramme /rest/v1/rpc/get_sprint_metrics — funktionernes interne
// is_admin()-gate holdt dem ude, men eksponeringen stod som advisor-WARN i fire
// runder (#2327, #2676, #3196 §2, #4870). database/2026-09-06-4870-revoke-
// metrics-rpcs.sql fjerner grant'en; DETTE er den eneste dør ind nu, og den er
// requireAdmin + service_role, præcis som /admin/retention og /admin/growth/*.
//
// Kohorte-delen er BEVIDST fejl-tolerant: den er en selvstændig blok i UI'et, og
// en fejl dér må ikke skjule hoved-KPI'erne (samme kontrakt som det tidligere
// Promise.all-mønster i AdminSprintMetricsPage). Fejler metrics-RPC'en derimod,
// er svaret 500.
router.get("/admin/growth/sprint-metrics", requireAdmin, async (req, res) => {
  try {
    const windowChoice = ["24h", "7d", "30d", "sprint"].includes(req.query.window)
      ? req.query.window
      : "7d";
    const weeksParam = parseInt(req.query.weeks, 10);
    const weeks = Number.isFinite(weeksParam) ? Math.min(Math.max(weeksParam, 1), 52) : 8;

    const [metricsRes, cohortRes] = await Promise.all([
      supabase.rpc("get_sprint_metrics", { p_window: windowChoice }),
      supabase.rpc("get_cohort_retention", { p_weeks: weeks }),
    ]);
    if (metricsRes.error) throw metricsRes.error;

    res.json({
      window: windowChoice,
      weeks,
      metrics: metricsRes.data,
      // null (ikke []) betyder "kunne ikke hentes" — UI'et skelner det fra
      // "ingen signups i perioden" (tom liste).
      cohorts: cohortRes.error ? null : (cohortRes.data?.cohorts ?? []),
    });
  } catch (error) {
    captureException(error);
    res.status(500).json({ error: error.message || "Kunne ikke hente sprint-metrics" });
  }
});

// GET /api/admin/growth/customers — aktive abonnementer + estimeret LTV pr.
// kunde + konverteringer. Beta-populationen er lille (håndfulde betalende
// kunder), så det er trygt at hente ALLE subscriptions-rows og beregne LTV i
// Node (backend/lib/growthSnapshot.js, unit-testet) frem for en RPC.
//
// #4636: en subscriptions-række er IKKE automatisk en kunde. Checkout-flowet
// skriver vilkårsaccepten som en række FØR betalingen (billingCheckout.js), så
// rækker uden betalingsspor (hasEverPaid) rapporteres separat som
// "startede checkout, betalte ikke" og tæller hverken i kunder, LTV eller
// konvertering.
router.get("/admin/growth/customers", requireAdmin, async (req, res) => {
  try {
    const { data: subs, error: subsErr } = await supabase
      .from("subscriptions")
      .select("team_id, status, plan_interval, is_founder, current_period_end, alunta_subscription_id, terms_accepted_at, created_at")
      .order("created_at", { ascending: false });
    if (subsErr) throw subsErr;

    const teamIds = (subs || []).map(s => s.team_id);
    let teamsById = {};
    if (teamIds.length) {
      const { data: teams, error: teamsErr } = await supabase
        .from("teams")
        .select("id, name, manager_name")
        .in("id", teamIds);
      if (teamsErr) throw teamsErr;
      teamsById = Object.fromEntries((teams || []).map(t => [t.id, t]));
    }

    const now = new Date();
    const { paying, checkoutOnly } = partitionSubscriptions(subs);
    const customers = buildCustomerRows(paying, teamsById, now);
    const active = customers.filter(c => c.is_active);
    const ltvTotalCents = customers.reduce((sum, c) => sum + c.ltv_cents, 0);
    const checkoutStarted = checkoutOnly
      .map(s => ({
        team_id: s.team_id,
        team_name: teamsById[s.team_id]?.name || null,
        terms_accepted_at: s.terms_accepted_at || s.created_at,
      }))
      .sort((a, b) => new Date(b.terms_accepted_at) - new Date(a.terms_accepted_at));

    // Waitlist-konvertering (samme kilde som AdminWaitlistPage): hvor mange af
    // dem der SIGNEDE UP på waitlisten er også blevet betalende kunder — join
    // på discord_handle/email findes ikke i dag (ingen fælles nøgle mellem
    // founder_supporter_waitlist og subscriptions/teams), så konverterings-
    // tallet her er simplere: total betalende kunder ude af total registrerede
    // brugere (samme "conversion"-begreb som ejeren efterspurgte).
    const { count: totalRegistered } = await supabase
      .from("users")
      .select("*", { count: "exact", head: true });

    res.json({
      customers,
      checkout_started: checkoutStarted,
      summary: {
        total_customers: customers.length,
        active_customers: active.length,
        ltv_total_cents: ltvTotalCents,
        ltv_avg_cents: customers.length ? Math.round(ltvTotalCents / customers.length) : null,
        total_registered: totalRegistered || 0,
        conversion_pct: totalRegistered ? Math.round((customers.length / totalRegistered) * 1000) / 10 : null,
        checkout_started_unpaid: checkoutStarted.length,
      },
    });
  } catch (error) {
    captureException(error);
    res.status(500).json({ error: error.message || "Kunne ikke hente kunde-data" });
  }
});

// GET /api/admin/growth/nps — score-udvikling (aggregat) + de enkelte svar
// nyeste først (subsumerer #2089). nps_responses tillader kun egen-række-læsning
// for authenticated (database/2026-06-25-nps-responses.sql) — service_role
// bypasser RLS og ser ALLE svar, hvilket er hele pointen med admin-aggregatet.
router.get("/admin/growth/nps", requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);

    const { data: rows, error } = await supabase
      .from("nps_responses")
      .select("id, user_id, score, reason, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;

    const userIds = (rows || []).map(r => r.user_id);
    let teamByUser = {};
    if (userIds.length) {
      // #3014 · limit clamper til 500 — 500 UUID'er ≈ 18,5 KB, over PostgRESTs
      // ~16 KB URL-længde-cap. Chunket for at holde den margin.
      const teams = await fetchAllRowsChunkedIn(userIds, (chunk) => supabase
        .from("teams")
        .select("user_id, name")
        .in("user_id", chunk)
        .order("user_id"));
      teamByUser = Object.fromEntries((teams || []).map(t => [t.user_id, t]));
    }

    const responses = (rows || []).map(r => ({
      ...r,
      team_name: teamByUser[r.user_id]?.name || null,
    }));

    res.json({ summary: summarizeNps(rows || []), responses });
  } catch (error) {
    captureException(error);
    res.status(500).json({ error: error.message || "Kunne ikke hente NPS-data" });
  }
});

// ─── Spørgeskema-resultater (#4943) ──────────────────────────────────────────
// GET /api/admin/surveys/:slug/results?segment=division|language|active
//
// Hvorfor et endpoint og ikke direkte PostgREST fra browseren: RLS lader en
// admin læse survey_responses, men segmenteringen kræver også teams (division,
// navn) og users (sprog, last_seen) for ANDRE brugere, og invitations-tallet
// ligger i notifications. Det er fire krydsende læsninger der hører hjemme bag
// requireAdmin med service_role, præcis som /admin/growth/nps ovenfor.
//
// Al regning ligger i backend/lib/surveyResults.js (ren funktion, unit-testet).
// Denne route læser kun rækkerne. Datamængden er lille med vilje: 241
// inviterede × 12 spørgsmål er øvre grænse for survey_responses.
router.get("/admin/surveys/:slug/results", requireAdmin, async (req, res) => {
  try {
    const slug = String(req.params.slug || "");
    const segment = SEGMENT_DIMENSIONS.includes(req.query.segment) ? req.query.segment : null;

    // `.limit(1)` + `[0]` frem for `.maybeSingle()`: surveys.slug ER unik, men
    // tabellen findes endnu ikke i database/schema-snapshot.json, og
    // check-maybesingle-unique-scope.mjs fejler loudly på det (#4496) — samme
    // begrundelse som backend/scripts/sendSurveyInvite.mjs.
    const { data: surveyRows, error: surveyError } = await supabase
      .from("surveys")
      .select("id, slug, title_en, title_da, status, opens_at, closes_at")
      .eq("slug", slug)
      .limit(1);
    if (surveyError) throw surveyError;
    const survey = surveyRows?.[0];
    if (!survey) return res.status(404).json({ error: "Survey not found" });

    const [questionsRes, responsesRes, completionsRes, invitesRes] = await Promise.all([
      supabase
        .from("survey_questions")
        .select("key, kind, sort_order, label_en, label_da, options, required")
        .eq("survey_id", survey.id)
        .order("sort_order"),
      supabase
        .from("survey_responses")
        .select("user_id, team_id, question_key, value, created_at, updated_at")
        .eq("survey_id", survey.id),
      supabase
        .from("survey_completions")
        .select("user_id, completed_at, seconds_spent")
        .eq("survey_id", survey.id),
      // Inviterede = de admin_notice-beskeder sendSurveyInvite.mjs faktisk
      // sendte for NETOP dette skema (metadata.surveySlug). head+count, så vi
      // ikke trækker 241 beskeder hjem for at tælle dem.
      supabase
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("type", "admin_notice")
        .eq("metadata->>surveySlug", slug),
    ]);
    for (const result of [questionsRes, responsesRes, completionsRes, invitesRes]) {
      if (result.error) throw result.error;
    }

    const responses = responsesRes.data || [];
    const teamIds = [...new Set(responses.map((r) => r.team_id).filter(Boolean))];
    const userIds = [...new Set(responses.map((r) => r.user_id).filter(Boolean))];

    // Chunket i begge opslag: 241 UUID'er ≈ 9 KB, tæt på PostgRESTs ~16 KB
    // URL-cap allerede ved ét skema mere (#3014, samme mønster som NPS-routen).
    const [teams, users] = await Promise.all([
      teamIds.length
        ? fetchAllRowsChunkedIn(teamIds, (chunk) => supabase
          .from("teams").select("id, name, division").in("id", chunk).order("id"))
        : [],
      userIds.length
        ? fetchAllRowsChunkedIn(userIds, (chunk) => supabase
          .from("users").select("id, language, browser_language, last_seen").in("id", chunk).order("id"))
        : [],
    ]);

    res.json(buildSurveyResults({
      survey,
      questions: questionsRes.data || [],
      responses,
      completions: completionsRes.data || [],
      invitedCount: invitesRes.count ?? 0,
      teamsById: Object.fromEntries((teams || []).map((t) => [t.id, t])),
      usersById: Object.fromEntries((users || []).map((u) => [u.id, u])),
      segment,
    }));
  } catch (error) {
    captureException(error);
    // Engelsk fallback med vilje: baseline for danske backend-strenge er en
    // ratchet (#1068), og fladen viser alligevel sin egen i18n-tekst frem for
    // denne besked (kun "Admin only" læses ordret).
    res.status(500).json({ error: error.message || "Could not load survey results" });
  }
});

// ─── Fair-play review-kø (#3138) ─────────────────────────────────────────────
// fairplay_flags er service_role-only (RLS: ingen klient-adgang) — al læsning
// og ejer-dom går gennem disse to admin-endpoints. Rent analyse-lag: intet
// her ændrer spil-tilstand; 'actioned' er kun ejerens bogføring af at en sag
// blev håndteret (selve sanktionen er en separat, manuel ejer-handling).

// GET /api/admin/fairplay/flags — åbne (default) eller alle (?status=all),
// højeste score først. Tolererer manglende tabel (migration endnu ikke
// applied) med {flags: [], tableMissing: true} så fladen kan forklare det.
router.get("/admin/fairplay/flags", requireAdmin, async (req, res) => {
  try {
    let query = supabase
      .from("fairplay_flags")
      .select("id, flag_type, team_id_lo, team_id_hi, score, signals, evidence, status, owner_note, first_detected_at, last_scored_at, updated_at")
      .order("score", { ascending: false });
    if (req.query.status !== "all") query = query.in("status", ["new", "reviewing"]);
    const { data: rows, error } = await query;
    if (error) {
      const missing = error.code === "42P01" || error.code === "PGRST205"
        || /does not exist|schema cache/i.test(error.message ?? "");
      if (missing) return res.json({ flags: [], tableMissing: true });
      throw error;
    }

    // Live navne-opslag — evidensens navne er et snapshot fra scoringstidspunktet
    // og kan drifte hvis et hold omdøbes.
    const teamIds = [...new Set((rows || []).flatMap(r => [r.team_id_lo, r.team_id_hi]))];
    let teamsById = {};
    if (teamIds.length) {
      const { data: teams, error: teamsErr } = await supabase
        .from("teams")
        .select("id, name")
        .in("id", teamIds);
      if (teamsErr) throw teamsErr;
      teamsById = Object.fromEntries((teams || []).map(t => [t.id, t]));
    }

    res.json({
      flags: (rows || []).map(r => ({
        ...r,
        team_lo_name: teamsById[r.team_id_lo]?.name ?? r.evidence?.team_lo ?? r.team_id_lo,
        team_hi_name: teamsById[r.team_id_hi]?.name ?? r.evidence?.team_hi ?? r.team_id_hi,
      })),
      tableMissing: false,
    });
  } catch (error) {
    captureException(error);
    res.status(500).json({ error: error.message || "Kunne ikke hente fair-play-flag" });
  }
});

// POST /api/admin/fairplay/flags/:id — ejerens dom: status og/eller notat.
// dismissed/actioned fredes derefter af det daglige sweep (fairplayFlagsCron
// gen-scorer dem aldrig), så dommen står ved magt.
router.post("/admin/fairplay/flags/:id", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, owner_note: ownerNote } = req.body || {};
    const allowed = ["new", "reviewing", "dismissed", "actioned"];
    if (status !== undefined && !allowed.includes(status)) {
      return res.status(400).json({ error: `Ugyldig status — tilladt: ${allowed.join(", ")}` });
    }
    const patch = { updated_at: new Date().toISOString() };
    if (status !== undefined) patch.status = status;
    if (ownerNote !== undefined) patch.owner_note = String(ownerNote ?? "").slice(0, 2000) || null;

    const { data, error } = await supabase
      .from("fairplay_flags")
      .update(patch)
      .eq("id", req.params.id)
      .select("id, status, owner_note, updated_at")
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: "Flag ikke fundet" });

    res.json({ flag: data });
  } catch (error) {
    captureException(error);
    res.status(500).json({ error: error.message || "Kunne ikke opdatere fair-play-flag" });
  }
});

// #2414 — Balance-drift-vagt: 14-dages trend + grøn/gul/rød mod race
// v3-kalibreringens kanoniske bånd. Læser KUN den natlige jobs persisterede
// snapshot (race_balance_drift_daily) — ingen genberegning mod race_results her.
router.get("/admin/balance-drift", requireAdmin, async (req, res) => {
  try {
    const { data: rows, error } = await supabase
      .from("race_balance_drift_daily")
      .select("metric_date, metrics, statuses, computed_at")
      .order("metric_date", { ascending: false })
      .limit(14);
    if (error) throw error;

    // #3696: rows kommer faldende (nyeste først) fra queryen ovenfor, men
    // konsumenterne — frontend (BalanceDriftWatchSection læser
    // days[days.length - 1] som "seneste") og findConsecutiveBreaches
    // (kræver stigende for at "consecutive" giver mening) — forventer alle
    // stigende dato-orden. ascRows er derfor SSOT for "days" i responset;
    // den faldende `rows` bruges ikke direkte til noget klient-vendt.
    const ascRows = [...(rows || [])].reverse();
    const breaches = findConsecutiveBreaches(
      ascRows.map(r => ({ date: r.metric_date, statuses: r.statuses })),
      { minConsecutiveDays: 3 }
    );
    // #2557/#3250-opfølgning (spor B1, del B): per-tier-brud, IKKE koblet til
    // Discord-alarmen (se findConsecutiveTierBreaches()'s header) — kun
    // forespørgelsesbar her, så fx tier3 kan vises som brudt selvom
    // `breaches` ovenfor (det globale aggregat) er tomt.
    const tierBreachRows = ascRows.map(r => ({ date: r.metric_date, tierStatuses: r.statuses?.byTier || {} }));
    const tierBreaches = findConsecutiveTierBreaches(tierBreachRows, { minConsecutiveDays: 3 });

    res.json({
      bands: BALANCE_DRIFT_BANDS,
      alarmEligibleMetrics: ALARM_ELIGIBLE_METRICS,
      days: ascRows.map(r => ({
        date: r.metric_date,
        metrics: r.metrics,
        statuses: r.statuses,
        computedAt: r.computed_at,
      })),
      breaches,
      tierBreaches,
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "Kunne ikke hente balance-drift-data" });
  }
});

// ── /api/me/assistant-settings — #4201 ────────────────────────────────────────
//
// Assistentens udtagelses-tilstand (app_config.assistant_selection_mode) plus
// spillerens eget til/fra-valg. Fladen viser KUN kontakten naar tilstanden er
// "opt_in" — i proactive og late_fill er der intet at vaelge, og en synlig
// kontakt uden virkning ville vaere en loegn. Se docs/ASSISTANT_RULES.md §1b.
router.get("/me/assistant-settings", requireAuth, presencePulseLimiter, async (req, res) => {
  const { mode, lateFillHours } = await readAssistantSelectionConfig(supabase);
  res.json({
    mode,
    late_fill_hours: lateFillHours,
    // Kolonnen kommer med database/2026-09-03-4201-assistant-mode.sql. Er den
    // ikke applied endnu, er vaerdien undefined = ikke fravalgt.
    autopick_enabled: req.team?.assistant_autopick_enabled !== false,
    // #4983: den synlige paamindelse foer udtagelsesfristen. Default TIL —
    // samme "en manglende kolonne slukker ingenting"-recipe som ovenfor.
    selection_reminder_enabled: req.team?.selection_reminder_enabled !== false,
    selection_reminder_window_hours: SELECTION_REMINDER_WINDOW_HOURS,
  });
});

// #4983: spillerens til/fra for den synlige paamindelse. Egen PATCH-vej frem for
// et felt paa autopick-PATCHen ovenfor, fordi den er gated paa opt_in-tilstanden
// (409 i de to andre) — paamindelsen er en ren UI-tilstand og virker i ALLE tre
// tilstande, saa den maa ikke arve den gate.
router.patch("/me/selection-reminder-settings", requireAuth, marketWriteLimiter, async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== "boolean") {
    return res.status(400).json({ error: "enabled must be a boolean", errorCode: "enabled_must_be_boolean" });
  }
  if (!req.team?.id) {
    return res.status(400).json({ error: "You need a team first", errorCode: "team_required" });
  }
  const { error } = await supabase
    .from("teams").update({ selection_reminder_enabled: enabled }).eq("id", req.team.id);
  // Auto-migrate (#2642) applier kolonnen ca. 180 sekunder EFTER deployet. I det
  // vindue er skrivningen ikke fejlet — den er for tidlig. Et retryable 503 med
  // Retry-After er sandheden: valget er IKKE gemt, men det virker om lidt. En
  // 500 ville se ud som en programfejl (og larme i Sentry), og et "ok" ville
  // lyve om en indstilling der aldrig nåede databasen.
  if (isSelectionReminderMigrationPending(error)) {
    res.set("Retry-After", "60");
    return res.status(503).json({ error: "Selection reminder settings are not available yet. Try again shortly" });
  }
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true, selection_reminder_enabled: enabled });
});

// ── #5259 · Beta-adgang, spillerens side ────────────────────────────────────
//
// Tre ruter, ingen ny gate-mekanik. Flaget i stadie `beta` evalueres stadig
// KUN server-side i isViewerBetaTester + evaluateFlagStage; her saettes
// udelukkende `users.is_beta_tester` og ansoegnings-raekken. Klienten kan
// derfor ikke give sig selv adgang ved at lyve om sin tilstand — den kan kun
// bede om den.
//
// isBetaRequestsMissing (lib/betaAccess.js): tabellen kommer med
// database/2026-09-18-5259-beta-requests.sql, som auto-migrate (#2642) applier
// ca. 180 sekunder EFTER deployet. I det vindue er kaldet ikke fejlet, det er
// for tidligt — samme 503 + Retry-After-recipe som selection-reminder ovenfor.

router.get("/me/beta-access", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    res.json(await readBetaAccess(supabase, req.user.id));
  } catch (e) {
    if (isBetaRequestsMissing(e)) {
      // Tabellen mangler endnu: kontakten findes ikke for spilleren, men
      // is_beta_tester er en aegte kolonne og skal stadig kunne laeses.
      // best-effort: fejler ogsaa DENNE laesning, er vi i et vindue hvor intet
      // svarer, og "ikke beta-tester" er den rigtige fail-safe — det er samme
      // svar som evaluateFlagStage giver, saa fladen og gaten er enige.
      const { data: u, error: userError } = await supabase
        .from("users").select("is_beta_tester").eq("id", req.user.id).maybeSingle();
      const isBetaTester = !userError && u?.is_beta_tester === true;
      return res.json({
        is_beta_tester: isBetaTester,
        request_status: null,
        requested_at: null,
        state: isBetaTester ? "member" : "none",
      });
    }
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/me/beta-access/request", requireAuth, marketWriteLimiter, async (req, res) => {
  try {
    const result = await requestBetaAccess(supabase, req.user.id);
    if (!result.ok) {
      return res.status(409).json({
        error: result.reason === "member"
          ? "You are already in the beta group"
          : "You already have a beta request waiting",
        errorCode: result.reason === "member" ? "beta_already_member" : "beta_request_pending",
        ...result.access,
      });
    }
    res.json({ ok: true, ...result.access });
  } catch (e) {
    if (isBetaRequestsMissing(e)) {
      res.set("Retry-After", "60");
      return res.status(503).json({ error: "Beta sign-up is not available yet. Try again shortly" });
    }
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// Spillerens egen udmeldelse — BAADE "fortryd ansoegningen" og "forlad
// gruppen". Ejeren skal ikke godkende at nogen traeder ud.
router.post("/me/beta-access/withdraw", requireAuth, marketWriteLimiter, async (req, res) => {
  try {
    const result = await withdrawBetaAccess(supabase, req.user.id);
    if (!result.ok) {
      return res.status(409).json({
        error: "You are not in the beta group", errorCode: "beta_not_member", ...result.access,
      });
    }
    res.json({ ok: true, ...result.access });
  } catch (e) {
    if (isBetaRequestsMissing(e)) {
      res.set("Retry-After", "60");
      return res.status(503).json({ error: "Beta sign-up is not available yet. Try again shortly" });
    }
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #4983 · GET /api/me/selection-reminder — den synlige del af D-034.
//
// Read-only. Ingen tilstands-flip, ingen notifikation, ingen skriv. Genbruger
// #2180's frist (foerste etapes scheduled_at) og #4038's "trup mangler"-optaelling
// via lib/selectionDeadlineReminder.js — se filhovedet der for hvorfor ingen af
// tallene er nye. Roed eskalering foelger app_config.assistant_late_fill_hours.
router.get("/me/selection-reminder", requireAuth, presencePulseLimiter, async (req, res) => {
  const empty = (enabled) => ({
    enabled,
    tone: SELECTION_REMINDER_TONES.NONE,
    count: 0,
    races: [],
    window_hours: SELECTION_REMINDER_WINDOW_HOURS,
    urgent_hours: null,
  });
  try {
    if (!req.team?.id) return res.json(empty(true));
    // Kolonnen kommer med database/2026-09-10-4983-selection-reminder.sql; er den
    // ikke applied endnu, er vaerdien undefined = paamindelsen er TIL.
    if (req.team.selection_reminder_enabled === false) return res.json(empty(false));

    const { lateFillHours } = await readAssistantSelectionConfig(supabase);
    const now = new Date();
    const windowEnd = new Date(now.getTime() + SELECTION_REMINDER_WINDOW_HOURS * 3600 * 1000);

    // Kandidater = de loeb der har MINDST en etape inde i vinduet. Billigere end
    // at hente hele saesonens schedule; den praecise "foerste etape"-frist
    // udledes bagefter af ALLE rakker for netop de loeb.
    const windowRows = await fetchAllRows(() =>
      supabase
        .from("race_stage_schedule").select("race_id")
        .gte("scheduled_at", now.toISOString())
        .lte("scheduled_at", windowEnd.toISOString())
        // race_id alene er IKKE en total orden (primærnøglen er race_id +
        // stage_number), og fetchAllRows pagninerer med .range(): på tværs af to
        // sider kan rækker med samme race_id bytte plads, og et løb kan falde
        // helt ud af candidateIds. Samme sekundære nøgle som #3126 lagde på
        // fetchAllScheduleRows af præcis den grund.
        .order("race_id").order("stage_number")
    );
    const candidateIds = [...new Set(windowRows.map((r) => r.race_id))];
    if (!candidateIds.length) return res.json({ ...empty(true), urgent_hours: lateFillHours });

    // #5851: kun den AKTIVE saesons loeb. Naeste saesons foerste etape ligger inde i
    // vinduet foer skiftet, men udtagelse kan foerst gemmes naar saesonen er aktiv
    // (#5405, seasonAllowsSelectionWrites). Ingen aktiv saeson = intet at minde om.
    const { data: reminderSeason } = await supabase
      .from("seasons").select("id").eq("status", "active").maybeSingle();
    if (!reminderSeason?.id) return res.json({ ...empty(true), urgent_hours: lateFillHours });

    const [raceRows, scheduleRows, entryRows, withdrawalRows] = await Promise.all([
      fetchAllRowsChunkedIn(candidateIds, (chunk) => supabase
        .from("races").select("id, name, status, stages_completed, league_division_id, race_class")
        .in("id", chunk).eq("status", "scheduled").eq("season_id", reminderSeason.id).order("id")),
      fetchAllRowsChunkedIn(candidateIds, (chunk) => supabase
        .from("race_stage_schedule").select("race_id, scheduled_at")
        .in("race_id", chunk).order("race_id").order("stage_number")),
      fetchAllRowsChunkedIn(candidateIds, (chunk) => supabase
        // Samme grund som ovenfor: holdet har op til 8 rækker pr. løb, så
        // race_id alene er ikke en total orden på tværs af .range()-sider.
        .from("race_entries").select("race_id")
        .in("race_id", chunk).eq("team_id", req.team.id).order("race_id").order("rider_id")),
      fetchAllRowsChunkedIn(candidateIds, (chunk) => supabase
        .from("race_withdrawals").select("race_id")
        .in("race_id", chunk).eq("team_id", req.team.id).order("race_id")),
    ]);

    const scheduleByRace = new Map();
    for (const row of scheduleRows) {
      if (!scheduleByRace.has(row.race_id)) scheduleByRace.set(row.race_id, []);
      scheduleByRace.get(row.race_id).push(row);
    }
    const entryCountByRace = new Map();
    for (const row of entryRows) entryCountByRace.set(row.race_id, (entryCountByRace.get(row.race_id) || 0) + 1);

    const reminder = buildSelectionDeadlineReminder({
      races: raceRows,
      scheduleByRace,
      entryCountByRace,
      withdrawnRaceIds: new Set(withdrawalRows.map((r) => r.race_id)),
      team: req.team,
      now,
      urgentHours: lateFillHours,
    });

    res.json({
      enabled: true,
      ...reminder,
      window_hours: SELECTION_REMINDER_WINDOW_HOURS,
      urgent_hours: lateFillHours,
    });
  } catch (error) {
    // En paamindelse maa aldrig vaelte navigationen: fail-safe er "ingen
    // markering", ikke en fejl-flade (Layout mounter dette for hver side).
    console.error("[selection-reminder] failed:", error?.message || error);
    captureException(error, {
      tags: { flow: "planning", stage: "selection-reminder" },
      extra: { teamId: req.team?.id ?? null },
    });
    res.json(empty(true));
  }
});

router.patch("/me/assistant-settings", requireAuth, marketWriteLimiter, async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== "boolean") {
    return res.status(400).json({ error: "enabled must be a boolean", errorCode: "enabled_must_be_boolean" });
  }
  if (!req.team?.id) {
    return res.status(400).json({ error: "You need a team first", errorCode: "team_required" });
  }
  // Skriv kun naar valget faktisk betyder noget — ellers ville en gammel klient
  // kunne gemme en praeference der ser ud til at virke, men ikke goer det.
  const { mode } = await readAssistantSelectionConfig(supabase);
  if (mode !== ASSISTANT_MODES.OPT_IN) {
    return res.status(409).json({
      error: "The assistant is not opt-in right now",
      errorCode: "assistant_opt_in_not_active",
    });
  }
  const { error } = await supabase
    .from("teams").update({ assistant_autopick_enabled: enabled }).eq("id", req.team.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true, autopick_enabled: enabled });
});

// ── /api/me — current user's Discord DM preferences ───────────────────────────

router.get("/me/discord-status", requireAuth, async (req, res) => {
  const { data: user, error } = await supabase
    .from("users")
    .select("discord_id, discord_dm_enabled, discord_dm_prefs, discord_disconnected_at")
    .eq("id", req.user.id)
    .single();
  // #3130: uden dette tjek rapporterede et fejlet opslag brugeren som "aldrig
  // tilsluttet" i stedet for at fejle — samme tavse mønster som featuren fjerner.
  if (error) return res.status(500).json({ error: error.message });
  res.json({
    discord_id: user?.discord_id || null,
    dm_enabled: user?.discord_dm_enabled !== false,
    dm_prefs: user?.discord_dm_prefs ?? {},
    bot_configured: Boolean(getBotToken()),
    // #3130: sandt kun når vi selv har afkoblet en død kobling og spilleren
    // endnu ikke har gemt et nyt id. Gemmer han et, bliver discord_id non-null
    // og flaget falder af sig selv — tidsstemplet bevares som historik.
    auto_disconnected: Boolean(user?.discord_disconnected_at && !user?.discord_id),
    disconnected_at: user?.discord_id ? null : (user?.discord_disconnected_at ?? null),
  });
});

router.post("/me/discord-dm-test", requireAuth, marketWriteLimiter, async (req, res) => {
  const { data: user } = await supabase
    .from("users")
    .select("discord_id, language")
    .eq("id", req.user.id)
    .single();
  if (!user?.discord_id) return res.status(400).json({ error: "Add your Discord ID first", errorCode: "discord_id_required_first" });
  try {
    // #4734: test-DM'en er en spillervendt besked og skal vaere paa samme sprog
    // som de rigtige DM'er, dvs. modtagerens users.language.
    await sendTestDM(user.discord_id, { language: user.language });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/me/discord-dm-enabled", requireAuth, marketWriteLimiter, async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== "boolean") return res.status(400).json({ error: "enabled must be a boolean", errorCode: "enabled_must_be_boolean" });
  const { error } = await supabase
    .from("users")
    .update({ discord_dm_enabled: enabled })
    .eq("id", req.user.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true, dm_enabled: enabled });
});

// Per-type Discord DM prefs. Body: { prefs: { <pref key>: boolean, ... } }.
// Merges into existing prefs; stores only opt-outs (keys set back to true are
// dropped, since absent = enabled). Unknown keys are rejected.
router.patch("/me/discord-dm-prefs", requireAuth, marketWriteLimiter, async (req, res) => {
  const { prefs: patch, unknownKeys } = sanitizeDmPrefs(req.body?.prefs);
  if (unknownKeys.length) {
    return res.status(400).json({ error: `Unknown pref keys: ${unknownKeys.join(", ")}`, errorCode: "unknown_pref_keys" });
  }
  const { data: user, error: readErr } = await supabase
    .from("users")
    .select("discord_dm_prefs")
    .eq("id", req.user.id)
    .single();
  if (readErr) return res.status(500).json({ error: readErr.message });

  const merged = { ...(user?.discord_dm_prefs ?? {}), ...patch };
  for (const key of Object.keys(merged)) {
    if (merged[key] === true) delete merged[key];
  }
  const { error } = await supabase
    .from("users")
    .update({ discord_dm_prefs: merged })
    .eq("id", req.user.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true, dm_prefs: merged });
});

// #9238 · Mail-valg paa den samlede indstillingsside. Samme opt-out-semantik
// som afmeldingslinket (lib/emailPrefs.js); "all" kan kun saettes via linket.
router.get("/me/email-prefs", requireAuth, presencePulseLimiter, async (req, res) => {
  const { data, error } = await supabase.from("users").select("email_prefs").eq("id", req.user.id).maybeSingle();
  if (error) {
    captureException(new Error(`users.email_prefs: ${error.message}`), { tags: { route: "me_email_prefs_get" } });
    return res.status(500).json({ error: "Could not read your email choices", errorCode: "email_prefs_read_failed" });
  }
  res.json({ prefs: resolveEmailPrefs(data?.email_prefs) });
});

router.patch("/me/email-prefs", requireAuth, marketWriteLimiter, async (req, res) => {
  const { prefs: patch, unknownKeys } = sanitizeEmailPrefs(req.body?.prefs);
  if (unknownKeys.length || "all" in patch || !Object.keys(patch).length) {
    return res.status(400).json({ error: "Invalid email choices", errorCode: "email_prefs_invalid" });
  }
  const { data, error: readErr } = await supabase.from("users").select("email_prefs").eq("id", req.user.id).maybeSingle();
  if (readErr) {
    captureException(new Error(`users.email_prefs: ${readErr.message}`), { tags: { route: "me_email_prefs_patch" } });
    return res.status(500).json({ error: "Could not save your email choices", errorCode: "email_prefs_failed" });
  }
  const merged = mergeEmailPrefs(data?.email_prefs, patch);
  const { error } = await supabase.from("users").update({ email_prefs: merged }).eq("id", req.user.id);
  if (error) {
    captureException(new Error(`users.email_prefs: ${error.message}`), { tags: { route: "me_email_prefs_patch" } });
    return res.status(500).json({ error: "Could not save your email choices", errorCode: "email_prefs_failed" });
  }
  res.json({ ok: true, prefs: resolveEmailPrefs(merged) });
});

// #7778 · Visningsvalg gemt paa brugeren (fx "Skjul rute" paa loebssiden), saa
// valget foelger spilleren paa tvaers af etaper, sider og enheder. Kun noegler paa
// allowlisten i lib/userUiPrefs.js. `available: false` = tabellen er ikke
// migreret endnu; klienten bruger saa sin lokale kopi.
router.get("/me/ui-prefs", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const out = await readUiPrefs(supabase, req.user.id);
    res.json(out);
  } catch (err) {
    captureException(err, { tags: { route: "me_ui_prefs_get" } });
    res.status(500).json({ error: "Could not read display choices", errorCode: "ui_prefs_read_failed" });
  }
});

router.put("/me/ui-prefs", requireAuth, marketWriteLimiter, async (req, res) => {
  const checked = sanitizeUiPrefsPatch(req.body);
  if (!checked.ok) return res.status(400).json({ error: checked.error, errorCode: checked.errorCode });
  try {
    const out = await writeUiPrefs(supabase, req.user.id, checked.patch);
    if (!out.available) return res.status(503).json({ error: "Display choices are not available yet", errorCode: "ui_prefs_unavailable" });
    res.json({ ok: true, ...out });
  } catch (err) {
    captureException(err, { tags: { route: "me_ui_prefs_put" } });
    res.status(500).json({ error: "Could not save display choices", errorCode: "ui_prefs_write_failed" });
  }
});

// #9116 · Gemte filtre paa kontoen (Pro): foelger spilleren paa alle enheder og
// bruges paa Rytterdatabasen, Auktioner og Transfermarkedet. Oprettelse og flytning
// fra localStorage kraever aktiv Pro; laesning og sletning goer ikke.
const savedFilters = createSavedFiltersHandlers({ supabase, captureExceptionFn: captureException });
router.get("/me/saved-filters", requireAuth, presencePulseLimiter, (req, res) => savedFilters.list(req, res));
router.post("/me/saved-filters", requireAuth, marketWriteLimiter, (req, res) => savedFilters.create(req, res));
router.post("/me/saved-filters/import", requireAuth, marketWriteLimiter, (req, res) => savedFilters.importLocal(req, res));
router.delete("/me/saved-filters/:id", requireAuth, marketWriteLimiter, (req, res) => savedFilters.remove(req, res));

// #6515 · Sidst set patch notes/roadmap paa brugeren (nyeste vinder), saa den gule prik foelger spilleren paa tvaers af enheder.
router.get("/me/seen-markers", requireAuth, presencePulseLimiter, async (req, res) => {
  try { res.json(await readSeenMarkers(supabase, req.user.id)); } catch (err) {
    captureException(err, { tags: { route: "me_seen_markers_get" } });
    res.status(500).json({ error: "Could not read seen markers", reason: "seen_markers_read_failed" });
  }
});
router.put("/me/seen-markers", requireAuth, presencePulseLimiter, async (req, res) => {
  const checked = sanitizeSeenMarkersPatch(req.body);
  if (!checked.ok) return res.status(400).json({ error: checked.error, reason: checked.reason });
  try {
    const out = await writeSeenMarkers(supabase, req.user.id, checked.patch);
    if (!out.available) return res.status(503).json({ error: "Seen markers are not available yet", reason: "seen_markers_unavailable" });
    res.json({ ok: true, ...out });
  } catch (err) {
    captureException(err, { tags: { route: "me_seen_markers_put" } });
    res.status(500).json({ error: "Could not save seen markers", reason: "seen_markers_write_failed" });
  }
});

// PUT /api/me/username — skift brugernavn for den aktuelle bruger (#1746).
// 3-20 tegn, bogstaver/tal/_/-. Case-insensitivt unikheds-tjek spejler
// team-name-tjekket i signup-flowet (LoginPage). public.users.username har en
// UNIQUE-constraint som backstop mod race conditions — 23505 mappes til den
// samme "optaget"-besked. E-mail-skift går IKKE her: det kører gennem Supabase
// Auth (supabase.auth.updateUser) med bekraeftelses-flow, fordi e-mail er en
// auth-credential, ikke et profil-felt.
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
router.put("/me/username", requireAuth, marketWriteLimiter, async (req, res) => {
  const raw = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  if (!USERNAME_RE.test(raw)) {
    return res.status(400).json({ error: "Username must be 3-20 characters (letters, numbers, _ or -)", errorCode: "username_invalid" });
  }

  // Case-insensitivt unikheds-tjek, men ekskludér brugeren selv (så de kan
  // ændre udelukkende casing på deres eget navn).
  const { data: clash } = await supabase
    .from("users")
    .select("id")
    .ilike("username", raw)
    .neq("id", req.user.id)
    .maybeSingle();
  if (clash) return res.status(409).json({ error: "Username is taken", errorCode: "username_taken" });

  const { data, error } = await supabase
    .from("users")
    .update({ username: raw })
    .eq("id", req.user.id)
    .select("username")
    .single();

  if (error) {
    // 23505 = unique_violation — tabt race mod et samtidigt skift.
    if (error.code === "23505") return res.status(409).json({ error: "Username is taken", errorCode: "username_taken" });
    return res.status(500).json({ error: error.message });
  }

  res.json({ ok: true, username: data.username });
});

// #2439: hold ældre end dette antal dage regnes som "etablerede" og skal
// ALDRIG se onboarding-progress-kortet, uanset step-status — de 4 trin
// (bud/træning/manuel-udtagelse/board-forhandling) er ægte spillerhandlinger
// en veteran sagtens kan gå hele sæsoner uden at ramme (fx altid
// squad-auto-fill), så completed_count når aldrig total_count for dem.
// Matcher #2458s 14→2-dages-mønster for "etableret spiller"-grænser.
const ONBOARDING_ESTABLISHED_TEAM_AGE_DAYS = 14;

function isEstablishedTeam(team) {
  if (!team?.created_at) return false;
  const ageMs = Date.now() - new Date(team.created_at).getTime();
  return ageMs > ONBOARDING_ESTABLISHED_TEAM_AGE_DAYS * 24 * 60 * 60 * 1000;
}

// GET /api/me/onboarding-progress — Onboarding v2 step-status for current manager.
//
// #2288 Slice A: de gamle trin "team_named" og "first_rider_owned" er completed
// fra START for enhver ny manager (auto-navngivet team, start-trup gives ved
// registrering), så de målte intet — kun first_bid_placed var en ægte handling.
// Erstattet med 4 handlinger manageren rent faktisk selv skal udføre:
//   1. first_bid_placed     — bud i en auktion (uændret, allerede ægte).
//   2. first_training_run   — mindst 1 række i training_day_runs MED
//                              executed_by='manager' (#3007: raden skrives også
//                              af 22:00-assistent-sweepen, executed_by='assistant',
//                              trainingSweep.js — uden dette filter stod trinnet
//                              som fuldført for ALLE hold samme aften uanset om
//                              manageren selv havde trykket "Træn i dag", så det
//                              målte ikke en spillerhandling. Verificeret på prod
//                              5/8: 180/180 hold "færdige" på den gamle any-executor-
//                              tælling, kun 97/180 havde nogensinde selv trænet).
//   3. first_squad_selected — mindst én MANUEL holdudtagelse (race_entries med
//                              is_auto_filled=false) — samme tabel/kolonne som
//                              RaceSelectionPanel/saveSelection skriver til
//                              (backend/lib/raceSelection.js, replace_race_selection-RPC).
//   4. board_plan_set       — board_profiles seedes AUTOMATISK ved sæson-start
//                              (economyEngine.processSeasonStart, alle 3 plan-typer,
//                              negotiation_status='pending'), så "findes en board_profiles-
//                              række" var altid sand. negotiation_status='completed'
//                              er HELLER IKKE nok (#5103): boardAutoAccept.js' cron
//                              sætter PRÆCIS samme status når bestyrelsen overtager
//                              planen efter fristen uden nogen spillerhandling — verificeret
//                              prod-mønster identisk med #3007 (trin 2): ~90% af hold stod
//                              "færdige" på trin 4 uden selv at have rørt bestyrelsen.
//                              Fix: kræv OGSÅ negotiated_at IS NOT NULL — kun sat af
//                              /board/sign (routes/api.js) og signMandate(signedVia='manager')
//                              (boardMandateMeeting.js, dual-write), ALDRIG af auto-accept
//                              (boardAutoAccept.js, boardMandateAutoAccept.js). Ingen
//                              backfill: historiske "færdige" rækker uden negotiated_at
//                              (skrevet før denne fix) forbliver som de er — trinnet kan
//                              derfor gå fra grønt til åbent igen for etablerede hold, hvilket
//                              er korrekt: de har rent faktisk aldrig selv forhandlet.
//
// #2439: `dismissed` er nu SERVER-persisteret (teams.onboarding_progress_
// dismissed_at) i stedet for det session-scopede sessionStorage-dismiss fra
// #1569 — et afvist-klik holder på tværs af enheder/sessions. `established`
// signalerer at frontend bør skjule kortet helt (uden at kræve et dismiss-klik)
// for hold der er forbi den normale onboarding-periode. Graceful degradation:
// mangler onboarding_progress_dismissed_at-kolonnen endnu (42703 via select *
// giver blot undefined, ingen fejl), opfører dismissed sig som "ikke dismisset".
router.get("/me/onboarding-progress", requireAuth, async (req, res) => {
  const teamId = req.team?.id;
  const emptySteps = [
    { key: "first_bid_placed", done: false },
    { key: "first_training_run", done: false },
    { key: "first_squad_selected", done: false },
    { key: "board_plan_set", done: false },
  ];
  if (!teamId) {
    return res.json({
      steps: emptySteps, completed_count: 0, total_count: emptySteps.length,
      dismissed: false, established: false,
    });
  }

  const [bidsRes, trainingRunsRes, squadSelectedRes, boardsRes, boardsAutoRes, mandateSign] = await Promise.all([
    supabase.from("auction_bids").select("id", { count: "exact", head: true }).eq("team_id", teamId),
    // #3007: executed_by='manager' — se kommentaren ovenfor. Uden dette filter
    // tælles også de rækker den kl. 22-assistent-sweep skriver, og trinnet
    // flipper til grønt af sig selv samme aften uden nogen spillerhandling.
    supabase.from("training_day_runs").select("team_id", { count: "exact", head: true }).eq("team_id", teamId).eq("executed_by", "manager"),
    // #2516: race_entries har INGEN id-kolonne (composite key race_id+rider_id+team_id)
    // — select("id") gav 42703 "column race_entries.id does not exist" (CYCLINGZONE-34).
    supabase.from("race_entries").select("race_id", { count: "exact", head: true }).eq("team_id", teamId).eq("is_auto_filled", false),
    // #5103: negotiated_at IS NOT NULL — se kommentaren ovenfor. Kun sat ved en
    // ægte spillerhandling, aldrig af auto-accept-cronen.
    supabase.from("board_profiles").select("id", { count: "exact", head: true })
      .eq("team_id", teamId).eq("negotiation_status", "completed").not("negotiated_at", "is", null),
    // #5103: samme filter, modsat fortegn — bruges KUN til at give frontend et
    // "bestyrelsen har allerede sat en plan"-signal (auto_set) mens trinnet
    // stadig står åbent, så opfordringen kan afvige fra "gå i gang"-teksten.
    supabase.from("board_profiles").select("id", { count: "exact", head: true })
      .eq("team_id", teamId).eq("negotiation_status", "completed").is("negotiated_at", null),
    // #5946/#6122: mandat-modellen 'on' — et underskrevet mandat tæller (kun
    // managerens egen underskrift som done). Kaster aldrig.
    loadMandateOnboardingSignal({ supabase, teamId }),
  ]);

  const boardPlanNegotiated = (boardsRes.count || 0) > 0 || mandateSign.signedByManager;
  const boardPlanAutoSet = !boardPlanNegotiated && (boardsAutoRes.count || 0) > 0
    || (!boardPlanNegotiated && mandateSign.signed);

  const steps = [
    { key: "first_bid_placed", done: (bidsRes.count || 0) > 0 },
    { key: "first_training_run", done: (trainingRunsRes.count || 0) > 0 },
    { key: "first_squad_selected", done: (squadSelectedRes.count || 0) > 0 },
    { key: "board_plan_set", done: boardPlanNegotiated, auto_set: boardPlanAutoSet },
  ];
  const completed_count = steps.filter(s => s.done).length;
  const dismissed = Boolean(req.team?.onboarding_progress_dismissed_at);
  const established = isEstablishedTeam(req.team);

  res.json({ steps, completed_count, total_count: steps.length, dismissed, established });
});

// POST /api/me/onboarding-progress/dismiss — #2439: persistér "afvist" SERVER-
// SIDE (teams.onboarding_progress_dismissed_at) så onboarding-progress-kortet
// forbliver væk på tværs af enheder/sessions efter ét klik på ×, i stedet for
// at genopstå ved næste nye fane/browser (det session-scopede sessionStorage-
// dismiss fra #1569, som var rod-årsagen til at kortet "spammede" etablerede
// spillere). Graceful degradation hvis migrationen ikke er anvendt endnu.
router.post("/me/onboarding-progress/dismiss", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const { error } = await supabase
    .from("teams")
    .update({ onboarding_progress_dismissed_at: new Date().toISOString() })
    .eq("id", req.team.id);
  if (error && error.code !== "42703") {
    captureException(error);
    return res.status(500).json({ error: error.message });
  }
  res.json({ ok: true });
});

// GET /api/training/today-status — letvægts-signal til Dashboard "Næste træk"
// (#2288 D2): har holdet kørt dagens trænings-tick allerede? Kun training_day_runs
// på (team_id, tick_date=København-i-dag) — ingen rider/condition/progress-joins
// (det tunge arbejde ligger i /api/training/me, som Dashboard IKKE skal betale for).
router.get("/training/today-status", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isDailyTrainingEnabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ enabled: false, ran_today: false });

    const todayDate = copenhagenDateString(new Date());
    // #4847: limit(1) frem for maybeSingle() — med loebsdags-noeglen kan holdet have
    // FLERE raekker paa samme tick_date (én pr. loebsdag), og maybeSingle() ville
    // svare 406 i praecis den tilstand flaget skal kunne flippes i.
    const { data, error } = await supabase
      .from("training_day_runs")
      .select("team_id")
      .eq("team_id", req.team.id)
      .eq("tick_date", todayDate)
      .limit(1);
    if (error) return res.status(500).json({ error: error.message });
    const ranToday = Array.isArray(data) && data.length > 0;

    // #4847: knappens aabne-tilstand. Flag off ⇒ feltet udelades helt (uaendret
    // kontrakt for Dashboardets "Naeste traek"). Flag on ⇒ frontend kan vise
    // PRAECIS hvorfor knappen er lukket i stedet for en tavs disabled knap.
    const raceDayTickOn = await isTrainingTickPerRaceDayEnabled(supabase, { isBetaTester });
    if (!raceDayTickOn) return res.json({ enabled: true, ran_today: ranToday });

    const windowOpen = trainingWindowOpen(new Date());
    let close = { closed: false, reason: "before_window", gameDays: [] };
    if (windowOpen) {
      const { data: season, error: seasonError } = await supabase
        .from("seasons").select("id").eq("status", "active").maybeSingle();
      if (seasonError) return res.status(500).json({ error: seasonError.message });
      close = season?.id
        ? await resolveDayCloseStatus({
          supabase, seasonId: season.id, now: new Date(),
          divisionId: req.team.league_division_id ?? null,
        })
        : { closed: false, reason: "no_active_season", gameDays: [] };
    }
    res.json({
      enabled: true,
      ran_today: ranToday,
      race_day_tick: true,
      day_closed: close.closed,
      day_close_reason: close.reason,
      // Samme transformation som de to andre forbrugere (se
      // teamGameDaysFromDayClose): division-loest hold ⇒ [null].
      game_days: teamGameDaysFromDayClose({
        teamDivisionId: req.team.league_division_id ?? null,
        gameDays: close.gameDays,
      }),
      opens_at_hour: TRAINING_SWEEP_FROM_HOUR,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/me/finance-forecast — slice 07g manager finance-forecast + risk-tier
//
// #7928 (ejer 4/12, W1) · Den sikre aftale, manageren får, hvis han ikke vælger
// sponsor til næste sæson (DEFAULT_RENEW_VARIANT). Prognosen og saesonskifte-
// previewet regner med samme tilbud, som Sponsorer -> Naeste saeson viser, i stedet
// for den gamle base+variabel-model. Kun naar hverken et pending valg eller den
// aktive kontrakt daekker naeste saeson. Best-effort: fejler opslaget, falder
// prognosen tilbage til den hidtidige model (null).
async function loadForecastDefaultContract({ teamId, currentSeasonNumber, activeContract, pendingContract }) {
  if (!Number.isInteger(currentSeasonNumber)) return null;
  const nextSeason = currentSeasonNumber + 1;
  if (pendingContract && pendingContract.start_season === nextSeason) return null;
  if (activeContract && Number(activeContract.expires_after_season) >= nextSeason) return null;
  try {
    const state = await getNegotiationState({ supabase, teamId, currentSeasonNumber });
    if (!state?.negotiable || state.immediate || state.upcomingSeasonNumber !== nextSeason) return null;
    // #7928 F1: samme pris som sæsonskiftets default-fornyelse (vindues-minimum,
    // #4860 D), ikke det levende tilbud. Ellers lover prognosen et hold i fremgang
    // en højere garanti, end det faktisk får, hvis det ikke vælger.
    const safe = await getDefaultRenewOffer({ supabase, teamId, newSeasonNumber: nextSeason });
    if (!safe || !Number.isFinite(Number(safe.guaranteedBase))) return null;
    const length = Number(safe.lengthSeasons) || 1;
    return {
      sponsor_name: safe.sponsorName ?? null,
      guaranteed_base: Number(safe.guaranteedBase),
      per_race_day_rate: Number(safe.perRaceDayRate) || 0,
      start_season: nextSeason,
      expires_after_season: nextSeason + length - 1,
      signed_division: null,
    };
  } catch (err) {
    captureException(err);
    return null;
  }
}

// Aggregerer alle inputs til pure-function computeFinanceForecast og returnerer
// projected sponsor/prize/salary/loan_interest + 🟢/🟡/🔴 risk-tier +
// warnings. Kaldes fra Dashboard og FinancePage.
router.get("/me/finance-forecast", requireAuth, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const teamId = req.team.id;

    const [
      teamRes,
      ridersRes,
      activeLoansRes,
      boardsRes,
      pulloutRes,
      activeSeasonRes,
      configsRes,
      facilitiesRes,
      staffRes,
      facilitiesEnabledStage,
      academyRiderCount,
    ] = await Promise.all([
      supabase
        .from("teams")
        .select("id, division, balance, sponsor_income")
        .eq("id", teamId)
        .single(),
      supabase
        // #3989: current_production_value er PÅKRÆVET — sæson 3+-lønprognosen
        // prissætter efter rytterens nuværende leverance (computeFrozenSalary),
        // ikke efter riders.salary og ikke efter markedsværdi. Uden kolonnen
        // falder hver rytter tavst tilbage på CONTRACT.BASE_VALUE_FALLBACK og
        // prognosen viser et velformet, plausibelt og forkert tal.
        .from("riders")
        .select("id, salary, prize_earnings_bonus, current_production_value, contract_end_season")
        .eq("team_id", teamId),
      supabase
        .from("loans")
        .select("amount_remaining, interest_rate")
        .eq("team_id", teamId)
        .eq("status", "active"),
      supabase
        .from("board_profiles")
        .select("budget_modifier, negotiation_status")
        .eq("team_id", teamId),
      supabase
        .from("board_consequences")
        .select("severity")
        .eq("team_id", teamId)
        .eq("layer", 5)
        .eq("status", "active"),
      supabase
        .from("seasons")
        .select("id, number")
        .eq("status", "active")
        .maybeSingle(),
      supabase.from("loan_config").select("debt_ceiling").eq("division", req.team.division),
      // #3236: forecastet skal medregne facilitets-upkeep + staff-løn — samme
      // kilder som economyEngine.chargeFacilityCosts (sæson-start-opkrævningen).
      supabase
        .from("team_facilities")
        .select("track, tier")
        .eq("team_id", teamId),
      supabase
        .from("team_staff")
        .select("salary")
        .eq("team_id", teamId)
        .eq("status", "active"),
      readFlagStage(supabase, "facilities_enabled"),
      getTeamAcademyCount(supabase, teamId),
    ]);

    if (teamRes.error) throw teamRes.error;
    const team = teamRes.data;
    if (!team) return res.status(404).json({ error: "Team not found" });

    const riders = ridersRes.data || [];
    const activeLoans = activeLoansRes.data || [];
    if (facilitiesRes.error) throw facilitiesRes.error;
    if (staffRes.error) throw staffRes.error;
    const facilityTracks = facilitiesRes.data || [];
    const activeStaffSalaries = staffRes.data || [];
    // #2357: samme runtime-gate (app_config "facilities_enabled") som
    // køb/ansæt-routerne + economyEngine's sæson-start-opkrævning
    // (defaultRunSeasonPayroll). Fail-safe null → false via evaluateFlagStage.
    const facilitiesEnabled = evaluateFlagStage(facilitiesEnabledStage);

    // Board-modifier = avg af completed plans (matcher economyEngine.processSeasonStart).
    // #1187: budget_modifier følger nu satisfaction LIVE pr. løbsweekend, så
    // forecastet afspejler altid den aktuelle modifier.
    const completedBoards = (boardsRes.data || []).filter(
      (b) => b.negotiation_status === "completed"
    );
    const liveBoardModifier =
      completedBoards.length > 0
        ? completedBoards.reduce((sum, b) => sum + (b.budget_modifier ?? 1.0), 0) /
          completedBoards.length
        : 1.0;

    // #805/#1187: board_test_mode fryser økonomi-effekten — processSeasonStart
    // udbetaler med modifier 1.0 i test-mode, så forecastet skal vise det samme
    // (satisfaction/modifier må gerne bevæge sig synligt på BoardPage).
    const forecastBoardTestMode = await isBoardTestModeActive(supabase);
    const boardModifier = forecastBoardTestMode ? 1.0 : liveBoardModifier;

    // Sponsor-pullout (lag 5) reducerer sponsor multiplikativt — én aktiv pullout
    // reducerer typisk med 10%. Tager den dybeste severity hvis flere er aktive.
    // Test-mode: processSeasonStart neutraliserer hele modifier-stakken → 1.0.
    const pulloutFactor = forecastBoardTestMode
      ? 1.0
      : (pulloutRes.data || []).length > 0
        ? Math.min(
            ...pulloutRes.data.map((row) => (row.severity || 1000) / 1000)
          )
        : 1.0;

    const totalDebt = activeLoans.reduce(
      (sum, l) => sum + (l.amount_remaining || 0),
      0
    );
    const debtCeiling = configsRes.data?.[0]?.debt_ceiling ?? null;
    const currentSeasonNumber = activeSeasonRes.data?.number ?? null;
    let lastSeasonStandings = [];
    let realizedSeasonPrize = 0;
    if (activeSeasonRes.data?.id) {
      const [standingsRes, prizeTxRes] = await Promise.all([
        supabase
          .from("season_standings")
          .select("team_id, division, rank_in_division, total_points")
          .eq("season_id", activeSeasonRes.data.id),
        // #981: realiseret præmie+bonus i indeværende sæson — gulv for prize-
        // estimatet i computeFinanceForecast. Samme type-filter som FinancePage's
        // præmie-kort ("prize" + "bonus"). Rækkeantal pr. hold pr. sæson er
        // bounded af antal løb — langt under PostgREST's 1000-cap.
        // pagination-safe: one team, one season, prize/bonus only — verified
        // max 305 rows per team across ALL types/seasons combined (#3331 audit).
        supabase
          .from("finance_transactions")
          .select("amount")
          .eq("team_id", teamId)
          .eq("season_id", activeSeasonRes.data.id)
          .in("type", ["prize", "bonus"]),
      ]);
      if (standingsRes.error) throw standingsRes.error;
      lastSeasonStandings = standingsRes.data || [];
      if (prizeTxRes.error) throw prizeTxRes.error;
      realizedSeasonPrize = (prizeTxRes.data || []).reduce(
        (sum, row) => sum + Math.max(0, row.amount || 0),
        0
      );
    }

    // 2026-05-21: seasonsAhead query-param (1-5, default 1). Returnerer multi-
    // sæson forecast med rolling-status-quo-estimat for sæson 2+. Backwards-
    // compat: når seasonsAhead=1, eksponerer vi forecasts[0]-felterne på root
    // så eksisterende FinanceForecastCard fortsat virker uden ændring.
    const seasonsAhead = Math.max(
      1,
      Math.min(5, Number.parseInt(req.query?.seasonsAhead ?? "1", 10) || 1)
    );
    // #2948: prognosen skal bruge kontrakt-grenen når en kontrakt findes —
    // ellers afviger den ~20 mio. samlet fra den faktiske udbetaling (#2926).
    const [forecastActiveContract, forecastPendingContract] = await Promise.all([
      getActiveContract({ supabase, teamId }),
      getPendingContract({ supabase, teamId }),
    ]);
    const forecastDefaultContract = await loadForecastDefaultContract({
      teamId,
      currentSeasonNumber,
      activeContract: forecastActiveContract,
      pendingContract: forecastPendingContract,
    });

    const multi = computeMultiSeasonForecast({
      team,
      boardModifier,
      pulloutFactor,
      riders,
      activeLoans,
      totalDebt,
      debtCeiling,
      currentSeasonNumber,
      lastSeasonStandings,
      realizedSeasonPrize,
      seasonsAhead,
      activeContract: forecastActiveContract,
      pendingContract: forecastPendingContract,
      defaultContract: forecastDefaultContract,
      // #3236: forecastet skal medregne upkeep + facilitets-/stab-udgifter +
      // akademi-drift (audit #3198, fund #1) — samme streams economyEngine
      // opkræver ved sæson-start.
      facilityTracks,
      activeStaffSalaries,
      academyRiderCount,
      facilitiesEnabled,
      // #4385: upkeep pr. seniorløbsdag når flaget er on (fail-safe off).
      upkeepPerRaceDay: await isUpkeepPerRaceDayEnabled(supabase),
      // #6936: upkeep, facilitets-upkeep og akademi-drift fjernet når on.
      noUpkeep: await isEconomyNoUpkeepEnabled(supabase),
    });

    // Backward-compat: spred det første (præcise) forecast på root.
    const first = multi.forecasts[0] || {};
    res.json({ ...first, ...multi });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/finance/season-switch-preview — #4011 sæsonskifte-afregningen
// (Finance-siden, sektion "C" — kvitterings-flow + løn-tabel pr. rytter).
//
// LÆS-KUN. Ingen mutationer, ingen migrationer. Leverer:
//   (a) S2 — REALISEREDE kildetal fra indeværende sæsons finance_transactions
//       (samme aggregeringsprincip som seasonFinanceReport.js's donut,
//       aggregateS2RealizedSources i seasonSwitchPreview.js).
//   (b) S3 — projektion pr. kilde. Genbruger computeFinanceForecast (SAMME
//       pure function som /me/finance-forecast) med target = næste sæson —
//       ingen selvstændig kopi af forecast-formlen.
//   (c) settlement — den ordnede kvittering (books close → sponsor base →
//       upkeep → stab/faciliteter → akademi → løn-regelskifte → slutbalance),
//       udelukkende opsummering af (b)'s felter.
//   (d) riders — pr.-rytter {contract_salary, s3_salary_projection}, samme
//       computeFrozenSalary-kald som salaryRecompute3645.mjs (cutover-
//       værktøjet) og financeForecast.js's S3-gren bruger.
router.get("/finance/season-switch-preview", requireAuth, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const teamId = req.team.id;

    const [
      teamRes,
      ridersRes,
      activeLoansRes,
      boardsRes,
      pulloutRes,
      activeSeasonRes,
      configsRes,
      facilitiesRes,
      staffRes,
      facilitiesEnabledStage,
      academyRiderCount,
    ] = await Promise.all([
      supabase.from("teams").select("id, division, balance, sponsor_income").eq("id", teamId).single(),
      // #3989: current_production_value + salary — samme to felter S3-lønnen
      // (computeFrozenSalary) og S2-kontraktlønnen udledes af.
      // pagination-safe: one team's own roster, bounded by squad cap (<40)
      supabase
        .from("riders")
        .select("id, firstname, lastname, salary, prize_earnings_bonus, current_production_value, contract_end_season")
        .eq("team_id", teamId)
        .or("is_retired.is.null,is_retired.eq.false"),
      supabase.from("loans").select("amount_remaining, interest_rate").eq("team_id", teamId).eq("status", "active"),
      supabase.from("board_profiles").select("budget_modifier, negotiation_status").eq("team_id", teamId),
      supabase
        .from("board_consequences")
        .select("severity")
        .eq("team_id", teamId)
        .eq("layer", 5)
        .eq("status", "active"),
      supabase.from("seasons").select("id, number").eq("status", "active").maybeSingle(),
      supabase.from("loan_config").select("debt_ceiling").eq("division", req.team.division),
      supabase.from("team_facilities").select("track, tier").eq("team_id", teamId),
      supabase.from("team_staff").select("salary").eq("team_id", teamId).eq("status", "active"),
      readFlagStage(supabase, "facilities_enabled"),
      getTeamAcademyCount(supabase, teamId),
    ]);

    if (teamRes.error) throw teamRes.error;
    const team = teamRes.data;
    if (!team) return res.status(404).json({ error: "Team not found" });
    if (ridersRes.error) throw ridersRes.error;
    if (activeLoansRes.error) throw activeLoansRes.error;
    if (facilitiesRes.error) throw facilitiesRes.error;
    if (staffRes.error) throw staffRes.error;

    const riders = ridersRes.data || [];
    const activeLoans = activeLoansRes.data || [];
    const facilityTracks = facilitiesRes.data || [];
    const activeStaffSalaries = staffRes.data || [];
    const facilitiesEnabled = evaluateFlagStage(facilitiesEnabledStage);

    const completedBoards = (boardsRes.data || []).filter((b) => b.negotiation_status === "completed");
    const liveBoardModifier =
      completedBoards.length > 0
        ? completedBoards.reduce((sum, b) => sum + (b.budget_modifier ?? 1.0), 0) / completedBoards.length
        : 1.0;
    const seasonSwitchBoardTestMode = await isBoardTestModeActive(supabase);
    const boardModifier = seasonSwitchBoardTestMode ? 1.0 : liveBoardModifier;
    const pulloutFactor = seasonSwitchBoardTestMode
      ? 1.0
      : (pulloutRes.data || []).length > 0
        ? Math.min(...pulloutRes.data.map((row) => (row.severity || 1000) / 1000))
        : 1.0;

    const totalDebt = activeLoans.reduce((sum, l) => sum + (l.amount_remaining || 0), 0);
    const debtCeiling = configsRes.data?.[0]?.debt_ceiling ?? null;
    const currentSeasonNumber = activeSeasonRes.data?.number ?? null;

    let lastSeasonStandings = [];
    let realizedSeasonPrize = 0;
    let seasonTransactions = [];
    if (activeSeasonRes.data?.id) {
      const [standingsRes, txRes] = await Promise.all([
        supabase
          .from("season_standings")
          .select("team_id, division, rank_in_division, total_points")
          .eq("season_id", activeSeasonRes.data.id),
        // #4011 (a): S2's REALISEREDE kildetal — hele sæsonens transaktioner for
        // dette hold, samme pre-filtered pattern som finance-report-routen
        // ovenfor.
        // pagination-safe: one team, one season, all transaction types — same
        // query shape as the finance-report route above, verified max 236 rows
        // repo-wide (#3331 audit, 2026-08-05).
        supabase
          .from("finance_transactions")
          .select("type, amount, reason_code, metadata")
          .eq("team_id", teamId)
          .eq("season_id", activeSeasonRes.data.id),
      ]);
      if (standingsRes.error) throw standingsRes.error;
      lastSeasonStandings = standingsRes.data || [];
      if (txRes.error) throw txRes.error;
      seasonTransactions = txRes.data || [];
      realizedSeasonPrize = seasonTransactions
        .filter((r) => r.reason_code === FINANCE_REASON.RACE_PRIZE_PAYOUT || r.reason_code === FINANCE_REASON.SEASON_END_DIVISION_BONUS)
        .reduce((sum, row) => sum + Math.max(0, row.amount || 0), 0);
    }

    const [activeContract, pendingContract] = await Promise.all([
      getActiveContract({ supabase, teamId }),
      getPendingContract({ supabase, teamId }),
    ]);
    const defaultContract = await loadForecastDefaultContract({
      teamId, currentSeasonNumber, activeContract, pendingContract,
    });

    // (b) S3-projektion — SAMME pure function som /me/finance-forecast,
    // target = næste sæson. Ingen ny formel.
    const s3 = computeFinanceForecast({
      team,
      boardModifier,
      pulloutFactor,
      riders,
      activeLoans,
      totalDebt,
      debtCeiling,
      currentSeasonNumber,
      lastSeasonStandings,
      realizedSeasonPrize,
      activeContract,
      pendingContract,
      defaultContract,
      facilityTracks,
      activeStaffSalaries,
      academyRiderCount,
      facilitiesEnabled,
      // #4385: med flaget on trækkes intet fladt upkeep ved skiftet.
      upkeepPerRaceDay: await isUpkeepPerRaceDayEnabled(supabase),
      // #6936: kvitteringen viser ingen upkeep-/drift-trin når on.
      noUpkeep: await isEconomyNoUpkeepEnabled(supabase),
    });

    const preview = buildSeasonSwitchPreview({
      transactions: seasonTransactions,
      riders,
      startingBalance: team.balance,
      s3,
    });

    // #7928 (W1): sæson-kolonnens sponsorbeløb delt i kontrakt + bestyrelsens
    // tillæg, så S2 og S3 står med samme to linjer.
    const s2BoardEffect = summarizeBoardSponsorEffect(
      seasonTransactions.filter((r) => r.type === "sponsor"),
      currentSeasonNumber,
    );

    res.json({
      season: {
        current_number: currentSeasonNumber,
        next_number: Number.isInteger(currentSeasonNumber) ? currentSeasonNumber + 1 : null,
      },
      ...preview,
      s2: preview.s2 ? { ...preview.s2, sponsor_board_effect: s2BoardEffect } : preview.s2,
    });
  } catch (e) {
    // catch-ok: captureApiRouteError calls captureException internally (line 446)
    // — the swallowed-catch guard's text-scan can't see through the wrapper.
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/teams/:teamId/finance-report — slice 07h sæson-finansrapport
//
// Auth-gate: team-owner ELLER admin. Læs-kun reproduktion af given sæson.
// Privatliv: hver requester ser KUN ét hold (sit eget eller — for admin —
// det specifikke teamId i URL'en). Ingen cross-team aggregering.
router.get("/teams/:teamId/finance-report", requireAuth, async (req, res) => {
  try {
    const { teamId } = req.params;
    const { seasonId } = req.query;
    if (!seasonId) return res.status(400).json({ error: "seasonId is required" });

    // Auth-gate: er requester team-owner eller admin?
    const isOwner = req.team?.id === teamId;
    let isAdmin = false;
    if (!isOwner) {
      const { data: u } = await supabase
        .from("users")
        .select("role")
        .eq("id", req.user.id)
        .single();
      isAdmin = u?.role === "admin";
    }
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const [teamRes, seasonRes, txRes, loansRes, prizeSeasonRes, prizeAllTimeRes] = await Promise.all([
      supabase
        .from("teams")
        .select("id, name, division, balance, sponsor_income")
        .eq("id", teamId)
        .single(),
      supabase
        .from("seasons")
        .select("id, number, status, start_date, end_date")
        .eq("id", seasonId)
        .single(),
      // pagination-safe: one team, one season, all transaction types —
      // verified max 236 rows repo-wide (#3331 audit, 2026-08-05); a season
      // is a bounded-length ledger window (race days + weekly charges), so
      // this doesn't grow unboundedly with total game history like the
      // ALL-time-per-team count does (verified max 305 there).
      supabase
        .from("finance_transactions")
        .select("id, type, amount, description, reason_code, metadata, created_at")
        .eq("team_id", teamId)
        .eq("season_id", seasonId)
        .order("created_at", { ascending: false }),
      supabase
        .from("loans")
        // #2304: accrued_interest medsendes så UI kan vise "påløbet rente"
        // pr. lån uden en ekstra roundtrip.
        .select("id, loan_type, principal, amount_remaining, interest_rate, seasons_remaining, status, accrued_interest")
        .eq("team_id", teamId)
        .eq("status", "active"),
      // #2305: sæson-scoped præmieliste til Oversigt-kortet (server-side, med
      // løbsnavn embedded via FK så klienten slipper for et ekstra opslag).
      // pagination-safe: one team, one season, prize/bonus only — a subset of
      // the already-verified 236-row per-team-per-season max (#3331 audit).
      // #3808: default-orden er dato (nyeste først), IKKE beløb — matcher
      // Historik-fanens rækkefølge (samme "hvad forventer en pengeliste"-
      // konvention). Klienten sorterer videre lokalt via SortableTh/useTableSort,
      // så dette er blot den korrekte ufiltrerede default.
      supabase
        .from("finance_transactions")
        .select("id, amount, race_id, description, created_at, race:race_id(name)")
        .eq("team_id", teamId)
        .eq("season_id", seasonId)
        .in("type", ["prize", "bonus"])
        .order("created_at", { ascending: false }),
      // #2305: all-time-sum — henter KUN amount-kolonnen og summerer server-side.
      // pagination-safe: one team, prize/bonus only, ALL seasons — verified
      // max 55 rows repo-wide (#3331 audit, 2026-08-05).
      supabase
        .from("finance_transactions")
        .select("amount")
        .eq("team_id", teamId)
        .in("type", ["prize", "bonus"]),
    ]);

    if (teamRes.error || !teamRes.data) {
      return res.status(404).json({ error: "Team not found" });
    }
    if (seasonRes.error || !seasonRes.data) {
      return res.status(404).json({ error: "Season not found" });
    }
    // #1840-postmortem: Supabase-fejl returnerer { data: null, error } uden at
    // reject — behandl som hård fejl i stedet for tavst tomt "|| []"-resultat.
    if (txRes.error || loansRes.error || prizeSeasonRes.error || prizeAllTimeRes.error) {
      const dbError = txRes.error || loansRes.error || prizeSeasonRes.error || prizeAllTimeRes.error;
      throw new Error(`finance-report query failed: ${dbError.message}`);
    }

    const report = buildSeasonFinanceReport({
      transactions: txRes.data || [],
      loans: loansRes.data || [],
    });

    res.json({
      team: { id: teamRes.data.id, name: teamRes.data.name, division: teamRes.data.division },
      season: seasonRes.data,
      ...report,
      // #2305: præmie-resumé til Finance → Oversigt-kortet.
      prizes: summarizePrizes(prizeSeasonRes.data, prizeAllTimeRes.data),
      // Sponsor-modifier-kurve: tilgængelig fra sæson 2 når board_plan_snapshots
      // er populeret. Vi returnerer eksplicit null så frontend kan vise
      // "Tilgængelig fra sæson 2" frem for at tro vi glemte den.
      sponsor_modifier_curve: null,
      viewer: { is_admin: isAdmin, is_owner: isOwner },
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// ── Admin: Seasons & Races ────────────────────────────────────────────────────

// POST /api/admin/finalize-expired-auctions — admin bulk finalizer via shared logic
router.post("/admin/finalize-expired-auctions", requireAdmin, adminWriteLimiter, async (req, res) => {
  const results = await finalizeExpiredAuctionsShared({
    supabase,
    notifyTeamOwner,
    logActivity,
    awardXP: awardTeamOwnerXP,
    now: new Date(),
  });

  res.json({
    finalized: results.filter(result => result.ok).length,
    results,
  });
});

// GET /api/admin/auctions/active — list active+extended auktioner med rytter+sælger
router.get("/admin/auctions/active", requireAdmin, async (req, res) => {
  const { data, error } = await supabase
    .from("auctions")
    .select(
      "id, current_price, current_bidder_id, calculated_end, status, seller_team_id, is_flash, is_guaranteed_sale, " +
      "rider:rider_id(id, firstname, lastname, market_value), " +
      "seller:seller_team_id(id, name)"
    )
    .in("status", ["active", "extended"])
    .order("calculated_end", { ascending: true });

  if (error) return res.status(500).json({ error: error.message });

  // Tæl unikke bidders pr. auktion via separat query (Supabase nested aggregation er begrænset).
  const auctionIds = (data || []).map(a => a.id);
  let bidCounts = {};
  if (auctionIds.length > 0) {
    const { data: bids } = await supabase
      .from("auction_bids")
      .select("auction_id, team_id")
      .in("auction_id", auctionIds);
    bidCounts = (bids || []).reduce((acc, b) => {
      acc[b.auction_id] = acc[b.auction_id] || new Set();
      acc[b.auction_id].add(b.team_id);
      return acc;
    }, {});
  }

  const enriched = (data || []).map(a => ({
    ...a,
    unique_bidder_count: bidCounts[a.id] ? bidCounts[a.id].size : 0,
  }));

  res.json({ auctions: enriched });
});

// GET /api/admin/rider-valuation-preview — #1101 SHADOW: sammenlign gammel
// (uci-afledt market_value) med ny data-drevet base_value for hele populationen,
// så ejer kan godkende fordelingen FØR cutover. Beregner live fra modellen, så
// fladen virker uafhængigt af om backfill er kørt. Påvirker intet i økonomien.
router.get("/admin/rider-valuation-preview", requireAdmin, async (req, res) => {
  if (!VALUATION_MODEL) {
    return res.status(503).json({ error: "Valuation model not fitted yet" });
  }
  const asOf = VALUATION_MODEL.fitted_at;

  const [riders, abilities] = await Promise.all([
    fetchAllRows(() => supabase
      .from("riders")
      // #3345: valuation_type med — predictBaseValue nedenfor læser den FØR
      // primary_type (frosset værdisætning, se riderValuation.js).
      .select("id, firstname, lastname, primary_type, valuation_type, base_value, market_value, prize_earnings_bonus, nationality_code, pcm_id, is_retired")
      .order("id")),
    fetchAllRows(() => supabase
      .from("rider_derived_abilities")
      .select("*")
      .order("rider_id")),
  ]);
  const abilityByRider = new Map(abilities.map((a) => [a.rider_id, a]));

  const rows = [];
  for (const r of riders) {
    if (r.is_retired) continue;
    const ab = abilityByRider.get(r.id);
    const newValue = predictBaseValue(r, ab, VALUATION_MODEL, { asOf });
    if (newValue == null) continue;
    const oldValue = calculateRiderMarketValue(r);
    rows.push({
      id: r.id,
      name: `${r.firstname} ${r.lastname}`,
      nationality_code: r.nationality_code,
      is_fictional: r.pcm_id == null,
      specialty: riderSpecialty(ab),
      overall: riderOverall(ab, VALUATION_MODEL),
      old_value: oldValue,
      new_value: newValue,
      delta: newValue - oldValue,
      pct: oldValue > 0 ? Math.round(((newValue - oldValue) / oldValue) * 100) : null,
    });
  }

  const pctile = (arr, p) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  };
  const olds = rows.map((r) => r.old_value);
  const news = rows.map((r) => r.new_value);
  const distribution = {
    count: rows.length,
    old: { p10: pctile(olds, 0.1), median: pctile(olds, 0.5), p90: pctile(olds, 0.9), max: olds.length ? Math.max(...olds) : null },
    new: { p10: pctile(news, 0.1), median: pctile(news, 0.5), p90: pctile(news, 0.9), max: news.length ? Math.max(...news) : null },
  };

  // Koefficient-aflæsning (standardiseret) sorteret efter styrke — "hvad
  // betaler managers for". Kun ability-features har en label-nøgle frontend-side.
  const coefficients = (VALUATION_MODEL.feature_keys || [])
    .map((k) => ({ key: k, weight: VALUATION_MODEL.coef?.[k] ?? 0, is_ability: ABILITY_KEYS.includes(k) }))
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  res.json({
    model: {
      fitted_at: VALUATION_MODEL.fitted_at,
      n_train: VALUATION_MODEL.n_train,
      lambda: VALUATION_MODEL.lambda,
      cv_r2: VALUATION_MODEL.cv_r2,
      train_r2: VALUATION_MODEL.train_r2,
      convexity_exponent: VALUATION_MODEL.convexity_exponent,
      floor: VALUATION_MODEL.floor,
    },
    coefficients,
    distribution,
    riders: rows,
  });
});

// GET /api/admin/rider-valuation-preview-v4 — #2428 SLICE 1 SHADOW: sammenlign
// nuværende v3 (predictBaseValue) med den nye karriere-NPV-model v4
// (predictBaseValueV4, Kontrakt 3) for hele populationen. READ-ONLY, ingen
// DB-skrivning, ingen migration. Rører intet i økonomien. Degraderer til 503
// hvis modellen endnu ikke er fittet (getValuationModel() = null).
// #5443: modellen er app_config-valget, ikke en JSON indlæst ved boot.
router.get("/admin/rider-valuation-preview-v4", requireAdmin, async (req, res) => {
  const valuationModel = await getValuationModel();
  if (!valuationModel) {
    return res.status(503).json({ error: "v4-model ikke fittet endnu" });
  }

  try {
    const { data: activeSeason } = await supabase
      .from("seasons")
      .select("number")
      .eq("status", "active")
      .maybeSingle();
    const seasonNumber = activeSeason?.number ?? null;

    const [riders, abilities, potentialeRows] = await Promise.all([
      fetchAllRows(() => supabase
        .from("riders")
        // #3345: valuation_type med — predictBaseValue/predictBaseValueV4 nedenfor
        // læser den FØR primary_type (frosset værdisætning, se riderValuation.js).
        .select("id, firstname, lastname, primary_type, valuation_type, birthdate, nationality_code, is_retired")
        .order("id")),
      fetchAllRows(() => supabase
        .from("rider_derived_abilities")
        .select("*")
        .order("rider_id")),
      // #1162: potentiale er skjult og læses i en SEPARAT smal, whitelistet select
      // (id, potentiale, birthdate, team_id) — brugt KUN server-side til v4-NPV'ens
      // karriere-fremskrivning (predictBaseValueV4), forlader aldrig responset (samme
      // mønster som akademi-intake). Admin-only route (requireAdmin), service_role.
      fetchAllRows(() => supabase
        .from("riders")
        .select("id, potentiale, birthdate, team_id")
        .order("id")),
    ]);
    const abilityByRider = new Map(abilities.map((a) => [a.rider_id, a]));
    const potentialeByRider = new Map(potentialeRows.map((p) => [p.id, p.potentiale]));

    // type -> { n, v3: number[], v4: number[] } — population-fordeling pr. type
    // (bruges til type_economy nedenfor; n tælles uanset om v3/v4 kunne beregnes).
    const byType = new Map();
    const rows = [];

    for (const r of riders) {
      if (r.is_retired) continue;
      const ab = abilityByRider.get(r.id);
      if (!ab) continue;

      const type = r.primary_type ?? riderSpecialty(ab);
      const age = seasonNumber != null ? ageForSeason(r.birthdate, seasonNumber) : null;

      const v3Value = predictBaseValue(r, ab, VALUATION_MODEL);
      let v4Value = null;
      if (age != null) {
        try {
          // #5497: predictBaseValue, ikke predictBaseValueV4 — for v4/v5 er det
          // samme kald (dispatch på version 4 + fit), for v6 den typefri pris på
          // det trin app_config står på, præcis som rytterkortet og databasen.
          v4Value = predictBaseValue({ ...r, potentiale: potentialeByRider.get(r.id), age }, ab, valuationModel);
        } catch (err) {
          // Én dårlig rytterrække (fx manglende potentiale) må ikke vælte hele
          // shadow-preview'et — degradér til null for den ene rytter og log.
          captureException(err);
          v4Value = null;
        }
      }
      if (v3Value == null && v4Value == null) continue;

      if (type) {
        if (!byType.has(type)) byType.set(type, { n: 0, v3: [], v4: [] });
        const bucket = byType.get(type);
        bucket.n += 1;
        if (v3Value != null) bucket.v3.push(v3Value);
        if (v4Value != null) bucket.v4.push(v4Value);
      }

      rows.push({
        id: r.id,
        name: `${r.firstname} ${r.lastname}`,
        nationality_code: r.nationality_code,
        type,
        overall: riderOverall(ab, VALUATION_MODEL),
        age,
        v3_value: v3Value,
        v4_value: v4Value,
        delta: v3Value != null && v4Value != null ? v4Value - v3Value : null,
        pct: v3Value > 0 && v4Value != null ? Math.round(((v4Value - v3Value) / v3Value) * 100) : null,
      });
    }

    const pctile = (arr, p) => {
      if (!arr.length) return null;
      const s = [...arr].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.floor(p * s.length))];
    };
    const v3s = rows.map((r) => r.v3_value).filter((v) => v != null);
    const v4s = rows.map((r) => r.v4_value).filter((v) => v != null);
    const distribution = {
      count: rows.length,
      v3: { p10: pctile(v3s, 0.1), median: pctile(v3s, 0.5), p90: pctile(v3s, 0.9), max: v3s.length ? Math.max(...v3s) : null },
      v4: { p10: pctile(v4s, 0.1), median: pctile(v4s, 0.5), p90: pctile(v4s, 0.9), max: v4s.length ? Math.max(...v4s) : null },
    };

    // type_economy: v3_offset fra den fittede v3-model + v4-fordeling (median/p90)
    // beregnet over den ægte population — kontraktens sim_median_prize/sim_p90_prize
    // udfyldes KUN hvis fit-scriptet en dag begynder at persistere sim-stats direkte
    // i riderValuationModelV4.json (Kontrakt 2 har ingen sådan felt i dag); ellers
    // forbliver de null og v4-fordelingen pr. type er den ærlige erstatning.
    const typeEconomy = RIDER_TYPE_KEYS.map((type) => {
      const bucket = byType.get(type) || { n: 0, v3: [], v4: [] };
      return {
        type,
        v3_offset: VALUATION_MODEL?.offset?.[type] ?? null,
        sim_median_prize: valuationModel.type_stats?.[type]?.median_prize ?? null,
        sim_p90_prize: valuationModel.type_stats?.[type]?.p90_prize ?? null,
        n: bucket.n,
        v4_median_value: pctile(bucket.v4, 0.5),
        v4_p90_value: pctile(bucket.v4, 0.9),
      };
    });

    res.json({
      v3_model: {
        version: 3,
        fitted_at: VALUATION_MODEL?.fitted_at ?? null,
        n_train: VALUATION_MODEL?.n_train ?? null,
        alpha: VALUATION_MODEL?.alpha ?? null,
        convexity_exponent: VALUATION_MODEL?.convexity_exponent ?? null,
      },
      v4_model: {
        // #5443: modellen kommer nu fra app_config-valget, så versionen skal
        // læses af den — ikke stå hardkodet. Ejeren bruger netop denne flade
        // til at se HVILKEN model der er i spil, og et fast "4" ville lyve om
        // det i samme objekt som resten af felterne fortæller sandheden.
        version: Number(valuationModel.version) || 4,
        model_id: valuationModel.model_id ?? null,
        fitted_at: valuationModel.fitted_at ?? null,
        method: valuationModel.method ?? null,
        sim_run_id: valuationModel.sim_run_id ?? null,
        K: valuationModel.K ?? null,
        season_id: valuationModel.season_id ?? null,
        discount: valuationModel.discount ?? null,
        horizon_model: valuationModel.horizon_model ?? null,
        fit: valuationModel.fit ?? null,
        scale: valuationModel.scale ?? null,
      },
      type_economy: typeEconomy,
      distribution,
      riders: rows,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/fictional-rider-preview — read-only preview af de 800 fiktive
// relaunch-ryttere kørt gennem hele værdi-kæden. Rører INTET i DB. (#1364-enabler)
router.get("/admin/fictional-rider-preview", requireAdmin, async (req, res) => {
  if (!VALUATION_MODEL) return res.status(503).json({ error: "Valuation model not fitted yet" });
  try {
    const { riders } = buildFictionalPopulationPreview({
      baseline: RIDER_TYPES_BASELINE,
      model: VALUATION_MODEL,
    });
    const values = riders.map((r) => r.base_value).sort((a, b) => a - b);
    const pctile = (p) => (values.length ? values[Math.min(values.length - 1, Math.floor(p * values.length))] : null);
    res.json({
      count: riders.length,
      distribution: { p10: pctile(0.1), median: pctile(0.5), p90: pctile(0.9), max: values.length ? values[values.length - 1] : null },
      riders,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/auctions/:id/cancel — annuller aktiv auktion
router.post("/admin/auctions/:id/cancel", requireAdmin, adminWriteLimiter, async (req, res) => {
  const result = await cancelAuctionByAdmin({
    supabase,
    auctionId: req.params.id,
    adminUserId: req.user.id,
    notifyTeamOwner,
    logActivity,
    now: new Date(),
  });

  if (!result.ok) {
    if (result.code === "not_found") return res.status(404).json({ error: "Auktion ikke fundet" });
    if (result.code === "not_cancellable") {
      return res.status(409).json({ error: `Auktionen kan ikke annulleres (status: ${result.status})` });
    }
    if (result.code === "race_lost") {
      return res.status(409).json({ error: "Auktionen blev afsluttet samtidig — prøv at genindlæse" });
    }
    return res.status(500).json({ error: "Cancel fejlede" });
  }
  await safeResumePausedListingsForAuctionId(supabase, req.params.id); // #4211

  res.json({
    success: true,
    bidder_count: result.bidder_count,
    rider_name: result.rider_name,
    message: `Auktion annulleret. ${result.bidder_count} budgivere notificeret.`,
  });
});

// POST /api/admin/riders/:id/delete-with-cleanup — #3594: den ENESTE sikre
// sletnings-sti for en defekt rytter. Annullerer først alle aktive/udvidede
// auktioner på rytteren (samme logik + notifikationer som
// /admin/auctions/:id/cancel ovenfor), afviser sletningen hvis en
// annullering fejler, rydder rider_watchlist, og sletter til sidst
// rytter-rækken. Erstatter rå SQL-sletning af defekte ryttere — root cause
// for at ramte budgivere ikke fik besked ved 9/8-oprydningen.
router.post("/admin/riders/:id/delete-with-cleanup", requireAdmin, adminWriteLimiter, async (req, res) => {
  const result = await deleteRiderWithCleanup({
    supabase,
    riderId: req.params.id,
    adminUserId: req.user.id,
    notifyTeamOwner,
    logActivity,
    now: new Date(),
  });

  if (!result.ok) {
    if (result.code === "not_found") return res.status(404).json({ error: "Rytter ikke fundet" });
    if (result.code === "missing_rider_id") return res.status(400).json({ error: "Rytter-id mangler" });
    if (result.code === "auction_cancel_failed") {
      return res.status(409).json({
        error: "Kan ikke slette rytteren — en aktiv auktion kunne ikke annulleres.",
        detail: result.detail,
      });
    }
    return res.status(500).json({ error: "Sletning fejlede" });
  }

  res.json({
    success: true,
    rider_name: result.rider_name,
    cancelled_auctions: result.cancelled_auctions,
    message: `Rytter slettet. ${result.cancelled_auctions} auktion(er) annulleret og budgivere notificeret.`,
  });
});

// POST /api/admin/transfers/offers/:id/cancel — admin annullerer en indgået transfer-handel (window_pending)
router.post("/admin/transfers/offers/:id/cancel", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const { data: offer, error: fetchErr } = await supabase
      .from("transfer_offers")
      .select("id, rider_id, seller_team_id, buyer_team_id, offer_amount, counter_amount, status, buyer_confirmed, seller_confirmed, rider:rider_id(id, firstname, lastname)")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!offer) return res.status(404).json({ error: "Handel ikke fundet" });

    const isBothConfirmed = offer.buyer_confirmed && offer.seller_confirmed;
    if (offer.status !== "window_pending" && !isBothConfirmed) {
      return res.status(409).json({ error: `Handlen kan ikke annulleres fra status: ${offer.status}` });
    }

    await supabase.from("transfer_offers").update({ status: "withdrawn" }).eq("id", offer.id);

    const riderName = offer.rider ? `${offer.rider.firstname} ${offer.rider.lastname}` : "unknown rider";
    const price = offer.counter_amount || offer.offer_amount;
    const cancelPayload = transferNotif.buildAdminTransferCancelledNotification({ riderName, reason });

    await Promise.allSettled([
      notifyTeamOwnerBuilt(offer.buyer_team_id, cancelPayload, offer.id),
      notifyTeamOwnerBuilt(offer.seller_team_id, cancelPayload, offer.id),
    ]);

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.TRANSFER_OFFER_ADMIN_CANCEL,
      description: `Transfer-handel annulleret: ${riderName}, ${price?.toLocaleString()} CZ$ (status: ${offer.status})${reason ? ` — ${reason}` : ""}`,
      target_rider_id: offer.rider_id,
      meta: { offer_id: offer.id, seller_team_id: offer.seller_team_id, buyer_team_id: offer.buyer_team_id, price, reason: reason || null },
    });

    res.json({ success: true, rider_name: riderName, message: `Handel annulleret: ${riderName}` });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/transfers/swaps/:id/cancel — admin annullerer en indgået byttehandel (window_pending)
router.post("/admin/transfers/swaps/:id/cancel", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const { data: swap, error: fetchErr } = await supabase
      .from("swap_offers")
      .select("id, offered_rider_id, requested_rider_id, proposing_team_id, receiving_team_id, status, proposing_confirmed, receiving_confirmed, offered:offered_rider_id(id, firstname, lastname), requested:requested_rider_id(id, firstname, lastname)")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!swap) return res.status(404).json({ error: "Byttehandel ikke fundet" });

    const isBothConfirmed = swap.proposing_confirmed && swap.receiving_confirmed;
    if (swap.status !== "window_pending" && !isBothConfirmed) {
      return res.status(409).json({ error: `Byttehandlen kan ikke annulleres fra status: ${swap.status}` });
    }

    await supabase.from("swap_offers").update({ status: "withdrawn" }).eq("id", swap.id);

    const offeredName = swap.offered ? `${swap.offered.firstname} ${swap.offered.lastname}` : "unknown rider";
    const requestedName = swap.requested ? `${swap.requested.firstname} ${swap.requested.lastname}` : "unknown rider";
    const swapCancelPayload = transferNotif.buildAdminSwapCancelledNotification({ offeredName, requestedName, reason });

    await Promise.allSettled([
      notifyTeamOwnerBuilt(swap.proposing_team_id, swapCancelPayload, swap.id),
      notifyTeamOwnerBuilt(swap.receiving_team_id, swapCancelPayload, swap.id),
    ]);

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.SWAP_OFFER_ADMIN_CANCEL,
      description: `Byttehandel annulleret: ${offeredName} ↔ ${requestedName} (status: ${swap.status})${reason ? ` — ${reason}` : ""}`,
      target_rider_id: swap.offered_rider_id,
      meta: { swap_id: swap.id, proposing_team_id: swap.proposing_team_id, receiving_team_id: swap.receiving_team_id, reason: reason || null },
    });

    res.json({ success: true, offered_name: offeredName, requested_name: requestedName, message: `Byttehandel annulleret: ${offeredName} ↔ ${requestedName}` });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/seasons", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const number = Number.parseInt(req.body.number, 10);
    const raceDaysTotal = Number.parseInt(req.body.race_days_total ?? 60, 10);

    if (!Number.isInteger(number) || number < 1) {
      return res.status(400).json({ error: "Ugyldigt sæsonnummer" });
    }

    if (!Number.isInteger(raceDaysTotal) || raceDaysTotal < 1) {
      return res.status(400).json({ error: "race_days_total skal være mindst 1" });
    }

    const { data: existingSeason, error: existingError } = await supabase
      .from("seasons")
      .select("id")
      .eq("number", number)
      .maybeSingle();
    if (existingError) return res.status(500).json({ error: existingError.message });
    if (existingSeason) return res.status(409).json({ error: "Sæsonnummer findes allerede" });

    const { data: createdSeason, error: createError } = await supabase
      .from("seasons")
      .insert({
        id: computeSeasonUuid(number),
        number,
        race_days_total: raceDaysTotal,
        status: "upcoming",
      })
      .select("*")
      .single();
    if (createError) return res.status(500).json({ error: createError.message });

    res.status(201).json(createdSeason);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/seasons/:id/start", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const seasonId = req.params.id;
    const today = new Date().toISOString().slice(0, 10);

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("*")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });
    if (season.status !== "upcoming") {
      return res.status(400).json({ error: "Kun kommende sæsoner kan startes" });
    }

    const { count: activeCount, error: activeError } = await supabase
      .from("seasons")
      .select("id", { count: "exact", head: true })
      .eq("status", "active");
    if (activeError) return res.status(500).json({ error: activeError.message });
    if ((activeCount || 0) > 0) {
      return res.status(400).json({ error: "Der findes allerede en aktiv sæson" });
    }
    // #6181 (ejer 13/11, fast regel): ingen manuel saesonstart (loen) forbi laaste salg.
    const saleEscrowGuard = await saleEscrowTransitionGuard(supabase, { execute: true });
    if (saleEscrowGuard.blocked) return res.status(409).json({ error: SALE_ESCROW_FORCE_BLOCKED_ERROR, code: "held_sale_escrows", held_sale_escrows: saleEscrowGuard.held });

    const standings = await ensureSeasonStandings(seasonId);

    const { data: startedSeason, error: startError } = await supabase
      .from("seasons")
      .update({
        status: "active",
        start_date: season.start_date || today,
      })
      .eq("id", seasonId)
      .eq("status", "upcoming")
      .select("*")
      .single();
    if (startError) return res.status(500).json({ error: startError.message });

    // #535: processSeasonStart returnerer nu { sponsor: [...], payroll: {...} }
    // i stedet for sponsor-array. Bagudkompatibilitet for ældre callere
    // håndteres på callsite-niveau (tests må eksplicit migreres).
    const seasonStartResult = await processSeasonStart(seasonId);
    const sponsorPayouts = (seasonStartResult?.sponsor || []).length;

    // #532 — konvergér manual flow med seasonTransition-engine:
    // Eksisterende manual flow oprettede ikke transfer_windows-rows; det betød
    // forrige sæsons window forblev "open" efter manuel sæsonstart, og den nye
    // sæson havde 0 windows. Engine bruger deterministisk UUID-mønster (`...XXXXaaaa`).
    const transitionAtIso = startedSeason.start_date
      ? `${startedSeason.start_date}T00:00:00.000Z`
      : new Date().toISOString();

    let prevWindowResult = { skipped: true, reason: "no previous season (sæson 0)" };
    if (startedSeason.number > 0) {
      const prevSeasonId = computeSeasonUuid(startedSeason.number - 1);
      prevWindowResult = await closePrevTransferWindow(supabase, prevSeasonId, transitionAtIso);
    }
    const newWindowResult = await insertTransferWindowIfMissing(
      supabase,
      computeTransferWindowUuid(startedSeason.number),
      startedSeason.id,
      transitionAtIso,
    );

    await logActivity("season_started", {
      meta: {
        season_id: startedSeason.id,
        season_number: startedSeason.number,
        standings_initialized: standings.created,
        sponsor_payouts: sponsorPayouts,
        transfer_window_inserted: !!newWindowResult.inserted,
        prev_transfer_window_closed: !!prevWindowResult.updated,
      },
    });

    notifySeasonEvent({ type: "season_started", seasonNumber: startedSeason.number }).catch(() => {});

    res.json({
      success: true,
      season_id: startedSeason.id,
      number: startedSeason.number,
      standings_initialized: standings.created,
      sponsor_payouts: sponsorPayouts,
      transfer_window: newWindowResult,
      prev_transfer_window: prevWindowResult,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/seasons/:id/end", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const seasonId = req.params.id;
    const today = new Date().toISOString().slice(0, 10);

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("*")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });
    if (season.status !== "active") {
      return res.status(400).json({ error: "Kun aktive sæsoner kan afsluttes" });
    }

    // squad-scope-ok: sæson-afslutningen skal se ALLE trupper — et afventende
    // ungdomsresultat skal blokere præcis som et seniorresultat (#5517).
    const { data: seasonRaces, error: racesError } = await supabase
      .from("races")
      .select("id")
      .eq("season_id", seasonId);
    if (racesError) return res.status(500).json({ error: racesError.message });

    const raceIds = (seasonRaces || []).map(race => race.id);
    if (raceIds.length > 0) {
      // Kaster ved DB-fejl — fanges af routens ydre try/catch (captureApiRouteError).
      const pendingCount = await countPendingRaceResults(supabase, raceIds);
      if (pendingCount > 0) {
        return res.status(400).json({ error: "Der er stadig afventende løbsresultater i sæsonen" });
      }
    }

    // #2805 · Spærre mod uafviklede løb. pending_race_results-checket ovenfor
    // fanger kun resultater der VENTER på behandling — et løb der aldrig er
    // startet har ingen række der. Uden denne kontrol ville et for tidligt klik
    // droppe alle resterende løb permanent og beregne op/nedrykning på en
    // ufuldstændig slutstilling (irreversibelt). Ingen force-bypass — bevidst.
    const seasonEndBlockers = await assessSeasonEndBlockers({ supabase, seasonId });
    if (seasonEndBlockers.blocked) {
      return res.status(400).json({
        error: seasonEndBlockers.detail,
        unfinished_races: seasonEndBlockers.unfinished_races,
        last_unfinished_stage_at: seasonEndBlockers.last_unfinished_stage_at,
      });
    }

    // #6898: require durable settlement proof before any season-end writes.
    // No force bypass and no historical replay after riders/season are reset.
    const trainingSettlement = await assessFinalTrainingDateSettlement({ supabase, season, now: new Date() });
    if (trainingSettlement.blocked) {
      return res.status(400).json({ error: trainingSettlement.detail, training_settlement: trainingSettlement });
    }
    // #6181 (ejer 13/11, fast regel): ingen manuel saesonafslutning forbi laaste salg; foer claim'et.
    const saleEscrowGuard = await saleEscrowTransitionGuard(supabase, { execute: true });
    if (saleEscrowGuard.blocked) return res.status(409).json({ error: SALE_ESCROW_FORCE_BLOCKED_ERROR, code: "held_sale_escrows", held_sale_escrows: saleEscrowGuard.held });
    // #2847 · DB-niveau-garanti mod concurrent dobbelt-POST. De foregående checks
    // (status/pending-results/blockers) er check-then-act uden constraint — to
    // samtidige requests kan begge bestå dem og begge nå hertil. Herfra og ned er
    // arbejdet tungt/irreversibelt (division-flytning, lønkørsel, præmier,
    // notifikationer, Discord-broadcast) og kører over mange separate DB-kald, så
    // det kan IKKE beskyttes af én transaktion/advisory-lock (se migrationens
    // kommentar). claimSeasonEndOrReject claimer sæsonen atomisk — taber vi
    // claim'et, er responsen allerede sendt.
    if (!(await claimSeasonEndOrReject(supabase, seasonId, res))) return;

    // #532 — skip processSeasonEnd for sæson 0 (open-beta-fase uden løb/standings/lønninger).
    // seasonTransition-engine har samme special-case (se backend/lib/seasonTransition.js linje 17-21).
    // Hvis vi kører processSeasonEnd på sæson 0 ville ensureSeasonStandings oprette 24 tomme
    // 0-point standings-rows, processSeasonEnd ville loope dem gennem processTeamSeasonEnd
    // (salary, division-logic, payDivisionBonuses, processDivisionEnd) — formentlig harmløst
    // men IKKE verificeret. Lige som engine sætter vi blot status='completed' direkte.
    if (season.number === 0) {
      // Sæson 0: ingen processSeasonEnd, ingen standings-init.
    } else {
      await ensureSeasonStandings(seasonId);
      await updateStandings(seasonId);
      await processSeasonEnd(seasonId);
    }

    // #532 — eksplicit status='completed' i seasons.update():
    // For sæson ≥ 1 sætter processSeasonEnd det allerede; vores re-set er idempotent.
    // For sæson 0 er denne update den eneste source af completed-flagget — uden den
    // ville sæson 0 forblive i status='active' efter manuel ⏹ Afslut (pre-#532-bug).
    const { data: endedSeason, error: endError } = await supabase
      .from("seasons")
      .update({
        status: "completed",
        end_date: season.end_date || today,
      })
      .eq("id", seasonId)
      .select("*")
      .single();
    if (endError) return res.status(500).json({ error: endError.message });

    await logActivity("season_ended", {
      meta: {
        season_id: season.id,
        season_number: season.number,
      },
    });

    notifySeasonEvent({ type: "season_ended", seasonNumber: season.number }).catch(() => {});

    // #2745 · in-app season_ended-notifikationer til menneske-managers. Tidligere
    // fik managers KUN Discord-broadcast; frontend havde fuld rendering for typen
    // (NotificationsPage), men ingen kode indsatte nogensinde en season_ended-row
    // (prod-audit 23/7: 0 rækker nogensinde). Additiv + isoleret: en fejl her må
    // ikke vælte selve sæson-afslutningen (samme disciplin som Discord-broadcast
    // ovenfor og season_started-notifikationerne i seasonTransition.js).
    let seasonEndedNotifications = { skipped: true, reason: "failed" };
    try {
      seasonEndedNotifications = await emitSeasonEndedNotifications({
        supabase,
        endedSeason: { id: endedSeason.id, number: endedSeason.number },
      });
    } catch (notifErr) {
      console.error("season_ended in-app notifications failed:", notifErr?.message || notifErr);
      captureException(notifErr, {
        tags: { phase: "season_ended_notifications" },
        extra: { season_id: endedSeason.id, season_number: endedSeason.number },
      });
    }

    res.json({
      success: true,
      season_id: endedSeason.id,
      number: endedSeason.number,
      season_ended_notifications: seasonEndedNotifications,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #2462: POST /admin/seasons/:id/repair-finance-board fjernet 2026-07-17 — engangs-
// incident-repair-endpoint fra 2026-04-29 (season 6-hændelse, se docs/archive/
// SEASON_END_REPAIR_HANDOFF_2026-04-29.md), aldrig haft en UI-knap, ikke kaldt siden.
// repairSeasonEndFinanceAndBoard() i economyEngine.js er bevaret (testdækket) hvis en
// tilsvarende hændelse skulle opstå igen — genindsæt da som script, ikke ugated HTTP.

router.post("/admin/seasons/:id/rebuild-standings", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const seasonId = req.params.id;

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, number, status, start_date")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });
    if (season.status === "upcoming") {
      return res.status(400).json({ error: "Kun aktive eller afsluttede sæsoner kan genberegnes" });
    }

    const result = await updateStandings(seasonId);

    await logActivity("season_standings_rebuilt", {
      meta: {
        season_id: season.id,
        season_number: season.number,
        rows_updated: result.rowsUpdated,
        teams_with_points: result.teamsWithPoints,
      },
    });

    res.json({
      success: true,
      season_id: season.id,
      number: season.number,
      rows_updated: result.rowsUpdated,
      teams_with_points: result.teamsWithPoints,
      start_date_missing: !season.start_date,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #993-followup — re-derivér points_earned + prize_money på eksisterende
// race_results ud fra den AKTUELLE race_points-config, og genberegn standings.
// Lukker afkoblingen hvor admin-redigerede point ikke slog igennem på ranglisten.
// Udbetalte løb (prize_paid_at != null) springes over så bogførte præmier står urørt.
router.post("/admin/seasons/:id/rederive-points", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const seasonId = req.params.id;

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, number, status")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });
    if (season.status === "upcoming") {
      return res.status(400).json({ error: "Kun aktive eller afsluttede sæsoner kan genberegnes" });
    }

    const result = await rederiveSeasonRacePoints({ supabase, seasonId, updateStandings, updateRiderValues });

    await logActivity("season_points_rederived", {
      meta: {
        season_id: season.id,
        season_number: season.number,
        races_processed: result.racesProcessed,
        races_skipped_paid: result.racesSkippedPaid,
        races_skipped_no_class: result.racesSkippedNoClass,
        rows_updated: result.rowsUpdated,
        riders_updated: result.ridersUpdated,
      },
    });

    res.json({
      success: true,
      season_id: season.id,
      number: season.number,
      ...result,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// Race Hub Fase 0b — manuel kørsel af den proaktive entry-generator for en sæson.
// ?dryRun=false skriver; default (preview) skriver intet. Idempotent + binding-bevidst
// (raceEntryGenerator.runRaceEntryGenerator). Normalt kører generatoren automatisk i
// sæson-transitionen bag auto_entry_generator_enabled; dette er admin-genvejen.
router.post("/admin/seasons/:id/generate-entries", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const seasonId = req.params.id;
    const dryRun = req.query.dryRun !== "false"; // default true (preview); dryRun=false = apply

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, number, status")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Season not found" });

    const result = await runRaceEntryGenerator({ supabase, seasonId, dryRun });

    if (!dryRun) {
      await logActivity("season_entries_generated", {
        meta: {
          season_id: season.id,
          season_number: season.number,
          races: result.races,
          teams: result.teams,
          generated: result.generated,
          skipped: result.skipped,
        },
      });
    }

    res.json({ success: true, season_id: season.id, number: season.number, ...result });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #2449: fælles anker-parametre for kalender-preview + apply, så de ALTID producerer
// PRÆCIS samme plan (samme materializer, from, seed, vindue). from = dagen FØR første
// løbsdag (buildScheduleRows lægger etape 1 på from+1), så første løbsdag = firstRaceDay
// (default sæsonens start_date, middag UTC = DST/TZ-robust). baseSeed = sæson-nummer
// (deterministisk, varierer pr. sæson så S2 ikke bliver identisk med S1). realDays =
// løbsdags-vindue (default 28 = som sæson 1). Alle tre kan overrides via query.
function resolveCalendarAnchor(season, query = {}) {
  const firstRaceDay = query.firstRaceDay && /^\d{4}-\d{2}-\d{2}$/.test(query.firstRaceDay)
    ? query.firstRaceDay
    : (season.start_date ? String(season.start_date).slice(0, 10) : null);
  let from = new Date();
  if (firstRaceDay) {
    const [y, m, d] = firstRaceDay.split("-").map(Number);
    from = new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0)); // dagen før, middag UTC (TZ-robust)
  }
  const realDaysQ = Number.parseInt(query.realDays, 10);
  const seedQ = Number.parseInt(query.seed, 10);
  return {
    from,
    firstRaceDay,
    realDays: realDaysQ > 0 ? realDaysQ : 28,
    baseSeed: Number.isFinite(seedQ) && seedQ >= 0 ? seedQ : (Number(season.number) || 1),
  };
}

// #2449: REPRODUCERBAR dry-run-preview af per-division-kalenderen. Bygger den RENE
// tier-materialiserings-plan (buildTierMaterializationPlan — INGEN writes) via SAMME
// materializer som "Generér", så previewet matcher det der faktisk skrives. Viser den
// fulde kalender pr. pulje (løbsnavn/klasse/type/game_day) + tier-fordeling, så ejeren
// kan verificere prestige-kaskaden (#2276: div 4 må ikke arve div 1's monumenter) +
// invariant-brud FØR "Generér"-knappen bruges.
router.get("/admin/seasons/:id/generate-calendar/preview", requireAdmin, async (req, res) => {
  try {
    const seasonId = req.params.id;
    const { data: season, error: seasonError } = await supabase
      .from("seasons").select("id, number, start_date").eq("id", seasonId).maybeSingle();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Season not found" });

    // #5517: seniorkalenderens puljer (squads.withSeniorSquadScope).
    const { data: pools, error: poolErr } = await withSeniorSquadScope((senior) => senior(supabase
      .from("league_divisions").select("id, tier, pool_index, label")).order("tier").order("pool_index"));
    if (poolErr) return res.status(500).json({ error: poolErr.message });

    const { data: teams, error: teamErr } = await supabase
      .from("teams").select("id, is_ai, is_bank, is_frozen, is_test_account, league_division_id");
    if (teamErr) return res.status(500).json({ error: teamErr.message });
    const realCountByPool = new Map();
    for (const tm of teams || []) {
      if (tm.is_ai === false && !tm.is_bank && !tm.is_frozen && !tm.is_test_account && tm.league_division_id != null) {
        realCountByPool.set(tm.league_division_id, (realCountByPool.get(tm.league_division_id) || 0) + 1);
      }
    }
    const poolsWithCounts = (pools || []).map((p) => ({ ...p, realManagerCount: realCountByPool.get(p.id) || 0 }));
    const labelByPool = new Map(poolsWithCounts.map((p) => [p.id, p.label ?? null]));

    // #5330: seniorkalenderens preview må kun se seniorkataloget (NULL/manglende
    // squad = senior). Samme filter som materializeTierCalendars, så preview og
    // apply ser præcis samme katalog.
    const { data: catalog, error: catErr } = await selectSeniorRacePool(
      (columns) => supabase.from("race_pool").select(columns),
      { columns: "id, external_id, terrain_archetype, name, race_class, race_type, stages" },
    );
    if (catErr) return res.status(500).json({ error: catErr.message });

    const { from, realDays, baseSeed, firstRaceDay } = resolveCalendarAnchor(season, req.query);
    // #4845/#5267: previewet skal bruge SAMME løbsdags-mål som "Generér" — ellers viser det
    // den naturlige akse og skjuler netop de træningsdage målet tilføjer.
    const { tierPlans } = buildTierMaterializationPlan({
      pools: poolsWithCounts, catalog: catalog || [], from, realDays, baseSeed,
      raceDayTarget: SEASON_RACE_DAY_TARGET[Number(season.number)] ?? null,
      // #5841: SAMME sæsonnummer som materializeTierCalendars (resolvedSeasonNumber), så
      // S6+-previewet pakkes med placeringsreglerne og viser de samme invariant-brud.
      seasonNumber: Number(season.number),
    });

    // Flad tier-planen ud til den pulje-orienterede form admin-UI'et renderer.
    const outPools = [];
    for (const tp of tierPlans) {
      for (const pool of tp.pools) {
        const races = pool.raceRows;
        outPools.push({
          leagueDivisionId: pool.leagueDivisionId,
          tier: pool.tier,
          label: labelByPool.get(pool.leagueDivisionId) ?? null,
          totalRaceDays: races.reduce((n, r) => n + (Number(r.stages) || 1), 0),
          stageRaceCount: races.filter((r) => (Number(r.stages) || 1) > 1 || r.race_type === "stage_race").length,
          raceClasses: [...new Set(races.map((r) => r.race_class))].sort(),
          races: races.map((r) => ({ id: r.pool_race_id, name: r.name, race_class: r.race_class, race_type: r.race_type, stages: r.stages, game_day_start: r.game_day_start })),
        });
      }
    }
    // "truncated" = tiers med shortfall (katalog-loft) ELLER invariant-brud (kaskade/GT).
    const truncated = tierPlans
      .filter((tp) => (tp.shortfall || 0) > 0 || (tp.calendarViolations?.length || 0) > 0)
      .map((tp) => ({ tier: tp.tier, shortfall: tp.shortfall || 0, calendarViolations: tp.calendarViolations || [] }));

    res.json({
      dryRun: true,
      season: { id: season.id, number: season.number, firstRaceDay, realDays, baseSeed },
      truncated,
      pools: outPools,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /admin/seasons/:id/generate-calendar — materialiserer per-division-kalenderen
// (#2449: REPRODUCERBAR generator, jf. #1125). dryRun (query, default true) = preview
// uden writes; dryRun=false = ægte materialisering (races + stage-profiler + schedule).
// IDEMPOTENT (materializeTierCalendars): re-kørsel indsætter kun de MANGLENDE
// (pulje, pool_race)-par, og NÆGTER at apply'e en tier med kaskade/GT-invariant-brud.
// from-ankeret sætter kalenderdatoerne (første løbsdag = sæsonens start_date som default)
// → en 'upcoming' S2 kan genereres synligt FØR den bliver aktiv, uden at stage-scheduleren
// (som kun kører den AKTIVE sæsons løb) afvikler den for tidligt. Ejer-only knap — se
// AGENTS.md-reglen om at agenter aldrig selv trigger writes mod prod.
router.post("/admin/seasons/:id/generate-calendar", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const seasonId = req.params.id;
    const dryRun = req.query.dryRun !== "false"; // default true (preview); dryRun=false = apply
    const { data: season, error: seasonError } = await supabase
      .from("seasons").select("id, number, start_date").eq("id", seasonId).maybeSingle();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Season not found" });

    const { from, realDays, baseSeed, firstRaceDay } = resolveCalendarAnchor(season, req.query);
    const summary = await materializeTierCalendars({
      supabase, seasonId: season.id, seasonStartDate: season.start_date, from, realDays, baseSeed, dryRun,
      // #4845/#5267: sæsonens fælles løbsdags-mål. Uden det skriver ejer-knappen den
      // naturlige (skæve) akse, altså en anden kalender end buildSeasonCalendar.js bygger.
      raceDayTarget: SEASON_RACE_DAY_TARGET[Number(season.number)] ?? null,
    });

    if (!dryRun) {
      await logActivity("season_calendar_generated", {
        meta: {
          season_id: season.id,
          season_number: season.number,
          first_race_day: firstRaceDay,
          races_inserted: summary.racesInserted,
          stage_profiles: summary.stageProfiles,
          stage_schedules: summary.stageSchedules,
          tiers_with_violations: (summary.tiers || []).filter((t) => (t.calendarViolations || []).length > 0).length,
        },
      });
    }

    res.json({ success: true, season_id: season.id, number: season.number, ...summary });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/races", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const {
      season_id,
      name,
      race_type = "single",
      stages = 1,
      edition_year = null,
      race_class,
    } = req.body;

    if (!season_id) return res.status(400).json({ error: "season_id kræves" });
    if (!name || !String(name).trim()) return res.status(400).json({ error: "Navn kræves" });
    if (!["single", "stage_race"].includes(race_type)) {
      return res.status(400).json({ error: "Ugyldig race_type" });
    }

    const normalizedStages = race_type === "single"
      ? 1
      : Math.max(1, Number.parseInt(stages, 10) || 1);

    let normalizedEditionYear = null;
    if (edition_year !== null && edition_year !== undefined && edition_year !== "") {
      const parsed = Number.parseInt(edition_year, 10);
      if (!Number.isFinite(parsed) || parsed < 2000 || parsed > 2099) {
        return res.status(400).json({ error: "edition_year skal være mellem 2000 og 2099" });
      }
      normalizedEditionYear = parsed;
    }

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, status, number")
      .eq("id", season_id)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });
    if (season.number === 0) {
      return res.status(400).json({ error: "Sæson 0 må ikke have løb" });
    }
    if (season.status === "completed") {
      return res.status(400).json({ error: "Kan ikke tilføje løb til en afsluttet sæson" });
    }

    const payload = {
      season_id,
      name: String(name).trim(),
      race_type,
      stages: normalizedStages,
      edition_year: normalizedEditionYear,
      status: "scheduled",
      race_class: race_class || null,
    };

    const { data: createdRace, error: createError } = await createRaceRecord(payload);
    if (createError) return res.status(500).json({ error: createError.message });

    // #1102: nye løb får stage-profiles med det samme (motoren kræver dem;
    // backfillRaceStageProfiles dækker historiske løb). Best-effort — en fejl
    // må ikke vælte oprettelsen; motoren fejler højt og backfill reparerer.
    let stageProfilesCreated = 0;
    try {
      const profiles = generateRaceStageProfiles(createdRace);
      // #2812: toStageProfileRow (raceStageProfileGenerator.js) er den delte row-shaper
      // for alle tre skrivesites — inkluderer nu ogsaa rute-felterne (distance_km/
      // elevation_gain_m/climbs/sprints/sectors), som tidligere manglede her.
      const rows = profiles.map((p) => toStageProfileRow(createdRace.id, p));
      const { error: profileError } = await supabase.from("race_stage_profiles").insert(rows);
      if (profileError) throw new Error(profileError.message);
      stageProfilesCreated = rows.length;
    } catch (e) {
      console.error("  ⚠️ stage-profiles ved løbs-oprettelse fejlede:", e.message);
    }

    invalidateNamespace("races");
    invalidateNamespace("calendar");
    res.status(201).json({ ...createdRace, stage_profiles_created: stageProfilesCreated });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/admin/races/:raceId — opdatér løb-metadata (#515)
// Body: { name?, race_type?, race_class?, stages?, edition_year? }
// Erstatter den gamle inline supabase.from("races").update() i AdminPage.jsx,
// som blev blokeret af RLS (kun SELECT-policy findes på races-tabellen → silent failure).
router.put("/admin/races/:raceId", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { raceId } = req.params;
    const body = req.body || {};

    // Hent eksisterende race for audit-log before-værdier + validering
    const { data: existing, error: fetchError } = await supabase
      .from("races")
      .select("id, season_id, name, race_type, race_class, stages, edition_year, status")
      .eq("id", raceId)
      .single();
    if (fetchError) return res.status(500).json({ error: fetchError.message });
    if (!existing) return res.status(404).json({ error: "Løb ikke fundet" });

    // Bygg update-payload — kun felter der eksplicit er sendt
    const updates = {};

    if (body.name !== undefined) {
      const trimmed = String(body.name).trim();
      if (!trimmed) return res.status(400).json({ error: "Navn må ikke være tomt" });
      updates.name = trimmed;
    }

    if (body.race_type !== undefined) {
      if (!["single", "stage_race"].includes(body.race_type)) {
        return res.status(400).json({ error: "Ugyldig race_type" });
      }
      updates.race_type = body.race_type;
    }

    if (body.race_class !== undefined) {
      updates.race_class = body.race_class || null;
    }

    if (body.stages !== undefined) {
      const effectiveType = updates.race_type || existing.race_type;
      updates.stages = effectiveType === "single"
        ? 1
        : Math.max(1, Number.parseInt(body.stages, 10) || 1);
    }

    if (body.edition_year !== undefined) {
      if (body.edition_year === null || body.edition_year === "") {
        updates.edition_year = null;
      } else {
        const parsed = Number.parseInt(body.edition_year, 10);
        if (!Number.isFinite(parsed) || parsed < 2000 || parsed > 2099) {
          return res.status(400).json({ error: "edition_year skal være mellem 2000 og 2099" });
        }
        updates.edition_year = parsed;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.json({ race: existing, unchanged: true });
    }

    const { data: updated, error: updateError } = await supabase
      .from("races")
      .update(updates)
      .eq("id", raceId)
      .select("id, season_id, name, race_type, race_class, stages, edition_year, status")
      .single();
    if (updateError) return res.status(500).json({ error: updateError.message });

    // Audit-log: før/efter pr. ændret felt
    const before = {};
    const after = {};
    for (const key of Object.keys(updates)) {
      before[key] = existing[key];
      after[key] = updated[key];
    }

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.RACE_EDITED,
      description: `Løb redigeret: ${existing.name}`,
      meta: {
        race_id: raceId,
        season_id: existing.season_id,
        before,
        after,
      },
    });

    invalidateNamespace("races");
    invalidateNamespace("calendar");
    res.json({ race: updated });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/race-pool — public katalog af alle tilgængelige løb (Slice 09)
// Cached 10 min; admin race-pool import-csv invalidates the namespace.
router.get("/race-pool", cached({ namespace: "race-pool", ttlMs: CACHE_TTL.racePool }, async (req, res) => {
  try {
    // #5330: seniorkatalog. U23-/juniorløb (#4620) får deres egen flade; denne rute
    // fodrer seniorkalenderens UI og skal blive ved med at vise præcis det den viste før.
    const { data, error } = await selectSeniorRacePool(
      (columns) => supabase.from("race_pool").select(columns).order("race_class").order("name"),
      { columns: "id, name, race_class, race_type, stages, date_text, country" },
    );
    if (error) return res.status(500).json({ error: error.message });
    res.json({ pool: data || [], summary: summarizePool(data || []) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
}));

// GET /api/admin/race-pool — admin overblik (samme data, men som admin)
router.get("/admin/race-pool", requireAdmin, async (req, res) => {
  try {
    // #5330: seniorkatalog (samme afgrænsning som den offentlige rute) — total_count og
    // total_race_days er admin'ens seniorkalender-nøgletal og må ikke vokse når U23-/
    // juniorkataloget lander i samme tabel (#4620).
    const { data, error } = await selectSeniorRacePool(
      (columns) => supabase.from("race_pool").select(columns).order("race_class").order("name"),
      { columns: "id, external_id, name, race_class, race_type, stages, date_text, country, created_at" },
    );
    if (error) return res.status(500).json({ error: error.message });
    const pool = data || [];
    res.json({
      pool,
      summary: summarizePool(pool),
      total_count: pool.length,
      total_race_days: pool.reduce((sum, r) => sum + (Number(r.stages) || 0), 0),
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/race-pool/import-csv — upsert pool fra CSV-tekst (idempotent via external_id)
router.post("/admin/race-pool/import-csv", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { csv_text } = req.body || {};
    if (!csv_text || typeof csv_text !== "string") {
      return res.status(400).json({ error: "csv_text (string) kræves" });
    }
    const { rows, errors } = parseRacePoolCsv(csv_text);
    if (rows.length === 0) {
      return res.status(400).json({ error: "Ingen gyldige rækker i CSV", parse_errors: errors });
    }
    const { data, error } = await supabase
      .from("race_pool")
      .upsert(
        rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })),
        { onConflict: "external_id" },
      )
      .select("id, external_id, name");
    if (error) return res.status(500).json({ error: error.message });
    invalidateNamespace("race-pool");
    res.json({
      success: true,
      processed: rows.length,
      upserted: (data || []).length,
      parse_errors: errors,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/seasons/:seasonId/race-selection/preview — generér forslag (ingen writes)
// Body kan eksplicit override stage_race_priority/single_race_boost; hvis udeladt
// hentes de fra seasons-tabellen (single source of truth). Det lader admin se
// preview af unsaved whitelist-ændringer FØR de gemmer.
router.post("/admin/seasons/:seasonId/race-selection/preview", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { seasonId } = req.params;
    const {
      include_classes = null,
      exclude_classes = null,
      race_days_target = DEFAULT_RACE_DAYS_TARGET,
      use_first_season_default = false,
      stage_race_quota,
      stage_race_priority,
      single_race_boost,
    } = req.body || {};

    // #5330: seniorudvalg — forslaget må aldrig kunne pege på et U23-/juniorløb.
    const { data: pool, error: poolError } = await selectSeniorRacePool(
      (columns) => supabase.from("race_pool").select(columns),
      { columns: "id, name, race_class, race_type, stages, date_text, country" },
    );
    if (poolError) return res.status(500).json({ error: poolError.message });

    // Hent gemt whitelist fra seasons-tabellen som fallback hvis body ikke override'er
    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("stage_race_priority, single_race_boost")
      .eq("id", seasonId)
      .maybeSingle();
    if (seasonError) return res.status(500).json({ error: seasonError.message });

    const prioritizedStageRaceIds = Array.isArray(stage_race_priority)
      ? stage_race_priority
      : season?.stage_race_priority || [];
    const boostSingleRaceIds = Array.isArray(single_race_boost)
      ? single_race_boost
      : season?.single_race_boost || [];

    // stage_race_quota: undefined → brug default (8 for first-season, 0 ellers).
    // Eksplicit 0 fra UI'et bevares som override.
    const quotaOverride =
      stage_race_quota === undefined || stage_race_quota === null
        ? undefined
        : { stageRaceQuota: Number(stage_race_quota) };

    // #1124: tilfældigt seed pr. generering → admin får et nyt varieret forslag
    // hver gang "generér" trykkes (re-roll), og gemmer det han kan lide. Eksplicit
    // body.seed gør det reproducerbart (bruges ikke af UI'et i dag).
    const selectionSeed = Number.isInteger(req.body?.seed)
      ? req.body.seed
      : Math.floor(Math.random() * 2_147_483_647);

    const result = use_first_season_default
      ? selectFirstSeasonRaces(pool || [], {
          raceDaysTarget: Number(race_days_target),
          prioritizedStageRaceIds,
          boostSingleRaceIds,
          seed: selectionSeed,
          ...quotaOverride,
        })
      : selectSeasonRaces({
          pool: pool || [],
          includeClasses: include_classes,
          excludeClasses: exclude_classes ?? [],
          raceDaysTarget: Number(race_days_target),
          prioritizedStageRaceIds,
          boostSingleRaceIds,
          seed: selectionSeed,
          ...quotaOverride,
        });

    res.json({
      ...result,
      world_tour_classes: WORLD_TOUR_CLASSES,
      whitelist_source: Array.isArray(stage_race_priority) ? "request" : "season",
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/admin/seasons/:seasonId/race-priority — opdatér gemte whitelists
// Body: { stage_race_priority?: uuid[], single_race_boost?: uuid[] }
// Validerer at IDs eksisterer i race_pool + race_type-konsistens.
router.put("/admin/seasons/:seasonId/race-priority", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { seasonId } = req.params;
    const { stage_race_priority, single_race_boost } = req.body || {};

    if (stage_race_priority !== undefined && !Array.isArray(stage_race_priority)) {
      return res.status(400).json({ error: "stage_race_priority skal være array eller null" });
    }
    if (single_race_boost !== undefined && !Array.isArray(single_race_boost)) {
      return res.status(400).json({ error: "single_race_boost skal være array eller null" });
    }

    // Verificér sæson eksisterer
    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, status")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });

    // Validér race-type-konsistens hvis arrays er sat (ignorér tomme arrays)
    const allIds = [
      ...(Array.isArray(stage_race_priority) ? stage_race_priority : []),
      ...(Array.isArray(single_race_boost) ? single_race_boost : []),
    ];
    if (allIds.length > 0) {
      // #5330: hentes UDEN senior-filter, så vi kan skelne "id findes ikke" (uændret
      // adfærd: accepteres tavst, som før) fra "id findes, men er et U23-/juniorløb"
      // (afvises højlydt — en seniorsæsons whitelist må ikke pege på ungdomskataloget).
      const { data: poolRows, error: poolError } = await selectRacePoolWithSquad(
        (columns) => supabase.from("race_pool").select(columns).in("id", allIds),
        { columns: "id, race_type" },
      );
      if (poolError) return res.status(500).json({ error: poolError.message });
      const seniorPoolRows = filterSeniorSquadRows(poolRows);
      const poolMap = new Map(seniorPoolRows.map((r) => [r.id, r.race_type]));

      const youthIds = (poolRows || []).filter((r) => !isSeniorSquad(r?.squad)).map((r) => r.id);
      if (youthIds.length > 0) {
        return res.status(400).json({
          error: `whitelist contains youth races (squad != senior): ${youthIds.join(", ")}`,
        });
      }

      const invalidStage = Array.isArray(stage_race_priority)
        ? stage_race_priority.filter((id) => poolMap.get(id) && poolMap.get(id) !== "stage_race")
        : [];
      const invalidSingle = Array.isArray(single_race_boost)
        ? single_race_boost.filter((id) => poolMap.get(id) && poolMap.get(id) !== "single")
        : [];
      if (invalidStage.length > 0) {
        return res
          .status(400)
          .json({ error: `stage_race_priority indeholder ikke-stage_race ids: ${invalidStage.join(", ")}` });
      }
      if (invalidSingle.length > 0) {
        return res
          .status(400)
          .json({ error: `single_race_boost indeholder ikke-single ids: ${invalidSingle.join(", ")}` });
      }
    }

    const update = {};
    if (stage_race_priority !== undefined) update.stage_race_priority = stage_race_priority;
    if (single_race_boost !== undefined) update.single_race_boost = single_race_boost;

    const { data: updated, error: updateError } = await supabase
      .from("seasons")
      .update(update)
      .eq("id", seasonId)
      .select("id, stage_race_priority, single_race_boost")
      .single();
    if (updateError) return res.status(500).json({ error: updateError.message });

    res.json({ season: updated });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/seasons/:seasonId/race-priority — hent gemt whitelist + race-pool-data
// Returns: { stage_race_priority: uuid[], single_race_boost: uuid[], pool: [...] }
router.get("/admin/seasons/:seasonId/race-priority", requireAdmin, async (req, res) => {
  try {
    const { seasonId } = req.params;

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, stage_race_priority, single_race_boost")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });

    res.json({
      stage_race_priority: season.stage_race_priority || [],
      single_race_boost: season.single_race_boost || [],
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// #505 — race_points editor: GET all, GET baseline, PUT one
// ============================================================

// GET /api/admin/race-points — alle race_points-rows + meta (race_class + result_type lists)
router.get("/admin/race-points", requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("race_points")
      .select("id, race_class, result_type, rank, points, updated_at")
      .order("race_class")
      .order("result_type")
      .order("rank");
    if (error) return res.status(500).json({ error: error.message });

    res.json({
      rows: data || [],
      race_classes: UCI_MEN_RACE_CLASSES,
      result_types: UCI_MEN_RESULT_TYPES,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/race-points/baseline — UCI baseline-værdier fra buildUciMenRacePointRows
// Bruges af "Reset to baseline"-knap i frontend.
router.get("/admin/race-points/baseline", requireAdmin, async (req, res) => {
  try {
    const rows = buildUciMenRacePointRows();
    res.json({ rows });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/admin/race-points/:id — opdatér points for én row + audit-log
// Body: { points: number }
router.put("/admin/race-points/:id", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    const { points } = req.body || {};

    if (!Number.isInteger(points) || points < 0) {
      return res.status(400).json({ error: "points skal være et ikke-negativt heltal" });
    }

    // Hent eksisterende row for audit-log (before-værdi)
    const { data: existing, error: fetchError } = await supabase
      .from("race_points")
      .select("id, race_class, result_type, rank, points")
      .eq("id", id)
      .single();
    if (fetchError) return res.status(500).json({ error: fetchError.message });
    if (!existing) return res.status(404).json({ error: "race_points row ikke fundet" });

    if (existing.points === points) {
      return res.json({ row: existing, unchanged: true });
    }

    const { data: updated, error: updateError } = await supabase
      .from("race_points")
      .update({ points, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("id, race_class, result_type, rank, points, updated_at")
      .single();
    if (updateError) return res.status(500).json({ error: updateError.message });

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.RACE_POINTS_EDITED,
      description: `race_points ${existing.race_class}/${existing.result_type}/#${existing.rank}: ${existing.points} → ${points}`,
      meta: {
        race_points_id: existing.id,
        race_class: existing.race_class,
        result_type: existing.result_type,
        rank: existing.rank,
        before: existing.points,
        after: points,
      },
    });

    res.json({ row: updated });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// #894 (epic #893) — race-point-model: master-anker + kaskade-faktorer + generate.
// Design: docs/slices/prize-money-audit-r2-design.md
// race_points forbliver materialiseret output; model-tabellerne styrer kaskaden.
// ============================================================

// GET /api/admin/race-point-model — master-ankre + faktorer + templates (kurveformer)
// Frontend beregner live preview = round(factor × anchor × weight) uden round-trip.
router.get("/admin/race-point-model", requireAdmin, async (req, res) => {
  try {
    const [mastersRes, cascadesRes, templatesRes] = await Promise.all([
      supabase.from("race_point_master").select("result_type, master_class, anchor, ratio_ref, ratio").order("result_type"),
      supabase.from("race_point_cascade").select("race_class, result_type, factor").order("race_class").order("result_type"),
      supabase.from("race_point_template").select("race_class, result_type, rank, weight").order("race_class").order("result_type").order("rank"),
    ]);
    if (mastersRes.error) return res.status(500).json({ error: mastersRes.error.message });
    if (cascadesRes.error) return res.status(500).json({ error: cascadesRes.error.message });
    if (templatesRes.error) return res.status(500).json({ error: templatesRes.error.message });

    res.json({
      masters: mastersRes.data || [],
      cascades: cascadesRes.data || [],
      templates: templatesRes.data || [],
      race_classes: UCI_MEN_RACE_CLASSES,
      result_types: UCI_MEN_RESULT_TYPES,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/admin/race-point-model/master/:result_type — sæt master-anker (eksplicit tal, v1)
// Body: { anchor: number }
router.put("/admin/race-point-model/master/:result_type", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { result_type } = req.params;
    const { anchor } = req.body || {};
    if (typeof anchor !== "number" || !Number.isFinite(anchor) || anchor < 0) {
      return res.status(400).json({ error: "anchor skal være et ikke-negativt tal" });
    }

    const { data: existing, error: fetchError } = await supabase
      .from("race_point_master").select("result_type, master_class, anchor").eq("result_type", result_type).single();
    if (fetchError) return res.status(500).json({ error: fetchError.message });
    if (!existing) return res.status(404).json({ error: "master-række ikke fundet" });

    const { data: updated, error: updateError } = await supabase
      .from("race_point_master")
      .update({ anchor, updated_at: new Date().toISOString() })
      .eq("result_type", result_type)
      .select("result_type, master_class, anchor, ratio_ref, ratio")
      .single();
    if (updateError) return res.status(500).json({ error: updateError.message });

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.RACE_POINT_MODEL_EDITED,
      description: `master-anker ${existing.master_class}/${result_type}: ${existing.anchor} → ${anchor}`,
      meta: { kind: "master_anchor", result_type, before: existing.anchor, after: anchor },
    });

    res.json({ row: updated });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/admin/race-point-model/factor/:race_class/:result_type — sæt kaskade-faktor
// Body: { factor: number }
router.put("/admin/race-point-model/factor/:race_class/:result_type", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { race_class, result_type } = req.params;
    const { factor } = req.body || {};
    if (typeof factor !== "number" || !Number.isFinite(factor) || factor < 0) {
      return res.status(400).json({ error: "factor skal være et ikke-negativt tal" });
    }

    const { data: existing, error: fetchError } = await supabase
      .from("race_point_cascade").select("race_class, result_type, factor")
      .eq("race_class", race_class).eq("result_type", result_type).single();
    if (fetchError) return res.status(500).json({ error: fetchError.message });
    if (!existing) return res.status(404).json({ error: "kaskade-række ikke fundet" });

    const { data: updated, error: updateError } = await supabase
      .from("race_point_cascade")
      .update({ factor, updated_at: new Date().toISOString() })
      .eq("race_class", race_class).eq("result_type", result_type)
      .select("race_class, result_type, factor")
      .single();
    if (updateError) return res.status(500).json({ error: updateError.message });

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.RACE_POINT_MODEL_EDITED,
      description: `kaskade-faktor ${race_class}/${result_type}: ${existing.factor} → ${factor}`,
      meta: { kind: "cascade_factor", race_class, result_type, before: existing.factor, after: factor },
    });

    res.json({ row: updated });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/race-point-model/generate — kaskadér model → race_points (atomisk RPC)
// Returnerer antal ændrede rækker. race-points public-cache refresher via TTL (som per-celle-editor).
router.post("/admin/race-point-model/generate", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { data, error } = await supabase.rpc("regenerate_race_points");
    if (error) return res.status(500).json({ error: error.message });
    const changed = typeof data === "number" ? data : Number(data) || 0;

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.RACE_POINTS_REGENERATED,
      description: `race_points regenereret fra model: ${changed} rækker ændret`,
      meta: { changed },
    });

    res.json({ changed });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/seasons/:seasonId/race-selection — gem udvalg som races-rows
// Body: { pool_race_ids: string[], replace?: boolean }
// replace=true: sletter eksisterende pool-bound races for sæsonen FØR insert
// (kun races der ikke har race_results, ellers fejler vi for at undgå data-tab).
router.post("/admin/seasons/:seasonId/race-selection", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { seasonId } = req.params;
    const { pool_race_ids, replace = false } = req.body || {};
    if (!Array.isArray(pool_race_ids) || pool_race_ids.length === 0) {
      return res.status(400).json({ error: "pool_race_ids (array) kræves" });
    }

    const { data: season, error: seasonError } = await supabase
      .from("seasons")
      .select("id, status, start_date")
      .eq("id", seasonId)
      .single();
    if (seasonError) return res.status(500).json({ error: seasonError.message });
    if (!season) return res.status(404).json({ error: "Sæson ikke fundet" });
    if (season.status === "completed") {
      return res.status(400).json({ error: "Kan ikke ændre kalender på en afsluttet sæson" });
    }

    // #3014 · pool_race_ids kan dække en hel sæsons kalender (op til 455 løb i
    // S2) — chunket via fetchAllRowsChunkedIn (samme id-URL-længde-cap som
    // countPendingRaceResults i denne fil). Kaster ved DB-fejl — fanges af
    // routens ydre try/catch (captureApiRouteError) ligesom resten af routen.
    // #5330: squad hentes med, uden filter — ungdomsløb afvises højlydt nedenfor.
    const poolRacesWithSquad = await fetchRacePoolWithSquad(
      (columns) => fetchAllRowsChunkedIn(pool_race_ids, (chunk) => supabase
        .from("race_pool")
        .select(columns)
        .in("id", chunk)
        .order("id")),
      { columns: "id, name, race_class, race_type, stages" },
    );
    const youthPoolRaceIds = (poolRacesWithSquad || []).filter((r) => !isSeniorSquad(r?.squad)).map((r) => r.id);
    if (youthPoolRaceIds.length > 0) {
      return res.status(400).json({
        error: `pool_race_ids contains youth races (squad != senior): ${youthPoolRaceIds.join(", ")}`,
      });
    }
    const poolRaces = filterSeniorSquadRows(poolRacesWithSquad);

    let replacedCount = 0;
    if (replace) {
      // Hent alle eksisterende pool-bound races for sæsonen + deres race_results-status.
      // #5517: kun SENIORløbene — værktøjet erstatter seniorkalenderen (kataloget ovenfor
      // er senior-filtreret), og "erstat" må aldrig kunne slette ungdomsløb.
      const { data: existingRaces, error: existingRacesError } = await withSeniorSquadScope((senior) => senior(supabase
        .from("races")
        .select("id, name"))
        .eq("season_id", seasonId)
        .not("pool_race_id", "is", null));
      if (existingRacesError) return res.status(500).json({ error: existingRacesError.message });

      const existingRaceIds = (existingRaces || []).map((r) => r.id);
      if (existingRaceIds.length > 0) {
        // Sikkerhedstjek: nægter at slette løb der allerede har resultater (data-tab).
        // #3014 · eksisterende pool-bound races kan også være hele sæsonens
        // kalender — chunk id-listen for BÅDE count- og delete-kaldet. Begge
        // kaster ved DB-fejl — fanges af routens ydre try/catch.
        let resultsCount = 0;
        for (let i = 0; i < existingRaceIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
          const chunk = existingRaceIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE);
          const { count, error } = await supabase
            .from("race_results")
            .select("id", { count: "exact", head: true })
            .in("race_id", chunk);
          if (error) throw error;
          resultsCount += count || 0;
        }
        if (resultsCount > 0) {
          return res.status(409).json({
            error: `Kan ikke erstatte: ${resultsCount} race_results findes på ${existingRaceIds.length} eksisterende løb. Slet resultaterne først eller brug 'tilføj' i stedet for 'erstat'.`,
          });
        }

        for (let i = 0; i < existingRaceIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
          const chunk = existingRaceIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE);
          const { error } = await supabase
            .from("races")
            .delete()
            .in("id", chunk);
          if (error) throw error;
        }
        replacedCount = existingRaceIds.length;
      }
    }

    // #5517: dubletkontrollen gælder seniorkalenderen (squads.withSeniorSquadScope).
    const { data: existing, error: existingError } = await withSeniorSquadScope((senior) => senior(supabase
      .from("races")
      .select("pool_race_id"))
      .eq("season_id", seasonId)
      .not("pool_race_id", "is", null));
    if (existingError) return res.status(500).json({ error: existingError.message });
    const existingPoolIds = new Set((existing || []).map((r) => r.pool_race_id));

    // #1126: stempl edition_year som ren baggrunds-metadata = kalenderåret fra
    // sæsonens start-dato (start_date er 'YYYY-MM-DD'), så feltet ikke er null.
    // Sæson-nummeret ("Sæson 1, 2, 3…") er den eneste spiller-vendte løbs-
    // identitet — edition_year vises ALDRIG som løbets "årgang" i UI'et. En
    // sæson varer ~30 dage, så flere sæsoner deler samme edition_year; det er
    // OK, fordi identiteten er sæson-nummeret, ikke året.
    let editionYear = null;
    if (season.start_date) {
      const parsedYear = Number.parseInt(String(season.start_date).slice(0, 4), 10);
      if (Number.isFinite(parsedYear) && parsedYear >= 2000 && parsedYear <= 2099) {
        editionYear = parsedYear;
      }
    }

    const toInsert = (poolRaces || [])
      .filter((p) => !existingPoolIds.has(p.id))
      .map((p) => ({
        season_id: seasonId,
        pool_race_id: p.id,
        name: p.name,
        race_class: p.race_class,
        race_type: p.race_type,
        stages: p.stages,
        edition_year: editionYear,
        status: "scheduled",
      }));

    if (toInsert.length === 0) {
      return res.json({
        success: true,
        inserted: 0,
        replaced: replacedCount,
        skipped_already_present: poolRaces?.length || 0,
      });
    }

    const { data: created, error: createError } = await supabase
      .from("races")
      .insert(toInsert)
      .select("id, pool_race_id, name");
    if (createError) return res.status(500).json({ error: createError.message });

    invalidateNamespace("races");
    invalidateNamespace("calendar");
    res.json({
      success: true,
      inserted: created?.length || 0,
      replaced: replacedCount,
      skipped_already_present: (poolRaces?.length || 0) - (created?.length || 0),
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});


// GET /api/race-points — UCI-pointtabel for alle løbsklasser
// Cached 10 min; race_points seeds change only via migration/seed scripts so a
// long TTL is safe. Manually invalidate via RESPONSE_CACHE_DISABLED=1 if needed.
router.get("/race-points", requireAuth, cached({ namespace: "race-points", ttlMs: CACHE_TTL.racePoints }, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("race_points")
      .select("race_class, result_type, rank, points")
      .order("rank");
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
}));

// GET /api/races — søgbar liste over alle løb på tværs af sæsoner
// Query: season (id eller number), class (race_class), status, q (substring i navn)
// Cached 10 min; admin race creation, season race-selection, and race-pool
// import invalidate the namespace.
router.get("/races", requireAuth, cached({ namespace: "races", ttlMs: CACHE_TTL.races }, async (req, res) => {
  try {
    const { season, class: raceClass, q, status } = req.query;

    let seasonId = null;
    if (season) {
      if (/^\d+$/.test(String(season))) {
        const { data: s } = await supabase
          .from("seasons")
          .select("id")
          .eq("number", parseInt(season, 10))
          .maybeSingle();
        if (!s) return res.json([]);
        seasonId = s.id;
      } else {
        seasonId = season;
      }
    }

    // #5517: løbslisten er seniorernes — ungdomsløb får deres egen flade
    // ("Youth races", spec §7), ikke en plads i denne liste (squads.withSeniorSquadScope).
    // #8797: uden sæsonfilter passerer listen 1.000 løb → paginér (id som unik andennøgle).
    const { data, error } = await withSeniorSquadScope((senior) => fetchAllPaged(() => {
      let query = senior(supabase
        .from("races")
        .select(
          "id, name, race_type, race_class, stages, status, edition_year, pool_race:pool_race_id(date_text), season:season_id(id, number, status)"
        ))
        .order("name", { ascending: true }).order("id");

      if (seasonId) query = query.eq("season_id", seasonId);
      if (raceClass) query = query.eq("race_class", raceClass);
      if (status) query = query.eq("status", status);
      if (q) query = query.ilike("name", `%${q}%`);
      return query;
    }));
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
}));

// ── Dashboard-moduler (#1005) ─────────────────────────────────────────────────
// Aggregat-endpoints til de to nye dashboard-moduler. Aggregeringen sker server-
// side (service_role + fetchAllRows) og caches 60s delt på tværs af alle brugere,
// så browseren kun modtager top-5 i stedet for hele sæsonens race_results (8.500+
// rækker og voksende mod TdF). Samme logik som ResultaterPage's topRiders, men
// flyttet væk fra klienten.

// GET /api/dashboard/recent-results — seneste 5 afsluttede løb + vinder, KUN i
// managerens egen division+pulje (#2288 G). Uden filteret viste kortet resultater
// fra alle 4 divisioner + 8 grupper — irrelevant for en manager i sin egen pulje,
// og et andet mønster end nextRaces-queryen i DashboardPage.jsx (som allerede
// filtrerer på league_division_id). keyExtras deler cachen pr. league_division_id
// (ikke global længere), ellers ville første kaldende division "vinde" cachen for
// alle andre divisioner i TTL-vinduet.
router.get("/dashboard/recent-results", requireAuth, cached({
  namespace: "dashboard-recent-results",
  ttlMs: CACHE_TTL.dashboardRecentResults,
  keyExtras: (req) => String(req.team?.league_division_id ?? "none"),
}, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { data: season } = await supabase
      .from("seasons").select("id").eq("status", "active").maybeSingle();
    if (!season) return res.json({ races: [] });

    // #5517: seniorløbene (squads.withSeniorSquadScope) — også når holdet endnu ikke
    // har en pulje og filteret nedenfor derfor ikke sættes.
    // Fejlhåndteringen er uændret fra før #5517: en læsefejl giver et tomt kort, ikke en
    // 500. Scopet flyttede kun .from( ind i højresiden, så lint:supabase-error nu ser den.
    const { data: races } = await withSeniorSquadScope((senior) => {
      let racesQuery = senior(supabase
        .from("races")
        .select("id, name, race_type, stages"))
        .eq("season_id", season.id)
        .eq("status", "completed");
      if (req.team.league_division_id != null) {
        racesQuery = racesQuery.eq("league_division_id", req.team.league_division_id);
      }
      return racesQuery;
    }); // best-effort: dashboard-kortet falder tilbage til tomt (se ovenfor)
    if (!races?.length) return res.json({ races: [] });

    const raceIds = races.map(r => r.id);
    // Kun vinder-rækker (rank=1, gc/stage) — lille datasæt. imported_at på disse
    // rækker afspejler import-batchen og bruges til recency-ordering (date_text er
    // en in-game-streng, ikke kronologisk sorterbar).
    const winnerRows = await fetchAllRows(() => supabase
      .from("race_results")
      .select("race_id, rider_id, result_type, stage_number, rank, imported_at, rider:rider_id(firstname, lastname, nationality_code, team:team_id(name, is_ai))")
      .in("race_id", raceIds)
      .eq("rank", 1)
      .in("result_type", ["gc", "stage"])
      .not("rider_id", "is", null)
      .order("id", { ascending: true }));

    const byRace = new Map();
    for (const row of winnerRows) {
      let e = byRace.get(row.race_id);
      if (!e) { e = { gc: null, latestStage: null, lastImport: null }; byRace.set(row.race_id, e); }
      if (row.imported_at && (!e.lastImport || row.imported_at > e.lastImport)) e.lastImport = row.imported_at;
      if (row.result_type === "gc") {
        e.gc = row;
      } else if (row.result_type === "stage") {
        if (!e.latestStage || (row.stage_number ?? 0) > (e.latestStage.stage_number ?? 0)) e.latestStage = row;
      }
    }

    const raceMeta = new Map(races.map(r => [r.id, r]));
    const out = [];
    for (const [raceId, e] of byRace) {
      const meta = raceMeta.get(raceId);
      if (!meta) continue;
      // Headline = samlet vinder (gc); fallback til seneste etapevinder for
      // afsluttede stage-races der mangler en gc-række.
      const winner = e.gc || e.latestStage;
      if (!winner || !winner.rider) continue;
      out.push({
        race_id: raceId,
        name: meta.name,
        race_type: meta.race_type,
        stages: meta.stages,
        last_import: e.lastImport,
        winner: {
          rider_id: winner.rider_id,
          firstname: winner.rider.firstname,
          lastname: winner.rider.lastname,
          nationality_code: winner.rider.nationality_code,
          team_name: winner.rider.team?.name || null,
          is_ai: winner.rider.team?.is_ai || false,
          result_type: winner.result_type,
          stage_number: winner.stage_number,
        },
      });
    }
    out.sort((a, b) => String(b.last_import || "").localeCompare(String(a.last_import || "")));
    res.json({ races: out.slice(0, 5) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
}));

// GET /api/dashboard/rider-ranking — sæsonens top-5 ryttere efter point, KUN i
// managerens egen division+pulje (#2328, samme mønster som recent-results #2288 G).
// Perf (#2692, Sentry CYCLINGZONE-36): aggregeringen kører nu i Postgres via
// dashboard_rider_ranking-RPC'en. Før hentede endpointet ALLE race_results for
// divisionen (op til ~63k rækker i prod) via fetchAllRows' SEKVENTIELLE
// paginering og aggregerede top-5 i Node — det gav ~8s "Consecutive HTTP" på
// dashboardet. keyExtras deler cachen pr. league_division_id (ikke global).
router.get("/dashboard/rider-ranking", requireAuth, cached({
  namespace: "dashboard-rider-ranking",
  ttlMs: CACHE_TTL.dashboardRiderRanking,
  keyExtras: (req) => String(req.team?.league_division_id ?? "none"),
}, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { data: season, error: seasonError } = await supabase
      .from("seasons").select("id").eq("status", "active").maybeSingle();
    if (seasonError) throw seasonError;
    if (!season) return res.json({ riders: [] });
    // #7664: kontakten taendt -> samme tabel og omfang som "Fuld rangliste"; slukket eller fejl i
    // den nye vej -> null (fejlen rapporteres til Sentry), og dagens RPC nedenfor bruges.
    const shadowRiders = await readDashboardTopRiders7664(supabase, { seasonId: season.id, leagueDivisionId: req.team.league_division_id ?? null, captureExceptionFn: captureException, preferRpc: true });
    if (shadowRiders) return res.json({ riders: shadowRiders });

    // Aggregeringen kører nu i Postgres via dashboard_rider_ranking-RPC'en
    // (database/2026-07-19-dashboard-rider-ranking-rpc.sql). Før hentede vi ALLE
    // race_results for divisionen (op til ~63k rækker) via en SEKVENTIEL
    // side-for-side paginering og aggregerede top-5 i Node — det gav ~8s "Consecutive HTTP" i
    // Sentry (CYCLINGZONE-36, #2692). RPC'en spejler det gamle agg-loop 1:1
    // (points=SUM(points_earned); stage_wins/gc_wins=COUNT rank=1 pr. result_type,
    // gc på tværs af ALLE race-typer; ekskluder retired; is_ai/team fra rytterens
    // nuværende hold; top-5 efter points DESC). league_division_id=null → alle
    // divisioner (samme fallback som det gamle races-filter).
    const { data: riders, error: rankError } = await supabase.rpc("dashboard_rider_ranking", {
      p_season_id: season.id,
      p_league_division_id: req.team.league_division_id ?? null,
    });
    if (rankError) throw rankError;

    // #3507: split RPC'ens samlede gc_wins (alle løbstyper) i gc_wins
    // (etapeløb) / classic_wins (klassikere), så modulets kolonner matcher
    // "Fuld rangliste →"-målsiden (rider_rankings_mv) — se
    // dashboardRiderRankingGcSplit.js for hvorfor dette bevidst er en
    // hjælpefunktion uden for selve ruteblokken.
    const riderIds = (riders || []).map((r) => r.rider_id);
    // #7676: best-effort (retry + fallback til RPC-rækkerne uden opdeling).
    const ridersOut = await splitGcWinsSafe(supabase, riders, {
      riderIds,
      seasonId: season.id,
      leagueDivisionId: req.team.league_division_id ?? null,
    });
    res.json({ riders: ridersOut });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
}));

// GET /api/dashboard/my-latest-result — DIT holds seneste finaliserede løb
// (#2466). Kun 22/88 spillere har nogensinde set et løbsresultat; recent-results
// ovenfor viser løbets VINDER, aldrig spillerens egne ryttere. Dette endpoint
// pusher holdets egne placeringer + totaler + et recap-grundlag til dashboardet.
//
// Perf (#2444 — dashboardet er i forvejen langsomt): frontend lazy-loader efter
// first paint; svaret caches 60s PR. HOLD (keyExtras=team.id — payloaden er
// hold-specifik, aldrig delt), og alle SELECTs er trimmede: udvælgelsen læser kun
// (race_id, imported_at) med limit, detail-queries rammer ét løb, og recap-
// rækkerne trimmes til top-10 + udbrud (trimRecapRows) før de sendes. Selve
// recap-fortællingen bygges CLIENT-side af den eksisterende buildRaceRecap()
// (frontend/src/lib/raceRecap.js) — ingen dubleret fortælle-logik her.
//
// #2886 (spillerønske, Discord 24/7): svaret bærer nu også `history` (de
// foregående løb i sæsonen med bedste placering + point + præmiepenge) og
// `season_totals` (akkumuleret point/præmie til dato). Begge kommer fra ÉN
// aggregerende RPC — se MY_TEAM_SEASON_RACES_LIMIT nedenfor.
//
// Loftet er bevidst: en division kører max 46 løb pr. sæson (prod 25/7), så 20
// dækker de seneste ~5 ugers løb — rigeligt til et dashboard-kort — mens
// payloaden holdes under ~3 kB. Sæson-totalerne beregnes i RPC'en over ALLE
// holdets løb (før LIMIT), så loftet aldrig kan gøre "sæson til dato" forkert.
const MY_TEAM_SEASON_RACES_LIMIT = 20;

router.get("/dashboard/my-latest-result", requireAuth, cached({
  namespace: "dashboard-my-latest-result",
  ttlMs: CACHE_TTL.dashboardMyLatestResult,
  keyExtras: (req) => String(req.team?.id ?? "none"),
}, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { data: season, error: seasonError } = await supabase
      .from("seasons").select("id").eq("status", "active").maybeSingle();
    if (seasonError) throw seasonError;
    if (!season) return res.json({ race: null });

    // Afsluttede løb i managerens egen pulje — samme filter som recent-results
    // (#2288 G): uden det ville "seneste løb" kunne pege ind i en anden division.
    // #5517: seniorløbene (squads.withSeniorSquadScope), samme scope som recent-results.
    const { data: races, error: racesError } = await withSeniorSquadScope((senior) => {
      let racesQuery = senior(supabase
        .from("races")
        .select("id, name, race_type, stages"))
        .eq("season_id", season.id)
        .eq("status", "completed");
      if (req.team.league_division_id != null) {
        racesQuery = racesQuery.eq("league_division_id", req.team.league_division_id);
      }
      return racesQuery;
    });
    if (racesError) throw racesError;
    if (!races?.length) return res.json({ race: null });
    const raceMetaById = new Map(races.map((r) => [r.id, r]));

    // Udvælgelse: holdets nyeste import-batch. limit(200) er bevidst — selv hvis
    // batchen for ét stort etapeløb overstiger 200 rækker, er alle de nyeste
    // rækker fra samme løb, så pickLatestTeamRace vælger stadig korrekt.
    const { data: participation, error: participationError } = await supabase
      .from("race_results")
      .select("race_id, imported_at")
      .eq("team_id", req.team.id)
      .in("race_id", races.map((r) => r.id))
      .order("imported_at", { ascending: false })
      .limit(200);
    if (participationError) throw participationError;
    const raceId = pickLatestTeamRace(participation);
    if (!raceId || !raceMetaById.has(raceId)) return res.json({ race: null });
    const raceMeta = raceMetaById.get(raceId);
    const finalStage = raceMeta.stages ?? 1;

    const [myRowsRes, recapRows, incidentsRes, seasonRacesRes, sponsorRowsRes] = await Promise.all([
      // pagination-safe: one team's own results in one race — bounded by
      // squad/stage-count, nowhere near the 1000-row cap (#3331 audit).
      supabase
        .from("race_results")
        .select("result_type, stage_number, rank, finish_time, points_earned, prize_money, rider_id, rider_name, rider:rider_id(id, firstname, lastname, nationality_code)")
        .eq("race_id", raceId)
        .eq("team_id", req.team.id),
      // Recap-grundlag: kun sidste etapes rækker (endeligt klassement — motoren
      // skriver gc/points/mountain/team ved stages; endagsløb = etape 1).
      // stage_number.is.null-grenen dækker gamle importer uden etape-nummer.
      // #3331: verified max 792 rows for the biggest grand tour today — under
      // the cap but with thin headroom as divisions/fields grow, so paginated
      // (not just annotated) rather than relying on that margin holding.
      fetchAllRows(() => supabase
        .from("race_results")
        .select("result_type, stage_number, rank, finish_time, in_breakaway, breakaway_caught, team_id, team_name, rider_id, rider_name, rider:rider_id(id, firstname, lastname), team:team_id(id, name)")
        .eq("race_id", raceId)
        .in("result_type", ["gc", "stage", "team", "points", "mountain"])
        .or(`stage_number.eq.${finalStage},stage_number.is.null`)
        .order("id", { ascending: true })),
      supabase
        .from("race_incidents")
        .select("stage_number, rider_id, kind, outcome, time_loss_seconds, rider:rider_id(firstname, lastname)")
        .eq("race_id", raceId),
      // #2886: sæson-historik + akkumulerede totaler i ÉT aggregerende kald.
      // Aggregeringen SKAL blive i Postgres: et etableret hold har 1.400-4.300
      // race_results-rækker i sæsonen, og at hente dem alle og gruppere pr. løb
      // i Node er samme mønster som gav ~8s Consecutive-HTTP i #2692.
      supabase.rpc("dashboard_my_team_season_races", {
        p_team_id: req.team.id,
        p_season_id: season.id,
        p_league_division_id: req.team.league_division_id ?? null,
        p_limit: MY_TEAM_SEASON_RACES_LIMIT,
      }),
      // pagination-safe: #4698 sponsor-race-day + resultat-bonus for DETTE
      // løb/hold — bundet til ét race_id + team_id, samme størrelsesorden som
      // myRowsRes ovenfor (højst to rækker: race-day + resultat-bonus, se
      // sponsorRaceDayIncome.js — én idempotency-nøgle pr. type pr. race+team).
      supabase
        .from("finance_transactions")
        .select("type, amount")
        .eq("race_id", raceId)
        .eq("team_id", req.team.id)
        .in("type", ["sponsor_race_day", "sponsor_result_bonus"]),
    ]);
    if (myRowsRes.error) throw myRowsRes.error;
    // recapRows came from fetchAllRows(), which throws on error — no separate
    // { error } check needed (it would already have rejected the Promise.all above).
    // race_incidents kan mangle i ældre miljøer (v3-flag) — degradér til tom
    // liste i stedet for at vælte hele kortet (samme holdning som RaceDetailPage).
    const incidents = incidentsRes.error ? [] : (incidentsRes.data || []);
    // #4698: samme degraderings-holdning — en fejlet sponsor-slice må ikke
    // vælte hele kortet, den skjuler blot sponsor-udbetalings-linjen.
    const sponsorRows = sponsorRowsRes.error ? [] : (sponsorRowsRes.data || []);

    // #2886 historik-fejl kastes — MED én snæver undtagelse: "funktionen findes
    // ikke" (PostgREST PGRST202 / Postgres 42883) i vinduet mellem merge og
    // anvendt migration. Den gren degraderer til INGEN historik (history: [],
    // season_totals: null → sektionerne skjules), i stedet for at 500'e og
    // dermed fjerne HELE det eksisterende seneste-løb-kort. Alt andet (timeout,
    // permission, SQL-fejl) kastes som ægte fejl — ingen tavs `|| []`.
    //
    // Degraderingen må ikke være diskret. Den udløses præcis når nogen har
    // glemt at anvende en migration, og uden en larm ville den tilstand leve
    // videre som "kortet mangler bare den nederste halvdel" — en fejl ingen
    // melder, fordi der ikke er noget synligt at melde. Både console-linjen og
    // Sentry-eventet bærer derfor RPC-navn, migrationssti, hold og sæson.
    if (seasonRacesRes.error) {
      const code = seasonRacesRes.error.code;
      if (code !== "PGRST202" && code !== "42883") throw seasonRacesRes.error;
      console.warn(
        "[dashboard] #2886 season-history degraderet: RPC dashboard_my_team_season_races mangler"
          + ` (code=${code}) · team=${req.team.id} season=${season.id}`
          + " — anvend database/2026-07-25-dashboard-my-team-season-races-rpc.sql",
      );
      captureException(seasonRacesRes.error, {
        // Fast fingerprint (#2434-mønstret): alle hold der rammer den manglende
        // RPC samles i ÉT Sentry-issue i stedet for ét pr. hold. Så aflæser
        // "first seen → last seen" direkte hvor længe vinduet har stået åbent,
        // i stedet for at drukne i 80 næsten-ens issues man ikke kan datere.
        fingerprint: ["dashboard-my-team-season-races-rpc-missing"],
        tags: { feature: "dashboard-my-latest-result", degraded: "season-history-rpc-missing" },
        rpc: "dashboard_my_team_season_races",
        migration: "database/2026-07-25-dashboard-my-team-season-races-rpc.sql",
        code,
        teamId: req.team.id,
        seasonId: season.id,
      });
    }
    const { history, season_totals } = buildSeasonHistory({
      rows: seasonRacesRes.error ? [] : (seasonRacesRes.data || []),
      latestRaceId: raceId,
    });

    const { placements, stage_wins, totals } = summarizeTeamRace({
      raceMeta,
      myRows: myRowsRes.data || [],
    });
    // #4697/#4698: samme myRows/sponsorRows — ren aggregering, ingen ekstra query.
    const prize_breakdown = buildPrizeBreakdown({ myRows: myRowsRes.data || [] });
    const sponsor_payout = buildSponsorPayoutLine({ sponsorRows });
    const lastImport = (participation || []).find((p) => p.race_id === raceId)?.imported_at ?? null;

    res.json({
      race: {
        id: raceMeta.id,
        name: raceMeta.name,
        race_type: raceMeta.race_type,
        stages: raceMeta.stages,
        last_import: lastImport,
        // #2593 (del 2): server-side seen-flag i SAMME payload som løbet selv
        // — ingen ekstra roundtrip for at læse status. teams.my_result_seen_race_id
        // er undefined hvis migrationen ikke er anvendt endnu (req.team kommer
        // fra `select("*")` i requireAuth) → seen degraderer til false, samme
        // "vis badge"-adfærd som før kolonnen fandtes.
        seen: raceId === req.team.my_result_seen_race_id,
      },
      placements,
      stage_wins,
      totals,
      // #4697: foldbar sammensætning af totals.prize_money (etape/klassifikation/
      // holdbonus). #4698: sponsor-udbetalingen for DETTE løb som egen linje —
      // null hvis holdet ikke fik nogen (ingen tom linje i UI'et).
      prize_breakdown,
      sponsor_payout,
      // #2886: de foregående løb (uden det viste) + sæson til dato.
      history,
      season_totals,
      recap: {
        results: trimRecapRows(recapRows || []),
        incidents,
      },
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
}));

// POST /api/dashboard/my-latest-result/seen — #2593 (del 2): persistér SERVER-
// SIDE (teams.my_result_seen_race_id) at manageren har set kortets "Nyt"-badge
// for et givent løb, i stedet for det device-scopede localStorage-flag
// ("cz-dashboard-my-result-seen") fra #2466 — det nulstiller sig selv ved
// enhedsskifte (54,9% af besøg er mobil). Team udledes udelukkende server-side
// (req.team fra requireAuth) — klienten kan ikke markere et andet holds løb
// som set. race_id valideres mod holdets EGNE race_results-rækker for at undgå
// at et vilkårligt race-id kan skrives ind (lav risiko — det er kun en badge —
// men billig at lukke). Idempotent: gentagne kald med samme race_id er en no-op
// (samme UPDATE-værdi). Graceful degradation hvis kolonnen mangler (42703),
// samme mønster som /me/onboarding-progress/dismiss.
router.post("/dashboard/my-latest-result/seen", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  const raceId = req.body?.race_id;
  if (!raceId) return res.status(400).json({ error: "race_id required" });

  try {
    const { data: ownRow, error: ownError } = await supabase
      .from("race_results")
      .select("race_id")
      .eq("race_id", raceId)
      .eq("team_id", req.team.id)
      .limit(1)
      .maybeSingle();
    if (ownError) throw ownError;
    if (!ownRow) return res.status(404).json({ error: "No result found for this race" });

    const { error } = await supabase
      .from("teams")
      .update({ my_result_seen_race_id: raceId })
      .eq("id", req.team.id);
    if (error && error.code !== "42703") throw error;

    // GET-endpointet er cached (TTL 60s, per-team-nøgle) — uden invalidering
    // serveres seen:false op til 60s efter dette POST, og badgen dukker op
    // igen ved reload. Namespace-invalidering er acceptabel: POST'er sker kun
    // når en manager ser et NYT resultat (lav frekvens).
    invalidateNamespace("dashboard-my-latest-result");

    res.json({ ok: true });
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// ── Season Signup Routes (#4592 del 3 / #452) ─────────────────────────────────
//
// "Tilmeld dig næste sæson"-knap. Bag app_config-flaget season_signup_enabled
// (fælles med parkerings-forberedelsen, del 2 — seasonSignupFlag.js). Skriver
// KUN teams.next_season_signup_at — cutoveren (managerParking.selectTeamsToPark)
// respekterer feltet: en manager der har tilmeldt sig eksplicit parkeres
// ALDRIG, uanset inaktivitet. Denne PR flipper IKKE flaget.

// GET /api/season/signup-status — status til Dashboard-kortet. `eligible`
// afspejler SAMME inaktivitets-definition som parkerings-sweepen
// (isDormantManager, managerActivity.js — 30 dage uden login) OR allerede
// parkeret, så kortet kun vises for de managere sweepen faktisk ville ramme.
router.get("/season/signup-status", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isSeasonSignupEnabled(supabase, { isBetaTester });
    // En fejlet/manglende users-række gør userRow null/undefined, og
    // isDormantManager behandler det som inaktiv (samme fallback-retning som
    // resten af #4592 — "manglende bruger tæller som inaktiv", se
    // managerActivity.js) — det er den sikre retning for et gate der styrer
    // synligheden af en RENT DEFENSIV knap, ikke en penge-/data-mutation.
    const { data: userRow } = await supabase
      .from("users").select("last_seen").eq("id", req.user.id).maybeSingle(); // best-effort: se kommentar ovenfor
    const parked = req.team.parked_at != null;
    const dormant = isDormantManager(userRow, new Date());
    const nextSeasonNumber = (await getActiveSeasonNumber()) + 1;
    res.json({
      enabled,
      eligible: enabled && (parked || dormant),
      parked,
      signed_up: req.team.next_season_signup_at != null,
      next_season_number: nextSeasonNumber,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/season/signup — bekræft tilmelding. Idempotent (gentagne kald
// opdaterer blot timestampet). Ingen eligibility-gate her med vilje: at
// tilmelde sig tidligt/uopfordret kan aldrig skade — feltet er udelukkende
// beskyttende (forhindrer fremtidig parkering).
router.post("/season/signup", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isSeasonSignupEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "season_signup_flag_disabled" });

    const now = new Date();
    const { data, error } = await supabase
      .from("teams")
      .update({ next_season_signup_at: now.toISOString() })
      .eq("id", req.team.id)
      .select("next_season_signup_at")
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });

    const nextSeasonNumber = (await getActiveSeasonNumber()) + 1;
    res.json({
      ok: true,
      signed_up: true,
      next_season_signup_at: data?.next_season_signup_at ?? now.toISOString(),
      next_season_number: nextSeasonNumber,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/cache-stats — operational hit/miss counters per namespace
// Admin-only; used during baseline measurement and incident triage.
router.get("/admin/cache-stats", requireAdmin, async (req, res) => {
  res.json(getCacheStats());
});

// ── Finance Loan Routes ───────────────────────────────────────────────────────

// Separate finance loans from rider loan agreements to keep one canonical path per domain.

// GET /api/finance/loans — hent egne finanslån + konfiguration
router.get("/finance/loans", requireAuth, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const [loansRes, configs, debt] = await Promise.all([
      supabase.from("loans").select("*").eq("team_id", req.team.id).order("created_at", { ascending: false }),
      getLoanConfig(req.team.id),
      getTotalDebt(req.team.id),
    ]);
    // #1012: berig hver config med max-lånbart lige nu (gebyr-inkl.) via SAMME
    // formel som createLoans loft-validering — UI'et viser tallet 1:1.
    const configsWithMax = configs.map((config) => {
      const max = computeMaxLoanPrincipal({
        currentDebt: debt,
        debtCeiling: config.debt_ceiling,
        originationFeePct: config.origination_fee_pct,
      });
      if (!max) return config;
      return {
        ...config,
        max_principal: max.principal,
        max_fee: max.fee,
        max_total_debt: max.totalDebt,
      };
    });
    res.json({
      loans: loansRes.data || [],
      configs: configsWithMax,
      total_debt: debt,
      debt_ceiling: configs[0]?.debt_ceiling,
    });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/me/locked-sales — #6181: saelgers laaste salgspenge for eget hold (menu, dashboard, Oekonomi)
router.get("/me/locked-sales", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    if (!req.team) return res.json({ total: 0, sales: [] });
    res.json(await loadLockedSalesForTeam(supabase, req.team.id));
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/me/pending-releases — #8153: holdets ventende frigivelser (maerket "Leaves after {race}")
router.get("/me/pending-releases", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    if (!req.team) return res.json([]);
    res.json(await loadPendingReleasesForTeam(supabase, req.team.id));
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); /* swallow-ok: captureApiRouteError capturer til Sentry */ }
});

// POST /api/finance/loans — optag nyt finanslån
router.post("/finance/loans", requireAuth, marketWriteLimiter, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    if (!(await assertMarketOpen(req, res, "market"))) return;
    if (!assertTeamNotTransferFrozen(req, res)) return;
    const { loan_type } = req.body;
    if (!["short", "long"].includes(loan_type))
      return res.status(400).json({ error: "Invalid loan type. Use short or long", errorCode: "invalid_loan_type" });
    // Security-hardening (2026-06-20): parsér beløbet til et heltal FØR validering
    // (følger #1554). Tidligere ramte `!amount || amount < 1` den rå body-værdi, så en
    // ikke-numerisk streng eller decimal slap forbi og gav NaN i parseInt(amount) nedenfor.
    const amount = Number.parseInt(req.body.amount, 10);
    if (!Number.isInteger(amount) || amount < 1)
      return res.status(400).json({ error: "Invalid amount", errorCode: "invalid_loan_amount" });
    const loan = await createLoan(req.team.id, loan_type, amount, null, {
      actorType: FINANCE_ACTOR_TYPE.API,
      actorId: req.user.id,
    });

    // #3132: identitets-telemetri for værdibærende handling (fair-play-bevis).
    // Fire-and-forget, fail-open — må aldrig blokere svaret til klienten.
    recordIdentityEvent(supabase, {
      userId: req.user.id,
      teamId: req.team.id,
      eventType: "loan_taken",
      entityId: loan?.id,
      req,
    });

    res.json({ success: true, loan });
  } catch (e) {
    // #1012: propagér loanEngine's strukturerede kode (fx error.debtCapReached)
    // så frontend kan rendere lokaliseret via backendMessages-namespacet.
    res.status(400).json({
      error: e.message,
      ...(e.code ? { errorCode: e.code } : {}),
      ...(e.params ? { errorParams: e.params } : {}),
    });
  }
});

// POST /api/finance/loans/:id/repay — betal rate på finanslån
router.post("/finance/loans/:id/repay", requireAuth, marketWriteLimiter, async (req, res) => {
  try {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    // Security-hardening (2026-06-20): parsér FØR validering. Tidligere ramte
    // `!amount || amount < 1` den rå body-værdi, så en ikke-numerisk streng slap
    // forbi og gav NaN i parseInt(amount) nedenfor.
    const amount = Number.parseInt(req.body.amount, 10);
    if (!Number.isInteger(amount) || amount < 1) return res.status(400).json({ error: "Invalid amount", errorCode: "invalid_amount" });
    const result = await repayLoan(req.params.id, req.team.id, amount, null, {
      actorType: FINANCE_ACTOR_TYPE.API,
      actorId: req.user.id,
    });
    res.json({ success: true, ...result });
  } catch (e) {
    // #1012: samme strukturerede fejl-propagering som POST /finance/loans
    // (fx error.repayInsufficient med { available }).
    res.status(400).json({
      error: e.message,
      ...(e.code ? { errorCode: e.code } : {}),
      ...(e.params ? { errorParams: e.params } : {}),
    });
  }
});

// ── Sponsor-kontrakter (#1663, Økonomi Fase 2) ─────────────────────────────────
// Hjælper: nuværende sæsons heltal (samme idiom som resten af filen). Frisk DB /
// ingen aktiv sæson → fald tilbage til 1.
async function resolveCurrentSeasonNumber() {
  const { data: s } = await supabase
    .from("seasons")
    .select("number")
    .eq("status", "active")
    .maybeSingle();
  return s?.number ?? 1;
}

// Alle finance_transactions-typer der udgør sponsorindkomst (#1663/#2948).
// Delt mellem livstids-earnings (nedenfor) og sæson-scoped breakdown (Finance-
// sidens "Sponsor income"-sektion, ejer-godkendt mockup 4/8).
const SPONSOR_INCOME_TX_TYPES = [
  "sponsor",
  "sponsor_race_day",
  "sponsor_result_bonus",
  "sponsor_signing_bonus",
  "sponsor_objective_bonus",
];

// #4265: Sponsors-sidens Payments-fane viser divisions-tillægget (#4376) i
// Guaranteed-gruppen — det ER sponsorpenge (SPONSOR_RULES.md §3), men det
// krediteres som sin EGEN finance-type ('division_adjustment'), ikke som
// 'sponsor'. Kun den SÆSON-scopede liste udvides: livstids-`earnings` (og
// dermed Finance-sidens kontraktpanel) beholder præcis den betydning den
// altid har haft.
const SPONSOR_SEASON_TX_TYPES = [...SPONSOR_INCOME_TX_TYPES, "division_adjustment"];

// GET /api/sponsor/contract — holdets aktive sponsor-kontrakt (eller null) +
// akkumuleret sponsorindtjening siden kontraktstart (#2948: kontraktpanelet
// viser hvad aftalen faktisk har givet, pr. kilde).
//
// Udvidet med `season` — RÅ (ugrupperede) sponsor-transaktioner for den
// AKTIVE sæson, til Finance-sidens "Sponsor income"-sektion (ejer-godkendt
// mockup 4/8) og Sponsors-sidens Payments-fane (#4265). `season.stagesTotal`
// er sæsonens etapetal for holdets EGEN pulje — uden det kan Sponsors-siden
// hverken vise "stages ridden X of Y" eller hvad de resterende etaper er værd.
// Grupperings-/
// summerings-logikken er bevidst IKKE her — den bor som en ren, unit-testet
// funktion i frontend/src/lib/sponsorIncomeBreakdown.js, så den kan testes
// uden en DB. Racenavn embedded via FK (samme mønster som finance-report).
router.get("/sponsor/contract", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const contract = await getActiveContract({ supabase, teamId: req.team.id });

    let earnings = null;
    let season = null;
    if (contract) {
      // pagination-safe: one team, sponsor tx types only, since the current
      // contract started — verified max 16 rows per team repo-wide even
      // across a team's ENTIRE sponsor-tx history (#3331 audit, 2026-08-05).
      const { data: rows, error: txError } = await supabase
        .from("finance_transactions")
        .select("type, amount")
        .eq("team_id", req.team.id)
        .in("type", SPONSOR_INCOME_TX_TYPES)
        .gte("created_at", contract.created_at);
      if (txError) throw txError;
      earnings = { base: 0, raceDays: 0, results: 0, signing: 0, objective: 0, total: 0 };
      for (const r of rows || []) {
        const amount = Number(r.amount) || 0;
        if (r.type === "sponsor") earnings.base += amount;
        else if (r.type === "sponsor_race_day") earnings.raceDays += amount;
        else if (r.type === "sponsor_result_bonus") earnings.results += amount;
        else if (r.type === "sponsor_signing_bonus") earnings.signing += amount;
        else if (r.type === "sponsor_objective_bonus") earnings.objective += amount;
        earnings.total += amount;
      }

      const { data: activeSeason, error: activeSeasonError } = await supabase
        .from("seasons")
        .select("id, number")
        .eq("status", "active")
        .maybeSingle();
      if (activeSeasonError) throw activeSeasonError;
      if (activeSeason?.id) {
        // pagination-safe: one team, one season, sponsor tx types only — a
        // subset of the already-verified 16-row all-time-per-team max (#3331 audit).
        const { data: seasonRows, error: seasonTxError } = await supabase
          .from("finance_transactions")
          .select("id, type, amount, description, metadata, created_at, race_id, race:race_id(name)")
          .eq("team_id", req.team.id)
          .eq("season_id", activeSeason.id)
          .in("type", SPONSOR_SEASON_TX_TYPES)
          .order("created_at", { ascending: true });
        if (seasonTxError) throw seasonTxError;
        // #4265: sæsonens etapetal for holdets EGEN pulje. Uden det kan
        // Sponsors-siden hverken vise "stages ridden 33 of 124" eller hvad de
        // resterende etaper er værd — og et gæt er forbudt (P11: mangler tallet,
        // vises det ikke). pagination-safe: ét hold, én pulje, én sæson — S3's
        // største pulje har under 100 løb, langt under PostgREST-loftet.
        let stagesTotal = null;
        if (req.team.league_division_id) {
          const { data: poolRaces, error: poolRacesError } = await supabase
            .from("races")
            .select("stages")
            .eq("season_id", activeSeason.id)
            .eq("league_division_id", req.team.league_division_id);
          if (poolRacesError) throw poolRacesError;
          const summed = (poolRaces || []).reduce((sum, r) => sum + (Number(r.stages) || 1), 0);
          stagesTotal = summed > 0 ? summed : null;
        }
        season = {
          number: activeSeason.number,
          stagesTotal,
          transactions: (seasonRows || []).map((r) => ({
            id: r.id,
            type: r.type,
            amount: Number(r.amount) || 0,
            description: r.description || null,
            metadata: r.metadata || null,
            createdAt: r.created_at,
            raceId: r.race_id || null,
            raceName: r.race?.name || null,
          })),
        };
      }
    }
    res.json({ contract, earnings, season });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/sponsor/offers — forhandlings-tilstand for den kommende sæson:
// { negotiable, upcomingSeasonNumber, offers, pendingVariant, stageCounts,
//   teamDivision }. stageCounts (#2862): etapetal pr. tier for den kommende
// sæson så UI'et kan vise projicerede totaler pr. division — data fra
// kalenderen, ikke hardcodes.
router.get("/sponsor/offers", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const currentSeasonNumber = await resolveCurrentSeasonNumber();
    const state = await getNegotiationState({ supabase, teamId: req.team.id, currentSeasonNumber });
    let stageCounts = null;
    if (state.negotiable) {
      const counts = await loadSeasonStageCounts({ supabase, seasonNumber: state.upcomingSeasonNumber });
      stageCounts = { byTier: counts.byTier, fallbackDays: counts.fallbackDays };
    }
    // #7928 (ejer 4/12, W2): bestyrelsens tillæg på garantien skal kunne ses på
    // hvert tilbud. Samme modifier som sæsonstarten (computeBoardBaseModifier;
    // board_test_mode → 1.0). Best-effort: fejler opslaget, udelades linjen.
    let boardModifier = null;
    if (state.negotiable) {
      try {
        const testMode = await isBoardTestModeActive(supabase);
        if (testMode) {
          boardModifier = 1.0;
        } else {
          const { data: boards, error: boardsError } = await supabase
            .from("board_profiles")
            .select("negotiation_status, budget_modifier")
            .eq("team_id", req.team.id); // pagination-safe: unik (team_id, plan_type), faa raekker pr. hold
          if (boardsError) throw boardsError;
          boardModifier = computeBoardBaseModifier(boards || []);
        }
      } catch (err) {
        captureException(err);
        boardModifier = null;
      }
    }
    // #7928 (F10) · Placering lige nu ved saesonmaals-klausulen. Best-effort:
    // en fejl giver bare ingen linje.
    let divisionStanding = null;
    try {
      divisionStanding = await loadDivisionStanding({ supabase, teamId: req.team.id, seasonNumber: currentSeasonNumber });
    } catch (err) {
      captureException(err);
    }
    res.json({ ...state, stageCounts, teamDivision: req.team.division ?? null, boardModifier, divisionStanding });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/sponsor/offers/accept — manager vælger et tilbud. body: { variant }.
// #3316: hold UDEN aktiv kontrakt (state.immediate) aktiveres straks for
// INDEVÆRENDE sæson; hold der forhandler en fornyelse gemmes stadig som
// 'pending' og aktiveres først ved sæson-skiftet (uændret semantik).
router.post("/sponsor/offers/accept", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const variant = req.body?.variant;
    if (!variant) return res.status(400).json({ error: "variant required" });
    const currentSeasonNumber = await resolveCurrentSeasonNumber();
    const state = await getNegotiationState({ supabase, teamId: req.team.id, currentSeasonNumber });
    if (!state.negotiable) return res.status(409).json({ error: "Contract is locked — not negotiable this season" });
    if (!state.offers.some((o) => o.variant === variant)) return res.status(400).json({ error: "Unknown variant" });
    const contract = state.immediate
      ? await acceptOfferImmediately({ supabase, teamId: req.team.id, seasonNumber: state.upcomingSeasonNumber, variant })
      : await acceptOffer({ supabase, teamId: req.team.id, upcomingSeasonNumber: state.upcomingSeasonNumber, variant });
    res.json({ contract, upcomingSeasonNumber: state.upcomingSeasonNumber, immediate: state.immediate === true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ── Klub: faciliteter + staff (#1441 Fase 3, bølge A1 — gated bag facilities_enabled) ──
// Tynde wrappers: auth + team-guard her; al logik/fejl-mapping i facilityRoutesHandlers.js
// (unit-testet i lib/facilityRoutes.test.js — api.js selv er ikke unit-testbar).

// A4b (#2220): faciliteter/staff er admin-synlige på prod FØR flip. Gate =
// app_config-flaget ('facilities_enabled' true/"on") ELLER requester er admin.
async function resolveFacilitiesEnabled(req) {
  const stage = await readFlagStage(supabase, "facilities_enabled");
  if (evaluateFlagStage(stage)) return true;
  return await isViewerAdmin(req);
}

// GET /api/club/facilities — 5 spor m. tier, upgrade-pris, upkeep, staff, effektiv bonus.
router.get("/club/facilities", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    // #6936: drift-linjerne skjules når facilitets-upkeep ikke længere trækkes.
    const noUpkeep = await isEconomyNoUpkeepEnabled(supabase);
    // #3854: ansættelsesdialogen forklarer spejder-kapaciteten efter kontakten.
    const scoutPerStaff = await isScoutPerStaffEnabled(supabase);
    const { status, body } = await getClubFacilitiesHandler({ teamId: req.team.id }, supabase, { flags: { facilitiesEnabled, noUpkeep, scoutPerStaff } });
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/club/facilities/upgrade — body { track }. Domænefejl → 400 (flag off → 403).
router.post("/club/facilities/upgrade", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { seasonId, seasonNumber } = await resolveFacilitySeason(supabase);
    const { status, body } = await postFacilityUpgradeHandler(
      { teamId: req.team.id, track: req.body?.track, seasonId, seasonNumber },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/club/staff/candidates?role=training — deterministiske kandidater for sporet.
router.get("/club/staff/candidates", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { seasonNumber } = await resolveFacilitySeason(supabase);
    const { status, body } = await getStaffCandidatesHandler(
      { teamId: req.team.id, role: req.query?.role, seasonNumber },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/club/staff/hire — body { role, candidateName }. role_occupied → 409.
router.post("/club/staff/hire", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { seasonId, seasonNumber } = await resolveFacilitySeason(supabase);
    const { status, body } = await postStaffHireHandler(
      { teamId: req.team.id, role: req.body?.role, candidateName: req.body?.candidateName, seasonId, seasonNumber },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/club/staff/fire — body { role, staffId? }. #3489: staffId er
// valgfri (op til 2 aktive staff pr. rolle nu) — no_active_staff → 404.
router.post("/club/staff/fire", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { seasonId, seasonNumber } = await resolveFacilitySeason(supabase);
    const { status, body } = await postStaffFireHandler(
      { teamId: req.team.id, role: req.body?.role, staffId: req.body?.staffId, seasonId, seasonNumber },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/club/staff/:id — fuld evne-profil for en ejet staff. staff_not_found → 404.
// NB: registreret EFTER /club/staff/candidates (statisk sti matcher før :id-param).
router.get("/club/staff/:id", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { status, body } = await getStaffProfileHandler(
      { teamId: req.team.id, staffId: req.params.id },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/club/staff/:id/scouting-history — #3203: hvilke ryttere har DENNE
// spejder tidligere afsluttet en målrettet undersøgelse ('target'-kind) på.
// Mission-shortlists er ikke inkluderet her (se loadScoutHistory-kommentaren).
// Samme facilities_enabled-gate som søster-routen ovenfor; ejerskabs-scoping
// sker i selve queryen (team_id+staff_id sammen — et fremmed staff-id giver
// blot en tom liste, ingen 404 nødvendig for at undgå data-læk).
router.get("/club/staff/:id/scouting-history", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    if (!facilitiesEnabled) return res.status(403).json({ error: "facilities_disabled" });
    const history = await loadScoutHistory({ teamId: req.team.id, staffId: req.params.id }, supabase);
    res.json({ history, maxLevel: SCOUTING_CONFIG.maxLevel });
  } catch (e) {
    captureException(e, { tags: { route: "club-staff-scouting-history" } });
    res.status(500).json({ error: e.message });
  }
});

// POST /api/club/staff/:id/release — opsig EGET staff mod severance (4×ugentlig
// løn, #2649 — ejer-godkendt gebyr-model). staff_not_found → 404 (ukendt/ikke-
// ejet); already_released → 409 (dobbelt-klik-guard); insufficient_funds → 400.
router.post("/club/staff/:id/release", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { seasonId, seasonNumber } = await resolveFacilitySeason(supabase);
    const { status, body } = await postStaffReleaseHandler(
      { teamId: req.team.id, staffId: req.params.id, seasonId, seasonNumber },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// ── Personale-oversigt på tværs af hold (#2450) ─────────────────────────────
// Genbruger samme facilities_enabled-gate + auth/team-guard-konvention som
// klub-staff-ruterne ovenfor. Logik i lib/staffOverviewHandlers.js (unit-testet
// i staffOverview.test.js). Synlighed: candidate-niveau for ANDRES staff (aldrig
// den fulde evne-matrix — den er fortsat kun /api/club/staff/:id, for ejeren).

// GET /api/staff/directory?includeAi=1 — alt aktivt personale, tværs af hold.
router.get("/staff/directory", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const includeAi = req.query?.includeAi === "1" || req.query?.includeAi === "true";
    const { status, body } = await getStaffDirectoryHandler(
      { includeAi },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/staff/:id/public — candidate-niveau profil for vilkårlig aktiv staff
// (bruges når oversigten linker til staff, man ikke selv ejer).
router.get("/staff/:id/public", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { status, body } = await getStaffPublicProfileHandler(
      { staffId: req.params.id },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/teams/:id/public-profile — #2601: saniteret staff + faciliteter for
// VILKÅRLIGT hold (konkurrence-transparens på holdsiden). Ingen løn/kontrakt/
// opgraderings-økonomi — se teamPublicProfileHandlers.js for kontrakten.
router.get("/teams/:id/public-profile", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const facilitiesEnabled = await resolveFacilitiesEnabled(req);
    const { status, body } = await getTeamPublicProfileHandler(
      { teamId: req.params.id },
      supabase,
      { flags: { facilitiesEnabled } }
    );
    res.status(status).json(body);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/loan-config — opdater lånekonfiguration
router.patch("/admin/loan-config", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { division, loan_type, origination_fee_pct, interest_rate_pct, seasons, debt_ceiling } = req.body;
    const { data, error } = await supabase.from("loan_config")
      .update({ origination_fee_pct, interest_rate_pct, seasons, debt_ceiling, updated_at: new Date() })
      .eq("division", division)
      .eq("loan_type", loan_type)
      .select().single();
    if (error) throw error;
    res.json({ success: true, config: data });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/admin/auction-config — hent auktionskonfiguration
router.get("/admin/auction-config", requireAdmin, async (req, res) => {
  try {
    const cfg = await getAuctionConfig();
    res.json({ config: cfg });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// PUT /api/admin/auction-config — opdater auktionskonfiguration
router.put("/admin/auction-config", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { duration_hours, weekday_open_hour, weekday_close_hour, weekend_open_hour, weekend_close_hour, extension_minutes } = req.body;
    const { data, error } = await supabase.from("auction_timing_config")
      .upsert({
        id: 1,
        duration_hours: parseInt(duration_hours),
        weekday_open_hour: parseInt(weekday_open_hour),
        weekday_close_hour: parseInt(weekday_close_hour),
        weekend_open_hour: parseInt(weekend_open_hour),
        weekend_close_hour: parseInt(weekend_close_hour),
        extension_minutes: parseInt(extension_minutes),
        updated_at: new Date(),
      })
      .select().single();
    if (error) throw error;
    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.AUCTION_CONFIG_UPDATE,
      description: `Auktionsstider opdateret: ${duration_hours}t aktiv, hverdage ${weekday_open_hour}-${weekday_close_hour}, weekend ${weekend_open_hour}-${weekend_close_hour}`,
      meta: { duration_hours, weekday_open_hour, weekday_close_hour, weekend_open_hour, weekend_close_hour, extension_minutes },
    });
    res.json({ success: true, config: data });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/admin/market-value-level-correction/gate — #3449/#3750: seneste
// søndags-gate-måling (forhandlet kanal stabil?). Read-only, kalder ALDRIG
// selve målingen (den er cron-gated, se marketValueLevelCorrectionGate.js).
router.get("/admin/market-value-level-correction/gate", requireAdmin, async (req, res) => {
  try {
    const gate = await fetchLatestLevelCorrectionGate({ supabase });
    if (!gate) return res.json({ gate: null, message: "No measurement yet - the Sunday gate runs for the first time next Danish Sunday." });
    res.json({ gate });
  } catch (e) {
    if (e?.code === "42P01" || /does not exist|schema cache/i.test(String(e?.message || ""))) {
      return res.json({ gate: null, message: "Measurement table does not exist yet (migration not applied)." });
    }
    captureApiRouteError(e, req); res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/market-value-level-correction/dry-run — #3449/#3750: fuld
// populations-delta-rapport for den SENESTE grønne gate-måling. 100% read-only
// (bruger buildDryRunReport, skriver intet) — selve apply er CLI-only
// (backend/scripts/marketValueLevelCorrectionApply.js --confirm-apply), en
// bevidst sikkerhedsafvejning for en engangs-mutation af hele populationen.
router.get("/admin/market-value-level-correction/dry-run", requireAdmin, async (req, res) => {
  try {
    const { status, gate, report } = await getLevelCorrectionDryRunReport({ supabase });
    if (status !== "ok") {
      return res.status(409).json({
        error: "Gate is not green - no dry-run report available.",
        gate,
      });
    }
    res.json({ gate, report });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/admin/owner-check — #3750: er den indloggede admin også EJER
// (OWNER_USER_IDS)? Bruges af Layout til at skjule ejer-only-menupunkter.
router.get("/admin/owner-check", requireAdmin, (req, res) => {
  res.json({ isOwner: isOwnerUser(req.user?.id) });
});

// GET /api/admin/value-transition — #3750/#4000: EJER-forhåndsvisning af
// værdi-overgangen (niveau-korrektion + type-dæmpning) og de forventede
// S3-lønninger. Read-only visning af value_transition_preview, som bygges af
// backend/scripts/buildValueTransitionPreview.js — endpointet beregner INTET
// selv og rører ingen spil-tilstand. c-scenarierne ganges på i UI'et
// (niveauet er en ren multiplikator).
router.get("/admin/value-transition", requireOwner, async (req, res) => {
  try {
    const rows = await fetchAllRows(() => supabase
      .from("value_transition_preview")
      .select("rider_id, team_id, value_now, value_damped, cpv_now, cpv_damped, salary_now, salary_expected, salary_expected_no_damp, valuation_type, primary_type, is_academy, computed_at, riders(firstname, lastname)")
      .order("rider_id"));
    if (rows.length === 0) {
      return res.json({ computedAt: null, rows: [], message: "Preview not built yet - run backend/scripts/buildValueTransitionPreview.js." });
    }
    const teams = await fetchAllRows(() => supabase.from("teams").select("id, name, is_ai").order("id"));
    const teamById = new Map(teams.map((t) => [t.id, t]));
    res.json({
      computedAt: rows[0]?.computed_at ?? null,
      rows: rows.map((r) => ({
        riderId: r.rider_id,
        name: [r.riders?.firstname, r.riders?.lastname].filter(Boolean).join(" ") || r.rider_id,
        teamName: teamById.get(r.team_id)?.name ?? null,
        teamIsAi: !!teamById.get(r.team_id)?.is_ai,
        isAcademy: !!r.is_academy,
        valuationType: r.valuation_type,
        primaryType: r.primary_type,
        valueNow: r.value_now,
        valueDamped: r.value_damped,
        cpvNow: r.cpv_now,
        cpvDamped: r.cpv_damped,
        salaryNow: r.salary_now,
        salaryExpected: r.salary_expected,
        salaryExpectedNoDamp: r.salary_expected_no_damp,
      })),
    });
  } catch (e) {
    // best-effort: manglende preview-tabel (migration ikke applied endnu) er en
    // forventet tom-tilstand for admin-siden, ikke en fejl — samme mønster som
    // gate-endpointet ovenfor. Alt andet captures + 500 nedenfor.
    if (e?.code === "42P01" || /does not exist|schema cache/i.test(String(e?.message || ""))) {
      return res.json({ computedAt: null, rows: [], message: "Preview table does not exist yet (migration not applied)." });
    }
    captureApiRouteError(e, req); res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/value-preview?to=<model>&step=<0-4> — #5686: EJER-forhåndsvisning
// af hele populationens rytterværdi FØR (modellen app_config peger på nu) og
// EFTER (`to`, et id fra VALUATION_MODEL_IDS) ved trin `step`. Samme
// beregningssti som søndagskørslen (recomputeRiderValue); se
// lib/adminValuePreview.js. READ-ONLY: ingen POST findes, og intet skrives.
// Resultatet caches 5 min i hukommelsen pr. (from, to, step).
const valuePreviewService = createValuePreviewService();
router.get("/admin/value-preview", requireOwner, async (req, res) => {
  const parsed = parseValuePreviewQuery(req.query);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    res.json(await valuePreviewService.getPreview(supabase, { to: parsed.to, step: parsed.step }));
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/admin/market/pause — hent pause-state (level + paused_at + reason)
router.get("/admin/market/pause", requireAdmin, async (req, res) => {
  try {
    const state = await getMarketPauseState(supabase);
    res.json(state);
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/admin/market/pause — pause auktioner eller hele markedet
// body: { level: 'auctions' | 'all', reason?: string }
router.post("/admin/market/pause", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { level, reason } = req.body || {};
    if (!PAUSE_LEVELS.includes(level) || level === "none") {
      return res.status(400).json({ error: "level skal være 'auctions' eller 'all'" });
    }
    const trimmedReason = typeof reason === "string" ? reason.trim().slice(0, 500) : null;
    const pausedAt = new Date().toISOString();
    const { error } = await supabase.from("auction_timing_config")
      .update({
        market_pause_level: level,
        market_paused_at: pausedAt,
        market_paused_reason: trimmedReason || null,
        updated_at: pausedAt,
      })
      .eq("id", 1);
    if (error) throw error;
    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.MARKET_PAUSE,
      description: level === "all"
        ? `Hele markedet pauset${trimmedReason ? ` — ${trimmedReason}` : ""}`
        : `Auktioner pauset${trimmedReason ? ` — ${trimmedReason}` : ""}`,
      meta: { level, reason: trimmedReason || null, paused_at: pausedAt },
    });
    res.json({ success: true, level, paused_at: pausedAt, reason: trimmedReason || null });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/admin/market/resume — genoptag marked og skub auktioners calculated_end frem
router.post("/admin/market/resume", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const state = await getMarketPauseState(supabase);
    if (state.level === "none") {
      return res.status(400).json({ error: "Markedet er ikke pauset" });
    }

    const resumedAt = new Date().toISOString();

    // Skub calculated_end frem på alle aktive/extended auktioner med pause-varigheden,
    // så bydere får samme resterende tid som de havde da pausen blev slået til.
    let auctionsShifted = 0;
    if (state.pausedAt) {
      const { data: activeAuctions } = await supabase
        .from("auctions")
        .select("id, calculated_end")
        .in("status", ["active", "extended"]);
      const updates = (activeAuctions || []).map(a => ({
        id: a.id,
        calculated_end: shiftCalculatedEnd(a.calculated_end, state.pausedAt, resumedAt),
      })).filter(u => u.calculated_end !== null);
      if (updates.length > 0) {
        await Promise.all(updates.map(u =>
          supabase.from("auctions").update({ calculated_end: u.calculated_end }).eq("id", u.id)
        ));
        auctionsShifted = updates.length;
      }
    }

    const { error } = await supabase.from("auction_timing_config")
      .update({
        market_pause_level: "none",
        market_paused_at: null,
        market_paused_reason: null,
        updated_at: resumedAt,
      })
      .eq("id", 1);
    if (error) throw error;

    const elapsedMs = state.pausedAt
      ? new Date(resumedAt).getTime() - new Date(state.pausedAt).getTime()
      : 0;
    const elapsedMinutes = Math.round(elapsedMs / 60000);

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.MARKET_RESUME,
      description: `Marked genoptaget efter ${elapsedMinutes} min pause (${auctionsShifted} auktioner forlænget)`,
      meta: {
        prior_level: state.level,
        prior_reason: state.reason,
        paused_at: state.pausedAt,
        resumed_at: resumedAt,
        elapsed_ms: elapsedMs,
        auctions_shifted: auctionsShifted,
      },
    });

    res.json({
      success: true,
      auctions_shifted: auctionsShifted,
      elapsed_minutes: elapsedMinutes,
    });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// Slice 08 — sæson-cyklus
// =======================
// GET /api/admin/season-transition/preview — dry-run plan for næste transition
// #1166: kildesæson via resolveTransitionSourceSeason — efter season-end er
// sæsonen 'completed' (ingen 'active' findes), og engine'ns resume-sti (#578)
// skal kunne nås fra admin-knappen i den korrekte season-end → transition-orden.
router.get("/admin/season-transition/preview", requireAdmin, async (req, res) => {
  try {
    const fromSeason = await resolveTransitionSourceSeason({ supabase });
    if (!fromSeason) {
      return res.status(404).json({ error: "Ingen aktiv eller afsluttet sæson fundet" });
    }
    const plan = await buildTransitionPlan({ supabase, fromSeasonId: fromSeason.id });
    // #1346: samme readiness-beregning som udfør-endpointet, så UI'et kan
    // disable knappen med konkrete årsager uden at drive fra server-gaten.
    const readiness = await assessTransitionReadiness({ supabase, fromSeasonId: fromSeason.id });
    res.json({ ok: true, plan, readiness });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/admin/season-transition — udfør sæson-skifte
// Body: { fromSeasonId? (default = aktiv sæson), transitionAt? (default = nu), dryRun?, force? (#1346: bypass readiness-gate, logges) }
// dryRun=true: returnerer kun planen, ingen writes til DB.
router.post("/admin/season-transition", requireAdmin, adminWriteLimiter, async (req, res) => {
  // #2921 · Hejst ud af try'et så catch-blokken kan skrive et FEJL-anker til
  // admin_log med den sæson det faktisk gik galt på.
  let resolvedFromSeasonId = null;
  let resolvedDryRun = false;
  try {
    const { fromSeasonId: bodyFromSeasonId, transitionAt, dryRun = false } = req.body || {};
    resolvedDryRun = Boolean(dryRun);
    // Strict === true: en string "false" må aldrig tælle som override.
    const force = (req.body || {}).force === true;
    let fromSeasonId = bodyFromSeasonId;
    if (!fromSeasonId) {
      // #1166: samme fallback som preview-endpointet — seneste 'completed'
      // sæson når ingen 'active' findes (resume-stien, #578).
      const fromSeason = await resolveTransitionSourceSeason({ supabase });
      if (!fromSeason) {
        return res.status(404).json({ error: "Ingen aktiv eller afsluttet sæson fundet" });
      }
      fromSeasonId = fromSeason.id;
    }
    resolvedFromSeasonId = fromSeasonId;

    // #1346: readiness-gate FØR enhver transition-write. dryRun gates ikke
    // (ingen writes). Force er en bevidst, logget nødudgang (ejer-beslutning
    // 12/6) til resume-edge-cases og bevidst tidlig sæsonlukning.
    let beforeTransitionWrites;
    if (!dryRun) {
      const readiness = await assessTransitionReadiness({ supabase, fromSeasonId });
      if (!readiness.ready && !force) {
        return res.status(409).json({
          error: TRANSITION_BLOCKED_ERROR,
          readiness,
        });
      }
      // #6181 (ejer 13/11, fast regel): force kan aldrig tvinge et skifte forbi laaste salg.
      const pendingReleases8153 = !readiness.ready && force && readiness.checks?.no_deferred_transfers?.ok === false ? await countPendingReleasesForTransition(supabase) : 0; // #8153: samme faste regel
      if (pendingReleases8153 > 0) return res.status(409).json({ error: PENDING_RELEASE_FORCE_BLOCKED_ERROR, code: "pending_rider_releases", pending_rider_releases: pendingReleases8153, readiness });
      const heldSaleEscrows = !readiness.ready && force ? await countHeldSaleEscrowsForForce(supabase) : 0;
      if (heldSaleEscrows > 0) {
        return res.status(409).json({ error: SALE_ESCROW_FORCE_BLOCKED_ERROR, code: "held_sale_escrows", held_sale_escrows: heldSaleEscrows, readiness });
      }
      if (!readiness.ready && force) {
        beforeTransitionWrites = async () => {
          const { error: forceLogError } = await supabase.from("admin_log").insert({
            admin_user_id: req.user?.id ?? null,
            action_type: ADMIN_ACTION_TYPE.MANUAL_OVERRIDE,
            description: formatForceOverrideDescription(readiness.failed_critical),
            target_team_id: null,
            meta: { source: "season_transition_force", failed_critical: readiness.failed_critical },
          });
          if (forceLogError) {
            // Fail-closed: uden audit-spor må en forced transition ikke køre.
            throw new Error(`Force-log kunne ikke skrives: ${forceLogError.message}`);
          }
        };
      }
    }

    const result = await transitionToNextSeason({
      supabase,
      fromSeasonId,
      transitionAt: transitionAt ? new Date(transitionAt) : new Date(),
      dryRun: Boolean(dryRun),
      adminUserId: req.user?.id ?? null,
      deps: { beforeTransitionWrites },
    });

    res.json(result);
    // #5842 (ejer 25/10): værdierne opdateres straks efter et fuldført skifte, ikke
    // ved næste hele time. Samme claim pr. søndag = højst én gang. Efter svaret, så
    // skiftets HTTP-kald ikke forlænges; timetikket er sikkerhedsnettet.
    if (!dryRun && result?.ok) {
      void runValuesAfterTransition({ supabase, now: new Date(), log: console.log });
    }
  } catch (e) {
    // Expected guard refusal: no transition or force audit was performed.
    if (e?.code === 'training_settlement_blocked') {
      return res.status(400).json({ error: e.message, training_settlement: e.settlement });
    }
    // #2921 · Et 500 herfra nåede aldrig Sentry: ruten fangede fejlen selv og
    // returnerede den kun til browseren. En transition der fejler halvvejs er
    // dermed usynlig i overvågningen. Nu rapporteres den, OG der skrives et
    // FEJL-anker til admin_log som modstykke til START-ankeret i motoren.
    captureException(e, {
      tags: { phase: "season_transition_route" },
      extra: { fromSeasonId: resolvedFromSeasonId, dryRun: resolvedDryRun },
    });
    if (!resolvedDryRun) {
      // best-effort: logTransitionPhaseSafe kaster aldrig, men vi må heller ikke
      // lade et log-problem erstatte den rigtige fejlbesked til operatøren.
      await logTransitionPhaseSafe({
        supabase,
        status: TRANSITION_PHASE_STATUS.FAILED,
        fromSeasonId: resolvedFromSeasonId,
        adminUserId: req.user?.id ?? null,
        error: e.message,
      });
    }
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/adjust-balance — juster holdbalance manuelt
router.post("/admin/adjust-balance", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { team_id, amount, reason } = req.body;
    if (!team_id || amount === undefined) return res.status(400).json({ error: "team_id og amount kræves" });
    const { data: team } = await supabase.from("teams").select("balance").eq("id", team_id).single();
    if (!team) return res.status(404).json({ error: "Hold ikke fundet" });
    // Slice 07c: balance + finance_transactions atomic via RPC.
    // 07d Fase B / #240: admin-trigger → actor_type=admin, actor_id=req.user.id,
    // season_id eksplicit fra activeSeason.
    const { data: adjustSeason } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
    await incrementBalanceWithAudit(supabase, {
      teamId: team_id,
      delta: parseInt(amount),
      payload: {
        type: "admin_adjustment",
        amount: parseInt(amount),
        description: reason || "Admin justering",
        season_id: adjustSeason?.id ?? null,
        actor_type: FINANCE_ACTOR_TYPE.ADMIN,
        actor_id: req.user.id,
        source_path: "api.admin.adjustBalance",
        reason_code: FINANCE_REASON.ADMIN_BALANCE_ADJUSTMENT,
        related_entity_type: FINANCE_RELATED_ENTITY.MANUAL,
        related_entity_id: null,
      },
    });
    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.BALANCE_ADJUSTMENT,
      description: `Balance justeret med ${amount} CZ$: ${reason || "—"}`,
      target_team_id: team_id,
      meta: { amount, reason },
    });
    res.json({ success: true });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// #1996: admin transfer-window/open + close-endpoints fjernet. Markedet er altid
// åbent (ejer-direktiv 2026-06-22), så der er intet vindue at åbne/lukke. Den
// gamle open-endpoint bar også den nu-afskaffede pending_team_id-flush ("flush ved
// vindue-åbning"); den flytter til løbs-finalisering i #1995. At bevare open/close
// var desuden en aktiv fælde: et manuelt open/close kunne genskabe den
// modstridende transfer_windows-state, som getTransferWindowOpen netop er
// hardkodet til at ignorere.

// PUT /api/admin/deadline-day/override — skift override-tilstand (auto/on/off)
router.put("/admin/deadline-day/override", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { override } = req.body;
    if (!["auto", "on", "off"].includes(override)) {
      return res.status(400).json({ error: "override skal være 'auto', 'on' eller 'off'" });
    }
    const { error } = await supabase.from("auction_timing_config")
      .update({ deadline_day_override: override, updated_at: new Date().toISOString() })
      .eq("id", 1);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, override });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/admin/deadline-readiness — "Klar til deadline?"-overblik
// Returnerer alt admin har brug for at vurdere om systemet er klart til at
// transfervinduet lukker: window-state, aktive auktioner, pending offers,
// squad-violations, kalender-status.
router.get("/admin/deadline-readiness", requireAdmin, async (req, res) => {
  try {
    // Roster-floor fjernet 2026-06-05: min=0 → squad-violations rapporterer kun "over_max".
    // #1614: ét fælles roster-loft (30) for alle divisioner — matcher håndhævelsen i marketUtils.MARKET_SQUAD_LIMITS.
    const LIMITS = { 1: { min: 0, max: 30 }, 2: { min: 0, max: 30 }, 3: { min: 0, max: 30 } };

    const [
      { data: window },
      { data: activeSeason },
      { count: activeAuctionsCount },
      { count: pendingTransfersCount },
      { count: windowPendingTransfersCount },
      { count: pendingSwapsCount },
      { data: teams },
      riders,
      { data: nextSeason },
    ] = await Promise.all([
      supabase.from("transfer_windows")
        .select("id, season_id, status, closes_at, opened_at, final_whistle_sent_at, squad_enforcement_completed_at")
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
      supabase.from("seasons")
        .select("id, number, status").eq("status", "active")
        .order("number", { ascending: false }).limit(1).maybeSingle(),
      supabase.from("auctions")
        .select("id", { count: "exact", head: true })
        .in("status", ["active", "extended"]),
      supabase.from("transfer_offers")
        .select("id", { count: "exact", head: true }).eq("status", "pending"),
      supabase.from("transfer_offers")
        .select("id", { count: "exact", head: true }).eq("status", "window_pending"),
      supabase.from("swap_offers")
        .select("id", { count: "exact", head: true }).eq("status", "pending"),
      supabase.from("teams")
        .select("id, name, division").eq("is_bank", false).eq("is_ai", false).not("user_id", "is", null),
      // #1308: akademiryttere tæller ikke mod senior-cap i squad-violations-check
      // #4619: trup-leddet er delt (squads.applySeniorSquadFilter).
      fetchAllRows(() => applySeniorSquadFilter(supabase.from("riders").select("team_id").not("team_id", "is", null)).order("id")),
      supabase.from("seasons")
        .select("id, number, status").order("number", { ascending: false }).limit(2),
    ]);

    // Squad violations
    const ridersByTeam = {};
    for (const r of riders || []) {
      ridersByTeam[r.team_id] = (ridersByTeam[r.team_id] || 0) + 1;
    }
    const squadViolations = (teams || [])
      .map((t) => {
        const count = ridersByTeam[t.id] || 0;
        const limits = LIMITS[t.division] || { min: 8, max: 30 };
        let status = "ok";
        if (count < limits.min) status = "under_min";
        else if (count > limits.max) status = "over_max";
        return { team_id: t.id, team_name: t.name, division: t.division, count, ...limits, status };
      })
      .filter((s) => s.status !== "ok");

    // Faktisk kalender-tjek mod aktiv sæson
    // #5517: "har sæsonen en kalender" = har SENIORkalenderen løb. En sæson med kun
    // ungdomsløb må ikke se klar ud (squads.withSeniorSquadScope).
    let activeSeasonRacesCount = 0;
    if (activeSeason?.id) {
      const { count, error: countErr } = await withSeniorSquadScope((senior) => senior(supabase
        .from("races").select("id", { count: "exact", head: true }))
        .eq("season_id", activeSeason.id));
      if (countErr) throw new Error(`races (deadline-readiness, active): ${countErr.message}`);
      activeSeasonRacesCount = count || 0;
    }

    // Næste sæsons kalender (hvis fundet)
    const upcomingSeason = (nextSeason || []).find((s) => s.status !== "active" && s.status !== "completed");
    let upcomingSeasonRacesCount = 0;
    if (upcomingSeason?.id) {
      const { count, error: countErr } = await withSeniorSquadScope((senior) => senior(supabase
        .from("races").select("id", { count: "exact", head: true }))
        .eq("season_id", upcomingSeason.id));
      if (countErr) throw new Error(`races (deadline-readiness, upcoming): ${countErr.message}`);
      upcomingSeasonRacesCount = count || 0;
    }

    const nowMs = Date.now();
    const closesAtMs = window?.closes_at ? new Date(window.closes_at).getTime() : null;
    const secondsRemaining = closesAtMs ? Math.max(0, Math.floor((closesAtMs - nowMs) / 1000)) : null;

    res.json({
      window: window ? {
        id: window.id,
        status: window.status,
        closes_at: window.closes_at,
        opened_at: window.opened_at,
        final_whistle_sent_at: window.final_whistle_sent_at,
        squad_enforcement_completed_at: window.squad_enforcement_completed_at,
        seconds_remaining: secondsRemaining,
        closes_at_set: Boolean(window.closes_at),
      } : null,
      active_season: activeSeason || null,
      upcoming_season: upcomingSeason || null,
      counts: {
        active_auctions: activeAuctionsCount || 0,
        pending_transfers: pendingTransfersCount || 0,
        window_pending_transfers: windowPendingTransfersCount || 0,
        pending_swaps: pendingSwapsCount || 0,
        active_season_races: activeSeasonRacesCount,
        upcoming_season_races: upcomingSeasonRacesCount,
      },
      squad_violations: squadViolations,
      checks: {
        closes_at_set: { ok: Boolean(window?.closes_at), critical: true },
        window_open: { ok: window?.status === "open", critical: true },
        active_season_calendar_ready: { ok: activeSeasonRacesCount > 0, critical: false },
        upcoming_season_calendar_ready: { ok: upcomingSeasonRacesCount > 0, critical: false },
        no_squad_violations: { ok: squadViolations.length === 0, critical: false },
      },
    });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// PUT /api/admin/transfer-window/closes-at — opdater lukketidspunkt på seneste vindue
router.put("/admin/transfer-window/closes-at", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { closes_at } = req.body;
    if (!closes_at) return res.status(400).json({ error: "closes_at kræves" });
    const { data: tw } = await supabase.from("transfer_windows")
      .select("id").order("created_at", { ascending: false }).limit(1).single();
    if (!tw) return res.status(404).json({ error: "Intet transfervindue fundet" });
    const { error } = await supabase.from("transfer_windows")
      .update({ closes_at }).eq("id", tw.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ success: true, closes_at });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// GET /api/admin/season-end-preview/:seasonId — preview af sæsonafslutning
router.get("/admin/season-end-preview/:seasonId", requireAdmin, async (req, res) => {
  try {
    const { seasonId } = req.params;

    // #2951: season_standings (367/1000 rækker 25/7, samme klasse som #2907/
    // #2932) og loans (global .eq(status,"active"), ikke team-scopet — vokser
    // med aktive lån på tværs af ALLE hold) pagineret via fetchAllRows.
    const [teams, standings, loanData] = await Promise.all([
      loadHumanSeasonEndTeams(supabase),
      fetchAllRows(() => supabase
        .from("season_standings")
        .select("*")
        .eq("season_id", seasonId)
        .order("id", { ascending: true })),
      fetchAllRows(() => supabase
        .from("loans")
        .select("team_id, amount_remaining, interest_rate")
        .eq("status", "active")
        .order("id", { ascending: true })),
    ]);

    // #4385: samme flag som processSeasonStart — med upkeep_per_race_day on
    // trækkes intet fladt upkeep ved skiftet.
    const upkeepPerRaceDay = await isUpkeepPerRaceDayEnabled(supabase);
    // #6936: samme flag som processSeasonStart — intet upkeep når on.
    const noUpkeep = await isEconomyNoUpkeepEnabled(supabase);
    // #6990 · sæsonnummer til U25-målets aldersudledning (samme regel som season-end).
    const { data: previewSeason } = await supabase
      .from("seasons").select("number").eq("id", seasonId).maybeSingle();
    const preview = buildSeasonEndPreviewRows({
      teams, standings, loanData, upkeepPerRaceDay, noUpkeep,
      seasonNumber: previewSeason?.number ?? null,
    });

    res.json({ preview });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// #517: discord_settings ejes nu af backend (service_role bypasser RLS, public-read
// policy droppet 2026-05-22). Webhook URLs er secrets — masking sker server-side
// så frontend kun ser sidste 8 tegn til UI-genkendelse, fuld URL aldrig sendes.
function maskWebhookUrl(url) {
  if (!url || typeof url !== "string") return null;
  const tail = url.slice(-8);
  return `https://discord.com/api/webhooks/…${tail}`;
}

// GET /api/admin/discord-settings — list alle webhooks (maskerede URLs)
router.get("/admin/discord-settings", requireAdmin, async (req, res) => {
  const { data, error } = await supabase
    .from("discord_settings")
    .select("id, webhook_name, webhook_type, is_default, created_at, webhook_url")
    .order("created_at");
  if (error) return res.status(500).json({ error: error.message });
  const webhooks = (data || []).map((row) => ({
    id: row.id,
    webhook_name: row.webhook_name,
    webhook_type: row.webhook_type,
    is_default: row.is_default,
    created_at: row.created_at,
    webhook_url_masked: maskWebhookUrl(row.webhook_url),
  }));
  res.json({ webhooks });
});

// POST /api/admin/discord-settings — opret ny webhook
router.post("/admin/discord-settings", requireAdmin, adminWriteLimiter, async (req, res) => {
  const { webhook_name, webhook_url, webhook_type, is_default } = req.body || {};
  if (!webhook_name || !webhook_url) {
    return res.status(400).json({ error: "webhook_name og webhook_url påkrævet" });
  }
  if (!/^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//.test(webhook_url)) {
    return res.status(400).json({ error: "webhook_url skal være en Discord webhook URL" });
  }
  const { count } = await supabase
    .from("discord_settings")
    .select("id", { count: "exact", head: true });
  const shouldBeDefault = is_default === true || (count || 0) === 0;
  if (shouldBeDefault) {
    await supabase.from("discord_settings").update({ is_default: false }).neq("id", "00000000-0000-0000-0000-000000000000");
  }
  const { data, error } = await supabase
    .from("discord_settings")
    .insert({
      webhook_name,
      webhook_url,
      webhook_type: webhook_type || "general",
      is_default: shouldBeDefault,
    })
    .select("id")
    .single();
  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json({ id: data.id, is_default: shouldBeDefault });
});

// PATCH /api/admin/discord-settings/:id/default — sæt som standard-webhook
router.patch("/admin/discord-settings/:id/default", requireAdmin, adminWriteLimiter, async (req, res) => {
  const { id } = req.params;
  const { error: clearErr } = await supabase
    .from("discord_settings")
    .update({ is_default: false })
    .neq("id", id);
  if (clearErr) return res.status(500).json({ error: clearErr.message });
  const { error } = await supabase
    .from("discord_settings")
    .update({ is_default: true })
    .eq("id", id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// DELETE /api/admin/discord-settings/:id
router.delete("/admin/discord-settings/:id", requireAdmin, adminWriteLimiter, async (req, res) => {
  const { error } = await supabase
    .from("discord_settings")
    .delete()
    .eq("id", req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// POST /api/admin/discord-settings/:id/test — test gemte webhook via stored URL
// Frontend kan kalde denne i stedet for selv at indsende URL (som vi ikke længere returnerer).
router.post("/admin/discord-settings/:id/test", requireAdmin, adminWriteLimiter, async (req, res) => {
  const { data, error } = await supabase
    .from("discord_settings")
    .select("webhook_url")
    .eq("id", req.params.id)
    .single();
  if (error || !data) return res.status(404).json({ error: "Webhook ikke fundet" });
  const result = await sendTestEmbed(data.webhook_url);
  res.json({ ...result, timestamp: new Date().toISOString() });
});

// POST /api/admin/discord/sync-division-roles — #2153: reconcile alle linkede
// spilleres Discord-gruppe-rolle mod spillets league_division_id. Kør manuelt
// efter sæson-skift/op-nedrykning; cron kører den også dagligt (selv-helende).
router.post("/admin/discord/sync-division-roles", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const botToken = getBotToken();
    if (!botToken) return res.status(400).json({ error: "Bot-token ikke sat på serveren" });
    const result = await syncAllDivisionRoles({ supabase, botToken });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/sync-dyn-cyclist + /api/admin/import-results-sheets fjernet
// 2026-06-12 (#1180 pkt 3+4): dyn_cyclist-syncen kunne overskrive de fiktive
// rytteres stats med et gammelt PCM-ark (spillet ejer selv stats efter #677),
// og Sheets-resultatimport døde med egen race-motor jf. #1179-kill-listen.

// POST /api/admin/import-results-pcm (PCM-nødimport) fjernet 2026-10-24 (#7082):
// ejer-beslutning, PCM-resultatimporten skal aldrig bruges igen.

// GET /api/admin/race-engine-status — flag-state + scheduled løb med readiness (#1102)
router.get("/admin/race-engine-status", requireAdmin, async (req, res) => {
  try {
    res.json(await getRaceEngineStatus({ supabase }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/simulate-race — afvikl ét løb via race-motoren (#1102).
// body: { race_id, dry_run } — dry_run=true giver preview uden DB-writes (tilladt ved flag OFF).
router.post("/admin/simulate-race", requireAdmin, adminWriteLimiter, async (req, res) => {
  const dryRun = req.body?.dry_run === true || req.body?.dry_run === "true";
  // Detaljeret Discord-notifikation (kun ved rigtig afvikling) — spejler PCM-importen.
  const notifyDiscord = dryRun
    ? null
    : async ({ race, resultRows, incidents }) => {
        const { urls, label } = await getResultWebhooksAndLabel(race.league_division_id);
        if (!urls.length) return;
        const embed = buildRaceSimEmbed({ race, resultRows, incidents, divisionLabel: label });
        for (const url of urls) {
          await sendWebhook(url, { embeds: [{ ...embed, footer: { text: "Cycling Zone" } }] });
        }
      };
  try {
    const result = await runAdminSimulateRace({
      supabase, raceId: req.body?.race_id, dryRun,
      ensureSeasonStandings, updateStandings, notifyDiscord,
    });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /api/admin/races/:id/simulate-stage — afvikl PRÆCIS én etape (WS1 Fase 3).
// Manuel fallback + test-trigger for stage-scheduleren. stageIndex udledes server-side
// af races.stages_completed. body: { dry_run } — dry_run=true giver preview (tilladt ved flag OFF).
router.post("/admin/races/:id/simulate-stage", requireAdmin, adminWriteLimiter, async (req, res) => {
  const dryRun = req.body?.dry_run === true || req.body?.dry_run === "true";
  const notifyDiscord = dryRun
    ? null
    : async ({ race, resultRows, incidents }) => {
        const { urls, label } = await getResultWebhooksAndLabel(race.league_division_id);
        if (!urls.length) return;
        const embed = buildRaceSimEmbed({ race, resultRows, incidents, divisionLabel: label });
        for (const url of urls) {
          await sendWebhook(url, { embeds: [{ ...embed, footer: { text: "Cycling Zone" } }] });
        }
      };
  try {
    const result = await runAdminSimulateStage({
      supabase, raceId: req.params.id, dryRun,
      ensureSeasonStandings, updateStandings, notifyDiscord,
    });
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// GET /api/admin/prize-payout-preview — vis betalte og udestående præmier for en sæson
router.get("/admin/prize-payout-preview", requireAdmin, async (req, res) => {
  const { season_id } = req.query;
  if (!season_id) return res.status(400).json({ error: "season_id påkrævet" });
  try {
    const preview = await getSeasonPrizePreview(season_id, supabase);
    res.json(preview);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/pay-prizes-to-date — udbetal alle udestående præmier for en sæson
router.post("/admin/pay-prizes-to-date", requireAdmin, adminWriteLimiter, async (req, res) => {
  const { season_id } = req.body;
  if (!season_id) return res.status(400).json({ error: "season_id påkrævet" });
  try {
    const result = await paySeasonPrizesToDate(season_id, req.user.id, supabase);
    // #1663: udbetal også per-løbsdag-sponsor-indkomst så manuel trigger betaler
    // det samme som auto-sweep'en (idempotent per (race, team)).
    const sponsor = await payRaceDaySponsorsToDate(season_id, supabase, {
      actorType: FINANCE_ACTOR_TYPE.ADMIN,
    });
    res.json({ ...result, sponsor_credited: sponsor.credited });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/users — list alle brugere med hold
router.get("/admin/users", requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("users")
      .select("id, email, username, role, created_at, teams(id, name, division)")
      .order("created_at", { ascending: false });
    if (error) throw error;
    res.json({ users: data || [] });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// DELETE /api/admin/users/:userId — slet bruger permanent
router.delete("/admin/users/:userId", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId === req.user.id) return res.status(400).json({ error: "Kan ikke slette dig selv" });

    const { data: target } = await supabase
      .from("users").select("email, username").eq("id", userId).single();
    if (!target) return res.status(404).json({ error: "Bruger ikke fundet" });

    // #2245: permanente test-konti (test-a/b/seller, docs/TESTING.md) er blevet slettet
    // 2x ved fejl som del af oprydning i disposable workflow-exec-konti — kræv eksplicit
    // bekræftelse så et bulk-sweep ikke rammer dem igen.
    const { data: testTeam } = await supabase
      .from("teams").select("id").eq("user_id", userId).eq("is_test_account", true).maybeSingle();
    if (testTeam && req.body?.confirm_test_account !== true) {
      return res.status(409).json({
        error: "This is a permanent test account. Confirm explicitly to delete it.",
        errorCode: "test_account_delete_needs_confirm",
        errorParams: { username: target.username },
      });
    }

    // Nullify non-cascade FK references to prevent RESTRICT violations
    await Promise.allSettled([
      supabase.from("import_log").update({ imported_by: null }).eq("imported_by", userId),
    ]);

    // Delete profile row (cascades to notifications, sets NULL on teams.user_id)
    const { error: deleteErr } = await supabase.from("users").delete().eq("id", userId);
    if (deleteErr) throw deleteErr;

    // Remove Supabase Auth account
    const { error: authErr } = await supabase.auth.admin.deleteUser(userId);
    if (authErr) throw authErr;

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.USER_DELETED,
      description: `Bruger slettet: ${target.username} (${target.email})`,
      meta: { deleted_user_id: userId },
    });

    res.json({ success: true });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/users/:userId/role — skift brugerrolle
router.patch("/admin/users/:userId/role", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { userId } = req.params;
    const { role } = req.body;
    if (!["admin", "manager"].includes(role)) return res.status(400).json({ error: "Ugyldig rolle" });
    if (userId === req.user.id) return res.status(400).json({ error: "Kan ikke ændre din egen rolle" });

    const { data, error } = await supabase
      .from("users").update({ role }).eq("id", userId).select("username").single();
    if (error) throw error;

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.ROLE_CHANGED,
      description: `Rolle ændret for ${data.username} → ${role}`,
      meta: { user_id: userId, role },
    });

    res.json({ success: true });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// ── #5259 · Beta-adgang, ejerens side ────────────────────────────────────────
//
// Fire ruter. INGEN af dem aendrer hvordan et flag i stadie `beta` evalueres —
// gaten er stadig isViewerBetaTester + evaluateFlagStage, server-side. Her
// saettes kun HVEM der er beta-tester og HVILKET stadie et flag staar i.

// GET /api/admin/beta-access — hvem venter paa svar, og hvem er med
router.get("/admin/beta-access", requireAdmin, async (req, res) => {
  try {
    res.json(await listBetaAccess(supabase));
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/users/:userId/beta — kontakten pr. bruger (uden om ansoegningen)
router.patch("/admin/users/:userId/beta", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { userId } = req.params;
    const { is_beta_tester: isBetaTester } = req.body;
    // Fejl-strengene i de fire #5259-admin-ruter er EN + errorCode (#1053), ikke
    // dansk som de aeldre admin-ruter: i18n-ratchet'en (#1068) maa ikke vokse i
    // api.js, som ogsaa betjener spillere. Admin-fladen oversaetter koderne
    // lokalt (frontend/src/pages/admin er EXEMPT_DIRS og er dansk).
    if (typeof isBetaTester !== "boolean") {
      return res.status(400).json({
        error: "is_beta_tester must be true or false", errorCode: "beta_invalid_payload",
      });
    }

    const result = await setBetaTester(supabase, {
      userId, isBetaTester, adminUserId: req.user.id,
    });

    // best-effort: revisionssporet maa ikke rulle selve handlingen tilbage —
    // kontakten ER sat. En fejlet log bobler til Sentry, ikke til admin.
    const { error: logError } = await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.BETA_TESTER_CHANGED,
      description: `Beta-tester ${isBetaTester ? "sat" : "fjernet"} for ${result.username ?? userId}`,
      meta: { user_id: userId, is_beta_tester: isBetaTester, source: "admin_toggle" },
    });
    if (logError) captureApiRouteError(logError, req);

    res.json({ success: true, is_beta_tester: isBetaTester, username: result.username });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// POST /api/admin/beta-requests/:userId/decide — svar paa en ansoegning
// (saetter kontakten OG lægger een besked i spillerens indbakke)
router.post("/admin/beta-requests/:userId/decide", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { userId } = req.params;
    const { approved } = req.body;
    if (typeof approved !== "boolean") {
      return res.status(400).json({
        error: "approved must be true or false", errorCode: "beta_invalid_payload",
      });
    }

    const result = await decideBetaRequest(supabase, {
      userId, approved, adminUserId: req.user.id,
    });

    // best-effort, samme grund som ovenfor: beslutningen er truffet og beskeden
    // sendt, og en fejlet log-raekke maa ikke lade admin tro det modsatte.
    const { error: logError } = await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.BETA_TESTER_CHANGED,
      description: `Beta-ansøgning ${approved ? "godkendt" : "afvist"} for bruger ${userId}`,
      meta: {
        user_id: userId,
        is_beta_tester: approved,
        source: "beta_request",
        status: approved ? BETA_REQUEST_STATUS.APPROVED : BETA_REQUEST_STATUS.REJECTED,
        notified: result.notified,
      },
    });
    if (logError) captureApiRouteError(logError, req);

    res.json({ success: true, notified: result.notified, access: result.access });
  } catch (e) {
    if (isBetaRequestsMissing(e)) {
      res.set("Retry-After", "60");
      return res.status(503).json({
        error: "The beta table is not migrated yet. Try again shortly",
        errorCode: "beta_migration_pending",
      });
    }
    captureApiRouteError(e, req); res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/feature-flags — stadie-tavlen (kun flag der gaar gennem
// evaluateFlagStage; se lib/stageFlagCatalog.js for hvorfor det ikke er
// "alt i app_config")
router.get("/admin/feature-flags", requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("app_config")
      .select("key, value, updated_at")
      .in("key", STAGE_FLAGS.map((f) => f.key));
    if (error) throw error;

    const byKey = new Map((data ?? []).map((row) => [row.key, row]));
    res.json({
      // Tavlen maa aldrig vise noget andet end det spilleren faar; binaere
      // noegler og boolean-raekker vises uden "beta" (#5259, #6181).
      flags: STAGE_FLAGS.map((flag) => adminFlagView(flag, byKey.get(flag.key))),
    });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/feature-flags/:key — flyt eet flag mellem off/beta/on
router.patch("/admin/feature-flags/:key", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { key } = req.params;
    const { stage } = req.body;

    const flag = findStageFlag(key);
    // Hvid liste, ikke sortliste: en fritekst-noegle her ville kunne skrive
    // "beta" i fx email_loop_mode, hvis ordforraad er off|dry_run|on — og det
    // moduls fail-safe ville laese det som "off". Tavlen skriver kun i de
    // noegler der faktisk forstaar tre-stadie-modellen.
    if (!flag) {
      return res.status(400).json({
        error: `Unknown stage flag: ${key}`, errorCode: "flag_unknown",
      });
    }
    if (!isValidFlagStage(stage)) {
      return res.status(400).json({
        error: "stage must be off, beta or on", errorCode: "flag_invalid_stage",
      });
    }
    // #6181: binaere noegler laeses kun som "on"; "beta" ville stille betyde slukket for alle.
    // Samme svar som boolean-raekkerne nedenfor (genbruger deres oversaettelse).
    if (PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes(key) && stage === "beta") {
      return res.status(409).json({ error: "This flag is on/off only and has no beta stage", errorCode: "flag_boolean_only" });
    }

    // Een laesning, to formaal: det forrige stadie til admin_log, og om raekken
    // overhovedet FINDES. Det sidste afgoer om vi maa skrive `description` —
    // se upserten nedenfor.
    const { data: existingRow, error: readError } = await supabase
      .from("app_config").select("value").eq("key", key).maybeSingle();
    if (readError) throw readError;
    const previousRaw = existingRow ? existingRow.value : null;

    if (typeof previousRaw === "boolean" && stage === "beta") {
      // Boolean-flag (gammelt skema) har aldrig haft et beta-stadie. At skrive
      // "beta" ville virke — men fladen viser dem read-only som on/off, og en
      // skjult vej dertil ville goere tavlen og virkeligheden uenige.
      return res.status(409).json({
        error: "This flag is a boolean flag (on/off) and has no beta stage",
        errorCode: "flag_boolean_only",
      });
    }

    const { error } = await supabase.from("app_config").upsert(
      {
        key,
        value: stage,
        updated_at: new Date().toISOString(),
        // Kolonnen har stået ubrugt siden 2026-05-16: et flag-skift er den ene
        // app_config-skrivning der har en navngiven ansvarlig, og admin_log
        // alene kan ikke svare "hvem satte den værdi der står der NU".
        updated_by: req.user.id,
        // `description` skrives KUN når rækken oprettes. De fleste flag-rækker
        // har en håndskrevet beskrivelse fra deres egen migration ("Flippes til
        // daily tidligst S3-cutover…"), og en upsert der altid sendte feltet
        // med, ville overskrive den dokumentation hver eneste gang ejeren
        // flyttede flaget. PostgREST sætter kun de kolonner der er i payloaden.
        ...(existingRow ? {} : {
          description: `#5259: stadie-flag (off|beta|on) styret fra Admin > System. Område: ${flag.area}.`,
        }),
      },
      { onConflict: "key" },
    );
    if (error) throw error;
    clearFlagStageCache({ client: supabase, key }); // #8143 (H): skiftet slår igennem straks

    // best-effort: flaget ER flyttet. En fejlet log-raekke maa ikke faa admin
    // til at trykke igen paa noget der allerede er sket.
    const { error: logError } = await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.FEATURE_FLAG_CHANGED,
      description: `Flag ${key} (${flag.label}) sat til ${stage}`,
      meta: { key, stage, previous: normalizeStageValue(previousRaw), area: flag.area },
    });
    if (logError) captureApiRouteError(logError, req);

    res.json({ success: true, key, stage });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// ── Slice 07e · Admin økonomi-dashboard ──────────────────────────────────────

// Fase B blev udrullet 2026-05-09 17:00 UTC; rows skrevet før den tid mangler
// audit-kolonner og er forventede legacy-NULL'er — health-endpointet skelner.
const PHASE_B_DEPLOY_CUTOFF = "2026-05-09T17:00:00Z";
const STARTING_BALANCE = 500000; // #1717: matcher INITIAL_BALANCE/DEFAULT_BETA_BALANCE (drift-invariant)
const FINANCE_TX_MAX_LIMIT = 200;
const FINANCE_TX_DEFAULT_LIMIT = 50;

// GET /api/admin/economy-overview — per-hold økonomi-overblik
router.get("/admin/economy-overview", requireAdmin, async (req, res) => {
  try {
    const { division, q, include_ai, include_frozen } = req.query;
    const includeAi = include_ai === "true" || include_ai === "1";
    const includeFrozen = include_frozen === "true" || include_frozen === "1";

    let teamsQuery = supabase
      .from("teams")
      .select("id, name, division, balance, sponsor_income, is_ai, is_bank, is_frozen, user_id")
      .eq("is_bank", false);
    if (division) teamsQuery = teamsQuery.eq("division", parseInt(division, 10));
    if (q) teamsQuery = teamsQuery.ilike("name", `%${q}%`);
    if (!includeAi) teamsQuery = teamsQuery.eq("is_ai", false);
    if (!includeFrozen) teamsQuery = teamsQuery.eq("is_frozen", false);

    const { data: teams, error: teamsErr } = await teamsQuery.order("division").order("name");
    if (teamsErr) throw teamsErr;

    if (!teams || teams.length === 0) return res.json({ teams: [] });

    const divisions = [...new Set(teams.map((t) => t.division))];
    const teamIds = teams.map((t) => t.id);

    const [{ data: loanConfigs }, { data: activeLoans }] = await Promise.all([
      supabase.from("loan_config").select("division, debt_ceiling").in("division", divisions),
      supabase.from("loans").select("team_id, amount_remaining").in("team_id", teamIds).eq("status", "active"),
    ]);

    const ceilingByDivision = new Map();
    for (const cfg of loanConfigs || []) ceilingByDivision.set(cfg.division, cfg.debt_ceiling);

    const debtByTeam = new Map();
    for (const loan of activeLoans || []) {
      debtByTeam.set(loan.team_id, (debtByTeam.get(loan.team_id) || 0) + (loan.amount_remaining || 0));
    }

    const enriched = teams.map((t) => {
      const totalDebt = debtByTeam.get(t.id) || 0;
      const debtCeiling = ceilingByDivision.get(t.division) || 0;
      return {
        id: t.id,
        name: t.name,
        division: t.division,
        balance: t.balance,
        sponsor_income: t.sponsor_income,
        total_debt: totalDebt,
        debt_ceiling: debtCeiling,
        debt_ratio: computeDebtRatio(totalDebt, debtCeiling),
        sustainability: computeSustainabilityTier(totalDebt, debtCeiling),
        is_ai: t.is_ai,
        is_frozen: t.is_frozen,
      };
    });

    res.json({ teams: enriched });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/teams/:teamId/freeze — frys et hold (skjul fra standings, sponsor, board, beta-reset).
// Bevarer user_id + balance + rytter-historik så holdet kan optøs igen senere.
// Refs #452 — manager der ikke kan stille hold ved sæsonstart skal kunne sættes på pause.
router.post("/admin/teams/:teamId/freeze", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { teamId } = req.params;
    const { reason } = req.body || {};

    const { data: team, error: loadErr } = await supabase
      .from("teams")
      .select("id, name, is_ai, is_bank, is_frozen, division")
      .eq("id", teamId)
      .maybeSingle();
    if (loadErr) throw loadErr;
    if (!team) return res.status(404).json({ error: "Hold ikke fundet" });
    if (team.is_ai) return res.status(400).json({ error: "AI-hold kan ikke fryses" });
    if (team.is_bank) return res.status(400).json({ error: "Bank-hold kan ikke fryses" });
    if (team.is_frozen) return res.status(409).json({ error: "Hold er allerede frosset" });

    const { error: updateErr } = await supabase
      .from("teams").update({ is_frozen: true }).eq("id", teamId);
    if (updateErr) throw updateErr;

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.TEAM_FROZEN,
      description: `Hold frosset: ${team.name} (D${team.division})${reason ? ` — ${reason}` : ""}`,
      meta: { team_id: teamId, team_name: team.name, division: team.division, reason: reason || null },
    });

    res.json({ success: true, team_id: teamId, is_frozen: true });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/teams/:teamId/unfreeze — optø et tidligere frosset hold.
// Holdet returnerer til standings, sponsor-payouts og board-flow ved næste sæson-start / cron-tick.
router.post("/admin/teams/:teamId/unfreeze", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { teamId } = req.params;
    const { reason } = req.body || {};

    const { data: team, error: loadErr } = await supabase
      .from("teams")
      .select("id, name, is_frozen, division")
      .eq("id", teamId)
      .maybeSingle();
    if (loadErr) throw loadErr;
    if (!team) return res.status(404).json({ error: "Hold ikke fundet" });
    if (!team.is_frozen) return res.status(409).json({ error: "Hold er ikke frosset" });

    const { error: updateErr } = await supabase
      .from("teams").update({ is_frozen: false }).eq("id", teamId);
    if (updateErr) throw updateErr;
    // #6773: et optøet hold får et mandat for den aktive sæson (kaster aldrig).
    await ensureMandateForReturningTeam(supabase, { teamId });

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.TEAM_UNFROZEN,
      description: `Hold optøet: ${team.name} (D${team.division})${reason ? ` — ${reason}` : ""}`,
      meta: { team_id: teamId, team_name: team.name, division: team.division, reason: reason || null },
    });

    res.json({ success: true, team_id: teamId, is_frozen: false });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/finance-transactions — paginated + filtreret tx-historik
router.get("/admin/finance-transactions", requireAdmin, async (req, res) => {
  try {
    const {
      type, team_id, season_id, actor_type, reason_code, source_path,
      related_entity_type, related_entity_id,
      date_from, date_to, amount_min, amount_max,
    } = req.query;

    let limit = parseInt(req.query.limit ?? FINANCE_TX_DEFAULT_LIMIT, 10);
    if (!Number.isFinite(limit) || limit < 1) limit = FINANCE_TX_DEFAULT_LIMIT;
    if (limit > FINANCE_TX_MAX_LIMIT) limit = FINANCE_TX_MAX_LIMIT;
    let offset = parseInt(req.query.offset ?? 0, 10);
    if (!Number.isFinite(offset) || offset < 0) offset = 0;

    let query = supabase
      .from("finance_transactions")
      .select(
        "id, team_id, type, amount, description, season_id, race_id, created_at, related_loan_id, " +
        "actor_type, actor_id, source_path, reason_code, before_balance, after_balance, " +
        "related_entity_type, related_entity_id, idempotency_key, " +
        "team:team_id(id, name, division), season:season_id(id, number)",
        { count: "exact" }
      );

    if (type) query = query.eq("type", type);
    if (team_id) query = query.eq("team_id", team_id);
    if (season_id) query = query.eq("season_id", season_id);
    if (actor_type) query = query.eq("actor_type", actor_type);
    if (reason_code) query = query.eq("reason_code", reason_code);
    if (related_entity_type) query = query.eq("related_entity_type", related_entity_type);
    if (related_entity_id) query = query.eq("related_entity_id", related_entity_id);
    if (source_path) query = query.ilike("source_path", `%${source_path}%`);
    if (date_from) query = query.gte("created_at", date_from);
    if (date_to) query = query.lte("created_at", date_to);
    if (amount_min) query = query.gte("amount", parseInt(amount_min, 10));
    if (amount_max) query = query.lte("amount", parseInt(amount_max, 10));

    query = query.order("created_at", { ascending: false }).range(offset, offset + limit - 1);

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({
      transactions: data || [],
      total: count ?? 0,
      limit,
      offset,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/economy-health — health-widgets (NULL-counter + balance-drift)
router.get("/admin/economy-health", requireAdmin, async (req, res) => {
  try {
    const [
      { count: preNull },
      { count: postNull },
      { count: postPopulated },
      { count: totalTx },
      humanTeams,
    ] = await Promise.all([
      supabase
        .from("finance_transactions")
        .select("id", { count: "exact", head: true })
        .lt("created_at", PHASE_B_DEPLOY_CUTOFF)
        .is("actor_type", null),
      supabase
        .from("finance_transactions")
        .select("id", { count: "exact", head: true })
        .gte("created_at", PHASE_B_DEPLOY_CUTOFF)
        .is("actor_type", null),
      supabase
        .from("finance_transactions")
        .select("id", { count: "exact", head: true })
        .gte("created_at", PHASE_B_DEPLOY_CUTOFF)
        .not("actor_type", "is", null),
      supabase.from("finance_transactions").select("id", { count: "exact", head: true }),
      // #2962: humanTeams (160 rækker 25/7, #2951-klasse) — pagineret via fetchAllRows.
      fetchAllRows(() => supabase
        .from("teams")
        .select("id, balance")
        .not("user_id", "is", null)
        .eq("is_ai", false)
        .eq("is_bank", false)
        .order("id", { ascending: true })),
    ]);

    const teamIds = (humanTeams || []).map((t) => t.id);
    let driftTeams = 0;
    let maxDrift = 0;
    if (teamIds.length > 0) {
      // #2962: AKTIV bug, ikke kun forebyggende — 5212 finance_transactions-rækker
      // for menneskehold målt 25/7 (5,2x over 1000-loftet). Naivt .in() truncerede
      // stille drift-beregningen til kun de første 1000 rækker. Pagineret via
      // fetchAllRows; .order("id") som stabilt tiebreak.
      const txRows = await fetchAllRows(() => supabase
        .from("finance_transactions")
        .select("team_id, amount")
        .in("team_id", teamIds)
        .order("id", { ascending: true }));
      const sumByTeam = new Map();
      for (const row of txRows || []) {
        sumByTeam.set(row.team_id, (sumByTeam.get(row.team_id) || 0) + (row.amount || 0));
      }
      for (const t of humanTeams) {
        const expected = STARTING_BALANCE + (sumByTeam.get(t.id) || 0);
        const drift = Math.abs(t.balance - expected);
        if (drift > 0) driftTeams += 1;
        if (drift > maxDrift) maxDrift = drift;
      }
    }

    res.json({
      finance_null_actor_type: {
        pre_phase_b: preNull ?? 0,
        post_phase_b: postNull ?? 0,
        post_phase_b_populated: postPopulated ?? 0,
        total: totalTx ?? 0,
      },
      balance_drift: {
        teams_with_drift: driftTeams,
        max_drift: maxDrift,
        teams_checked: teamIds.length,
        starting_balance: STARTING_BALANCE,
      },
      deploy_cutoff: PHASE_B_DEPLOY_CUTOFF,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/admin-log — paginated + filtreret feed af admin-handlinger
router.get("/admin/admin-log", requireAdmin, async (req, res) => {
  try {
    const { action_type, admin_user_id, target_team_id, target_rider_id, date_from, date_to } = req.query;

    let limit = parseInt(req.query.limit ?? FINANCE_TX_DEFAULT_LIMIT, 10);
    if (!Number.isFinite(limit) || limit < 1) limit = FINANCE_TX_DEFAULT_LIMIT;
    if (limit > FINANCE_TX_MAX_LIMIT) limit = FINANCE_TX_MAX_LIMIT;
    let offset = parseInt(req.query.offset ?? 0, 10);
    if (!Number.isFinite(offset) || offset < 0) offset = 0;

    let query = supabase
      .from("admin_log")
      .select(
        "id, admin_user_id, action_type, description, target_team_id, target_rider_id, meta, created_at",
        { count: "exact" }
      );

    if (action_type) query = query.eq("action_type", action_type);
    if (admin_user_id) query = query.eq("admin_user_id", admin_user_id);
    if (target_team_id) query = query.eq("target_team_id", target_team_id);
    if (target_rider_id) query = query.eq("target_rider_id", target_rider_id);
    if (date_from) query = query.gte("created_at", date_from);
    if (date_to) query = query.lte("created_at", date_to);

    query = query.order("created_at", { ascending: false }).range(offset, offset + limit - 1);

    const { data, error, count } = await query;
    if (error) throw error;

    res.json({ entries: data || [], total: count ?? 0, limit, offset });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/cron-runs — finance_transactions grupperet per cron-tick / request-burst
router.get("/admin/cron-runs", requireAdmin, async (req, res) => {
  try {
    const { actor_type, source_path, date_from, date_to } = req.query;
    const windowSeconds = parseInt(req.query.window_seconds ?? 5, 10);

    // Default: sidste 7 dage. Grouping kræver hele tx-vinduet i memory, så
    // begræns altid til en max-batch (matcher FINANCE_TX_MAX_LIMIT × ~100).
    const fromDefault = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    let query = supabase
      .from("finance_transactions")
      .select("id, team_id, amount, created_at, actor_type, actor_id, source_path, reason_code")
      .not("actor_id", "is", null)
      .not("source_path", "is", null)
      .gte("created_at", date_from || fromDefault);
    if (date_to) query = query.lte("created_at", date_to);
    if (actor_type) query = query.eq("actor_type", actor_type);
    if (source_path) query = query.ilike("source_path", `%${source_path}%`);

    // Hard cap så vi aldrig trækker hele tabellen ind ved et fejl-filter.
    query = query.order("created_at", { ascending: false }).limit(20000);

    const { data, error } = await query;
    if (error) throw error;

    const runs = groupCronRuns(data || [], { windowSeconds });
    res.json({
      runs,
      total_tx: (data || []).length,
      window_seconds: windowSeconds,
      date_from: date_from || fromDefault,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/admin/races/:raceId : slet løb.
//
// SPRÆNGRADIUS. Sletningen cascader til `race_results` OG, siden #4294
// (database/2026-08-27-4294-peak-plan-cascade.sql), til `rider_peak_plans`
// via `target_race_id`. Sletter du ét løb, sletter du samtidig HVERT holds
// formplan for det løb, tavst og uden ejer-bekræftelse. Planerne kan ikke
// gendannes herfra; managerens valg af peak-vindue er væk.
//
// Det er den ønskede adfærd (et vindue uden sit målløb er meningsløst i alle tre
// lag, se migrationens hoved), men den er ikke synlig fra kaldstedet. Skal du
// slette løb i bulk, fx ved en kalender-regenerering, så tag backup af
// `rider_peak_plans` FØRST. Køreplan: docs/runbooks/2026-08-27-s3-kalender-regenerering.md.
router.delete("/admin/races/:raceId", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { raceId } = req.params;
    const { data: race } = await supabase
      .from("races").select("name").eq("id", raceId).single();
    if (!race) return res.status(404).json({ error: "Løb ikke fundet" });

    const { error } = await supabase.from("races").delete().eq("id", raceId);
    if (error) throw error;

    await supabase.from("admin_log").insert({
      admin_user_id: req.user.id,
      action_type: ADMIN_ACTION_TYPE.RACE_DELETED,
      description: `Løb slettet: ${race.name}`,
      meta: { race_id: raceId, name: race.name },
    });

    res.json({ success: true });
  } catch (e) { captureApiRouteError(e, req); res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════════════════════════════
// PRESENCE & ONLINE STATUS
// ═══════════════════════════════════════════════════════════════════════════════

// #6343: tallet gemmes i 30 s pr. proces, så COUNT-forespørgslen mod users ikke
// vokser med antallet af åbne faner (hver fane sender presence hvert 60. sekund).
// "Online" er i forvejen 30-min-granularitet (#5385), så 30 s forsinkelse er usynlig.
const ONLINE_COUNT_TTL_MS = 30 * 1000;
let onlineCountCache = { value: null, at: 0 };

async function countOnlineUsers() {
  if (onlineCountCache.value !== null && Date.now() - onlineCountCache.at < ONLINE_COUNT_TTL_MS) {
    return onlineCountCache.value;
  }
  const cutoff = onlineCutoffIso();
  try {
    const { count, error } = await supabase.from("users")
      .select("id", { count: "exact", head: true }).gte("last_seen", cutoff);
    if (error) { console.error("[online-count] failed:", error.message); return null; }
    onlineCountCache = { value: count || 0, at: Date.now() };
    return onlineCountCache.value;
  } catch (e) {
    // best-effort: online-tallet er pynt i headeren. Ved fejl returneres null, så
    // presence-svaret udelader feltet og klienten beholder sit sidst kendte tal
    // (#4351); loggen tælles af railway-log-watch under tagget "online-count".
    console.error("[online-count] failed:", e.message);
    return null;
  }
}

// POST /api/presence — heartbeat, opdater last_seen (throttlet)
// Bruger touch_user_presence-RPC der KUN skriver hvis last_seen er >60s gammelt,
// så heartbeat-spam ikke laver en row-write (+WAL+dead tuple) ved hvert kald.
// Online-prik, /online-count og "sidst set" bruger alle 30-min-vinduet (#5385), så
// 60s-throttle er funktionelt usynlig. Rettede en disk-IO write-amplification
// (281k UPDATEs) — se database/2026-06-29-db-io-temp-spills-presence.sql.
router.post("/presence", requireAuth, presencePulseLimiter, async (req, res) => {
  const { error } = await supabase.rpc("touch_user_presence", { p_user_id: req.user.id });
  if (error) console.error("[presence] touch failed:", error.message);
  // #6343: online-tallet med i svaret, så klienten kun behøver ét kald.
  // Fejler tællingen udelades feltet; klienten falder så tilbage til /online-count.
  const onlineCount = await countOnlineUsers();
  res.json({ ok: true, user_id: req.user.id, error: error?.message || null, ...(onlineCount === null ? {} : { online_count: onlineCount }) });
});

// POST /api/login-streak — beregn og opdater daglig login-streak
router.post("/login-streak", requireAuth, presencePulseLimiter, async (req, res) => {
  const { data: user, error: selectErr } = await supabase.from("users")
    .select("last_login_date, login_streak").eq("id", req.user.id).single();
  if (selectErr) console.error("[login-streak] select failed:", selectErr.message);
  const today = new Date().toISOString().slice(0, 10);
  const last = user?.last_login_date;
  let streak = user?.login_streak || 0;
  if (last !== today) {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    streak = last === yesterday ? streak + 1 : 1;
    const { error: updateErr } = await supabase.from("users")
      .update({ last_login_date: today, login_streak: streak })
      .eq("id", req.user.id);
    if (updateErr) console.error("[login-streak] update failed:", updateErr.message);
  }
  res.json({ streak, user_id: req.user.id });
});

// GET /api/online-count — brugere aktive inden for online-vinduet (30 min, #5385)
router.get("/online-count", requireAuth, async (req, res) => {
  const count = await countOnlineUsers();
  if (count === null) return res.status(500).json({ error: "online-count unavailable" });
  res.json({ count });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PLAYER FEEDBACK (#2602) — in-game kontakt/feedback/bug-rapport uden Discord
// ═══════════════════════════════════════════════════════════════════════════════

// #4346: 'fairplay' tilføjet — kontaktformularens dropdown får en
// "Fair play / report a trade"-kategori. Skal matche
// player_feedback_category_check (database/2026-09-14-4346-fairplay-trade-
// report.sql) og frontend/src/lib/feedbackForm.js — udvid alle tre sammen.
const FEEDBACK_CATEGORIES = ["feedback", "bug", "idea", "fairplay"];
const FEEDBACK_MESSAGE_MAX_LENGTH = 4000;

// POST /api/feedback — spillerindsendt feedback/bug/idé. user_id/team_id
// udledes ALTID server-side fra req.user/req.team (auth) — klienten sender
// aldrig egne id'er. Skrives via service-role (samme supabase-klient som
// resten af api.js), RLS på player_feedback har ingen policies der ellers
// ville tillade klient-skrivning.
router.post("/feedback", requireAuth, feedbackLimiter, async (req, res) => {
  const { category, message, page_path: pagePath, viewport } = req.body || {};

  if (!FEEDBACK_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Invalid category", errorCode: "feedback_invalid_category" });
  }
  const trimmed = typeof message === "string" ? message.trim() : "";
  if (!trimmed) {
    return res.status(400).json({ error: "Message is required", errorCode: "feedback_message_required" });
  }
  if (trimmed.length > FEEDBACK_MESSAGE_MAX_LENGTH) {
    return res.status(400).json({ error: "Message is too long", errorCode: "feedback_message_too_long" });
  }

  const { data, error } = await supabase.from("player_feedback").insert({
    user_id: req.user.id,
    team_id: req.team?.id || null,
    category,
    message: trimmed,
    page_path: typeof pagePath === "string" ? pagePath.slice(0, 500) : null,
    viewport: typeof viewport === "string" ? viewport.slice(0, 50) : null,
    user_agent: (req.headers["user-agent"] || "").slice(0, 500) || null,
  }).select("id").single();

  if (error) {
    // #2842: en fejlende feedback-skrivning forsvandt tidligere i konsollen —
    // ingen Sentry, ingen Discord (mirroret kører først EFTER insert), så en
    // spiller kunne få "kunne ikke sende" uden at nogen nogensinde så hvorfor.
    console.error("[feedback] insert failed:", error.message);
    captureException(error);
    return res.status(500).json({ error: "Could not submit feedback", errorCode: "feedback_insert_failed" });
  }

  // Best-effort mirror til ejer-Discord — no-op hvis DISCORD_FEEDBACK_WEBHOOK_URL
  // ikke er sat. Må aldrig fejle selve indsendelsen for spilleren.
  notifyPlayerFeedback({
    category,
    message: trimmed,
    pagePath,
    teamName: req.team?.name || null,
  }).catch(err => console.error("[feedback] discord mirror failed:", err.message));

  res.json({ ok: true, id: data.id });
});

// POST /api/transfers/:type/:id/report — "Report for review" på den enkelte
// gennemførte handel (#4346), fra transferhistorik/handelsdetaljen. Deler
// player_feedback-kanalen med kontaktformularens fairplay-kategori
// (submitTradeReport), men bærer transfer_id + begge hold-id'er strukturerede
// i metadata — se database/2026-09-14-4346-fairplay-trade-report.sql.
// Tone (#3139): "rapportér til gennemsyn", ALDRIG en anklage — der er
// bevidst INGEN "er du part i handlen"-tjek, enhver spiller kan rapportere en
// handel hun har set (#4346's egen baggrund).
router.post("/transfers/:type/:id/report", requireAuth, feedbackLimiter, async (req, res) => {
  try {
    if (!TRADE_REPORT_TYPES.includes(req.params.type) || !UUID_RE.test(req.params.id)) {
      return res.status(404).json({ error: "Trade not found", errorCode: "trade_report_not_found" });
    }
    const { status, body } = await submitTradeReport({
      supabase,
      teamId: req.team?.id || null,
      userId: req.user.id,
      transferType: req.params.type,
      transferId: req.params.id,
      message: req.body?.message,
    });

    if (status === 200 && body?.ok && !body.alreadyReported) {
      // Best-effort mirror, samme mønster som POST /feedback ovenfor — må
      // aldrig fejle selve indsendelsen for spilleren. #5284: giver de OPLØSTE
      // handelsdata med (rytter, hold, pris, ratio), ikke kun fritekst — hvis
      // opløsningen selv fejler/ikke finder handlen, sendes mirroret alligevel
      // uden trade-felterne i stedet for at fejle notifikationen.
      resolveTradeForReport({
        supabase,
        transferType: req.params.type,
        transferId: req.params.id,
        reportingTeamId: req.team?.id || null,
      })
        .catch(err => {
          // resolveTradeForReport kaster KUN ved ægte DB-fejl (ikke-fundet giver
          // { trade: null }), så en fejl her er et bug/outage værd at se i Sentry —
          // mirroret sendes alligevel, bare uden handelsdata.
          captureException(err, { tags: { route: "POST /transfers/:type/:id/report" }, step: "discord-mirror-trade-resolve" });
          console.error("[feedback] trade-report resolve for discord mirror failed:", err.message);
          return { trade: null };
        })
        .then(({ trade } = {}) => notifyPlayerFeedback({
          category: "fairplay",
          message: typeof req.body?.message === "string" ? req.body.message.trim() : "",
          pagePath: null,
          teamName: req.team?.name || null,
          trade: trade || null,
        }))
        .catch(err => console.error("[feedback] trade-report discord mirror failed:", err.message));
    }

    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// ── Admin-indbakke (#2842) ───────────────────────────────────────────────────
// player_feedback er default-deny for anon/authenticated (RLS ENABLED, nul
// policies + REVOKE ALL i database/2026-07-26-player-feedback-inbox.sql), så
// læsning KAN kun ske via service-role. Derfor requireAdmin på alle tre:
// indsendelserne er fritekst fra spillere og kan indeholde personoplysninger.

// GET /api/admin/feedback — keyset-pagineret indbakke (nyeste først).
router.get("/admin/feedback", requireAdmin, async (req, res) => {
  try {
    const { status, category, limit, cursor } = req.query;
    const [page, counts] = await Promise.all([
      listFeedbackInbox({ supabase, status, category, limit, cursor }),
      getFeedbackCounts({ supabase }),
    ]);
    res.json({ ...page, counts });
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/admin/feedback/:id/status — triage new → in_progress → closed.
router.patch("/admin/feedback/:id/status", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await setFeedbackStatus({
      supabase,
      id: req.params.id,
      status: req.body?.status,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/feedback/:id/reply — svar spilleren som in-app-notifikation.
router.post("/admin/feedback/:id/reply", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await replyToFeedback({
      supabase,
      id: req.params.id,
      adminUserId: req.user.id,
      reply: req.body?.reply,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// FORUM (#3199/#3201) — in-game forum: opslag, svar, ejer-polls, rapportering
// ═══════════════════════════════════════════════════════════════════════════════
// Al skrivning sker via service-role (forum_posts/forum_replies har kun en
// SELECT-policy — den findes for Realtime-events, ikke for klient-queries;
// forum_reports/forum_poll_* er deny-all). user_id/team_id udledes ALTID
// server-side fra req.user/req.team — klienten sender aldrig egne id'er.
// Ejer-notifikation (#3201): nye opslag/svar/rapporter pinges til Discord
// (DISCORD_FORUM_WEBHOOK_URL → fallback ops-webhook) — best-effort, må aldrig
// fejle selve handlingen for spilleren.

// GET /api/forum/posts — keyset-pagineret liste (pinned-blok på side 1).
// #3451: is_unread pr. tråd kræver requesterens userId.
router.get("/forum/posts", requireAuth, async (req, res) => {
  try {
    const { category, limit, cursor } = req.query;
    res.json(await listForumPosts({ supabase, category, limit, cursor, userId: req.user.id, accountCreatedAt: await resolveAccountCreatedAt({ supabase, userId: req.user.id, userCreatedAt: req.user.created_at }) }));
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/forum/mentionable-managers — navnene der kan @-tagges (#5011).
// Kun `name` (managerens brugernavn) + `team_id` — begge dele står allerede på
// hvert eneste forum-indlæg (ForumAuthorIdentity, #4751), så ruten tilføjer
// ingen ny eksponering. Klienten bruger listen to steder: autocomplete i
// editoren og den klikbare rendering af @navn i teksten. Den er IKKE kilden til
// hvem der får en notifikation — det afgør serveren selv ved oprettelsen.
// presencePulseLimiter (120/60 s): kaldes af autocomplete mens man skriver et
// @-tag, altsaa billigt og hyppigt — samme profil som limiteren er bygget til
// (#530-daekning for nye auth-ruter, samme moenster som #5013).
router.get("/forum/mentionable-managers", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const managers = await loadMentionableManagers({ supabase });
    res.json({ managers: managers.map((m) => ({ name: m.name, team_id: m.teamId })) });
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/forum/unread-status — billig nav-prik-kilde (#3451): {has_unread}.
router.get("/forum/unread-status", requireAuth, async (req, res) => {
  try {
    res.json(await getForumUnreadStatus({ supabase, userId: req.user.id, accountCreatedAt: await resolveAccountCreatedAt({ supabase, userId: req.user.id, userCreatedAt: req.user.created_at }) }));
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/forum/category-mutes — spillerens abonnement pr. kategori (#5013):
// {categories:[{category, muted}]}. Opt-out-model, så en tom tabel betyder
// "følger alt" (se database/2026-09-08-5013-forum-category-mutes.sql).
// presencePulseLimiter (120/60 s): den kaldes én gang pr. sideindlæsning af
// baade forumsiden og indstillingerne, altsaa billigt og hyppigt — samme
// profil som limiteren er bygget til (#530-daekning for nye auth-ruter).
router.get("/forum/category-mutes", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    res.json(await listForumCategoryMutes({ supabase, userId: req.user.id }));
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/forum/category-mutes — slå ÉN kategori til/fra (#5013). user_id
// kommer ALTID fra sessionen, aldrig fra body — en spiller kan ikke skrive en
// andens abonnement. Samme forumWriteLimiter som de øvrige skrive-ruter.
router.put("/forum/category-mutes", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await setForumCategoryMute({
      supabase,
      userId: req.user.id,
      category: req.body?.category,
      muted: req.body?.muted,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/forum/threads/read-all — markér ALLE tråde læst for requesteren
// (#3451, spillerønske 26/8: "a button, like in the inbox, where you can mark
// all threads as read"). Samme skrive-mønster som forum-postruterne herunder
// (forumWriteLimiter), selvom handlingen ikke opretter indhold — den skriver
// stadig en række pr. tråd i forum_thread_reads.
router.patch("/forum/threads/read-all", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await markAllForumThreadsRead({ supabase, userId: req.user.id });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/forum/posts/:id — opslag + svar + evt. poll (aggregater + egen stemme).
router.get("/forum/posts/:id", requireAuth, async (req, res) => {
  try {
    // #5000: visningen registreres PARALLELT med selve opslaget (ikke bagefter),
    // fordi RPC'en returnerer traadens view_count EFTER inkrementet — laeseren
    // skal se sin egen visning talt med uden en ekstra rundtur. Best-effort:
    // fejler taellingen, vises traaden alligevel med det tal der stod i basen.
    const [viewCount, result] = await Promise.all([
      recordForumThreadView({ supabase, postId: req.params.id, userId: req.user.id })
        .catch((err) => { captureException(err); return null; }),
      getForumPost({ supabase, id: req.params.id, userId: req.user.id }),
    ]);
    const { status, body } = result;
    if (status === 200 && typeof viewCount === "number") body.post.view_count = viewCount;
    if (status === 200) {
      // #3451: markér tråden læst — best-effort, må ALDRIG blokere visningen.
      markForumThreadRead({ supabase, userId: req.user.id, postId: req.params.id })
        .catch((err) => captureException(err));
    }
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/forum/posts — nyt opslag. poll_options er admin-only (403 ellers).
router.post("/forum/posts", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const { category, title, body: postBody, images, poll_options: pollOptions } = req.body || {};
    // Rolle + username i ét opslag: rollen gater polls, username bruges i
    // Discord-pinget. requireAuth sætter kun req.user (auth) + req.team.
    // Fejler opslaget behandles brugeren som ikke-admin (fail closed for polls).
    const { data: u, error: userError } = await supabase.from("users").select("role, username").eq("id", req.user.id).single();
    if (userError) captureException(userError);
    const result = await createForumPost({
      supabase,
      userId: req.user.id,
      teamId: req.team?.id || null,
      isAdmin: u?.role === "admin",
      category,
      title,
      body: postBody,
      // #4819: klienten har allerede uploadet filerne og sender kun stierne;
      // createForumPost afviser alt der ikke ligger i brugerens egen mappe.
      images: images ?? null,
      pollOptions: pollOptions ?? null,
    });
    if (result.status === 200) {
      notifyForumActivity({
        kind: "post",
        title: typeof title === "string" ? title.trim() : "",
        body: typeof postBody === "string" ? postBody.trim() : "",
        category,
        username: u?.username || null,
        teamName: req.team?.name || null,
      }).catch(err => console.error("[forum] discord ping (post) failed:", err.message));
      // #5011: @-tags i opslagets BRØDTEKST giver den taggede en
      // indbakke-notifikation. Kun brødteksten scannes — det er præcis den
      // tekst der også rendres med klikbare navne (titlen står i sidehovedet
      // og i trådlistens rækker, hvor hele rækken allerede er ét <Link>, så et
      // link deri ville være ugyldig HTML). Best-effort: opslaget er gemt.
      notifyForumMentions({
        supabase,
        text: typeof postBody === "string" ? postBody.trim() : "",
        authorUserId: req.user.id,
        postId: result.body?.id || null,
        postTitle: typeof title === "string" ? title.trim() : null,
        authorName: u?.username || null,
      }).catch(err => captureException(err));
    }
    res.status(result.status).json(result.body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/forum/posts/:id/replies — nyt svar i tråden. #3517: body kan
// bære quoted_reply_id (citér et andet svar i SAMME tråd — forum.js afviser
// tråd-fremmede id'er med 400). #5386: body kan i stedet bære quote_op:true
// (citér traadens eget aabningsindlaeg — mutex med quoted_reply_id, forum.js
// afviser begge sat samtidig).
router.post("/forum/posts/:id/replies", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const result = await createForumReply({
      supabase,
      postId: req.params.id,
      userId: req.user.id,
      teamId: req.team?.id || null,
      body: req.body?.body,
      images: req.body?.images ?? null,
      quotedReplyId: req.body?.quoted_reply_id || null,
      // #5386 (CodeRabbit): strict === true, ikke Boolean(...) — en streng som
      // "false"/"0" er truthy og ville ellers stille slaa citat-af-OP til.
      quoteOp: req.body?.quote_op === true,
    });
    if (result.status === 200) {
      const replyBody = typeof req.body?.body === "string" ? req.body.body.trim() : "";
      // ÉT username-opslag deles af Discord-pinget og #5011's mention-scan —
      // et postgrest-builder-objekt udfører requesten på hver .then(), så det
      // pakkes i et rigtigt promise før det forbruges to steder.
      const authorNamePromise = (async () => {
        const { data: u } = await supabase.from("users").select("username").eq("id", req.user.id).single();
        return u?.username || null;
      })();
      authorNamePromise
        .then((username) => notifyForumActivity({
          kind: "reply",
          title: result.post?.title || "",
          body: replyBody,
          category: result.post?.category || null,
          username,
          teamName: req.team?.name || null,
        }))
        .catch(err => console.error("[forum] discord ping (reply) failed:", err.message));
      // #3517: notificér trådejeren (aldrig ved eget svar — notifyForumThreadReply
      // håndhæver det selv). Best-effort, svaret er allerede gemt.
      const threadOwnerUserId = result.post?.user_id || null;
      // #188/#4251: ALDRIG req.params.id som fallback — den er bruger-
      // paavirkelig og endte i console.error's format-string-position.
      // createForumReply garanterer result.post ved status 200, saa
      // fallbacket var doedt i praksis.
      const postId = result.post?.id || null;
      const postTitle = result.post?.title || null;
      notifyForumThreadReply({
        supabase,
        threadOwnerUserId,
        replierUserId: req.user.id,
        postId,
        postTitle,
      }).catch(err => captureException(err));
      // #3517: notificér den CITEREDE bruger, samme dedupe-regel som ovenfor
      // (genbruger notifyForumThreadReply). Springes over hvis den citerede
      // allerede er trådejeren — ellers ville ét svar bumpe den samme
      // dedupe-tæller to gange for samme begivenhed. Egen-citat-guard sker
      // inde i notifyForumThreadReply (own_reply).
      if (result.quotedUserId && result.quotedUserId !== threadOwnerUserId) {
        notifyForumThreadReply({
          supabase,
          threadOwnerUserId: result.quotedUserId,
          replierUserId: req.user.id,
          postId,
          postTitle,
        }).catch(err => captureException(err));
      }
      // #5011: @-tags i svaret. Dedupe-nøglen er selve SVARET
      // ("reply:<id>"), ikke tråden, så to forskellige managere kan tagge dig
      // i samme tråd — og det samme svar aldrig kan sende to gange.
      authorNamePromise
        .then((authorName) => notifyForumMentions({
          supabase,
          text: replyBody,
          authorUserId: req.user.id,
          postId,
          postTitle,
          replyId: result.body?.id || null,
          authorName,
        }))
        .catch(err => captureException(err));
    }
    res.status(result.status).json(result.body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/forum/react — toggle opbakning på opslag/svar (#3517: ÉN
// tæller, ingen emoji-palet). Ingen notifikation ved opbakning.
router.post("/forum/react", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const { target_type: targetType, target_id: targetId } = req.body || {};
    const { status, body } = await toggleForumReaction({
      supabase,
      targetType,
      targetId,
      userId: req.user.id,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/forum/posts/:id/vote — stem i ejer-poll (genafstemning = upsert).
router.post("/forum/posts/:id/vote", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await voteForumPoll({
      supabase,
      postId: req.params.id,
      userId: req.user.id,
      optionId: req.body?.option_id,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/forum/report — rapportér opslag/svar (idempotent pr. reporter+target).
router.post("/forum/report", requireAuth, forumWriteLimiter, async (req, res) => {
  try {
    const { target_type: targetType, target_id: targetId, reason } = req.body || {};
    const result = await reportForumContent({
      supabase,
      reporterUserId: req.user.id,
      targetType,
      targetId,
      reason,
    });
    if (result.status === 200 && !result.body.already) {
      notifyForumActivity({
        kind: "report",
        title: `${targetType} reported`,
        body: typeof reason === "string" && reason.trim() ? reason.trim() : "(no reason given)",
        username: null, // rapportøren er bevidst udeladt af pinget — identiteten hører til i admin-indbakken
        teamName: null,
      }).catch(err => console.error("[forum] discord ping (report) failed:", err.message));
    }
    res.status(result.status).json(result.body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// ── Forum-admin (#3201: rapport-indbakke + moderation) ───────────────────────

// GET /api/admin/forum/reports — keyset-pagineret rapport-indbakke + badge-tal.
router.get("/admin/forum/reports", requireAdmin, async (req, res) => {
  try {
    const { status, limit, cursor } = req.query;
    const [page, counts] = await Promise.all([
      listForumReports({ supabase, status, limit, cursor }),
      getForumReportCounts({ supabase }),
    ]);
    res.json({ ...page, counts });
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/admin/forum/reports/:id/resolve — markér rapport håndteret.
router.patch("/admin/forum/reports/:id/resolve", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await resolveForumReport({ supabase, id: req.params.id, adminUserId: req.user.id });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/admin/forum/posts/:id/pin — pin/unpin ejer-opslag.
router.patch("/admin/forum/posts/:id/pin", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await setForumPostPinned({ supabase, id: req.params.id, pinned: req.body?.pinned });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/admin/forum/posts/:id/move — flyt tråd til anden kategori (#4821).
router.patch("/admin/forum/posts/:id/move", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await moveForumPost({ supabase, id: req.params.id, category: req.body?.category });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/admin/forum/posts/:id — soft delete + auto-resolve af rapporter.
router.delete("/admin/forum/posts/:id", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await deleteForumPost({ supabase, id: req.params.id, adminUserId: req.user.id });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/admin/forum/replies/:id — soft delete + recount af posten.
router.delete("/admin/forum/replies/:id", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { status, body } = await deleteForumReply({ supabase, id: req.params.id, adminUserId: req.user.id });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/admin/forum/images — fjern ÉT billede fra et indlæg/svar
// (#4819, ejer-valg 8/9). Målet identificeres i body frem for i stien, fordi
// stien til billedet selv indeholder "/" og ikke kan bære en URL-parameter.
router.delete("/admin/forum/images", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { target_type: targetType, target_id: targetId, path } = req.body || {};
    const { status, body } = await deleteForumImage({ supabase, targetType, targetId, path });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// BESKEDER MELLEM MANAGERS (#3200) — 1:1 DM
// ═══════════════════════════════════════════════════════════════════════════════
// Al skrivning sker via service-role: authenticated har KUN SELECT på
// dm_conversations/dm_messages (database/2026-09-08-3200-manager-dm.sql), så
// blok-tjek, længde-validering og rate-limit findes præcis ét sted — her.
// sender_id udledes ALTID af req.user; klienten sender aldrig sit eget id.
//
// Bemærk navnet: "DM" betyder også Discord-DM i denne kodebase
// (discordDmOutbox.js m.fl.). Denne blok handler udelukkende om beskeder
// MELLEM SPILLERE inde i spillet — modulet hedder derfor directMessages.js.

// GET /api/messages/conversations — samtalelisten til Beskeder-fanen.
// Laeseruterne baerer presencePulseLimiter (120/min), ikke dmActionLimiter.
// #530-vagten kraever daekning paa enhver auth-gated rute, og disse fire POLLES:
// en aaben traad henter hvert 20. sekund, og listen + badgen foelger indbakkens
// hentning. Et 10-minutters loft ville ramme en normal session; 120/min er
// praecis det loft de oevrige pollede laesninger (notifikationer, presence)
// allerede bruger, og det stopper stadig en loebsk fane.
router.get("/messages/conversations", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const { status, body } = await listConversations({ supabase, userId: req.user.id });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/messages/unread-count — billig kilde til nav-badgen.
router.get("/messages/unread-count", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const { status, body } = await getUnreadSummary({ supabase, userId: req.user.id });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/messages/with/:teamId — indgangen fra managerprofilen, forumnavnet
// og "Skriv til modparten". Returnerer den eksisterende samtale hvis der er
// en; opretter ALDRIG en tom tråd.
router.get("/messages/with/:teamId", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.teamId)) {
      return res.status(400).json({ error: "Invalid team id", errorCode: "dm_invalid_recipient" });
    }
    const targetUserId = await resolveManagerUserId({ supabase, teamId: req.params.teamId });
    if (!targetUserId) {
      return res.status(404).json({ error: "Manager not found", errorCode: "dm_recipient_not_found" });
    }
    const { status, body } = await findConversationWith({ supabase, userId: req.user.id, targetUserId });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/messages/conversations/:id — én tråd, nyeste sidst.
router.get("/messages/conversations/:id", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(404).json({ error: "Conversation not found", errorCode: "dm_not_found" });
    }
    const { status, body } = await getConversation({
      supabase,
      userId: req.user.id,
      conversationId: req.params.id,
      limit: req.query.limit,
      before: typeof req.query.before === "string" ? req.query.before : null,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/messages/send — send en besked. `delivered` udelades bevidst af
// svaret: en blokeret afsender må ikke kunne aflæse blokeringen (ejer-valg 2).
router.post("/messages/send", requireAuth, dmSendLimiter, async (req, res) => {
  try {
    const { recipientTeamId, conversationId, body: messageBody, context } = req.body || {};
    let recipientUserId = null;
    if (!conversationId) {
      if (typeof recipientTeamId !== "string" || !UUID_RE.test(recipientTeamId)) {
        return res.status(400).json({ error: "Pick a manager to write to", errorCode: "dm_invalid_recipient" });
      }
      recipientUserId = await resolveManagerUserId({ supabase, teamId: recipientTeamId });
      if (!recipientUserId) {
        return res.status(404).json({ error: "Manager not found", errorCode: "dm_recipient_not_found" });
      }
    } else if (!UUID_RE.test(conversationId)) {
      return res.status(404).json({ error: "Conversation not found", errorCode: "dm_not_found" });
    }

    const { status, body } = await sendDirectMessage({
      supabase,
      senderUserId: req.user.id,
      recipientUserId,
      conversationId: conversationId || null,
      body: messageBody,
      context,
      notify: async ({ conversationId: cid, recipientUserId: to, now }) =>
        notifyDirectMessage({
          supabase,
          recipientUserId: to,
          senderUserId: req.user.id,
          senderName: req.team?.manager_name || req.team?.name || null,
          conversationId: cid,
          now,
        }),
    });
    if (status !== 200) return res.status(status).json(body);
    // `delivered` bygges bevidst IKKE ind i svaret: det er feltet der ville
    // afsløre en blokering for afsenderen.
    res.status(200).json({ conversationId: body.conversationId, message: body.message });
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/messages/conversations/:id/read — markér tråden læst.
router.post("/messages/conversations/:id/read", requireAuth, dmActionLimiter, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(404).json({ error: "Conversation not found", errorCode: "dm_not_found" });
    }
    const { status, body } = await markConversationRead({
      supabase, userId: req.user.id, conversationId: req.params.id,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/messages/conversations/:id/hide — skjul samtalen for kalderen.
// Beskederne bliver liggende: tabellen er loggen (#3131).
router.post("/messages/conversations/:id/hide", requireAuth, dmActionLimiter, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(404).json({ error: "Conversation not found", errorCode: "dm_not_found" });
    }
    const { status, body } = await hideConversation({
      supabase, userId: req.user.id, conversationId: req.params.id,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/messages/conversations/:id/report — anmeld tråden til admin.
router.post("/messages/conversations/:id/report", requireAuth, dmActionLimiter, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(404).json({ error: "Conversation not found", errorCode: "dm_not_found" });
    }
    const { status, body } = await reportConversation({
      supabase, userId: req.user.id, conversationId: req.params.id, reason: req.body?.reason,
    });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/messages/block — blokér eller ophæv blokering af en manager.
router.post("/messages/block", requireAuth, dmActionLimiter, async (req, res) => {
  try {
    const { teamId, conversationId, blocked } = req.body || {};
    // To noegler, bevidst. `teamId` er indgangen fra en profil eller et
    // forumnavn, hvor samtalen maaske ikke findes endnu. `conversationId` er
    // indgangen fra selve traaden - og den ENESTE der virker hvis modparten
    // ikke laengere har et hold (CodeRabbit 8/9). Blokering skal altid kunne
    // lade sig goere, saa traaden noegler paa samtalen.
    const hasConversation = typeof conversationId === "string" && UUID_RE.test(conversationId);
    const hasTeam = typeof teamId === "string" && UUID_RE.test(teamId);
    if (!hasConversation && !hasTeam) {
      return res.status(400).json({ error: "Pick a manager to block", errorCode: "dm_invalid_block_target" });
    }
    const targetUserId = hasConversation
      ? await resolveCounterpartUserId({ supabase, userId: req.user.id, conversationId })
      : await resolveManagerUserId({ supabase, teamId });
    if (!targetUserId) {
      return res.status(404).json({ error: "Manager not found", errorCode: "dm_recipient_not_found" });
    }
    // CodeRabbit 8/9: sit eget teamId resolver til ens eget bruger-id, og
    // CHECK-constrainten dm_blocks_not_self afviste saa insertet - hvilket kom
    // ud som en 500 og en Sentry-rapport i stedet for et 400. Kun teamId-vejen
    // kan naa hertil; resolveCounterpartUserId kan pr. definition ikke give en
    // selv.
    if (targetUserId === req.user.id) {
      return res.status(400).json({ error: "Pick a manager to block", errorCode: "dm_invalid_block_target" });
    }
    const { status, body } = blocked === false
      ? await unblockManager({ supabase, userId: req.user.id, targetUserId })
      : await blockManager({ supabase, userId: req.user.id, targetUserId });
    res.status(status).json(body);
  } catch (e) {
    captureException(e);
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// ACHIEVEMENTS
// ═══════════════════════════════════════════════════════════════════════════════

// GET /api/achievements — alle achievements med unlocked-status for aktuel bruger
router.get("/achievements", requireAuth, async (req, res) => {
  const [{ data: all }, { data: unlocked }] = await Promise.all([
    supabase.from("achievements").select("*").order("category"),
    supabase.from("manager_achievements").select("achievement_id, unlocked_at").eq("user_id", req.user.id),
  ]);
  const unlockedMap = {};
  (unlocked || []).forEach(u => { unlockedMap[u.achievement_id] = u.unlocked_at; });
  res.json((all || []).map(a => {
    const unlocked = !!unlockedMap[a.id];
    // #1666: redaktér title/description for låste, hemmelige achievements — samme
    // som GET /api/managers/:teamId. Uden dette lå den rå secret-tekst i payloaden
    // og kunne spoile uoplåste secrets (DevTools → Network), selv for brugeren selv.
    const hideSecret = !unlocked && a.is_secret;
    return {
      ...a,
      title: hideSecret ? null : a.title,
      description: hideSecret ? null : a.description,
      unlocked,
      unlocked_at: unlockedMap[a.id] || null,
    };
  }));
});

// POST /api/achievements/check — synk achievements mod live runtime-data
router.post("/achievements/check", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const newlyUnlocked = await checkAchievements({
      supabase,
      userId: req.user.id,
    });

    res.json({ unlocked: newlyUnlocked });
  } catch (error) {
    captureException(error, {
      route: "POST /api/achievements/check",
      user_id: req.user.id,
    });
    console.error("[achievements/check] sync failed:", error.message);
    res.status(500).json({ error: "Kunne ikke opdatere achievements" });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// MANAGER PROFILES
// ═══════════════════════════════════════════════════════════════════════════════

// GET /api/managers/:teamId — fuld manager-profil
router.get("/managers/:teamId", requireAuth, async (req, res) => {
  const { teamId } = req.params;
  // Security-hardening (2026-06-20): teamId interpoleres i en PostgREST .or()-filterstreng
  // nedenfor (transfer_activity), så vi UUID-validerer FØR DB-opslag — samme guard som
  // /riders/:id/history og /teams/:id/transfer-history (se UUID_RE).
  if (!UUID_RE.test(teamId)) {
    return res.status(400).json({ error: "Ugyldigt hold-id" });
  }
  try {
    const { data: team } = await supabase.from("teams")
      .select("id, name, division, balance, user_id, is_ai").eq("id", teamId).single();
    if (!team) return res.status(404).json({ error: "Hold ikke fundet" });

    const [userRes, ridersRes, historyRes, allAchsRes, unlockedAchsRes, transfersRes] = await Promise.all([
      supabase.from("users")
        // discord_handle/discord_id (#5012): offentligt Discord-kontaktfelt +
        // det eksisterende bot-DM-ID (#2161), brugt til at afgøre link-vs-kopi
        // på den offentlige managerprofil. Se database/2026-09-08-5012-discord-
        // handle.sql for hvorfor dette IKKE eksponeres via en RLS SELECT-policy.
        // schema-columns-ok: discord_handle tilføjes af database/2026-09-08-5012-
        // discord-handle.sql i SAMME PR — snapshottet opdateres først post-merge.
        .select("id, username, last_seen, login_streak, discord_handle, discord_id")
        .eq("id", team.user_id).single(),
      supabase.from("riders")
        .select(`id, firstname, lastname, birthdate, market_value, is_u25, rider_derived_abilities(${REGISTRY_ABILITY_KEYS.join(", ")})`)
        .eq("team_id", teamId).order("market_value", { ascending: false }),
      supabase.from("season_standings")
        // #1095: status med i join, så frontend kan markere igangværende sæson i historikken.
        // #2111: sortér på updated_at — tabellen har ingen created_at, så queryen fejlede
        // (42703) og season_history var tavst tom siden fa4799a3.
        .select("*, season:season_id(number, status)")
        .eq("team_id", teamId).order("updated_at", { ascending: false }),
      supabase.from("achievements").select("*").order("category"),
      supabase.from("manager_achievements")
        .select("achievement_id, unlocked_at").eq("user_id", team.user_id),
      supabase.from("transfer_offers")
        .select(`id, offer_amount, created_at,
          rider:rider_id(id, firstname, lastname),
          buyer_team:buyer_team_id(id, name),
          seller_team:seller_team_id(id, name)`)
        .or(`buyer_team_id.eq.${teamId},seller_team_id.eq.${teamId}`)
        .eq("status", "accepted")
        .order("created_at", { ascending: false }).limit(10),
    ]);

    const unlockedMap = {};
    (unlockedAchsRes.data || []).forEach(u => { unlockedMap[u.achievement_id] = u.unlocked_at; });

    // #1008: progress mod næste mål (fx "40/50") for låste, tæller-baserede achievements.
    // Hentes efter unlock-mappet, så team_5_achievements kan tælle allerede oplåste.
    // Secret achievements får IKKE progress (ville lække "???"-badgets indhold).
    const progressMap = await getAchievementProgressMap({
      supabase,
      userId: team.user_id,
      teamId,
      unlockedCount: Object.keys(unlockedMap).length,
    });
    // #2876: achievements er altid et array (evt. tomt) via `|| []` — aldrig udeladt
    // fra svaret. Samme kontrakt for riders/season_history/transfer_activity nedenfor.
    const achievements = (allAchsRes.data || []).map(a => {
      const unlocked = !!unlockedMap[a.id];
      const progress = !unlocked && !a.is_secret ? progressMap[a.id] || null : null;
      // #1666: redaktér title/description for låste, hemmelige achievements på backend.
      // Frontend masker dem visuelt med "???", men den rå tekst lå stadig i payloaden
      // (DevTools → Network) og kunne spoile uoplåste secrets. Send aldrig teksten med.
      const hideSecret = !unlocked && a.is_secret;
      return {
        ...a,
        title: hideSecret ? null : a.title,
        description: hideSecret ? null : a.description,
        unlocked,
        unlocked_at: unlockedMap[a.id] || null,
        progress,
      };
    });

    // #2876 backwards-check: team.user_id er null for AI-styrede hold (is_ai=true —
    // ~57% af alle hold pr. 2026-07-25). userRes.data er da null (PGRST116, ingen
    // matchende row). Et ubetinget `userData.is_online = false` kastede før en
    // TypeError her ("Cannot set properties of null"), som Express 4 IKKE fanger fra
    // en async handler (ingen catch → requesten hang til proxy-timeout i stedet for
    // et svar). AI-hold nås reelt via transfer-historikkens køber/sælger-links.
    const userData = userRes.data || null;
    if (userData) {
      userData.is_online = isOnlineSince(userData.last_seen);
      // #5012 (CodeRabbit-fund): discord_id er det PRIVATE bot-DM-kobling-ID
      // (#2161) — det har ALDRIG været eksponeret af dette endpoint før denne
      // PR. Uden dette guard ville enhver authenticated bruger kunne se en
      // managers rå Discord-snowflake i DevTools/Network, selv hvis vedkommende
      // aldrig satte det offentlige discord_handle. Frontend renderer allerede
      // kun discord_id NÅR discord_handle er sat (ManagerProfilePage.jsx) —
      // dette håndhæver samme regel server-side, hvor det faktisk beskytter data.
      if (!userData.discord_handle) delete userData.discord_id;
    }

    // #5000 (ejer-bestilling 7/9): antal forumindlaeg — traade + svar — paa den
    // offentlige managerprofil, som forummets forfatterlinjer allerede linker
    // til. AI-hold har ingen brugerkonto (team.user_id er null for ~57% af
    // holdene) og faar derfor nul-objektet uden et DB-opslag.
    const forumStats = await getForumAuthorStats({ supabase, userId: team.user_id });

    res.json({
      team: { id: team.id, name: team.name, division: team.division, is_ai: !!team.is_ai },
      user: userData,
      riders: ridersRes.data || [],
      season_history: historyRes.data || [],
      achievements,
      transfer_activity: transfersRes.data || [],
      forum_stats: forumStats,
    });
  } catch (err) {
    captureException(err, { route: "GET /managers/:teamId", team_id: teamId });
    console.error("[managers/:teamId] profil kunne ikke hentes:", err.message);
    res.status(500).json({ error: "Kunne ikke hente managerprofil" });
  }
});

// GET /api/riders/:id/watchlist-count — antal managers der følger en rytter
router.get("/riders/:id/watchlist-count", requireAuth, async (req, res) => {
  const { count } = await supabase.from("rider_watchlist")
    .select("id", { count: "exact", head: true }).eq("rider_id", req.params.id);
  res.json({ count: count || 0 });
});

// GET /api/riders/:id/view-count — popularitet (#957): unikke besøgende seneste
// 24t + 7d + trend, aggregeret fra rider_profile_views (#963) via service_role.
// Læsning sker server-side fordi tabellen bevidst ingen authenticated SELECT-policy
// har (aggregeret-only, samme mønster som watchlist-count). Vi henter de seneste
// 14 dages rows (dækker både aktuel 7d + forrige 7d til trenden) og aggregerer i JS.
router.get("/riders/:id/view-count", requireAuth, async (req, res) => {
  const nowMs = Date.now();
  const sinceIso = new Date(nowMs - 14 * 24 * 60 * 60 * 1000).toISOString();

  const [viewsRes, oldestRes] = await Promise.all([
    supabase.from("rider_profile_views")
      .select("user_id, viewed_at")
      .eq("rider_id", req.params.id)
      .gte("viewed_at", sinceIso),
    // Systemets logging-alder afgør cold-start (#957): er der nok historik til at
    // en hel forrige 7d-periode kan have data? Ældste viewed_at globalt svarer.
    supabase.from("rider_profile_views")
      .select("viewed_at").order("viewed_at", { ascending: true }).limit(1),
  ]);

  const oldestIso = oldestRes.data?.[0]?.viewed_at ?? null;
  const agg = aggregateRiderViews(viewsRes.data || [], {
    nowMs,
    oldestViewedAtMs: oldestIso ? new Date(oldestIso).getTime() : null,
  });
  res.json(agg);
});

// GET /api/riders/:id/retirement-status — #2748 pension-minimum: DEFINITIVT
// pensions-varsel (ikke risiko-badget retirementRiskBadgeKey allerede viser).
// Synligt for ALLE viewere (ingen ejerskabs-check) — hele pointen er at en
// køber kan se det FØR et bud/handel, ikke kun ejeren.
//
// #5073: svaret er GEMT, ikke genberegnet. Kilden til sandhed er
// riders.retirement_notice_* (se backend/lib/retirementNotice.js); først når der
// ingen frysning findes for den aktive sæson beregnes svaret — én gang — med
// announcedRetirementAfterSeason() og skrives ned. Cutover-stien
// (riderProgressionEngine → developRiderSeason) læser SAMME kolonne, så
// banneret og den faktiske pensionering aldrig kan sige to forskellige ting.
router.get("/riders/:id/retirement-status", requireAuth, async (req, res) => {
  // schema-columns-ok: retirement_notice_season/-after_season/-given_at tilfoejes
  // af database/2026-09-10-5073-retirement-notice-column.sql i SAMME PR; snapshottet
  // opdateres foerst efter merge (auto-migrate.yml applier migrationen).
  const { data: rider, error } = await supabase
    .from("riders")
    .select(`id, birthdate, is_retired, ${RETIREMENT_NOTICE_COLUMNS}`)
    .eq("id", req.params.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!rider) return res.status(404).json({ error: "Rider not found" });

  // #5073: kolonnen er kilden til sandhed. Findes der ingen frysning for den
  // aktive sæson, beregnes svaret ÉN gang med den gældende regel og skrives ned
  // (lazy freeze) — så en senere ændring af hash-funktionen bag rullet ikke kan
  // flytte varslet midt i en sæson, sådan som #4990 gjorde 7/9.
  const seasonNumber = await getActiveSeasonNumber();
  const notice = await resolveRetirementNoticeForDisplay(supabase, rider, seasonNumber);
  // The notice carries its own season; frontend season reads can be newer.
  res.json({ announced_retirement: notice.announced, retirement_after_season: notice.announced ? notice.season : null });
});

// POST /api/riders/:id/view — vis rytter-profil, log besøg (#963) + trigger evt. transferrygte
router.post("/riders/:id/view", requireAuth, presencePulseLimiter, async (req, res) => {
  const { data: rider } = await supabase.from("riders")
    .select("id, firstname, lastname, team_id").eq("id", req.params.id).single();

  // Besøgs-logging (#963) — datafundament for popularitet (#957). Fire-and-forget:
  // må aldrig fejle endpointet. Daily-dedup pr. (bruger, rytter, dag) håndhæves af
  // rider_profile_views_daily_uniq; ignoreDuplicates → ON CONFLICT DO NOTHING.
  if (rider?.id && req.user?.id) {
    supabase.from("rider_profile_views").upsert(
      { rider_id: rider.id, user_id: req.user.id },
      { onConflict: "user_id,rider_id,view_date", ignoreDuplicates: true },
    ).then(({ error }) => {
      if (error) console.error("[rider-view-log] insert failed:", error.message);
    });
  }

  if (rider?.team_id && rider.team_id !== req.team?.id && Math.random() < 0.3) {
    await notifyTeamOwnerBuilt(rider.team_id, transferNotif.buildTransferInterestNotification({
      riderName: `${rider.firstname} ${rider.lastname}`, riderId: rider.id,
    }), rider.id);
  }
  res.json({ ok: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// BOARD
// ═══════════════════════════════════════════════════════════════════════════════

function isMissingRow(error) {
  return error?.code === "PGRST116";
}

function isMissingTable(error, tableName) {
  if (!error) return false;

  const haystacks = [
    error.code || "",
    error.message || "",
    error.details || "",
    error.hint || "",
  ].join(" ");

  return haystacks.includes("PGRST205")
    || haystacks.includes("42P01")
    || (tableName ? haystacks.includes(tableName) : false);
}

function isUniqueViolation(error, constraintName) {
  if (!error) return false;

  const haystacks = [
    error.code || "",
    error.message || "",
    error.details || "",
    error.hint || "",
  ].join(" ");

  return haystacks.includes("23505")
    || (constraintName ? haystacks.includes(constraintName) : false);
}

async function loadBoardPlanningContext(teamId) {
  const [seasonRes, teamRes, ridersRes, standingRes, boardsRes] = await Promise.all([
    supabase.from("seasons").select("id, number, race_days_completed, race_days_total").eq("status", "active").single(),
    supabase.from("teams").select("id, balance, sponsor_income, division, season_1_identity_basis, team_dna_key").eq("id", teamId).single(),
    supabase.from("riders").select(BOARD_IDENTITY_RIDER_SELECT).eq("team_id", teamId),
    supabase.from("season_standings").select("*").eq("team_id", teamId)
      .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("board_profiles").select("*").eq("team_id", teamId),
  ]);

  if (teamRes.error) throw new Error(teamRes.error.message);
  if (ridersRes.error) throw new Error(ridersRes.error.message);
  if (seasonRes.error && !isMissingRow(seasonRes.error)) throw new Error(seasonRes.error.message);
  if (standingRes.error && !isMissingRow(standingRes.error)) throw new Error(standingRes.error.message);
  if (boardsRes.error) throw new Error(boardsRes.error.message);

  const boards = boardsRes.data || [];

  return {
    activeSeason: seasonRes.data || null,
    team: teamRes.data || null,
    riders: ridersRes.data || [],
    standing: standingRes.data || null,
    boards,
  };
}

function serializeBoardRequest(requestRow) {
  if (!requestRow) return null;

  const definition = getBoardRequestDefinition(requestRow.request_type);

  // #1084 · i18n-koder gemt i request_payload (JSONB) ved insert — løftes op på
  // toppen af objektet så frontend kan resolve-on-read. Gamle log-rækker har
  // ingen koder: request_label_key kan altid afledes fra request_type, mens
  // title/summary/tradeoff falder tilbage til den frosne danske råtekst i
  // title/summary/tradeoff_summary-kolonnerne (bevidst backfill-strategi).
  return {
    ...requestRow,
    request_label: requestRow.request_payload?.request_label || definition?.label || requestRow.request_type,
    request_label_key: requestRow.request_payload?.request_label_key || definition?.label_key || null,
    title_code: requestRow.request_payload?.title_code || null,
    summary_code: requestRow.request_payload?.summary_code || null,
    summary_params: requestRow.request_payload?.summary_params || null,
    tradeoff_summary_code: requestRow.request_payload?.tradeoff_summary_code || null,
  };
}

function decorateTeamBoardMembers(teamBoardMembers = []) {
  return (teamBoardMembers || [])
    .map((member) => {
      const archetype = getArchetypeByKey(member.archetype_key);
      if (!archetype) return null;
      return {
        archetype_key: member.archetype_key,
        selection_kind: member.selection_kind,
        alignment_score: member.alignment_score,
        is_chairman: member.is_chairman,
        assigned_at: member.assigned_at,
        label: archetype.label,
        // #917/#694 · i18n-koder (frontend resolver via board.json; DA = fallback).
        label_key: `archetypes.${member.archetype_key}.label`,
        emoji: archetype.emoji,
        short_description: archetype.short_description,
        short_description_key: `archetypes.${member.archetype_key}.shortDescription`,
        long_description: archetype.long_description,
        long_description_key: `archetypes.${member.archetype_key}.longDescription`,
        // #2310 punkt 5 · per-medlem kategori-vægte (referencedata, ikke følsom) —
        // så frontend kan vise "hvad vægter dette medlem" i stedet for kun
        // at bruge dem internt til citat-valg.
        category_weights: archetype.category_alignment || {},
      };
    })
    .filter(Boolean);
}

function requiresBoardDnaChoice(team = null) {
  return Boolean(team?.season_1_identity_basis && !team?.team_dna_key);
}

// GET /api/board/status — alle tre parallelle planer for det autentificerede hold
router.get("/board/status", requireAuth, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const [seasonRes, boardsRes, teamRes, ridersRes, standingRes, loansRes, windowRes, membersRes, reputationStage] = await Promise.all([
      supabase.from("seasons").select("id, number, race_days_completed, race_days_total").eq("status", "active").single(),
      supabase.from("board_profiles").select("*").eq("team_id", teamId),
      // #2463 · created_at er anker-fallbacken resolveNegotiationOpenedAt bruger
      // for helt nye hold uden board-historik endnu.
      supabase.from("teams").select("id, balance, sponsor_income, division, season_1_identity_basis, consecutive_low_satisfaction_expirations, team_dna_key, team_dna_chosen_at, created_at").eq("id", teamId).single(),
      supabase.from("riders").select(BOARD_IDENTITY_RIDER_SELECT).eq("team_id", teamId),
      supabase.from("season_standings").select("*").eq("team_id", teamId)
        .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      // #1237 · amount_remaining tilføjet (droppet head:true): activeDebt-input til
      // no_outstanding_debt-målets nettostilling (scoreFinanceHealthGoal).
      supabase.from("loans").select("id, amount_remaining")
        .eq("team_id", teamId).eq("status", "active"),
      supabase.from("transfer_windows")
        .select("board_negotiation_state")
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
      // S-02c · Hent 5 board-medlemmer for teamet (kan være tom hvis baseline-fasen)
      supabase.from("team_board_members")
        .select("archetype_key, selection_kind, alignment_score, is_chairman, assigned_at")
        .eq("team_id", teamId)
        .order("alignment_score", { ascending: false }),
      readReputationStage(supabase),
    ]);

    if (seasonRes.error && !isMissingRow(seasonRes.error)) return res.status(500).json({ error: seasonRes.error.message });
    if (teamRes.error) return res.status(500).json({ error: teamRes.error.message });
    if (ridersRes.error) return res.status(500).json({ error: ridersRes.error.message });
    if (boardsRes.error) return res.status(500).json({ error: boardsRes.error.message });
    if (standingRes.error && !isMissingRow(standingRes.error)) return res.status(500).json({ error: standingRes.error.message });
    if (loansRes.error) return res.status(500).json({ error: loansRes.error.message });
    if (windowRes.error && !isMissingRow(windowRes.error)) return res.status(500).json({ error: windowRes.error.message });
    // S-02c · membersRes må ikke fejle, men tabellen kan være null indtil migration kører
    const teamBoardMembers = !membersRes?.error && Array.isArray(membersRes?.data)
      ? membersRes.data : [];

    const allBoards = boardsRes.data || [];
    const activeSeason = seasonRes.data || null;
    const boardNegotiationState = windowRes.data?.board_negotiation_state ?? "locked";
    const activeLoanRows = loansRes.data || [];
    const activeLoanCount = activeLoanRows.length;
    // #1237 · nettostilling-input til no_outstanding_debt (scoreFinanceHealthGoal).
    const activeDebt = sumActiveLoanDebt(activeLoanRows);
    const wageBillPerSeason = sumRiderSalaries(ridersRes.data || []);
    const currentStanding = standingRes.data || null;
    const currentTeam = { ...(teamRes.data || {}), riders: ridersRes.data || [] };
    const reputationEnabled = isReputationReadEnabled(reputationStage);

    const identityProfile = deriveTeamIdentityProfile({
      team: teamRes.data || null,
      riders: ridersRes.data || [],
      standing: currentStanding,
      reputationEnabled,
    });

    // Fetch snapshots and request logs for all board IDs in one query each
    const boardIds = allBoards.map(b => b.id);
    let allSnapshots = [];
    let allRequestLogs = [];
    let allEvents = [];
    let boardRequestsSupported = true;

    if (boardIds.length > 0) {
      const [snapshotsRes, requestsRes, eventsRes] = await Promise.all([
        supabase.from("board_plan_snapshots").select("*")
          .in("board_id", boardIds)
          .order("season_within_plan", { ascending: true }),
        // #8797: historikken passerer 1.000 hændelser → paginér (id som unik andennøgle).
        fetchAllPaged(() => supabase.from("board_request_log")
          .select("id, board_id, request_type, outcome, title, summary, tradeoff_summary, request_payload, board_changes, season_number, created_at")
          .in("board_id", boardIds)
          .order("created_at", { ascending: false }).order("id", { ascending: false })),
        fetchAllPaged(() => supabase.from("board_satisfaction_events")
          .select("id, board_id, race_name, race_days_completed, satisfaction_before, satisfaction_after, satisfaction_delta, goals_met, goals_total, reason_category, created_at")
          .in("board_id", boardIds)
          .order("created_at", { ascending: false }).order("id", { ascending: false })),
      ]);

      if (snapshotsRes.error) return res.status(500).json({ error: snapshotsRes.error.message });
      boardRequestsSupported = !isMissingTable(requestsRes.error, "board_request_log");
      if (requestsRes.error && boardRequestsSupported) return res.status(500).json({ error: requestsRes.error.message });

      allSnapshots = snapshotsRes.data || [];
      allRequestLogs = boardRequestsSupported ? (requestsRes.data || []) : [];

      const eventsSupported = !isMissingTable(eventsRes.error, "board_satisfaction_events");
      if (eventsRes.error && eventsSupported) return res.status(500).json({ error: eventsRes.error.message });
      allEvents = eventsSupported ? (eventsRes.data || []) : [];
    }

    // S-02a: Sæson 1 baseline = window 'locked' og kun baseline-rows i board_profiles.
    // Når window er locked, har manager ingen plans at signe (bestyrelsen observerer).
    // Per-team-fremdrift udledes stadig af row-eksistens — window-state er global lås.
    const PLAN_SEQUENCE = ["5yr", "3yr", "1yr"];
    const realPlanBoards = allBoards.filter(b => b.plan_type !== "baseline");
    const baselineBoard = allBoards.find(b => b.plan_type === "baseline" || b.is_baseline) || null;
    const isBaselinePhase = boardNegotiationState === "locked" && Boolean(baselineBoard);

    const setupNextPlanType = isBaselinePhase
      ? null
      : (PLAN_SEQUENCE.find(pt => !realPlanBoards.find(b => b.plan_type === pt)) || null);

    // #2463 · Samme kalenderdags-anker som auto-accept-cronen (boardAutoAccept.js) —
    // genbruger findPendingPlanType/resolveNegotiationOpenedAt, så UI-countdownen
    // aldrig kan afvige fra det ur cronen faktisk auto-accepterer efter.
    const autoAcceptPendingPlanType = isBaselinePhase ? null : findPendingPlanType(realPlanBoards);
    const autoAcceptPendingBoard = autoAcceptPendingPlanType
      ? realPlanBoards.find(b => b.plan_type === autoAcceptPendingPlanType) || null
      : null;
    const negotiationOpenedAt = autoAcceptPendingPlanType
      ? resolveNegotiationOpenedAt({ team: teamRes.data, pendingBoard: autoAcceptPendingBoard, realBoards: realPlanBoards })
      : null;
    const daysSinceNegotiationOpen = negotiationOpenedAt
      ? (Date.now() - negotiationOpenedAt.getTime()) / (24 * 60 * 60 * 1000)
      : null;

    // #2444 · identityBasis/teamDnaKey/dnaCanRechoose-forudsætningen afhænger kun
    // af teamRes/isBaselinePhase (begge kendt her) — ikke af plan-loopets output.
    // Løftet op så activeConsequences + dnaCanRechoose kan køre SAMTIDIG med
    // plan-loopet nedenfor i stedet for bagefter (var 2 sekventielle round-trips
    // efter et loop der selv var sekventielt).
    const identityBasis = teamRes.data?.season_1_identity_basis || null;
    const teamDnaKey = teamRes.data?.team_dna_key || null;
    const dnaArchetype = teamDnaKey ? getDnaByKey(teamDnaKey) : null;

    const activeConsequencesPromise = (async () => {
      try {
        return await getActiveConsequencesForTeam(supabase, req.team.id);
      } catch (e) {
        console.warn(`[board/status] getActiveConsequencesForTeam failed:`, e?.message);
        return [];
      }
    })();

    // #2022 fase 2: DNA er om-vælgeligt indtil holdet har afsluttet sin første
    // sæson. Kun relevant query når teamDnaKey + identityBasis findes og vi ikke
    // er i baseline-fasen.
    const dnaCanRechoosePromise = (teamDnaKey && identityBasis && !isBaselinePhase)
      ? (async () => {
        try {
          return await isWithinFirstSeasonForTeam({ supabase, teamId: req.team.id });
        } catch (e) {
          console.warn(`[board/status] isWithinFirstSeasonForTeam failed:`, e?.message);
          return false;
        }
      })()
      : Promise.resolve(false);

    // Build per-plan data — kun for rigtige plan-typer (1yr/3yr/5yr), ikke baseline.
    // #2444 · de op til 3 plan-typer er uafhængige af hinanden (hver bygger sit
    // eget board-objekt fra allerede-hentede allBoards/allSnapshots/allEvents +
    // sit eget loadGoalContextForBoard-kald) og kørte tidligere sekventielt i et
    // for-loop — op til 3× de 3 interne queries efter hinanden. Promise.all
    // parallelliserer plan-typerne; rækkefølgen i `plans` bevares uændret via
    // PLAN_SEQUENCE-nøglerne uanset hvilken promise der lander først.
    const planEntriesPromise = Promise.all(PLAN_SEQUENCE.map(async (planType) => {
      const board = realPlanBoards.find(b => b.plan_type === planType) || null;

      if (!board) {
        return [planType, null];
      }

      const planDuration = getPlanDuration(board.plan_type);
      const seasonsCompleted = board.seasons_completed || 0;
      const seasonsRemaining = Math.max(0, planDuration - seasonsCompleted);
      const planProgressPct = planDuration > 0 ? Math.round((seasonsCompleted / planDuration) * 100) : 0;
      const isExpired = board.negotiation_status === "pending";
      // #7507: "pending" er baade en udloebet plan OG en plan der aldrig er underskrevet
      // (nyt hold, aarsmoedet aabent). Kun bestyrelsens FEEDBACK skelner: en plan med mindst
      // eet evalueret saesonsnapshot har vaeret i kraft og kan vaere "udloebet"; ellers faar et
      // nyt hold "Planen er udloebet". is_expired og request-options beholder den gamle
      // betydning (den gamle BoardPage bruger den til "Forhandl"-knappen).
      const planLapsed = isExpired && allSnapshots.some((s) => s.board_id === board.id);

      const boardSnapshots = allSnapshots
        .filter(s => s.board_id === board.id && s.season_number >= (board.plan_start_season_number || 0));

      const boardRequests = allRequestLogs.filter(r => r.board_id === board.id);
      const latestRequest = boardRequests[0] || null;
      // #2310 punkt 1 · fuld tidslinje i stedet for kun de 10 nyeste — grafen skal
      // kunne vise hele plan-cyklussen (planDuration er typisk 1-5 sæsoner ≈
      // højst nogle dusin løbsweekender), stadig med et loft mod ubegrænset payload.
      const boardEvents = allEvents.filter((e) => e.board_id === board.id).slice(0, 60);
      const requestUsedThisSeason = Boolean(
        boardRequestsSupported && activeSeason?.number != null && latestRequest?.season_number === activeSeason.number
      );

      // S-02d · Hent cumulative kontekst-felter for de 7 nye mål-typer.
      // Best-effort — hvis loaderen fejler, returneres outlook uden de nye
      // metrics (graceful degradation, eksisterende mål påvirkes ikke).
      let goalContext = {};
      if (activeSeason?.id) {
        try {
          goalContext = await loadGoalContextForBoard({
            supabase,
            teamId,
            boardId: board.id,
            currentSeasonId: activeSeason.id,
            division: currentStanding?.division ?? null,
            // #1608 · pulje-rang: divisionManagerCount tælles pr. pulje når holdet
            // er pulje-allokeret (ellers tier-bredt fallback).
            leagueDivisionId: currentStanding?.league_division_id ?? null,
            // #54 · Afgræns cumulative + u25-baseline til den aktuelle plan-cyklus.
            planStartSeasonNumber: board.plan_start_season_number,
          });
        } catch (e) {
          console.warn(`[board/status] loadGoalContextForBoard failed for board ${board.id}:`, e?.message);
        }
      }

      // #2310 punkt 2 · genbrugt SOM variabel så både outlook OG den read-only
      // satisfaction-prognose (computeWeekendSatisfactionUpdate) deler nøjagtig
      // samme evalueringskontekst — ingen risiko for at de to drifter fra hinanden.
      // #2469 · bygget af den delte buildBoardEvalContext (planDuration/
      // seasonsCompleted/isFinalSeason/cumulativeStats beregnes dér — #2308's
      // isFinalSeason-regel inklusive), så stien ikke kan drifte fra
      // /board/request, weekend og season-end igen.
      const weekendEvalContext = buildBoardEvalContext({
        board,
        standing: currentStanding,
        activeLoanCount,
        // #1237 · nettostilling til no_outstanding_debt (scoreFinanceHealthGoal).
        balance: teamRes.data?.balance ?? 0,
        activeDebt,
        wageBillPerSeason,
        currentSponsorIncome: teamRes.data?.sponsor_income ?? SPONSOR_INCOME_BASE,
        recentSnapshots: boardSnapshots.slice(-3).reverse(),
        goalContext,
        seasonNumber: activeSeason?.number ?? null,
        extra: {
          isExpired: planLapsed,
          // S-02c · Lad outlook vælge dominant_member + pr-mål reactions
          assignedMembers: teamBoardMembers,
          // #4556 S-M2b addendum · navne-afledning (samme kontrakt som
          // Boardroom-siden/boardRoom.js): uden teamId udelades full_name/
          // initials i stedet for at opfinde et navn.
          teamId,
          dnaKey: teamDnaKey,
          reputationEnabled,
        },
      });

      const outlook = buildBoardOutlook({
        board,
        standing: currentStanding,
        team: currentTeam,
        context: weekendEvalContext,
      });

      // #2310 punkt 2 · retnings-pil/prognose. Read-only genbrug af den samme
      // mekanik som weekend-finalization bruger til at bevæge satisfaction —
      // her INGEN persistering, kun "hvor er target lige nu" til UI'et. Fejler
      // best-effort (mangler standing/team-data uden for sæson) uden at vælte
      // status-endpointet.
      let satisfactionProgress = null;
      let liveGoalsMet = null;
      let liveGoalsTotal = null;
      try {
        const weekendUpdate = computeWeekendSatisfactionUpdate({
          board,
          standing: currentStanding,
          team: currentTeam,
          context: weekendEvalContext,
          seasonStartSatisfaction: board.season_start_satisfaction ?? board.satisfaction ?? 50,
        });
        if (weekendUpdate) {
          satisfactionProgress = {
            current: weekendUpdate.previousSatisfaction,
            target: weekendUpdate.targetSatisfaction,
            season_delta: weekendUpdate.seasonDelta,
            clamped_by_limit: weekendUpdate.clampedByLimit,
          };
          liveGoalsMet = weekendUpdate.goalsMet;
          liveGoalsTotal = weekendUpdate.goalsTotal;
        }
      } catch (e) {
        console.warn(`[board/status] satisfactionProgress compute failed for board ${board.id}:`, e?.message);
      }

      const requestOptions = boardRequestsSupported
        ? buildBoardRequestOptions({
          board,
          context: {
            isExpired,
            identityProfile,
            overallScore: outlook?.overall_score ?? null,
            requestUsedThisSeason,
            // S-02g · Window-blokering + mid-cycle-låsning context.
            // raceDaysLeft = absolute, planDuration/seasonsCompleted bruges
            // af 5yr/3yr-mid-cycle-guard, satisfactionDeltaPct = abs(current-50)
            // som proxy for "hvor langt er vi fra plan-start-baseline 50".
            //
            // #2592 · seasonsCompleted her SKAL være arbejds-sæson-indekset
            // (weekendEvalContext.seasonsCompleted, samme min(planDuration,
            // board.seasons_completed+1) som buildBoardEvalContext bruger) —
            // ikke den rå lokale `seasonsCompleted`-variabel ovenfor (kun til
            // planEntry.seasons_completed-DISPLAY-feltet). POST /board/request
            // (linje ~11161) fodrer getBoardRequestAvailability's SAMME F6-guard
            // via buildBoardEvalContext, altså allerede med arbejdsindekset. Før
            // dette fix brugte GET /board/status's options-liste (denne kaldesti)
            // det rå tal — så UI'ets "disabled: for tidligt i forløbet" kunne
            // vise en anden lås-tilstand end den POST'en reelt ville håndhæve.
            raceDaysLeft: activeSeason
              ? Math.max(0, (activeSeason.race_days_total ?? 0) - (activeSeason.race_days_completed ?? 0))
              : null,
            planDuration,
            seasonsCompleted: weekendEvalContext.seasonsCompleted,
            satisfactionDeltaPct: Math.abs((board.satisfaction ?? 50) - 50),
          },
        })
        : [];

      // #915/#3575 · Beregnes én gang og deles af renew_locked + renew_lock_code
      // nedenfor (én lås-evaluering pr. plan, ikke to).
      const renegotiationLock = getBoardRenegotiationLock({ board, activeSeason });

      const planEntry = {
        board,
        plan_duration: planDuration,
        seasons_remaining: seasonsRemaining,
        seasons_completed: seasonsCompleted,
        plan_progress_pct: planProgressPct,
        // #979 · Display og outlook-evaluering deler SAMME kumulative tal
        // (afsluttede sæsoner + indeværende) — nu direkte fra eval-konteksten,
        // så de strukturelt ikke kan drifte fra hinanden. #2469: beregningen
        // selv bor i buildBoardEvalContext.
        cumulative_stats: {
          stage_wins: weekendEvalContext.cumulativeStats.stageWins,
          gc_wins: weekendEvalContext.cumulativeStats.gcWins,
        },
        snapshots: boardSnapshots,
        satisfaction_events: boardEvents,
        is_expired: isExpired,
        // #915 · Gen-forhandling låst når sæsonen er for langt fremme — frontend
        // skjuler "Forny"-knappen så låsen ikke kun håndhæves server-side.
        // #3575 · renew_lock_code lader frontend vise EN PRÆCIS årsag (flerårsplan
        // stadig aktiv vs. same-sæson vindue/progress) i stedet for én generisk tekst.
        renew_locked: renegotiationLock.locked,
        renew_lock_code: renegotiationLock.code ?? null,
        // #2310 punkt 2 · retnings-pil ("62% → på vej mod 71").
        satisfaction_progress: satisfactionProgress,
        // #2310 punkt 7 · lag 1 (passiv sponsor-modifier), hidtil usynlig i UI.
        passive_modifier: computePassiveModifierInfo(board),
        // #2310 punkt 4 · afstand til bonustilbud (lag 6).
        bonus_offer_progress: computeBonusOfferProgress({
          satisfaction: board.satisfaction,
          goalsMet: liveGoalsMet ?? 0,
          goalsTotal: liveGoalsTotal ?? 0,
        }),
        outlook,
        request_status: {
          supported: boardRequestsSupported,
          used_this_season: requestUsedThisSeason,
          latest_request: boardRequestsSupported ? serializeBoardRequest(latestRequest) : null,
        },
        request_options: requestOptions,
      };

      return [planType, planEntry];
    }));

    const [planEntries, activeConsequences, dnaCanRechoose] = await Promise.all([
      planEntriesPromise,
      activeConsequencesPromise,
      dnaCanRechoosePromise,
    ]);
    const plans = Object.fromEntries(planEntries);

    // S-02b · Annotér eksisterende 5yr-mål med identity-feeding-rationale så BoardPage
    // kan rendere "Bygger paa din franske kerne"-badge på allerede signede planer.
    if (identityBasis && plans["5yr"]?.board?.current_goals) {
      const fiveYrGoals = typeof plans["5yr"].board.current_goals === "string"
        ? JSON.parse(plans["5yr"].board.current_goals)
        : plans["5yr"].board.current_goals;
      plans["5yr"].board.current_goals = (fiveYrGoals || []).map((goal) =>
        annotateGoalWithIdentityBasis(goal, identityBasis)
      );
    }

    // S-02c · Decorér team_board_members med arketype-data så frontend kan rendere
    // avatar-grid uden at importere boardArchetypes på frontend-side.
    const teamMembersDecorated = decorateTeamBoardMembers(teamBoardMembers);

    // S-02e · Aktive konsekvenser (lag 2-6) — frontend renderer
    // BoardConsequencesPanel og BonusOfferCard på baggrund af denne liste.
    // (activeConsequences hentet parallelt med plan-loopet ovenfor, #2444.)
    const bonusOffer = activeConsequences.find((c) => c.layer === 6) || null;

    // S-02f · Klub-DNA: returnér current valgt DNA + suggestions hvis ikke valgt.
    // Suggestions kun relevante når identity_basis findes (sæson 2+) og DNA endnu
    // ikke valgt. AI/bank/frozen får ikke vist DNA-card (men api.js returnerer
    // allerede 404 før vi når hertil for non-manager teams). (dnaCanRechoose
    // hentet parallelt med plan-loopet ovenfor, #2444.)
    const dnaSuggestions = ((!teamDnaKey || dnaCanRechoose) && identityBasis && !isBaselinePhase)
      ? computeDnaSuggestions(identityBasis)
      : [];

    res.json({
      plans,
      setup_next_plan_type: setupNextPlanType,
      board_negotiation_state: boardNegotiationState,
      is_baseline_phase: isBaselinePhase,
      team: teamRes.data,
      team_members: teamMembersDecorated,
      riders: ridersRes.data || [],
      standing: currentStanding,
      identity_profile: identityProfile,
      identity_basis: identityBasis,
      team_dna: dnaArchetype ? {
        ...dnaCopyPayload(dnaArchetype),
        chosen_at: teamRes.data?.team_dna_chosen_at || null,
        // #102 · "Hvad vægter dette board?"-panel: eksponér DNA'ets mål-vægtning
        // (referencedata, ikke følsomt) så frontenden kan vise de højest-vægtede
        // måltyper. Multiplikator > 1.0 = boostet, < 1.0 = nedtonet.
        goal_weighting: dnaArchetype.goal_weighting || {},
      } : null,
      dna_suggestions: dnaSuggestions,
      dna_can_rechoose: dnaCanRechoose,
      active_loans_count: activeLoanCount,
      season: activeSeason ? {
        id: activeSeason.id,
        number: activeSeason.number,
        race_days_completed: activeSeason.race_days_completed ?? 0,
        race_days_total: activeSeason.race_days_total ?? null,
      } : null,
      // #2463 · Dage-baseret (kalenderdage siden PLANEN blev åbnet til
      // forhandling), ikke race_days_completed (globalt sæson-ur på tværs af
      // divisioner — se boardAutoAccept.js for hele historikken).
      auto_accept: {
        deadline_days: AUTO_ACCEPT_THRESHOLDS.AUTO_ACCEPT,
        days_since_open: daysSinceNegotiationOpen != null ? Math.floor(daysSinceNegotiationOpen) : null,
        days_left: daysSinceNegotiationOpen != null
          ? Math.max(0, Math.ceil(AUTO_ACCEPT_THRESHOLDS.AUTO_ACCEPT - daysSinceNegotiationOpen))
          : null,
        pending_plan_type: autoAcceptPendingPlanType,
      },
      request_support: {
        supported: boardRequestsSupported,
        active_season_number: activeSeason?.number ?? null,
      },
      active_consequences: activeConsequences,
      bonus_offer: bonusOffer,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #3514/#4557 S-M2b · GET /api/board/room — Mandatets Boardroom-side.
// Samme auth/team-scoping som GET /board/status. Flag off (mandat-modellen
// er ikke aktiv for denne viewer) → 200 {enabled:false} og INTET andet
// (ingen skygge-tabel-læsning). Aggregeringen ligger i lib/boardRoom.js så
// den kan unit-testes uden Express — se modul-headeren dér for kontrakten
// og de rapporterede afvigelser.
// #530 · rate-limit-coverage-guard: presencePulseLimiter (samme mønster som
// guardens egen eksempel-tekst) — polles på route-change/tab-focus ligesom de
// andre presence-pulse-dækkede reads, IKKE grandfathered ind i den eksisterende
// ~76-rute-baseline af (endnu) udækkede GET-ruter (bl.a. GET /board/status
// selv, som forbliver udækket dér — ny kode skal ikke vokse den bunke).
router.get("/board/room", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isBoardMandateModelEnabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ enabled: false });

    const payload = await buildBoardRoomPayload({ supabase, teamId });
    res.json(payload);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #4557 S-M2c · Årsmødet (spec §4.7-4.8). Samme auth/team-scoping som
// GET /board/room. Flag off → `{ available: false }` (samme konvention som
// Boardroom's `{ enabled: false }`) — INTET andet læses.
router.get("/board/meeting", requireAuth, presencePulseLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isBoardMandateModelEnabled(supabase, { isBetaTester });
    if (!enabled) return res.json({ available: false });

    const payload = await buildBoardMeetingPayload({ supabase, teamId });
    res.json(payload);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #4557 S-M2c · Regenererer det foreslåede mandat for et NYT fokus (spec
// §4.8) — nulstiller justeringerne (nye mål = 0 brugt). Kun mens mandatet
// står i status 'proposed'.
router.post("/board/meeting/focus", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const { focus } = req.body || {};
    if (!isValidBoardFocus(focus)) {
      return res.status(400).json({ error: "Invalid focus" });
    }

    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isBoardMandateModelEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(404).json({ error: "Mandat-modellen er ikke aktiv", available: false });

    const payload = await regenerateMandateFocus(supabase, { teamId, focus, isBetaTester });
    if (!payload) return res.status(404).json({ error: "Mandat-modellen er ikke aktiv", available: false });
    if (payload.available === false) {
      return res.status(404).json({ error: "Intet foreslået mandat at ændre fokus på", available: false });
    }
    res.json(payload);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #4557 S-M2c · Underskriv årsmødet i ét kald (spec §4.5). Idempotent på
// mandate.id + status 'proposed'. Body:
//   { mandateId, focus?, adjustments: [{ goalKey, choice }], request: { type } | null, visionSlot: { accept } | null }
router.post("/board/meeting/sign", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const { mandateId, mandate_id, focus, adjustments, request, visionSlot, vision_slot } = req.body || {};
    const resolvedMandateId = mandateId || mandate_id;
    if (!resolvedMandateId) {
      return res.status(400).json({ error: "mandateId is required", errorCode: "mandate_id_required" });
    }
    if (focus != null && !isValidBoardFocus(focus)) {
      return res.status(400).json({ error: "Invalid focus" });
    }
    if (request?.type && !isValidBoardRequestType(request.type)) {
      return res.status(400).json({ error: "Invalid request_type" });
    }

    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isBoardMandateModelEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(404).json({ error: "Mandat-modellen er ikke aktiv", available: false });

    let payload;
    try {
      payload = await signMandate(supabase, {
        teamId,
        mandateId: resolvedMandateId,
        focus: focus || null,
        adjustments: Array.isArray(adjustments) ? adjustments : [],
        request: request?.type ? { type: request.type } : null,
        visionSlot: visionSlot ?? vision_slot ?? null,
        isBetaTester,
        signedVia: "manager",
      });
    } catch (signError) {
      if (signError instanceof MandateAdjustmentBudgetError) {
        return res.status(409).json({
          error: signError.message,
          errorCode: signError.errorCode,
          used: signError.used,
          allowed: signError.allowed,
        });
      }
      if (signError instanceof MandateSignConflictError) {
        return res.status(signError.status || 409).json({ error: signError.message, errorCode: signError.errorCode });
      }
      throw signError;
    }
    if (!payload) return res.status(404).json({ error: "Mandat-modellen er ikke aktiv", available: false });

    res.json(payload);
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// S-02e · Bonus-offer accept/decline (lag 6).
// Accept: krediterer 200K + tilføjer ekstra-mål til 1yr-board's current_goals.
// Decline: markerer row 'declined' uden side-effects.
//
// #3578: accept-flowet er bevidst i DENNE rækkefølge — load (read-only) →
// kreditér → flip status til 'accepted'. Den gamle version flippede status
// FØR krediteringen; fejlede krediteringen var tilbuddet allerede brændt
// (væk fra UI, ingen penge, og status='active'-kravet gjorde retry umuligt,
// 404). Med kreditering først forbliver et tilbud 'active' (retry-bart) hvis
// krediteringen fejler. idempotency_key på finance-transaktionen + den
// status='active'-betingede flip gør et samtidigt dobbeltklik/retry sikkert:
// anden kreditering rammer 23505 på idempotency_key → skipped (allerede
// betalt), og anden status-flip rammer 0 rækker → already_resolved (no-op).
router.post("/board/bonus-offer/accept", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const { offer_id } = req.body || {};
    if (!offer_id) return res.status(400).json({ error: "offer_id is required", errorCode: "offer_id_required" });

    const loaded = await loadActiveBonusOffer({ supabase, teamId: req.team.id, offerId: offer_id });
    if (!loaded.ok) {
      return res.status(404).json({ error: "Tilbud ikke fundet eller allerede behandlet" });
    }

    // #805 · Board test-mode: tilbuddet markeres accepteret + ekstra-mål tilføjes
    // (UI-flowet bevares), men ingen rigtige penge krediteres → ingen
    // BOARD_BONUS_ACCEPTED finance_transactions-row i test-perioden.
    const boardTestMode = await isBoardTestModeActive(supabase);

    // Krediter holdets balance via samme finance-kontrakt som sponsor (type='bonus').
    if (!boardTestMode) {
      const { data: team } = await supabase.from("teams").select("balance").eq("id", req.team.id).single();
      if (team) {
        const { data: activeSeason } = await supabase.from("seasons").select("id").eq("status", "active").maybeSingle();
        try {
          // Slice 07c: balance + finance_transactions atomic via RPC.
          // 07d Fase B: api-actor — manager accepterer bonus-tilbud.
          // allowDuplicate: idempotency_key gør et retry efter net-fejl/dobbeltklik
          // sikkert — anden INSERT rammer 23505 og skippes i stedet for at fejle.
          await incrementBalanceWithAudit(supabase, {
            teamId: req.team.id,
            delta: loaded.bonus_amount,
            payload: {
              type: "bonus",
              amount: loaded.bonus_amount,
              description: `Bestyrelsens bonus-tilbud accepteret (mod ekstra-mål: ${loaded.extra_goal.label})`,
              season_id: activeSeason?.id ?? null,
              actor_type: FINANCE_ACTOR_TYPE.API,
              actor_id: req.user.id,
              source_path: "api.board.bonusOffer.accept",
              reason_code: FINANCE_REASON.BOARD_BONUS_ACCEPTED,
              related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
              related_entity_id: activeSeason?.id ?? null,
              idempotency_key: `board_bonus_offer:${loaded.offer.id}`,
            },
          }, { allowDuplicate: true });
        } catch (creditError) {
          // #3578: krediteringen fejlede — status flippes IKKE, så tilbuddet
          // forbliver 'active' og kan forsøges igen i stedet for at gå tabt.
          captureException(creditError);
          return res.status(500).json({
            error: "Could not credit the bonus. The offer was not changed, please try again.",
            errorCode: "board_bonus_credit_failed",
          });
        }
      }
    }

    // Kreditering bekræftet (eller sprunget over i test-mode) — flip status nu.
    await finalizeBonusOfferAccept({ supabase, offerId: loaded.offer.id });

    // Tilføj ekstra-målet BEGGE steder: `board_profiles.current_goals` (den
    // gamle model, stadig sandheden for penge/satisfaction) OG holdets aktive
    // `board_mandates.goals` (det Boardroom-siden læser, #4856). Selve
    // baseline-mekanikken (#3574) og de to skrivninger bor nu i
    // `boardBonusGoal.js` — se modul-headeren dér for hvorfor det er en
    // dobbelt-skrivning og ikke en flytning.
    //
    // Best-effort som før: pengene + status er den atomiske kerne af
    // #3578-fixet; fejler dette, captures vi til Sentry men lader svaret
    // forblive success, så en sekundær fejl her ikke gør en allerede-krediteret
    // bonus umulig at genforsøge (offer'et er nu 'accepted', et retry ville 404'e).
    if (loaded.source_board_id) {
      try {
        await applyAcceptedBonusGoal({
          supabase,
          teamId: req.team.id,
          offerId: loaded.offer.id,
          extraGoal: loaded.extra_goal,
        });
      } catch (goalError) {
        captureException(goalError);
      }
    }

    res.json({
      success: true,
      bonus_amount: boardTestMode ? 0 : loaded.bonus_amount,
      extra_goal: loaded.extra_goal,
      test_mode: boardTestMode,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/board/bonus-offer/decline", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    const { offer_id } = req.body || {};
    if (!offer_id) return res.status(400).json({ error: "offer_id is required", errorCode: "offer_id_required" });

    const result = await declineBonusOffer({ supabase, teamId: req.team.id, offerId: offer_id });
    if (!result.ok) {
      return res.status(404).json({ error: "Tilbud ikke fundet eller allerede behandlet" });
    }
    res.json({ success: true });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// S-02f · Klub-DNA endpoints (master-roadmap line 183-190).
// Suggestions hentes når manageren skal vælge i sæson 2; choose persisterer valget.
// AI/bank/frozen får aldrig DNA — checkes via req.team meta her.
router.get("/board/dna-suggestions", requireAuth, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "DNA er kun for manager-hold" });
    }

    const { data: team, error: teamError } = await supabase
      .from("teams")
      .select("id, season_1_identity_basis, team_dna_key")
      .eq("id", req.team.id)
      .single();
    if (teamError) return res.status(500).json({ error: teamError.message });

    if (team.team_dna_key) {
      const dna = getDnaByKey(team.team_dna_key);
      // #2022 fase 2: om-vælgeligt indtil første sæson er afsluttet → eksponér
      // forslagene igen, så manageren kan skifte.
      let canRechoose = false;
      try {
        canRechoose = await isWithinFirstSeasonForTeam({ supabase, teamId: req.team.id });
      } catch (e) {
        console.warn(`[board/dna-suggestions] isWithinFirstSeasonForTeam failed:`, e?.message);
      }
      return res.json({
        already_chosen: true,
        can_rechoose: canRechoose,
        team_dna: dnaCopyPayload(dna),
        suggestions: canRechoose && team.season_1_identity_basis
          ? computeDnaSuggestions(team.season_1_identity_basis)
          : [],
      });
    }

    if (!team.season_1_identity_basis) {
      return res.json({
        already_chosen: false,
        identity_basis_missing: true,
        suggestions: [],
      });
    }

    const suggestions = computeDnaSuggestions(team.season_1_identity_basis);
    res.json({
      already_chosen: false,
      identity_basis_missing: false,
      suggestions,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/board/dna-choose", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    if (!req.team?.id) return res.status(404).json({ error: "No team" });
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "DNA er kun for manager-hold" });
    }

    const { dna_key } = req.body || {};
    if (!isValidDnaKey(dna_key)) {
      return res.status(400).json({ error: "Unknown DNA key", errorCode: "unknown_dna_key" });
    }

    let result;
    try {
      result = await chooseDnaForTeam({ supabase, teamId: req.team.id, dnaKey: dna_key });
    } catch (e) {
      // #678 Track 3: chooseDnaForTeam kaster player-facing danske beskeder
      // (sæson-1-gate, allerede-valgt). Propagér errorCode/errorParams så
      // frontend resolveApiError kan vise EN-tekst for engelske spillere.
      const body = { error: e.message };
      if (e.code) body.code = e.code;
      if (e.errorCode) body.errorCode = e.errorCode;
      if (e.errorParams) body.errorParams = e.errorParams;
      return res.status(e.status || 500).json(body);
    }

    const dna = getDnaByKey(result.dnaKey);
    res.json({
      ok: true,
      team_dna: dnaCopyPayload(dna),
      team_members: decorateTeamBoardMembers(result.members || []),
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/board/proposal", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });

    const { focus, plan_type } = req.body || {};
    if (!isValidBoardPlanType(plan_type)) {
      return res.status(400).json({ error: "Invalid plan_type" });
    }
    if (!isValidBoardFocus(focus)) {
      return res.status(400).json({ error: "Invalid focus" });
    }

    const context = await loadBoardPlanningContext(teamId);
    if (requiresBoardDnaChoice(context.team)) {
      return res.status(409).json({
        error: "You must choose your club DNA before negotiating the board plan",
        code: "BOARD_DNA_REQUIRED",
        errorCode: "board_dna_required_plan",
      });
    }
    const board = context.boards.find(b => b.plan_type === plan_type) || null;
    const proposal = buildBoardProposal({
      focus,
      planType: plan_type,
      reputationEnabled: isReputationReadEnabled(await readReputationStage(supabase)),
      team: context.team,
      riders: context.riders,
      standing: context.standing,
      identityBasis: context.team?.season_1_identity_basis ?? null,
      dnaKey: context.team?.team_dna_key ?? null,
      // S-02g · Anvend deferred tradeoff-stramning fra forrige sæsons approved request.
      // Påvirker target+label på min_u25_riders/min_national_riders eller sponsor_growth.
      // #2469 · `board` blev tidligere sendt med her, men buildBoardProposal har
      // ingen board-parameter (boardGoals.js) — det var en død prop, der fik
      // divergensen mod auto-accept til at ligne "board mangler". Kun
      // tradeoffPayload er kausal.
      tradeoffPayload: board?.tradeoff_payload ?? null,
    });

    res.json({ ok: true, ...proposal, tradeoff_applied: Boolean(board?.tradeoff_payload) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/board/sign — sign a new board plan contract
router.post("/board/sign", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const { focus, plan_type, goals, negotiations } = req.body || {};
    if (!focus || !plan_type) return res.status(400).json({ error: "Missing fields" });
    if (!isValidBoardPlanType(plan_type)) return res.status(400).json({ error: "Invalid plan_type" });
    if (!isValidBoardFocus(focus)) return res.status(400).json({ error: "Invalid focus" });

    const context = await loadBoardPlanningContext(teamId);
    const { activeSeason, boards, riders, standing, team } = context;
    if (requiresBoardDnaChoice(team)) {
      return res.status(409).json({
        error: "You must choose your club DNA before signing the board plan",
        code: "BOARD_DNA_REQUIRED",
        errorCode: "board_dna_required_sign",
      });
    }
    const existingBoard = boards.find(b => b.plan_type === plan_type) || null;

    // #915 · Bloker gen-forhandling af en allerede-signeret plan når sæsonen er
    // for langt fremme (≥50% kørt eller i slutfasen) — ellers kunne en manager
    // skifte til lettere mål lige før plan-evaluering. Første signering + fornyelse
    // af en udløbet/pending plan passerer (getBoardRenegotiationLock returnerer da
    // locked:false). Samme guard rammer /board/renew nedenfor.
    const signLock = getBoardRenegotiationLock({ board: existingBoard, activeSeason });
    if (signLock.locked) {
      return res.status(409).json({
        error: signLock.reason,
        code: signLock.code,
        errorCode: signLock.errorCode,
        errorParams: signLock.errorParams,
      });
    }

    const planDuration = getPlanDuration(plan_type);
    const startSeasonNumber = activeSeason?.number ?? 1;
    const endSeasonNumber = startSeasonNumber + planDuration - 1;

    const proposal = buildBoardProposal({
      focus,
      planType: plan_type,
      reputationEnabled: isReputationReadEnabled(await readReputationStage(supabase)),
      team,
      riders,
      standing,
      identityBasis: team?.season_1_identity_basis ?? null,
      dnaKey: team?.team_dna_key ?? null,
      // S-02g · Tradeoff fra forrige sæsons approved request anvendes nu på den nye plan.
      // #2469 · `board: existingBoard` fjernet — død prop (se /board/proposal ovenfor).
      tradeoffPayload: existingBoard?.tradeoff_payload ?? null,
    });

    let negotiationIndexes = [];

    if (Array.isArray(negotiations) && negotiations.length > 0) {
      negotiationIndexes = [...new Set(
        negotiations
          .map((value) => Number(value))
          .filter((value) => Number.isInteger(value) && value >= 0 && value < proposal.goals.length)
      )];
    } else if (Array.isArray(goals) && goals.length > 0) {
      try {
        negotiationIndexes = inferNegotiationIndexesFromGoals({
          goals: proposal.goals,
          negotiationOptions: proposal.negotiation_options,
          submittedGoals: goals,
        });
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
    }

    // #4865 · Signeringen genopbygger hele goals-arrayet fra forslaget. Uden
    // preserveExternalGoals slettede den lydløst ethvert mål en ANDEN sti havde
    // lagt i `current_goals` — målt i prod: 11 hold mistede deres accepterede
    // bonustilbuds ekstra-mål (`source: "bonus_offer"`) mellem 23/8 og 1/9,
    // mens de 200.000 CZ$ blev stående. Rebuild'en ejer kun de GENEREREDE mål;
    // fremmede kilder bæres med over uændret.
    const finalGoals = preserveExternalGoals({
      rebuiltGoals: finalizeBoardGoals({
        goals: proposal.goals,
        negotiationIndexes,
      }),
      previousGoals: existingBoard?.current_goals ?? [],
      // #8118 · bonusmål fra en tidligere sæson er dømt og følger ikke med.
      seasonNumber: activeSeason?.number ?? null,
    });

    const upsertData = {
      team_id: teamId,
      focus,
      plan_type,
      current_goals: finalGoals,
      satisfaction: existingBoard?.satisfaction ?? 50,
      budget_modifier: existingBoard?.budget_modifier ?? 1.0,
      negotiation_status: "completed",
      // #5103 · Det ÆGTE spillerhandling-signal onboarding-trin 4 (board_plan_set)
      // læser (se /me/onboarding-progress nedenfor) — negotiation_status='completed'
      // sættes IDENTISK af boardAutoAccept.js' cron, så den alene kan ikke skelne
      // en spillers underskrift fra bestyrelsens auto-accept efter fristen.
      negotiated_at: new Date().toISOString(),
      plan_start_season_number: startSeasonNumber,
      plan_end_season_number: endSeasonNumber,
      plan_start_balance: team?.balance ?? 0,
      plan_start_sponsor_income: team?.sponsor_income ?? DEFAULT_SPONSOR_INCOME,
      seasons_completed: 0,
      cumulative_stage_wins: 0,
      cumulative_gc_wins: 0,
      season_id: activeSeason?.id ?? null,
      // S-02g · Plan-renewal nulstiller tradeoff (allerede anvendt) + MAJOR-pivot cool-down.
      // tradeoff_payload + tradeoff_active_until_season_id clears fordi stramningen
      // er bagt ind i finalGoals via buildBoardProposal. major_pivot_used_at clears
      // fordi en frisk plan = frisk cool-down (master-doc Q3).
      tradeoff_active_until_season_id: null,
      tradeoff_payload: null,
      major_pivot_used_at: null,
      updated_at: new Date().toISOString(),
    };

    const { data: board, error } = await supabase.from("board_profiles")
      .upsert(upsertData, { onConflict: "team_id,plan_type" }).select().single();

    if (error) return res.status(500).json({ error: error.message });

    res.json({
      ok: true,
      board,
      goals: finalGoals,
      negotiation_indexes: negotiationIndexes,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// #4519 · Delt kerne for POST /board/request og POST /board/request/preview:
// validering + kontekst-load + resolveBoardRequest. Preview-endpointet kalder
// DENNE og stopper der (ingen writes, se dens handler); det skrivende endpoint
// kalder DEN SAMME funktion og fortsætter til board_profiles.update +
// board_request_log.insert. Én kilde til forretningslogikken, så et preview
// aldrig kan vise noget andet end hvad et faktisk Accept-klik ville skrive —
// spilleren skal kunne stole på "nuværende plan → foreslået plan" (#4519).
//
// Returnerer enten { ok:false, status, error, errorCode? } (send direkte som
// res.status(status).json({error, ...})) eller { ok:true, teamId, plan_type,
// request_type, board, activeSeason, requestResult, requestUsedThisSeason }.
async function computeBoardRequestOutcome(req) {
  const teamId = req.team?.id;
  if (!teamId) return { ok: false, status: 404, error: "No team" };
  // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
  // Håndhæves OGSÅ eksplicit i selve route-handleren lige efter requireAuth
  // (bevidst duplikat — spejler #1077-guard-mønstret de tre andre /board-
  // handlere bruger, og boardBankGuard.routes.test.js scanner netop den
  // placering). Denne kopi er defense-in-depth for direkte kald af funktionen.
  if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
    return { ok: false, status: 403, error: "Bestyrelsen er kun for manager-hold" };
  }

  const { plan_type, request_type } = req.body || {};
  if (!isValidBoardPlanType(plan_type)) {
    return { ok: false, status: 400, error: "Invalid plan_type" };
  }
  if (!isValidBoardRequestType(request_type)) {
    return { ok: false, status: 400, error: "Invalid request_type" };
  }

  const context = await loadBoardPlanningContext(teamId);
  const { activeSeason, boards, riders, standing, team } = context;
  const reputationEnabled = isReputationReadEnabled(await readReputationStage(supabase));
  const board = boards.find(b => b.plan_type === plan_type) || null;

  if (!board) return { ok: false, status: 404, error: "No active board plan for this plan type" };
  if (!activeSeason) return { ok: false, status: 409, error: "No active season" };
  if (board.negotiation_status !== "completed") {
    return { ok: false, status: 409, error: "Board plan must be active before requests" };
  }

  const [loansRes, snapshotsRes, requestLogRes] = await Promise.all([
    // #1237 · amount_remaining tilføjet (droppet head:true): activeDebt-input til
    // no_outstanding_debt-målets nettostilling (scoreFinanceHealthGoal).
    supabase.from("loans").select("id, amount_remaining")
      .eq("team_id", teamId).eq("status", "active"),
    supabase.from("board_plan_snapshots")
      .select("goals_met, goals_total, satisfaction_delta")
      .eq("board_id", board.id)
      .order("created_at", { ascending: false })
      .limit(3),
    supabase.from("board_request_log")
      .select("id")
      .eq("board_id", board.id)
      .eq("season_number", activeSeason.number)
      .order("created_at", { ascending: false })
      .limit(1),
  ]);

  if (loansRes.error) return { ok: false, status: 500, error: loansRes.error.message };
  if (snapshotsRes.error) return { ok: false, status: 500, error: snapshotsRes.error.message };
  if (isMissingTable(requestLogRes.error, "board_request_log")) {
    // #678 Track 3: intern SQL/migration-instruktion må ALDRIG eksponeres til
    // spilleren. Log til ops og returnér en generisk, lokaliserbar besked.
    console.warn("[board/request] board_request_log-tabellen mangler — kør SQL-migrationen for board_request_log");
    return { ok: false, status: 503, error: "Board features aren't available yet", errorCode: "board_unavailable" };
  }
  if (requestLogRes.error) return { ok: false, status: 500, error: requestLogRes.error.message };

  const requestUsedThisSeason = Boolean(requestLogRes.data?.length);

  if (requestUsedThisSeason) {
    return { ok: false, status: 409, error: "Board request already used this season" };
  }

  // #2469 · /board/request var den fjerde context-sti som #2308 ikke dækkede:
  // den håndbyggede sin egen context UDEN isFinalSeason og UDEN goal-context
  // (divisionManagerCount/divisionTeamCount + cumulative metrics), men fodrede
  // samme motor (resolveBoardRequest → calculateBoardPerformance). Scoren der
  // afgør om bestyrelsen accepterer forhandlingen blev dermed beregnet på et
  // andet grundlag end det /board/status netop viste spilleren: relative_rank
  // pinnedes til awaiting_data (0.6) og results-competitiveness-gulvet
  // kollapsede til 0. Samme loader + samme delte bygger som de øvrige stier.
  // Best-effort som i /board/status: fejler loaderen, degraderer vi til
  // evaluering uden de kumulative metrics frem for at vælte requesten.
  let goalContext = {};
  try {
    goalContext = await loadGoalContextForBoard({
      supabase,
      teamId,
      boardId: board.id,
      currentSeasonId: activeSeason.id,
      division: standing?.division ?? null,
      // #1608 · pulje-rang: divisionManagerCount tælles pr. pulje når holdet
      // er pulje-allokeret (ellers tier-bredt fallback).
      leagueDivisionId: standing?.league_division_id ?? null,
      // #54 · Afgræns cumulative + u25-baseline til den aktuelle plan-cyklus.
      planStartSeasonNumber: board.plan_start_season_number,
    });
  } catch (e) {
    console.warn(`[board/request] loadGoalContextForBoard failed for board ${board.id}:`, e?.message);
  }

  const requestResult = resolveBoardRequest({
    board,
    requestType: request_type,
    team: {
      ...(team || {}),
      riders,
    },
    standing,
    context: buildBoardEvalContext({
      board,
      standing,
      activeLoanCount: (loansRes.data || []).length,
      // #1237 · nettostilling til no_outstanding_debt (scoreFinanceHealthGoal).
      balance: team?.balance ?? 0,
      activeDebt: sumActiveLoanDebt(loansRes.data || []),
      wageBillPerSeason: sumRiderSalaries(riders),
      currentSponsorIncome: team?.sponsor_income ?? SPONSOR_INCOME_BASE,
      recentSnapshots: snapshotsRes.data || [],
      goalContext,
      seasonNumber: activeSeason?.number ?? null,
      extra: {
        isExpired: board.negotiation_status === "pending",
        requestUsedThisSeason,
        // S-02g · Window-blokering + mid-cycle-låsning + tradeoff/pivot-tracking
        raceDaysLeft: activeSeason
          ? Math.max(0, (activeSeason.race_days_total ?? 0) - (activeSeason.race_days_completed ?? 0))
          : null,
        satisfactionDeltaPct: Math.abs((board.satisfaction ?? 50) - 50),
        activeSeasonId: activeSeason?.id ?? null,
        reputationEnabled,
      },
    }),
  });

  return { ok: true, teamId, plan_type, request_type, board, activeSeason, requestResult, requestUsedThisSeason };
}

// #4519 · POST /board/request/preview — SAMME beregning som /board/request,
// INGEN writes. Spilleren skal se "nuværende plan → foreslået plan" FØR et
// klik anvender det (thelamba 31/8: en board-request blev anvendt uden
// bekræftelse, og at fortryde krævede en hel genforhandling). Bruger IKKE
// af sæsonens ene request-forsøg — kun /board/request (Accept-klikket)
// forbruger det, via board_request_log.insert nedenfor.
router.post("/board/request/preview", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }
    const outcome = await computeBoardRequestOutcome(req);
    if (!outcome.ok) {
      return res.status(outcome.status).json({
        error: outcome.error,
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      });
    }
    const { board, requestResult } = outcome;
    res.json({
      ok: true,
      request_result: requestResult,
      board_changes: {
        focus_before: board.focus,
        focus_after: requestResult.updated_board?.focus ?? board.focus,
        goal_changes: requestResult.goal_changes || [],
      },
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/board/request", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }
    const outcome = await computeBoardRequestOutcome(req);
    if (!outcome.ok) {
      return res.status(outcome.status).json({
        error: outcome.error,
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      });
    }
    const { teamId, request_type, board, activeSeason, requestResult } = outcome;

    let updatedBoard = board;

    if (requestResult.updated_board) {
      // S-02g · Persist tradeoff_active_until_season_id + tradeoff_payload + major_pivot_used_at
      // sammen med focus + goals. Auto-accept + buildBoardProposal læser disse felter
      // ved næste plan-renewal og anvender stramning via applyTradeoffTighteningToGoals.
      const requestAppliedAt = new Date().toISOString();
      const updatePayload = {
        focus: requestResult.updated_board.focus ?? board.focus,
        current_goals: requestResult.updated_board.current_goals ?? board.current_goals,
        updated_at: requestAppliedAt,
        // #5618 (reviewer-fund) · En accepteret anmodning HER er præcis den
        // slags ægte spillerforhandling `negotiated_at` allerede betyder
        // andre steder (#5103-guarden ovenfor: "kun sat af /board/sign og
        // signMandate, ALDRIG af auto-accept"). Før denne linje satte
        // /board/request KUN `updated_at`, aldrig `negotiated_at` — så
        // `reconcileMandateGoalsWithLegacyBoard` (boardMandate.js) sammenlignede
        // mandatets sidste skrivning mod det gamle, ÆLDRE sign-tidspunkt i
        // stedet for netop DENNE anmodnings tidspunkt, og en mands-mandat der
        // var skrevet efter signeringen (men før denne anmodning) "vandt"
        // uforskyldt over den friskere forhandling — spillerrapportens
        // "forhandlet 7/7, viser 7/5" mønster.
        negotiated_at: requestAppliedAt,
      };
      if (requestResult.updated_board.tradeoff_active_until_season_id !== undefined
          || requestResult.updated_board.tradeoff_payload !== undefined) {
        updatePayload.tradeoff_active_until_season_id =
          requestResult.updated_board.tradeoff_active_until_season_id ?? null;
        updatePayload.tradeoff_payload =
          requestResult.updated_board.tradeoff_payload ?? null;
      }
      if (requestResult.updated_board.major_pivot_used_at !== undefined
          && requestResult.updated_board.major_pivot_used_at !== null) {
        updatePayload.major_pivot_used_at = requestResult.updated_board.major_pivot_used_at;
      }
      const { data: boardUpdate, error: boardUpdateError } = await supabase.from("board_profiles")
        .update(updatePayload)
        .eq("id", board.id)
        .select("*")
        .single();

      if (boardUpdateError) return res.status(500).json({ error: boardUpdateError.message });
      updatedBoard = boardUpdate;
    }

    const notificationMessage = [requestResult.summary, requestResult.tradeoff_summary]
      .filter(Boolean)
      .join(" ");

    const { data: requestLog, error: requestInsertError } = await supabase.from("board_request_log")
      .insert({
        team_id: teamId,
        board_id: board.id,
        season_id: activeSeason.id,
        season_number: activeSeason.number,
        request_type,
        outcome: requestResult.outcome,
        title: requestResult.title,
        summary: requestResult.summary,
        tradeoff_summary: requestResult.tradeoff_summary,
        request_payload: {
          request_label: requestResult.request_label,
          // #1084 · i18n-koder persisteres her (JSONB) i stedet for nye kolonner,
          // så frosset dansk i title/summary/tradeoff_summary kan resolve-on-read.
          request_label_key: requestResult.request_label_key || null,
          title_code: requestResult.title_code || null,
          summary_code: requestResult.summary_code || null,
          summary_params: requestResult.summary_params || null,
          tradeoff_summary_code: requestResult.tradeoff_summary_code || null,
        },
        board_changes: {
          focus_before: board.focus,
          focus_after: requestResult.updated_board?.focus ?? board.focus,
          goal_changes: requestResult.goal_changes || [],
        },
      })
      .select("*")
      .single();

    if (requestInsertError) {
      if (isUniqueViolation(requestInsertError, "idx_board_request_log_board_season_unique")) {
        return res.status(409).json({ error: "Board request already used this season" });
      }
      return res.status(500).json({ error: requestInsertError.message });
    }

    await notifyTeamOwner(
      teamId,
      "board_update",
      requestResult.title,
      notificationMessage,
      board.id
    );

    const latestRequest = serializeBoardRequest(requestLog);
    const requestOptions = buildBoardRequestOptions({
      board: updatedBoard,
      context: {
        isExpired: updatedBoard.negotiation_status === "pending",
        requestUsedThisSeason: true,
      },
    });

    res.json({
      ok: true,
      board: updatedBoard,
      request_result: requestResult,
      request_status: {
        active_season_number: activeSeason.number,
        used_this_season: true,
        latest_request: latestRequest,
      },
      request_options: requestOptions,
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

router.post("/board/renew", requireAuth, boardWriteLimiter, async (req, res) => {
  try {
    const teamId = req.team?.id;
    if (!teamId) return res.status(404).json({ error: "No team" });
    // #1077 · bestyrelsen er kun for manager-hold — bank/AI/frosne hold afvises.
    if (req.team?.is_ai || req.team?.is_bank || req.team?.is_frozen) {
      return res.status(403).json({ error: "Bestyrelsen er kun for manager-hold" });
    }

    const { plan_type } = req.body || {};
    if (!isValidBoardPlanType(plan_type)) {
      return res.status(400).json({ error: "Invalid plan_type" });
    }

    // #915 · Samme gen-forhandlings-lås som /board/sign: en aktiv, signeret plan
    // kan ikke sættes i renewal-tilstand midt i en igangværende sæson (≥50% kørt
    // eller slutfase) — ellers er /board/renew → /board/sign en omvej uden om
    // sign-guarden. Udløbne/pending planer + sæsonstart passerer.
    const { activeSeason, boards } = await loadBoardPlanningContext(teamId);
    const existingBoard = boards.find(b => b.plan_type === plan_type) || null;
    const renewLock = getBoardRenegotiationLock({ board: existingBoard, activeSeason });
    if (renewLock.locked) {
      return res.status(409).json({
        error: renewLock.reason,
        code: renewLock.code,
        // #4553 CodeRabbit-fund: resolveApiError() læser errorCode/errorParams,
        // ikke `code` — uden dem faldt frontend tilbage til den danske
        // `error`-tekst for EN-spillere. Samme { code, params }-kontrakt som
        // /board/sign returnerer for samme guard.
        errorCode: renewLock.errorCode,
        errorParams: renewLock.errorParams,
      });
    }

    const { data: board, error } = await supabase.from("board_profiles")
      .update({
        negotiation_status: "pending",
        updated_at: new Date().toISOString(),
      })
      .eq("team_id", teamId)
      .eq("plan_type", plan_type)
      .select()
      .single();

    if (error) return res.status(500).json({ error: error.message });

    res.json({ ok: true, board });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// ── Beta-testværktøjer ────────────────────────────────────────────────────────

// POST /api/admin/beta/cancel-market — annuller alle åbne markedsaktiviteter
router.post("/admin/beta/cancel-market", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, cancelled: await cancelBetaMarket(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-rosters — returner manager-ryttere til AI-hold
router.post("/admin/beta/reset-rosters", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, ...(await resetBetaRosters(supabase)) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-balances — sæt balance = 800.000 på manager-holds
router.post("/admin/beta/reset-balances", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { clear_transactions = false } = req.body || {};
    res.json({ ok: true, ...(await resetBetaBalances(supabase, { clearTransactions: clear_transactions })) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-divisions — #1608 form-frys: pulje-spredende allokering.
// Placerer alle aktive manager-hold i bunden (tier 4) + spreder dem på de 8 div-4-puljer
// (erstatter den flade "tilbage til division 3"-bulk-update).
router.post("/admin/beta/reset-divisions", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, divisions: await allocateLeaguePools(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-board — nulstil bestyrelsesprofiler til baseline
router.post("/admin/beta/reset-board", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, board_profiles: await resetBetaBoardProfiles(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/board/open-test — #805: åbn bestyrelsen for test med frosset
// økonomi. Atomisk: reset til baseline → onboarding (pending_5yr) → board_test_mode=true.
router.post("/admin/board/open-test", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json(await openBoardTestMode(supabase));
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/board/open-live — #1062: åbn bestyrelsen LIVE med ægte økonomi.
// Samme onboarding-sti som open-test, men board_test_mode=false → konsekvenser virker.
router.post("/admin/board/open-live", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json(await openBoardLive(supabase));
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/board/close-test — #805: idempotent rollback af test-tilstanden.
router.post("/admin/board/close-test", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json(await closeBoardTestMode(supabase));
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/admin/board/test-status — #805: nuværende test-tilstand til admin-UI.
router.get("/admin/board/test-status", requireAdmin, async (req, res) => {
  try {
    res.json({ board_test_mode: await isBoardTestModeActive(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-calendar — ryd løbskalender, resultater og standings
router.post("/admin/beta/reset-calendar", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, race_calendar: await resetBetaRaceCalendar(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-rider-history — slet rytter-handelshistorik (#104)
// Wipe'er auctions/transfers/swaps/leje-aftaler så ryttere starter fra ren tavle.
// Bevarer rider_watchlist, riders, teams, balancer m.m.
router.post("/admin/beta/reset-rider-history", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, rider_history: await resetBetaRiderHistory(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-transfer-archive — slet alt transfer-historik
router.post("/admin/beta/reset-transfer-archive", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, transfer_archive: await resetBetaTransferArchive(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-loans — slet aktive finanslån
router.post("/admin/beta/reset-loans", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, loans: await resetBetaLoans(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-notifications — ryd indbakke for alle managers
router.post("/admin/beta/reset-notifications", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, notifications: await resetBetaNotifications(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-seasons — ryd sæsoner
router.post("/admin/beta/reset-seasons", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, seasons: await resetBetaSeasons(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-manager-progress — nulstil XP og level
router.post("/admin/beta/reset-manager-progress", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, manager_progress: await resetBetaManagerProgress(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/reset-achievements — ryd manager-achievement unlocks
router.post("/admin/beta/reset-achievements", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    res.json({ ok: true, achievements: await resetBetaAchievements(supabase) });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/beta/full-reset — komplet beta-reset-suite
router.post("/admin/beta/full-reset", requireAdmin, adminWriteLimiter, async (req, res) => {
  try {
    const { clear_transactions = false, reset_mode = "test" } = req.body || {};
    res.json({
      ok: true,
      ...(await runFullBetaReset(supabase, {
        clearTransactions: clear_transactions,
        resetMode: reset_mode,
      })),
    });
  } catch (e) {
    captureApiRouteError(e, req);
    res.status(500).json({ error: e.message });
  }
});

// ═══ #1308: AKADEMI ══════════════════════════════════════════════════════════

router.get("/academy/visibility", requireAuth, presencePulseLimiter, async (req, res) => {
  if (!req.team) return res.json({ visible: false });
  try {
    const { data, error } = await supabase.from("app_config").select("value").eq("key", ACADEMY.FLAG_KEY).maybeSingle();
    if (error) throw error;
    const stage = data?.value;
    const isBetaTester = stage === "beta" && await isViewerBetaTester(req, { requireRead: true });
    return res.json({ visible: evaluateFlagStage(stage, { isBetaTester }) });
  } catch (error) {
    captureException(error, { tags: { route: "/academy/visibility" } });
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/academy/me — holdets akademi-state: pladser, aktive akademiryttere,
// og tilbudte intake-kandidater med potentiale-estimat (aldrig raw potentiale, #1162).
router.get("/academy/me", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const teamId = req.team.id;
    const currentYear = new Date().getFullYear();

    // Akademi-ryttere (ejede, is_academy=true)
    const { data: rosterRaw, error: rosterErr } = await supabase
      .from("riders")
      // #2796: primary_type/secondary_type + current_production_value tilføjet.
      // Typerne driver ryttertype-kolonnen på akademi-rosteret (samme badge som
      // rytter-/auktions-/holdsiden); current_production_value er det felt
      // computeFrozenSalary/projectSeniorSalary regner senior-lønnen ud fra —
      // uden det viste promote-dialogen fallback-lønnen 161 CZ$ for ALLE ryttere.
      .select("id, firstname, lastname, birthdate, nationality_code, team_id, is_academy, squad, salary, contract_length, contract_end_season, base_value, market_value, prize_earnings_bonus, primary_type, secondary_type, current_production_value") // #8081: squad til "Dine talenter"
      .eq("team_id", teamId)
      .eq("is_academy", true);
    if (rosterErr) throw new Error(rosterErr.message);

    // Tilbudte intake-kandidater for dette hold (display-safe felter, INGEN potentiale i join).
    // #5844: `source` skelner bestyrelsens gave-kuld (fee 0, 14 dages frist, eget
    // mærke). Før migrationen er kørt findes kolonnen ikke → læs uden den.
    const readIntake = (withSource) => supabase
      .from("academy_intake")
      .select(`id, rider_id, is_serious, status, created_at${withSource ? ", source" : ""}, riders(id, firstname, lastname, birthdate, nationality_code, base_value, market_value, prize_earnings_bonus, team_id, primary_type, secondary_type, current_production_value)`)
      .eq("team_id", teamId)
      .eq("status", "offered");
    let { data: intakeRows, error: intakeErr } = await readIntake(true);
    if (intakeErr && isMissingIntakeSourceSchema(intakeErr)) ({ data: intakeRows, error: intakeErr } = await readIntake(false));
    if (intakeErr) throw new Error(intakeErr.message);

    // #5568: brugte pladser + loft PR. UNGDOMSTRUP ("U23 5/12 · Junior 3/10").
    // Erstatter det gamle slots-felt med ét fladt loft, som spærrede
    // signering for hold med 8 akademiryttere, selv om truppen havde plads.
    const squads = await youthSquadRooms(supabase, teamId);

    // #932 S7: senior-trup-tæller til demote-confirm (cap-effekt). future_count
    // (getTeamMarketState) tæller ikke-akademi-ryttere mod division-cap'en;
    // squad_limits.max er division-cap'en. Bruges af holdsidens demote-dialog.
    const seniorState = await getTeamMarketState(supabase, teamId);
    const seniorCount = seniorState?.future_count ?? seniorState?.rider_count ?? 0;
    const seniorMax = seniorState?.squad_limits?.max ?? 30;
    // #8605: the intake card's senior landing uses the signing's own count,
    // which includes places reserved by leading auctions (#8034). Before that
    // migration, or on an error, the card falls back to seniorCount.
    const { data: seniorLandingUsed, error: seniorLandingErr } = await supabase.rpc("count_team_squad_members", {
      p_team_id: teamId, p_squad: "senior", p_exclude_rider_id: null,
    });
    if (seniorLandingErr) console.warn("academy senior landing count failed:", seniorLandingErr.message);

    // Hent potentiale-værdier separat til estimat-beregning (#1162 whitelist: id, potentiale, birthdate, team_id).
    // #2454: `primary_type` og evne-rækken kommer med, så kandidatens potentiale
    // kan vises i RATING-point ligesom alle andre flader. Uden dem ville akademiet
    // være det ene sted i spillet der stadig talte i stjerner.
    const candidateIds = (intakeRows ?? []).map((r) => r.rider_id).filter(Boolean);
    let potentialeByRider = {};
    let abilitiesByCandidate = new Map();
    if (candidateIds.length > 0) {
      // #3746: secondary_type med — prognose-båndet fremskriver begge roller.
      const [{ data: potRows }, { data: abRows }] = await Promise.all([
        supabase.from("riders").select("id, potentiale, birthdate, team_id, primary_type, secondary_type").in("id", candidateIds),
        supabase.from("rider_derived_abilities").select("*").in("rider_id", candidateIds),
      ]);
      for (const r of potRows ?? []) {
        potentialeByRider[r.id] = r;
      }
      abilitiesByCandidate = new Map((abRows ?? []).map((row) => [row.rider_id, row]));
    }
    // #3746/#3213: prognose-motoren kræver sæson-alder + holdets ÆGTE spejder
    // (samme mønster som estimates/scouting-report-ruterne, der begge sender
    // scout eksplicit) — én hentning hver, genbruges for alle kandidater.
    const [prognosisSeasonNumber, prognosisScout, prognosisXp] = candidateIds.length > 0
      ? await Promise.all([getActiveSeasonNumber(), loadScout(teamId, supabase), loadEstimateDevelopmentXp(supabase)]) // #6110 F1
      : [null, null, null];

    // #1748 (b): en 'offered' intake-kandidat der i mellemtiden er blevet anskaffet
    // ad en anden vej (vundet på ungdomsauktion af et andet hold → is_academy=true /
    // team_id sat) må IKKE stadig stå som hentbar i intake-listen. Den autoritative
    // tilgængelighed er rytter-tilstanden, ikke den (potentielt stale) intake-række:
    // skjul kandidater der allerede har et ejer-hold eller er optaget som akademi-rytter.
    const acquiredCandidate = (riderId) => {
      const r = potentialeByRider[riderId] ?? {};
      return Boolean(r.team_id);
    };
    // Byg intake-payload: potentiale-estimat (maxLevel → eksakt, men aldrig raw potentiale).
    const intake = (intakeRows ?? [])
      .filter((row) => !acquiredCandidate(row.rider_id))
      .map((row) => {
      const rider = row.riders ?? {};
      const potRow = potentialeByRider[row.rider_id] ?? {};
      const age = (potRow.birthdate ?? rider.birthdate)
        ? currentYear - new Date(potRow.birthdate ?? rider.birthdate).getFullYear()
        : null;
      // Akademi-klubben ejer kandidaten — fuldt indblik (maxLevel) = eksakt estimat.
      const potentialEstimate = estimatePotentialRange(
        potRow.potentiale,
        SCOUTING_CONFIG.maxLevel,
        age,
        row.rider_id,
        teamId,
        SCOUTING_CONFIG.maxLevel,
      );
      // #2454/#3746: samme prognose-bånd i rating-point som resten af spillet
      // viser. Akademi-klubben ejer kandidaten og ser ham derfor på maxLevel,
      // præcis som stjerne-estimatet ovenfor allerede antog.
      const candidateAb = abilitiesByCandidate.get(row.rider_id);
      const progAge = ageForSeason(potRow.birthdate ?? rider.birthdate, prognosisSeasonNumber);
      let potentialBand = null;
      if (candidateAb && potRow.primary_type && progAge != null) {
        const bands = buildTypePrognosisBands({
          nowAbilities: candidateAb,
          age: progAge,
          primaryType: potRow.primary_type,
          secondaryType: potRow.secondary_type,
          potentiale: potRow.potentiale,
          level: SCOUTING_CONFIG.maxLevel,
          riderId: row.rider_id,
          teamId,
          scout: prognosisScout,
          developmentXp: prognosisXp,
        });
        const band = bands.find((b) => b.key === potRow.primary_type) ?? null;
        if (band && band.progLo != null) {
          // #3746: `ceil` er en ALIAS for prognose-båndet (samme tal som `prog`)
          // — kompatibilitet for ældre klient-kald. Kilden er ikke længere et loft.
          potentialBand = {
            role: band.key, now: band.now,
            ceil: { lo: band.progLo, hi: band.progHi },
            prog: { lo: band.progLo, hi: band.progHi },
          };
        }
      }
      // #2796: kandidat-kortet bad om et irreversibelt valg (Signér/Afvis) uden
      // at vise hverken pris eller frist. Begge dele kan udledes af data vi
      // allerede har — de beregnes her, så UI'et ikke skal spejle backend-regler:
      //   • signingFee — SAMME udtryk som signAcademyCandidate bruger ved
      //     debiteringen (academyIntake.js: round(markedsværdi × SIGNING_FEE_RATE)).
      //     Vises på kortet, så prisen er kendt FØR klikket.
      //   • expiresAt — akademi-intake-tilbud udløber efter INTAKE_OFFER_EXPIRY_DAYS
      //     målt fra created_at (academyIntakeExpirySweep.js). Hjælpeteksten har
      //     lovet de 7 dage siden #2627, men fladen har aldrig vist nedtællingen.
      //     Sweepet har en dagskvote, så et tilbud kan overleve en dag eller to
      //     ekstra ved kø — datoen er "tidligst", ikke en garanti (copy afspejler det).
      const source = row.source ?? "intake";
      const signingFee = signingFeeForSource(source, Math.round(calculateRiderMarketValue(rider) * ACADEMY.SIGNING_FEE_RATE));
      // #3550 punkt 4: løn-forhåndsvisning på kortet, SAMME delte funktion som
      // signAcademyCandidate bruger ved selve signeringen (uændret - rører ikke
      // lønformlen). Vises FØR klikket, ligesom signingFee allerede gør.
      //
      // #3989: computeFrozenSalary prissætter UDELUKKENDE fra
      // current_production_value — aldrig fra market_value. Den symbolske
      // intake-pull-værdi (punkt 2) giver derfor ikke automatisk en symbolsk løn
      // her, og det er tilsigtet: løn er prisen på hvad rytteren leverer, ikke på
      // hvem han bliver. Satsen er global, så holdets division medgives ikke.
      const wagePreview = computeFrozenSalary({
        current_production_value: rider.current_production_value,
      });
      const expiresAt = row.created_at
        ? new Date(new Date(row.created_at).getTime() + intakeOfferExpiryDaysFor(source) * 86_400_000).toISOString()
        : null;
      return {
        intakeId: row.id,
        riderId: row.rider_id,
        // #5568: truppen han lander i ved signering (samme valg som
        // signAcademyCandidate), så kortet kan spærre mod DEN trups loft.
        targetSquad: Number.isFinite(prognosisSeasonNumber)
          ? academyPlacementSquad(potRow.birthdate ?? rider.birthdate ?? null, prognosisSeasonNumber)
          : null,
        is_serious: row.is_serious,
        status: row.status,
        created_at: row.created_at,
        // #5844: 'board_gift' = "A thank-you from the board"-kuldet.
        source,
        expiresAt,
        signingFee,
        wagePreview,
        rider, // display-safe, ingen potentiale
        potentialEstimate,
        potentialBand,
      };
    });

    // Roster: defensivt strip af eventuel potentiale.
    // #2796: rækkefølgen var tidligere ikke-deterministisk (ingen .order() i
    // queryen, ingen sort i UI'et), så de 8 pladser kunne bytte plads mellem to
    // loads. Sorteres nu yngste først som stabil default — akademiets pointe er
    // udvikling, og den yngste har flest sæsoner tilbage. Brugeren kan sortere om.
    const roster = (rosterRaw ?? [])
      .map((r) => {
        const safe = { ...r };
        delete safe.potentiale;
        delete safe.archetype_draw; // #3570: samme skjulte-oracle-klasse som potentiale
        return safe;
      })
      .sort((a, b) => String(b.birthdate ?? "").localeCompare(String(a.birthdate ?? "")));

    // #2456: fri-agent-butikken ("frie ungdoms-free-agents") er fjernet — talenter
    // kommer via eget intake eller ungdomsauktionen; usolgte slettes ved finalisering.

    // #3550: pull-baseret intake — flag-status + "hentet denne uge"-markør, så
    // frontend'en kan vise knap-tilstanden vs. kandidat-kortene uden en ekstra
    // roundtrip. Flag OFF (default indtil cutover) → intakePull.enabled=false,
    // og frontend'en falder tilbage til den uændrede (auto-drip) visning.
    const intakePullEnabled = await isAcademyIntakePullEnabled(supabase);
    const intakePulledThisWeek = intakePullEnabled
      ? await hasPulledThisWeek(supabase, { teamId })
      : false;
    // #6666 Optag 2.0 (samme flag): potentiale læres gennem træning + akademiets profil.
    const intake2 = intakePullEnabled
      ? await buildIntake2View(supabase, { teamId, roster, intake, seasonNumber: await getActiveSeasonNumber() })
      : null;
    const estimateViews = await isPotentialEstimateOn(req)
      ? await buildAcademyFromViews(supabase, { teamId, roster: intake2?.roster ?? roster, intake: intake2?.intake ?? intake })
      : null;

    res.json({
      enabled: true,
      squads,
      seniorCount,
      seniorMax,
      seniorLanding: Number.isInteger(seniorLandingUsed) ? { used: seniorLandingUsed, max: SQUAD_CAPS.senior } : null,
      clubCapacity: { used: seniorState.club_count, max: CLUB_RIDER_CAP },
      roster: estimateViews?.roster ?? intake2?.roster ?? roster,
      intake: estimateViews?.intake ?? intake2?.intake ?? intake,
      graduations: [], // Compatibility for clients cached before #7323.
      intakePull: { enabled: intakePullEnabled, pulledThisWeek: intakePulledThisWeek },
      academyProfile: intake2?.profile ?? null,
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/academy/pnl — akademi-regnskabet (#2485, addendum V3): en simpel
// læse-flade over eksisterende data. INGEN nye økonomi-mekanikker og INGEN
// projektion af fremtidig værdi (#2100 er ejer-udskudt) — kun realiserede tal.
//
// Kilder:
//   - Kumulativ drift + signing-fees: finance_transactions (type academy_drift/
//     academy_signing), ægte pengebevægelser, hele holdets historik.
//   - Nuværende trup-løn: SUM(riders.salary) for is_academy=true — et run-rate-
//     øjebliksbillede (IKKE kumulativt betalt-til-dato, da løn opkræves som ét
//     samlet 'salary'-beløb pr. hold pr. sæson og ikke kan splittes akademi/senior
//     i ledger'en). Vist adskilt fra de kumulative tal for ikke at blande stock/flow.
//   - Realiserede salg (#2793): salgs-poolen er ALLE nogensinde signede
//     academy_intake-rækker for holdet — IKKE kun dem der passerede graduerings-
//     flowet (academyGraduation.js "sell"), da academy_graduation er praktisk
//     talt tom/uverificeret i prod. Matches mod holdets gennemførte salg, både
//     via almindelig senior-auktion (is_youth=false, #785-reglen ekskluderer
//     auktioner uden vinder/garanteret salg) OG via transfermarkedet (accepterede
//     transfer_offers — den terminale gennemførte tilstand).
//   - "Salgspræmie" (realiseret værdiskabelse) = current_price - starting_price
//     for AUKTIONS-salg, dvs. beløbet budt op over rytterens markedsværdi PÅ
//     SALGSTIDSPUNKTET (auctions.starting_price = calculateRiderMarketValue ved
//     oprettelse) — et 100% realiseret, historisk tal, ingen fremskrivning.
//     Transfermarkeds-salg har ingen tilsvarende baseline og bidrager derfor
//     kun til salesProceeds, ikke valueCreation (se academyPnl.js).
// #8060 review 2: fejler saeson-regnskabet, maa det ikke vaelte hele svaret (det gamle regnskab
// og siden). Fejlen meldes, `ledger` udelades, og `ledger_unavailable` lader fanen sige det.
async function academyLedgerPart8060(teamId) {
  try {
    return { ledger: await loadAcademySeasonLedger(supabase, { teamId }) };
  } catch (err) {
    captureException(err, { tags: { route: "academy/pnl", part: "ledger-8060" } });
    return { ledger_unavailable: true };
  }
}

router.get("/academy/pnl", requireAuth, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const teamId = req.team.id;

    // Nuværende akademi-trup: run-rate løn + pladser brugt.
    const { data: rosterRows, error: rosterErr } = await supabase
      .from("riders")
      .select("salary")
      .eq("team_id", teamId)
      .eq("is_academy", true);
    if (rosterErr) throw new Error(rosterErr.message);

    // Kumulative akademi-specifikke pengebevægelser (drift + signing-fees, hele historikken).
    // pagination-safe: one team, academy tx types only — bounded by the
    // per-squad youth caps (squads.js SQUAD_CAPS, #5568) per season, far below
    // the 1000-row cap; verified max 28 rows per team repo-wide (#3331 audit).
    const { data: financeRows, error: financeErr } = await supabase
      .from("finance_transactions")
      .select("type, amount")
      .eq("team_id", teamId)
      .in("type", ["academy_drift", "academy_signing"]);
    if (financeErr) throw new Error(financeErr.message);

    // Akademi-udviklede ryttere: ALLE nogensinde signede academy_intake-rækker
    // for holdet (#2793 — ikke længere afhængig af academy_graduation).
    const { data: signedIntake, error: intakeErr } = await supabase
      .from("academy_intake")
      .select("rider_id, riders(firstname, lastname)")
      .eq("team_id", teamId)
      .eq("status", "signed");
    if (intakeErr) throw new Error(intakeErr.message);

    const academyRiderIds = (signedIntake ?? []).map((r) => r.rider_id).filter(Boolean);
    const riderById = new Map((signedIntake ?? []).map((r) => [r.rider_id, r.riders ?? {}]));

    let auctionRows = [];
    let transferRows = [];
    if (academyRiderIds.length > 0) {
      const [auctionRes, transferRes] = await Promise.all([
        supabase
          .from("auctions")
          .select("id, rider_id, current_price, starting_price, current_bidder_id, is_guaranteed_sale, actual_end, status")
          .eq("seller_team_id", teamId)
          .eq("is_youth", false)
          .eq("status", "completed")
          .in("rider_id", academyRiderIds),
        supabase
          .from("transfer_offers")
          .select("id, rider_id, offer_amount, counter_amount, updated_at, seller_team_id, status")
          .eq("seller_team_id", teamId)
          .eq("status", "accepted")
          .in("rider_id", academyRiderIds),
      ]);
      if (auctionRes.error) throw new Error(auctionRes.error.message);
      if (transferRes.error) throw new Error(transferRes.error.message);
      auctionRows = auctionRes.data ?? [];
      transferRows = transferRes.data ?? [];
    }

    // #5568: pladserne er summen af ungdomstruppernes lofter (U23 + junior),
    // afledt af SQUAD_CAPS — ikke det gamle flade akademi-loft.
    const youthPlacesMax = SQUAD_CAPS.u23 + SQUAD_CAPS.junior;
    const current = computeAcademyCurrent(rosterRows ?? [], { slotsMax: youthPlacesMax });
    const { driftPaid, signingFeesPaid } = computeAcademyCumulative(financeRows ?? []);
    const sales = buildAcademySales(auctionRows, transferRows, riderById);

    res.json({
      enabled: true,
      ...summarizeAcademyPnl({ current, driftPaid, signingFeesPaid, sales }),
      // #8060: regnskab pr. sæson (akademisidens regnskabsfane). Kontakten er fjernet (#9235).
      ...(await academyLedgerPart8060(teamId)),
    });
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academy/intake/pull — #3550: hent ugens akademi-kuld (pull-mekanik).
// Manager-udløst erstatning for søndags-drippet; flag-gated (academy_intake_pull_
// enabled). Idempotent pr. (hold, uge) — et andet kald samme uge er et no-op
// (alreadyPulled:true), IKKE en fejl.
router.post("/academy/intake/pull", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const pullEnabled = await isAcademyIntakePullEnabled(supabase);
    if (!pullEnabled) return res.status(409).json({ error: "intake_pull_disabled" });

    const result = await pullWeeklyAcademyIntake(supabase, { teamId: req.team.id });
    if (!result.ok) return res.status(409).json({ error: result.reason });

    res.json(result);
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/academy/profile — #6666: akademiets ønskede profil (virker efter 14 dage).
// Body: { origins: string[], types: string[] }. Samme flag som pull-optaget.
router.put("/academy/profile", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    if (!(await isAcademyEnabled(supabase, { isBetaTester }))) return res.status(409).json({ error: "academy_disabled" });
    if (!(await isAcademyIntakePullEnabled(supabase))) return res.status(409).json({ error: "intake_pull_disabled" });
    const result = await saveAcademyProfile(supabase, { teamId: req.team.id, input: req.body ?? {} });
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json(result);
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/academy/sign — signer en tilbudt akademi-kandidat.
// Body: { riderId }
router.post("/academy/sign", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const { riderId } = req.body || {};
    if (!riderId) return res.status(400).json({ error: "riderId required" });

    // #7138: kontraktens sæson (kommende sæson i pausen, aldrig sæson 1).
    const seasonNumber = await resolveContractSeasonNumber(supabase);

    const result = await signAcademyCandidate(supabase, {
      teamId: req.team.id,
      riderId,
      seasonNumber,
    });

    res.json(result);
  } catch (err) {
    const msg = err?.message ?? "";
    if (msg === "club_roster_full" || msg === "academy_full") return res.status(409).json({ error: msg });
    if (msg === "not_offered") return res.status(409).json({ error: "not_offered" });
    // #2796: signAcademyCandidate kaster også insufficient_balance og
    // already_assigned. De faldt tidligere igennem til captureException + 500,
    // så en spiller uden penge nok fik "Noget gik galt" — og hver forsøg
    // larmede i Sentry. Begge er forventede bruger-tilstande, ikke fejl.
    if (msg === "insufficient_balance") return res.status(409).json({ error: "insufficient_balance" });
    // #6264: signing-fee ville bruge penge låst i auktionsbud.
    if (msg === "insufficient_available_balance") return res.status(409).json({ error: msg, locked: err.locked, available: err.available });
    if (msg === "already_assigned") return res.status(409).json({ error: "already_assigned" });
    // #4213: rytteren er i mellemtiden ejet af et andet hold — forventet
    // bruger-tilstand ved et stale tilbud, ikke en fejl. Tilbuddet bevares
    // bevidst (se signAcademyCandidate), så spilleren kan tage rytteren når
    // han er frigivet igen.
    if (msg === "rider_owned") return res.status(409).json({ error: "rider_owned" });
    captureException(err);
    res.status(500).json({ error: msg });
  }
});

router.post("/academy/graduate", requireAuth, marketWriteLimiter, (_req, res) => res.sendStatus(410));

// POST /api/academy/reject — afvis en tilbudt akademi-kandidat.
// Body: { riderId }
router.post("/academy/reject", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const { riderId } = req.body || {};
    if (!riderId) return res.status(400).json({ error: "riderId required" });

    const result = await rejectAcademyCandidate(supabase, {
      teamId: req.team.id,
      riderId,
    });

    res.json(result);
  } catch (err) {
    const msg = err?.message ?? "";
    if (msg === "not_offered") return res.status(409).json({ error: "not_offered" });
    captureException(err);
    res.status(500).json({ error: msg });
  }
});

// POST /api/academy/promote — promovér en akademi-rytter til senior-truppen (#932 S7).
// Body: { riderId }. Lever på AcademyPage's roster (op-handlingen).
router.post("/academy/promote", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const { riderId } = req.body || {};
    if (!riderId) return res.status(400).json({ error: "riderId required" });

    // #7138: kontraktens sæson (kommende sæson i pausen, aldrig sæson 1).
    const seasonNumber = await resolveContractSeasonNumber(supabase);

    const result = await promoteAcademyRider(supabase, {
      teamId: req.team.id,
      riderId,
      seasonNumber,
    });
    res.json(result);
  } catch (err) {
    const msg = err?.message ?? "";
    if (msg === "rider_not_found") return res.status(404).json({ error: msg });
    if (msg === "not_owned") return res.status(403).json({ error: msg });
    if (["not_academy", "squad_cap_violation"].includes(msg)) return res.status(409).json({ error: msg });
    if (msg === PENDING_RELEASE_SQUAD_CODE) { // #8153: vagten paa riders afviste trupskiftet
      const issue = await pendingReleaseSquadResponse(supabase, req.body?.riderId);
      return res.status(issue.status).json(issue.body);
    }
    captureException(err);
    res.status(500).json({ error: msg });
  }
});

// POST /api/academy/demote — flyt en U23-senior-rytter NED i akademiet (#932 S7, D5).
// Body: { riderId }. Lever på holdsiden (ned-handlingen). RPC under advisory-lås.
router.post("/academy/demote", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled" });

    const { riderId } = req.body || {};
    if (!riderId) return res.status(400).json({ error: "riderId required" });

    // #7138: kontraktens sæson (kommende sæson i pausen, aldrig sæson 1).
    const seasonNumber = await resolveContractSeasonNumber(supabase);

    // #8153: en rytter, hvis frigivelse venter, koerer etapeloebet faerdigt som senior. Slukket = null.
    const pendingIssue = await getPendingReleaseSquadIssue(supabase, riderId);
    if (pendingIssue) return res.status(pendingIssue.status).json(pendingIssue.body);

    const result = await demoteAcademyRider(supabase, {
      teamId: req.team.id,
      riderId,
      seasonNumber,
    });
    res.json(result);
  } catch (err) {
    const msg = err?.message ?? "";
    if (msg === "rider_not_found") return res.status(404).json({ error: msg });
    if (msg === "not_owned") return res.status(403).json({ error: msg });
    // age/market/listed/cap/full → 409 (forventede bruger-tilstande, ikke Sentry-larm).
    if (["already_academy", "not_u23", "rider_on_market", "rider_listed", "academy_full"].includes(msg)) {
      return res.status(409).json({ error: msg });
    }
    if (msg === PENDING_RELEASE_SQUAD_CODE) { // #8153: vagten paa riders afviste nedrykningen
      const issue = await pendingReleaseSquadResponse(supabase, req.body?.riderId);
      return res.status(issue.status).json(issue.body);
    }
    captureException(err);
    res.status(500).json({ error: msg });
  }
});

// POST /api/riders/:id/squad — flyt en rytter til en valgt trup (#5748, ejer-go A
// 25/9). Body: { squad: 'junior'|'u23'|'senior' }. Én indgang for alle retninger:
// op til senior, ned fra senior og junior ↔ U23, via moveRider() (#5432), der
// ejer alders-, loft-, auktions- og etapeløbs-reglerne. /academy/promote og
// /academy/demote bliver stående for ældre klienter. Fejlkoder: se
// handleMoveSquadRequest i academyTransfer.js.
router.post("/riders/:id/squad", requireAuth, marketWriteLimiter, async (req, res) => {
  if (!req.team) return res.status(400).json({ error: "No team found" });
  try {
    const isBetaTester = await isViewerBetaTester(req);
    const enabled = await isAcademyEnabled(supabase, { isBetaTester });
    if (!enabled) return res.status(409).json({ error: "academy_disabled", errorCode: "academy_disabled" });

    const seasonNumber = await resolveContractSeasonNumber(supabase); // #7138: kommende sæson i pausen
    const out = await handleMoveSquadRequest(supabase, {
      teamId: req.team.id,
      riderId: req.params.id,
      body: req.body,
      seasonNumber,
    });
    res.status(out.status).json(out.body);
  } catch (err) {
    captureException(err);
    res.status(500).json({ error: err?.message ?? "" });
  }
});

router.get("/team/promotion-pending", requireAuth, presencePulseLimiter, (_req, res) => res.json({ riders: [] }));
router.post("/riders/:id/promote-pending", requireAuth, marketWriteLimiter, (_req, res) => res.sendStatus(410));

export default router;
