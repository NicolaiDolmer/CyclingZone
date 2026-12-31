// S-02g · Mid-season auto-banner cron (Q-batch 1B Q15 + Q-batch 1C Q21).
// Master roadmap: docs/slices/02-board-redesign-MASTER.md (S-02g leverer-listen)
//
// Når race_days_completed krydser midpoint (= floor(race_days_total / 2)) tjekker cron
// hver human team med en aktiv 1yr-plan. Hvis satisfaction < 50 ELLER ≥50% af målbare
// mål er 'behind'-status → fyrer board_critical-notif til Indbakke 'Skal handles'-tier.
//
// Idempotens (#8196): board_profiles.mid_season_notified_season = sæsonnummeret, sat når
// beskeden er leveret. Indbakke-rækken er IKKE sandheden: spilleren kan slette den, og
// så sendte cronen en ny hvert 30. minut. Én fire pr. board pr. sæson. Resten af sæsonen er stabil
// indtil næste sæson, hvor ny titel ('sæson N+1') igen vil kunne fyre.
//
// Skip-betingelser:
//   - completed < midpoint
//   - is_ai/is_bank/is_frozen team
//   - parkeret hold (teams.parked_at sat, #8099): ingen besked, ingen oplåsning
//   - 1yr-board mangler eller er pending (ikke completed)
//
// #3502 · Der er BEVIDST ingen global transfer_windows.board_negotiation_state-
// gate her længere (var her tidligere: skip medmindre window==='complete').
// Feltet skrives kun ét sted i hele koden (boardSequentialNegotiation.js, kun
// til 'pending_5yr', kun ved sæson-1-slut) og falder aldrig videre til
// 'complete' — hver efterfølgende sæsonskifte opretter desuden et NYT window
// uden feltet (seasonTransition.js insertTransferWindowIfMissing), som falder
// tilbage til DB-default 'locked'. Med den gate havde mid-season-cronen ALDRIG
// kørt i prod. Skip-betingelsen "1yr-board mangler eller er pending" ovenfor
// er i sig selv et præcist, per-hold signal hentet direkte fra board_profiles
// — den globale gate var redundant OG den faktiske årsag til at cronen var død.
//
// Skalerings-præmis (CLAUDE.md): ingen kode-loops over fast manager-antal —
// kun human teams loades, division-standings batch-loades én gang.

import { resolveBoardIdentityRiderSelect } from "./boardProfileAbilities9545.js";
import { isMissingBoardComebackColumn } from "./boardComebackSchema.js";
import { parseBoardGoals, evaluateGoalProgress, isExpiredSeasonBoundGoal } from "./boardGoals.js";
import { buildKeyedNotification } from "./notificationKeys.js";
// #1237 · wageBillPerSeason-input til no_outstanding_debt (scoreFinanceHealthGoal).
import { sumRiderSalaries } from "./boardUtils.js";
import { unlockExtraordinaryRequestForTeam as unlockExtraordinaryRequestForTeamShared } from "./boardMandateEngine.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { boardJudgmentHold } from "./boardComeback.js";

export const MID_SEASON_TITLE_PREFIX = "Mid-season check";
export const MID_SEASON_MARKER_COLUMN = "mid_season_notified_season";

function isMissingMarkerColumn(error) {
  const text = `${error?.code ?? ""} ${error?.message ?? ""}`;
  return text.includes(MID_SEASON_MARKER_COLUMN) || text.includes("42703");
}

/**
 * Cron-entry: tjek alle human teams ved midpoint og fyr mid-season-banner ved trigger.
 *
 * @param {object} args
 * @param {object} args.supabase             — Supabase client
 * @param {Function} args.notifyUser         — fra notificationService.js
 * @param {Date} [args.now]                  — for tests
 * @returns {Promise<{ teams_checked: number, banners_sent: number, errors: number, parked_teams_skipped: number }>}
 */
