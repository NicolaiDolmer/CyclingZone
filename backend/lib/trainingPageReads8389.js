// #8389: Træningssidens egne opslag og opvarmningen af dem.
//
// GET /training/me læser stadig alt i samme rækkefølge og med samme regler. Her startes de
// læsninger, ruten ved den får brug for, så snart det, de afhænger af, er kendt. Når ruten når
// frem til dem, ligger svaret i sidens klient (pageReads8389.js). Opvarmningen kan aldrig ændre
// et tal: rammer den forkert, sender ruten sit eget opslag som før.
import { firstPage, warm } from "./pageReads8389.js";
import { warmInstantEvidence } from "./instantEvidenceWarm8389.js";
import { attachReceiptSaveOrder7982 } from "./trainingReceiptSaveOrder7982.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { loadEstimateDevelopmentXp } from "./potentialEstimateWriter.js";
import { loadRacingTodayByRider } from "./racingTodayLookup.js";
import { RACE_DAY_DEVELOPMENT_FLAG_KEY } from "./raceDayDevelopmentFlag.js";
import { readFlagStage } from "./featureStage.js";
import { trainingDayOpensAtHour } from "./trainingMidnight.js";
import { READ_PAGE_SIZE, readAll } from "./readAll.ts";
import { withSupabaseRetry } from "./supabaseErrorNormalize.js";
import { isTrainingHistoryFromTicksEnabled, TRAINING_HISTORY_RUNS_RPC } from "./trainingHistoryFromTicks6490.js";
import { loadTodaysTrainingSeasonIds, loadTrainingCutoverState } from "./trainingCutoverState9704.ts";
import { fatigueOutlookForTeam } from "./riderFatigueNow.js";
import { isFatigueNow7801Enabled } from "./riderFatigueNowFlag.js";
import { loadTeamFatigueForecast } from "./trainingWeekPlanForecast.js";
import { loadFatigueStreaks } from "./trainingFatigueStreak.js";
import { resolveDayCloseStatus } from "./trainingDayCloseTrigger.js";

/** Databasefunktioner på Træning, der kun læser (alle STABLE) og derfor må deles i sidevisningen. */
export const TRAINING_PAGE_RPCS = [TRAINING_HISTORY_RUNS_RPC, "training_cutover_state", "find_spent_race_days"];

export const readActiveSeason = (db) => db.from("seasons").select("id, number").eq("status", "active").maybeSingle();

// secondary_type: #3195, trainability-signalet skal kende BEGGE anlægsretninger.
// pagination-safe: ét holds trup.
export const readTrainingRiders = (db, teamId) => db.from("riders")
  .select("id, primary_type, secondary_type").eq("team_id", teamId).eq("is_retired", false);

// #5462: `injury_race_days_left` med, saa traeningsfladen kan skrive "tilbage om N loebsdage".
// pagination-safe: én række pr. rytter i én trup.
export const readTrainingCondition = (db, riderIds) => db.from("rider_condition")
  .select("rider_id, form, fatigue, injured_until, injury_cause, injury_race_days_left").in("rider_id", riderIds);

// pagination-safe: én række pr. rytter i én trup.
export const readTrainingAbilities = (db, riderIds) => db.from("rider_derived_abilities").select("*").in("rider_id", riderIds);

/** Holdets kvitteringer for datoen (#5915: alle datoens aktiviteter, #6490: fra kvitteringerne når kontakten er tændt). */
export const todaysTrainingRunsQuery = (db, { teamId, today, seasonIds, fromTicks }) => (fromTicks
  ? db.rpc(TRAINING_HISTORY_RUNS_RPC, { p_team_id: teamId, p_since: today })
  : db.from("training_day_runs"))
  .select("id, season_id, squad, game_day, executed_by, bonus_applied, report, tick_date, created_at")
  .eq("team_id", teamId)
  .eq("tick_date", today)
  .or([...seasonIds.map((id) => `season_id.eq.${id}`), "season_id.is.null"].join())
  .order("created_at", { ascending: false })
  .order("id", { ascending: true });

const SCORE_COLUMNS = "id, rider_id, season_id, tick_date, game_day, score, session, was_race_day";
const DAY_MS = 86_400_000;
const noon = (date) => Date.parse(`${date}T12:00:00Z`);
const shiftDate = (date, days) => new Date(noon(date) + days * DAY_MS).toISOString().slice(0, 10);

/** Vinduer på `days` dage fra nyeste til ældste, der tilsammen dækker præcis `since <= tick_date < before`. */
export function scoreWindows({ since, before, days }) {
  const windows = [];
  for (let end = before; end > since;) {
    const start = shiftDate(end, -days);
    windows.push({ from: start > since ? start : since, before: end });
    end = windows.at(-1).from;
  }
  return windows;
}

/**
 * Holdets træningsscorer siden `since`, nyeste dato først og derefter id, som ét sidebladet
 * opslag ville give dem. Forklaringerne (`contributions`) vises kun for i dag
 * (buildTrainingScoreView), så de ældre dage hentes uden dem.
 *
 * De nyeste 1000 ældre rækker hentes sammen med dagens. Er der ikke flere, er det hele: to opslag.
 * Er der flere, viser de, hvor mange dage 1000 rækker rækker til, og resten hentes i vinduer af
 * den længde, så siderne ikke venter på hinanden.
 * @param {{ supabase: any, teamId: string, since: string, today: string }} args
 */