export async function processMidSeasonReviewCron({
  supabase,
  notifyUser,
  now = new Date(),
  captureExceptionFn,
  deps = {},
} = {}) {
  if (!supabase?.from) throw new Error("Supabase client is required");
  if (typeof notifyUser !== "function") throw new Error("notifyUser is required");

  // #8099 · parked_teams_skipped: parkerede hold der er sprunget helt over.
  const summary = { teams_checked: 0, banners_sent: 0, errors: 0, parked_teams_skipped: 0 };

  const { data: activeSeason, error: seasonError } = await supabase
    .from("seasons")
    .select("id, number, race_days_completed, race_days_total")
    .eq("status", "active")
    .maybeSingle();
  if (seasonError) throw seasonError;
  if (!activeSeason) return summary;

  const completed = Number(activeSeason.race_days_completed ?? 0);
  const total = Number(activeSeason.race_days_total ?? 60);
  const midpoint = Math.floor(total / 2);
  if (completed < midpoint) return summary;

  // 2. Human teams
  // #1237 · balance tilføjet: nettostilling-input til no_outstanding_debt
  // (scoreFinanceHealthGoal, boardUtils.js) — bruges af evaluateMidSeasonTrigger.
  // #8099 · `parked_at` SKAL med: isParkedTeam læser et manglende felt som
  // "ikke parkeret", så uden kolonnen ville filteret nedenfor åbne igen.
  const loadHumanTeams = (/** @type {boolean} */ includeBoardSeason) => supabase
    .from("teams")
    // schema-columns-ok: comeback_board_season_number is added by 2026-11-24-8100-board-comeback.sql.
    .select(includeBoardSeason
      ? "id, user_id, name, division, season_1_identity_basis, balance, parked_at, comeback_season_id, comeback_board_season_number"
      : "id, user_id, name, division, season_1_identity_basis, balance, parked_at, comeback_season_id")
    .eq("is_ai", false)
    .eq("is_bank", false)
    .eq("is_frozen", false)
    .eq("is_test_account", false);
  let { data: humanTeams, error: teamsError } = await loadHumanTeams(true);
  if (isMissingBoardComebackColumn(teamsError)) {
    ({ data: humanTeams, error: teamsError } = await loadHumanTeams(false));
  }
  if (teamsError) throw teamsError;
  if (!humanTeams?.length) return summary;

  // #8099 · Parkerede hold (#4592) er HELT ude af halvsæson-tjekket: ingen
  // besked og ingen oplåsning af den ekstraordinære forespørgsel. Ejer-regel
  // 23/9 (#4592) + ejer-beslutning 4/10 (#5902, A): bestyrelsen fryses, mens
  // holdet er parkeret. Samme sandhed og samme filter som den ugentlige kørsel
  // (#8068, boardWeekendFinalization.js): managerParking.isParkedTeam på det
  // aktuelle teams.parked_at, som i en aktiv sæson er præcis "parkeret lige nu".
  //
  // Fail-closed: kan parkeringen ikke aflæses (feltet mangler i en række),
  // fejler hele kørslen synligt FØR noget sendes eller låses op. cron.js
  // fanger fejlen og sender den til Sentry.
  if (humanTeams.some((team) => team?.parked_at === undefined)) {
    throw new Error("mid-season check: teams.parked_at mangler i hold-opslaget, intet sendt (#8099 fail-closed)");
  }
  const teams = humanTeams.filter((/** @type {{ parked_at?: string|null }} */ team) => !boardJudgmentHold(team, activeSeason.id, activeSeason.number));
  summary.parked_teams_skipped = humanTeams.filter((team) => boardJudgmentHold(team, activeSeason.id, activeSeason.number) === "parked_team").length;
  if (!teams.length) return summary;

  // #1237 · aktiv gæld pr. hold (batch), samme mønster som boardWeekendFinalization.js.
  // fetchAllRows: PostgREST's 1000-rækker-loft kan ellers stille miste lån på
  // store hold-populationer og undervurdere nettostillingen (CodeRabbit, PR #4779).
  // #10080: holdene deles op, så opslaget ikke fejler ved ca. 400 hold.
  const activeLoansAll = await fetchAllRowsChunkedIn(teams.map((t) => t.id), (chunk) => supabase
    .from("loans")
    .select("id, team_id, amount_remaining")
    .eq("status", "active")
    .in("team_id", chunk)
    .order("id", { ascending: true }));
  const debtByTeam = new Map();
  const loanCountByTeam = new Map();
  for (const loan of activeLoansAll || []) {
    debtByTeam.set(loan.team_id, (debtByTeam.get(loan.team_id) || 0) + (loan.amount_remaining || 0));
    loanCountByTeam.set(loan.team_id, (loanCountByTeam.get(loan.team_id) || 0) + 1);
  }

  // 3. Batch-load standings for sæsonen — bruges af evaluateGoalProgress + relative_rank
  const { data: standingsAll, error: standingsError } = await supabase
    .from("season_standings")
    // NB: `prize_money` findes IKKE på season_standings (præmiepenge ligger på
    // race_results). Kolonnen stod i selecten fra dag 1, men cronen nåede aldrig
    // at køre i prod før #3502-fixet — så PostgREST-fejlen dukkede først op 9/8.
    // Feltet blev aldrig læst nedstrøms. Forward-guard: kolonne-assert i
    // boardMidSeason.test.js (makeFakeSupabase).
    .select("team_id, division, league_division_id, rank_in_division, total_points, stage_wins, gc_wins")
    .eq("season_id", activeSeason.id);
  if (standingsError) throw standingsError;

  const standingsByTeam = new Map();
  const divisionManagerCounts = new Map();
  for (const standing of standingsAll || []) {
    standingsByTeam.set(standing.team_id, standing);
  }
  // #2596 · Antal humane managers pr. PULJE (league_division_id, #1608) — bruges
  // af relative_rank-evaluatoren, som sammenligner mod rank_in_division (pulje-
  // rang, ikke tier-rang). Var tidligere talt pr. tier (standing.division), som
  // i divisioner med >1 pulje inflaterer relative_rank's beatCount (forkert
  // mål-status). Samme fallback-semantik som loadGoalContextForBoard
  // (boardGoalContext.js): rows uden league_division_id (pre-pulje-data) tælles
  // stadig tier-bredt, prefixet så pulje- og tier-nøgler aldrig kolliderer.
  // #8099 · Tællingen bruger BEVIDST stadig hele den humane population
  // (humanTeams, inkl. parkerede), så et aktivt holds relative_rank-mål og
  // dermed dets besked er præcis som før rettelsen. Kun hvem der tjekkes er
  // ændret, ikke hvad et aktivt hold måles imod.
  const humanTeamIds = new Set(humanTeams.map((t) => t.id));
  function poolKey(standing) {
    return standing.league_division_id != null
      ? `pool:${standing.league_division_id}`
      : standing.division != null ? `tier:${standing.division}` : null;
  }
  for (const standing of standingsAll || []) {
    if (!humanTeamIds.has(standing.team_id)) continue;
    const key = poolKey(standing);
    if (key == null) continue;
    divisionManagerCounts.set(key, (divisionManagerCounts.get(key) || 0) + 1);
  }

  for (const team of teams) {
    summary.teams_checked += 1;
    try {
      const standing = standingsByTeam.get(team.id) || null;
      const key = standing ? poolKey(standing) : null;
      const result = await processTeamMidSeason({
        supabase,
        team,
        activeSeason,
        standing,
        divisionManagerCount: key != null ? divisionManagerCounts.get(key) || null : null,
        // #1237 · nettostilling til no_outstanding_debt (scoreFinanceHealthGoal).
        activeDebt: debtByTeam.get(team.id) || 0,
        activeLoanCount: loanCountByTeam.get(team.id) || 0,
        notifyUser,
        now,
        captureExceptionFn,
        deps,
      });
      if (result.banner_sent) summary.banners_sent += 1;
    } catch (error) {
      summary.errors += 1;
      console.error(`  ❌ mid-season check failed for team ${team.id}:`, error.message);
      if (captureExceptionFn) {
        captureExceptionFn(error, {
          tags: { cron: "board-mid-season" },
          extra: { teamId: team.id, seasonId: activeSeason?.id, seasonNumber: activeSeason?.number },
        });
      }
    }
  }

  return summary;
}

async function processTeamMidSeason({
  supabase,
  team,
  activeSeason,
  standing,
  divisionManagerCount,
  // #1237 · nettostilling til no_outstanding_debt (scoreFinanceHealthGoal).
  activeDebt = 0,
  activeLoanCount = 0,
  notifyUser,
  now,
  captureExceptionFn,
  deps = {},
}) {
  if (!team.user_id) return { banner_sent: false };

  // 1yr-plan = den aktive år-til-år-mål-pakke. 3yr/5yr har egne langsigtede mål.
  // #8196: "sendt"-maerket bor paa boardet (mid_season_notified_season), ikke i indbakken.
  // Kolonnen kommer med en migration, der koeres efter merge; mangler den endnu, falder vi
  // tilbage til den gamle laesning, saa kørslen aldrig vaelter i mellemtiden.
  const BOARD_SELECT = "id, plan_type, satisfaction, current_goals, negotiation_status, is_baseline";
  let markerAvailable = true;
  let { data: boards, error: boardsError } = await supabase
    .from("board_profiles")
    .select(`${BOARD_SELECT}, ${MID_SEASON_MARKER_COLUMN}`)
    .eq("team_id", team.id)
    .eq("plan_type", "1yr");
  if (boardsError && isMissingMarkerColumn(boardsError)) {
    markerAvailable = false;
    // Synligt, saa en migration, der aldrig blev koert, ikke gemmer sig bag faldvejen.
    console.warn(`  ⚠️  mid-season: ${MID_SEASON_MARKER_COLUMN} mangler, bruger gammelt gentagelsesvaern (#8196)`);
    ({ data: boards, error: boardsError } = await supabase
      .from("board_profiles")
      .select(BOARD_SELECT)
      .eq("team_id", team.id)
      .eq("plan_type", "1yr"));
  }
  if (boardsError) throw boardsError;

  const board = (boards || []).find((b) =>
    !b.is_baseline && b.negotiation_status === "completed"
  );
  if (!board) return { banner_sent: false };

  // #3514 fase 1-rest (addendum §3.3, ejer-beslutning 5): mid-season check-in'et
  // låser 1 ekstraordinær samtale op — for ALLE hold der når checkpointet,
  // uanset om selve check-in-banneren udløses nedenfor. Idempotent (mandat-
  // motorens egen unlocked=false-filter), fail-safe når kill-switchen er off.
  const unlockExtraordinaryRequestForTeamFn =
    deps.unlockExtraordinaryRequestForTeam ?? unlockExtraordinaryRequestForTeamShared;
  try {
    await unlockExtraordinaryRequestForTeamFn(supabase, { teamId: team.id, seasonId: activeSeason.id });
  } catch (error) {
    // best-effort: skyggedata må ALDRIG vælte det spillervendte mid-season-flow.
    // (#4839: flaget står på 'beta', og motor-skrivninger kører i beta, så stien
    // RAMMES i prod — men den skriver kun skyggetabeller.) Console-only er nok,
    // ligesom det tilsvarende weekend-sync-fangst i
    // boardWeekendFinalization.js (som DOG også captureException'er, fordi den
    // kører hver løbsweekend; dette kald kører kun én gang pr. sæson).
    console.error(`  ⚠️  mandate mid-season unlock failed for team ${team.id}:`, error.message);
  }

  // Idempotency-check: er der allerede sendt en mid-season-banner for denne sæson?
  const title = `${MID_SEASON_TITLE_PREFIX} (season ${activeSeason.number})`;
  const { data: existingNotifs, error: notifError } = await supabase
    .from("notifications")
    .select("id")
    .eq("user_id", team.user_id)
    .eq("type", "board_critical")
    .eq("title", title)
    .eq("related_id", board.id)
    .limit(1);
  if (notifError) throw notifError;
  // #8196: en slettet besked maa aldrig faa cronen til at sende igen. Maerket paa boardet er
  // sandheden; en eksisterende besked uden maerke (sendt foer #8196) faar maerket sat nu.
  const markBoardNotified = async () => {
    if (!markerAvailable) return;
    const { error } = await supabase
      .from("board_profiles")
      .update({ [MID_SEASON_MARKER_COLUMN]: activeSeason.number })
      .eq("id", board.id);
    if (error) {
      // Leveret, men uden maerke: naeste koersel saetter det via "beskeden findes allerede".
      console.error(`  ⚠️  mid-season marker failed for board ${board.id}:`, error.message);
      captureExceptionFn?.(new Error(`mid-season marker failed: ${error.message}`), {
        tags: { cron: "board mid-season", stage: "marker" },
      });
    }
  };
  if (markerAvailable && Number(board[MID_SEASON_MARKER_COLUMN]) === Number(activeSeason.number)) {
    return { banner_sent: false };
  }
  if (existingNotifs?.length) {
    await markBoardNotified();
    return { banner_sent: false };
  }

  // Hent ryttere ved trigger-evaluering — vi har brug for is_u25 + popularity til
  // signature_rider/u25-mål. Holdt minimal: først tjek satisfaction, så lazy-load riders.
  const satisfaction = Number(board.satisfaction ?? 50);
  // #8118 · samme regel som sæson-evalueringen: et bonusmål fra en tidligere sæson tæller ikke.
  const goals = parseBoardGoals(board.current_goals)
    .filter((goal) => !isExpiredSeasonBoundGoal(goal, activeSeason?.number ?? null));

  // Lazy-loaded — kun hvis satisfaction-tjek ikke giver klar trigger.
  let riders = null;
  async function getRiders() {
    if (riders !== null) return riders;
    const { data, error } = await supabase
      .from("riders")
      .select(await resolveBoardIdentityRiderSelect(supabase))
      .eq("team_id", team.id);
    if (error) throw error;
    riders = data || [];
    return riders;
  }

  const { trigger, reason } = await evaluateMidSeasonTrigger({
    satisfaction,
    goals,
    standing,
    team,
    getRiders,
    divisionManagerCount,
    // #1237 · nettostilling til no_outstanding_debt (scoreFinanceHealthGoal).
    activeDebt,
    activeLoanCount,
    seasonNumber: activeSeason?.number ?? null,
  });

  if (!trigger) return { banner_sent: false };

  const keyed = buildMidSeasonNotification({ reason, satisfaction, seasonNumber: activeSeason.number });
  const result = await notifyUser({
    userId: team.user_id,
    type: "board_critical",
    // Titlen er gentagelsesværnets nøgle ovenfor og skal forblive den engelske tekst.
    title,
    message: keyed.message,
    metadata: keyed.metadata,
    relatedId: board.id,
    now,
  });
  if (result?.delivered) await markBoardNotified();

  return { banner_sent: Boolean(result?.delivered) };
}