export async function loadTrainingScoreRows({ supabase, teamId, since, today }) {
  // pagination-safe: kaldes kun gennem readAll eller som én side med .limit() (newestOlder).
  const read = (columns, from) => supabase.from("rider_training_scores").select(columns).eq("team_id", teamId).gte("tick_date", from);
  const between = ({ from, before }) => read(SCORE_COLUMNS, from).lt("tick_date", before);
  const newestOlder = () => withSupabaseRetry(async () => {
    // Én side; er den fuld, henter vinduerne nedenfor resten.
    const { data, error } = await between({ from: since, before: today })
      .order("tick_date", { ascending: false }).order("id", { ascending: true }).limit(READ_PAGE_SIZE);
    if (error) throw error;
    return data ?? [];
  });
  const [current, older] = await Promise.all([
    readAll(() => read(`${SCORE_COLUMNS}, contributions`, today > since ? today : since)),
    today > since ? newestOlder() : [],
  ]);
  const rows = [...current, ...older];
  if (older.length >= READ_PAGE_SIZE) {
    // Den ældste dato på en fuld side kan være skåret over, så den hentes forfra med resten.
    const cut = older.at(-1).tick_date;
    const days = Math.max(1, Math.round((noon(today) - noon(cut)) / DAY_MS) - 1);
    const rest = await Promise.all(scoreWindows({ since, before: shiftDate(cut, 1), days }).map((window) => readAll(() => between(window))));
    rows.splice(0, rows.length, ...current, ...older.filter((row) => row.tick_date > cut), ...rest.flat());
  }
  // Hver del kommer i id-orden pr. dato; en stabil sortering på datoen giver dato faldende og derefter id.
  return rows.sort((a, b) => (a.tick_date < b.tick_date ? 1 : a.tick_date > b.tick_date ? -1 : 0));
}

/**
 * Start sidens læsninger, så snart deres forudsætninger er kendt.
 * @param {{ db: any, team: any, now: Date }} args  `db` = sidens klient (pageReadsClient)
 */
export function warmTrainingPage({ db, team, now }) {
  const teamId = team.id;
  const seasonId = Promise.resolve(readActiveSeason(db)).then(({ data }) => data?.id ?? null);
  const riderIds = Promise.resolve(readTrainingRiders(db, teamId)).then(({ data }) => (data ?? []).map((r) => r.id));

  const conditions = riderIds.then(async (ids) => (ids.length ? (await readTrainingCondition(db, ids)).data ?? [] : []));
  for (const shared of [seasonId, riderIds, conditions]) shared.catch(() => {
    // best-effort: ruten læser det selv og melder fejlen.
  });
  const today = copenhagenDateString(now);

  // Dagens kvitteringer og den rækkefølge, de blev gemt i.
  warm(async () => {
    const season = await seasonId;
    if (!season) return;
    const [fromTicks, seasonIds] = await Promise.all([
      isTrainingHistoryFromTicksEnabled(db), loadTodaysTrainingSeasonIds({ supabase: db, activeSeasonId: season, now }),
    ]);
    const runs = await firstPage(todaysTrainingRunsQuery(db, { teamId, today, seasonIds, fromTicks }));
    await attachReceiptSaveOrder7982({ supabase: db, teamId, runs, logger: {} });
  });
  warm(() => loadTrainingCutoverState(db));
  warm(() => trainingDayOpensAtHour(db, { today, reportError: () => {} }));
  warm(() => loadEstimateDevelopmentXp(db, { now, log: {} }));
  // Badget "kører i dag" slår dagens etaper op, før det kender rytterne: de to første opslag startes straks.
  warm(async () => {
    if (await readFlagStage(db, RACE_DAY_DEVELOPMENT_FLAG_KEY) === "off") return;
    warm(() => loadRacingTodayByRider(db, teamId, ["-"], now));
    await loadRacingTodayByRider(db, teamId, await riderIds, now);
  });
  warm(async () => {
    const ids = await riderIds;
    if (ids.length) await readTrainingAbilities(db, ids);
  });
  warm(async () => {
    const [season, ids] = await Promise.all([seasonId, riderIds]);
    await loadFatigueStreaks(db, { riderIds: ids, seasonId: season, now });
  });
  warm(async () => warmInstantEvidence({ db, riderIds: (await conditions).map((row) => row.rider_id), tickDate: today }));
  // Trætheden lige nu: opslagene afhænger ikke af evnerne, så de venter ikke på dem.
  warm(async () => {
    const [season, rows, on] = await Promise.all([seasonId, conditions, isFatigueNow7801Enabled(db)]);
    if (!on || !rows.length) return;
    await fatigueOutlookForTeam({
      supabase: db, team, seasonId: season, now, conditions: rows,
      abilityByRider: new Map(rows.map((row) => [row.rider_id, { rider_id: row.rider_id, recovery: 50 }])),
    });
  });
  warm(async () => {
    const [season, on] = await Promise.all([seasonId, isFatigueNow7801Enabled(db)]);
    if (on && season) await loadTeamFatigueForecast({ supabase: db, team, seasonId: season, now, captureExceptionFn: null });
  });
  // Uden captureExceptionFn: en fejl her må ikke bruge af den drosling, rutens eget kald melder med.
  warm(async () => {
    const season = await seasonId;
    if (season && team.parked_at == null) {
      await resolveDayCloseStatus({ supabase: db, seasonId: season, now, divisionId: team.league_division_id ?? null, captureExceptionFn: null });
    }
  });
}