/**
 * Pure-function trigger-tjek. Kan testes uden DB.
 * Returnerer { trigger: bool, reason: 'low_satisfaction' | 'many_behind' | null }.
 */
export async function evaluateMidSeasonTrigger({
  satisfaction,
  goals,
  standing,
  team,
  getRiders,
  divisionManagerCount,
  // #1237 · nettostilling-input til no_outstanding_debt (scoreFinanceHealthGoal,
  // boardUtils.js). balance kommer fra `team.balance`; wageBillPerSeason afledes
  // her af rytterfeltet (samme formel som de øvrige context-byggere). activeLoanCount
  // er scoreFinanceHealthGoal's sekundære lån-antal-fradrag (CodeRabbit, PR #4779) —
  // uden den falder scoren tilbage til 0 lån for alle hold, uanset faktisk gæld.
  activeDebt = 0,
  activeLoanCount = 0,
  // #6990 · sæsonnummer til U25-målets aldersudledning (se boardGoals.isRiderU25ForBoard).
  seasonNumber = null,
}) {
  if (Number(satisfaction) < 50) {
    return { trigger: true, reason: "low_satisfaction" };
  }

  if (!goals?.length) return { trigger: false, reason: null };

  const riders = typeof getRiders === "function" ? await getRiders() : (team?.riders || []);
  const teamWithRiders = { ...(team || {}), riders };
  const financeContext = {
    balance: team?.balance ?? 0,
    activeDebt,
    activeLoanCount,
    wageBillPerSeason: sumRiderSalaries(riders),
    seasonNumber,
  };

  const behindCount = countBehindGoals({
    goals,
    standing,
    team: teamWithRiders,
    divisionManagerCount,
    financeContext,
  });
  const measurable = countMeasurableGoals({
    goals,
    standing,
    team: teamWithRiders,
    divisionManagerCount,
    financeContext,
  });

  if (measurable === 0) return { trigger: false, reason: null };
  const behindPct = behindCount / measurable;
  if (behindPct >= 0.5) return { trigger: true, reason: "many_behind" };

  return { trigger: false, reason: null };
}

function countMeasurableGoals({ goals, standing, team, divisionManagerCount, financeContext = {} }) {
  return goals.filter((goal) => {
    const progress = evaluateGoalProgress(goal, standing, team, {
      divisionManagerCount,
      planDuration: 1,
      seasonsCompleted: 1,
      isFinalSeason: false,
      ...financeContext,
    });
    return !progress.missing_data;
  }).length;
}

function countBehindGoals({ goals, standing, team, divisionManagerCount, financeContext = {} }) {
  return goals.filter((goal) => {
    const progress = evaluateGoalProgress(goal, standing, team, {
      divisionManagerCount,
      planDuration: 1,
      seasonsCompleted: 1,
      isFinalSeason: false,
      ...financeContext,
    });
    if (progress.missing_data) return false;
    return progress.status === "behind";
  }).length;
}

// #8196: sendes kun i spillet (ingen DM).
// #8116: beskeden henviste til en "board request", som ikke findes i Boardroom.
// Nu peger den kun på det spilleren faktisk kan: se de bagudliggende mål på
// Bestyrelse-siden og låne på Økonomi-siden. Nøgler (#666), så en dansk spiller
// får den på dansk; `message` er den engelske fallback fra EN-locale.
export function buildMidSeasonNotification({ reason, satisfaction, seasonNumber }) {
  const messageCode = reason === "low_satisfaction"
    ? "notif.boardMidSeason.lowSatisfaction"
    : "notif.boardMidSeason.manyBehind";
  return buildKeyedNotification({
    titleCode: "notif.boardMidSeason.title",
    titleParams: { season: seasonNumber },
    messageCode,
    messageParams: reason === "low_satisfaction" ? { satisfaction: Math.round(Number(satisfaction)) } : {},
  });
}
