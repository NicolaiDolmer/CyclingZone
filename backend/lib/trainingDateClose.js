import { isCalendarTickAiOnly } from "./trainingCalendarTickFlag.js"; // #6110 ejer 19/11
import { readAiTeamFrozenState, reportFrozenAiWorkSkipped, skipsFrozenAiTeamTick } from "./aiTeamFrozenState8614.js"; // #8614
import { trainingDateRpc } from "./trainingDateRpc.js";
import { copenhagenDateString, copenhagenHour } from './copenhagenTime.js';
import { fetchAllRows } from './supabasePagination.js';
import { resolveFixedCalendarAnchor, SUNDAY_TRANSITION_FROM_SEASON } from './calendarStartDate.js';
import { refreshRankingsAfterTrainingSettlement } from './refreshRankingMatviews.js';
import { isTrainingDateTeam, loadTrainingDateContext, loadTrainingDateTeams, nextCivilDate, previousCivilDate, resolveTrainingDateReadiness, trainingDateDeadline, trainingDateBounds } from './trainingDateReadiness.js';
import { loadFinalTrainingDate, TRAINING_DATE_SETTLEMENT_HOUR } from './seasonTransitionReadiness.js';
import { ADMIN_ACTION_TYPE } from './economyConstants.js';
import { TRANSITION_PHASE_LOG_SOURCE, TRANSITION_PHASE_STATUS } from './seasonTransitionPhaseLog.js';
import { createTrainNowPressMemory } from './trainNowPressMemory.js';
import { evaluateFlagStage } from './featureStage.js';
import { isMidnightSettledDate, readTrainingMidnightFrom } from './trainingMidnight.js';
import { finalDateCutoff, isSeasonLocked, isTrainingLockedByCutover, loadTrainingCutoverState, seasonOpenedAfter } from './trainingCutoverState9704.ts';

/**
 * #6490 B: the evening run settles a team's five race days with the train-now press's
 * memory (trainNowPressMemory.js): the first race day reads, the later ones are counted
 * from that read and saved with the same database function. Off (seed) = the sweep
 * calls runDay exactly as before, one full read per race day.
 */
export const TRAINING_SWEEP_MEMORY_KEY = 'training_sweep_memory_6490';

/**
 * Read once per sweep, fresh (never cached): only "on" (or legacy true) switches it on.
 * A failed read is off, so the switch can never stop the evening run.
 * @param {any} supabase
 * @returns {Promise<boolean>}
 */
export async function isTrainingSweepMemoryEnabled(supabase) {
  try {
    const { data, error } = await supabase.from('app_config').select('value').eq('key', TRAINING_SWEEP_MEMORY_KEY).maybeSingle();
    if (error) return false;
    return evaluateFlagStage(data?.value ?? null);
  } catch {
    // best-effort: an unreadable switch means the old read-per-race-day path (off).
    return false;
  }
}

/**
 * #6536: who gets the division-less calendar-day tick (gameDay null)?
 *
 * Teams without a `league_division_id` (spec §3.2) that are not parked: they have
 * no race-day axis, so one tick on the old calendar-day key keeps them developing. That
 * covers division-less AI teams and the supported fallback where a new human
 * team is created without a division (teamProfileEngine.pickDivisionForNewTeam).
 * A parked team also loses its division (managerParking.js), but parking leaves
 * the team untouched apart from parked_at, so it must not train (#6536). Callers
 * MUST select parked_at; both writers below do, and the per-date context also
 * drops parked teams up front (trainingDateReadiness.isTrainingDateTeam).
 *
 * Both writers use this one rule: buildSweepPlan (trainingDayCloseTrigger.js)
 * and the per-date sweep below.
 *
 * #6110 ejer 19/11 ("hold uden division skal ikke træne"): med `aiOnly` (kontakten
 * training_calendar_tick_ai_only) får kun AI-hold uden division tick'et; et menneskehold
 * uden division træner ikke. Slukket = præcis som før.
 *
 * @param {{league_division_id?: string|null, is_ai?: boolean|null, parked_at?: string|null}} team
 * @param {{ aiOnly?: boolean }} [opts]
 * @returns {boolean}
 */
export function isLegacyCalendarTickTeam(team, { aiOnly = false } = {}) {
  return !team?.league_division_id && team?.parked_at == null && (!aiOnly || team?.is_ai === true);
}

async function checked(query, label) {
  const { data, error } = await query;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
}

// A full timestamp inside the final date (not a planned date-only value).
/**
 * #6924 (owner decision B, 20/10 on #6898): the final training date of a season
 * that has just left `active`. Only the latest completed season, and only while
 * its final date is due and at most one day old: that is the window in which the
 * season-end gate (assessFinalTrainingDateSettlement) lets the season end before
 * the date is settled. Older dates stay historical (quarantined for review).
 *
 * `cutoff` is when the season stopped being the game's season: the earliest of the
 * season-end claim and the transition's own instant, else the date's own end.
 * Riders created and teams started or returned after it (new-season intake and
 * teams) belong to the next season, not to this final date.
 *
 * The transition instant is read from its admin_log rows (seasonTransition.js
 * writes `meta.transition_at` on its start anchor and on its audit row, both with
 * `meta.from_season_id`). seasons.end_date cannot carry it: the column is a DATE,
 * so a transition that bypasses season-end (no claim) would otherwise fall back to
 * midnight (Codex P1 on #7143).
 *
 * Cutover barrier (Codex P1 on #7143): the date is only scheduled once the next
 * season is active and no engine transition from this season is still between its
 * start anchor and its finish (audit row or completed anchor). The transition runs
 * the season-start form/fatigue resets in between; work registered before them would
 * freeze a pre-reset opening condition, and commit_training_date_tick would then
 * quarantine those riders (unsafe_current_state). Season-end alone (status
 * `completed`, next season not yet active) therefore waits for the transition.
 *
 * #9704: a cutover with a database receipt says itself when the new season opened
 * (`openedAt`). Its resets and the dates' new opening conditions are committed by then, so
 * the date settles at once and does not wait for the messages and boards that follow. A
 * cutover that opened late gives the date its usual night from the opening instead.
 */
// #7470: is this the most recently completed season (the one whose cutover may be running)?
async function isLatestCompletedSeason(supabase, seasonId) {
  const [season] = await checked(supabase.from('seasons').select('id')
    .eq('status', 'completed').order('number', { ascending: false }).range(0, 0), 'latest completed season') ?? [];
  return season?.id === seasonId;
}

export async function loadJustCompletedFinalTrainingDate({ supabase, today, dueEnd, cutoverState = null }) {
  const [season] = await checked(supabase.from('seasons').select('id,number,start_date,end_date,status')
    .eq('status', 'completed').order('number', { ascending: false }).range(0, 0), 'completed season') ?? [];
  if (season?.status !== 'completed') return null;
  const tickDate = await loadFinalTrainingDate({ supabase, seasonId: season.id });
  const openedAt = seasonOpenedAfter(cutoverState, season.id);
  const openedDate = openedAt ? copenhagenDateString(openedAt) : null;
  const recent = tickDate >= previousCivilDate(today) || (openedDate !== null && openedDate >= previousCivilDate(today));
  if (!tickDate || tickDate > dueEnd || !recent) return null;
  const [claim, transitionRows, next] = await Promise.all([
    checked(supabase.from('season_end_claims').select('claimed_at').eq('season_id', season.id).maybeSingle(), 'season end claim'),
    // Earliest first: a retried transition's first attempt already started the cutover.
    checked(supabase.from('admin_log').select('action_type,meta').contains('meta', { from_season_id: season.id })
      .order('created_at', { ascending: true }).range(0, 49), 'season transition log'),
    checked(supabase.from('seasons').select('status').eq('number', Number(season.number) + 1).maybeSingle(), 'next season'),
  ]);
  if (next?.status !== 'active') return null;
  const rows = transitionRows ?? [];
  const phase = status => rows.some(row => row.meta?.source === TRANSITION_PHASE_LOG_SOURCE && row.meta?.status === status);
  const finished = phase(TRANSITION_PHASE_STATUS.COMPLETED) || rows.some(row => row.action_type === ADMIN_ACTION_TYPE.SEASON_TRANSITION);
  if (!openedAt && phase(TRANSITION_PHASE_STATUS.STARTED) && !finished) return null;
  const cutoff = finalDateCutoff({ tickDate, claimedAt: claim?.claimed_at, transitionMetas: rows.map(row => row.meta) });
  return { season, tickDate, cutoff, ...(openedAt ? { openedAt } : {}) };
}

// #6924: the team's division during the season. Season-end promotion/relegation
// and parking rewrite teams.league_division_id; the final date's race days belong
// to the pool the team actually raced in.
export async function loadSeasonStandingDivisions({ supabase, seasonId }) {
  const rows = await fetchAllRows(() => supabase.from('season_standings').select('team_id,league_division_id').eq('season_id', seasonId).order('team_id'));
  return new Map(rows.filter(row => row.league_division_id != null).map(row => [row.team_id, row.league_division_id]));
}

// #6924: ordinary teams parked by the season-end parking sweep (after the cutoff).
// On the final date they were still active, so the date counts them.
async function loadTeamsParkedAfter({ supabase, cutoff }) {
  const rows = await fetchAllRows(() => supabase.from('teams').select('id,is_bank,is_frozen,is_test_account')
    .gte('parked_at', cutoff.toISOString()).order('id'));
  return rows.filter(row => !row.is_bank && !row.is_frozen && !row.is_test_account).map(row => row.id);
}

// #6924: a team that only started (or came back) after the cutoff was not in this season.
function existedAt(row, cutoff, keys) {
  return keys.every(key => !row?.[key] || new Date(row[key]) < cutoff);
}

export async function loadTrainingDateIndex({ supabase, now }) {
  const today = copenhagenDateString(now);
  // #9704: read before the seasons, so a cutover that opens in between makes the outgoing dates
  // wait one sweep (locked) and never settle on a guess. A failed read retries in 5 min.
  const cutoverState = await loadTrainingCutoverState(supabase);
  const [active, activation, unfinished, midnightFrom] = await Promise.all([
    checked(supabase.from('seasons').select('id,number,start_date,end_date').eq('status', 'active').maybeSingle(), 'active season'),
    checked(supabase.from('app_config').select('value').eq('key', 'training_condition_activation_date').maybeSingle(), 'condition activation date'),
    fetchAllRows(() => supabase.from('training_date_work').select('team_id,season_id,tick_date,status').in('status', ['pending', 'partial']).order('season_id').order('tick_date').order('team_id')),
    // #9435: strict; a failed read retries in 5 min instead of closing a 24.00 date at 20.
    readTrainingMidnightFrom(supabase),
  ]);
  const jobs = new Map();
  const seasons = new Map(active ? [[active.id, active]] : []);
  for (const id of new Set(unfinished.map(row => row.season_id))) {
    if (!seasons.has(id)) seasons.set(id, await checked(supabase.from('seasons').select('id,number,start_date,end_date').eq('id', id).single(), 'unfinished season'));
  }
  // #9435: a date settled at midnight is never due on its own day; it settles from 00.01
  // as yesterday. Dates before training_midnight_from keep the evening run at 20.
  const due = copenhagenHour(now) >= TRAINING_DATE_SETTLEMENT_HOUR && !isMidnightSettledDate(today, midnightFrom);
  for (const row of unfinished) {
    if (row.tick_date < today || (due && !isMidnightSettledDate(row.tick_date, midnightFrom))) jobs.set(`${row.season_id}:${row.tick_date}`, { season: seasons.get(row.season_id), tickDate: row.tick_date, forceRetry: true });
  }
  const end = due ? today : previousCivilDate(today);
  if (active) {
    const first = activation?.value;
    if (typeof first !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(first)) throw new Error('Missing authoritative condition activation date');
    // #7282: no season break. The dates after the previous season's last date are this
    // season's bridge dates (trainingDateReadiness.bridgeGameDays), so they start the range.
    const previous = Number(active.number) > 1
      ? await checked(supabase.from('seasons').select('end_date').eq('number', Number(active.number) - 1).maybeSingle(), 'previous season end')
      : null;
    active.previous_end_date = previous?.end_date ?? null;
    const seasonStart = String(active.start_date).slice(0, 10);
    const number = Number(active.number);
    const fixedWindow = number >= SUNDAY_TRANSITION_FROM_SEASON
      ? resolveFixedCalendarAnchor({ seasonNumber: number, seasonStartDate: seasonStart }) : null;
    const bridgeStart = active.previous_end_date ? nextCivilDate(String(active.previous_end_date).slice(0, 10)) : seasonStart;
    const firstOwnedDate = fixedWindow?.seasonStartDate ?? [bridgeStart, seasonStart].sort()[0];
    const finalDate = number === SUNDAY_TRANSITION_FROM_SEASON - 1
      ? await loadFinalTrainingDate({ supabase, seasonId: active.id })
      : fixedWindow?.lastRaceDay ?? String(active.end_date).slice(0, 10);
    if (!finalDate) throw new Error('Missing final training date from the outgoing season calendar');
    const start = [first, firstOwnedDate].sort().at(-1);
    for (let date = start; date <= end && date <= finalDate; date = nextCivilDate(date)) {
      if (!jobs.has(`${active.id}:${date}`)) jobs.set(`${active.id}:${date}`, { season: active, tickDate: date });
    }
  }
  // #6924: the last date of a season that has just left `active` is still settled
  // as an ordinary date, not quarantined as historical. Exactly once is the durable
  // work's job (complete/needs_reconciliation are skipped, receipts per race day).
  const final = await loadJustCompletedFinalTrainingDate({ supabase, today, dueEnd: end, cutoverState });
  if (final && final.season.id !== active?.id) {
    const key = `${final.season.id}:${final.tickDate}`;
    const job = jobs.get(key) ?? { season: final.season, tickDate: final.tickDate };
    jobs.set(key, { ...job, finalSeasonDate: { cutoff: final.cutoff, ...(final.openedAt ? { openedAt: final.openedAt } : {}) } });
  }
  // #9704: the outgoing season's other open dates got the same new opening conditions at the
  // opening, so they settle like the final date instead of being quarantined as historical.
  // Registered work only: a date nobody registered stays as it is.
  for (const [key, job] of jobs) {
    if (!job.finalSeasonDate && seasonOpenedAfter(cutoverState, job.season.id)) jobs.set(key, { ...job, carriedSeasonDate: true });
  }
  return { jobs: [...jobs.values()].sort((a, b) => a.tickDate.localeCompare(b.tickDate)), today, activeSeasonId: active?.id ?? null, midnightFrom, cutoverState };
}

export async function registerTrainingDateWork({ supabase, teamId, seasonId, tickDate, gameDays, riderIds, now, nonBlocking = false, lateBridge = false, lateDate = false }) {
  const args = {
    p_team_id: teamId, p_season_id: seasonId, p_tick_date: tickDate,
    p_game_days: gameDays, p_expected_rider_ids: riderIds,
    p_deadline_at: trainingDateDeadline(tickDate).toISOString(),
    p_registered_at: now.toISOString(),
  };
  // #7282: a bridge date caught up after its deadline needs the bridge RPC, which keeps
  // the opening snapshot when nothing has trained the riders since. #7832: the same for
  // an ordinary date (a team created after the evening run, reached after the deadline).
  // Before auto-migrate has created the RPC, return null: the caller waits instead of
  // freezing the date empty.
  if (lateBridge || lateDate) {
    const [name, label] = lateBridge
      ? ['register_training_bridge_date_work', 'register training bridge date']
      : ['register_late_training_date_work', 'register late training date'];
    const { data, error } = await supabase.rpc(name, args);
    if (error?.code === 'PGRST202' || error?.code === '42883') return null;
    if (error) throw new Error(`${label}: ${error.message}`);
    return data;
  }
  return checked(trainingDateRpc(supabase, 'register_training_date_work', args, nonBlocking), 'register training date');
}

/**
 * #8606: riders on the team now (by the date's roster rule) who are not in the date's frozen
 * roster. Nobody may have them yet: a new academy rider, a free agent, a rider from a team
 * without the date. The admission RPC decides from the database who really is free.
 * @param {{expected_rider_ids?: string[]|null}|null|undefined} work
 * @param {string[]} currentIds
 * @returns {string[]}
 */
export function lateRiderIds(work, currentIds) {
  const frozen = new Set(work?.expected_rider_ids ?? []);
  return [...new Set(currentIds)].filter(id => !frozen.has(id)).sort();
}

/**
 * #8606: add riders who joined after the date was registered to its frozen roster
 * (database/2026-11-24-8606-late-rider-training-date.sql). The RPC re-checks every rider
 * server-side and returns the ones it took plus the updated work row. Before auto-migrate
 * has created the function (PGRST202/42883) nobody is admitted, exactly as before #8606.
 */
export async function admitLateTrainingDateRiders({ supabase, teamId, seasonId, tickDate, riderIds, now }) {
  const { data, error } = await supabase.rpc('admit_late_training_date_riders', {
    p_team_id: teamId, p_season_id: seasonId, p_tick_date: tickDate, p_rider_ids: riderIds, p_now: now.toISOString(),
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error(`admit late riders to training date: ${error.message}`);
  return data ?? null;
}

/**
 * #8606: riders who joined a team on the date (created or acquired since it started).
 * Read only while a swept date is still open, so a rider who arrives later that evening
 * reopens the date instead of waiting for a restart. Two small reads, filtered again here.
 */
export async function loadRidersJoinedOnDate({ supabase, tickDate }) {
  const { start } = trainingDateBounds(tickDate);
  const read = column => fetchAllRows(() => supabase.from('riders').select('id,team_id,created_at,acquired_at')
    .eq('is_retired', false).not('team_id', 'is', null).gte(column, start.toISOString()).order('id'));
  const [acquired, created] = await Promise.all([read('acquired_at'), read('created_at')]);
  return ridersJoinedOnDate([...acquired, ...created], tickDate);
}

/**
 * PURE (#8606): the riders on a team who were created or acquired on the date, once each.
 * @param {Array<{id: string, team_id?: string|null, created_at?: string|null, acquired_at?: string|null, is_retired?: boolean}>} riders
 * @param {string} tickDate
 */
export function ridersJoinedOnDate(riders, tickDate) {
  const { start, end } = trainingDateBounds(tickDate);
  const joined = new Map();
  for (const rider of riders) {
    const at = [rider.created_at, rider.acquired_at].filter(Boolean).map(value => new Date(value));
    if (rider.team_id && rider.is_retired !== true && at.some(value => value >= start) && at.every(value => value < end)) joined.set(rider.id, rider);
  }
  return [...joined.values()];
}

async function loadTrainingWorkRows({ supabase, season, tickDate }) {
  return fetchAllRows(() => supabase.from('training_date_work').select('team_id,game_days,expected_rider_ids,status,opening_conditions,quarantined_rider_ids').eq('season_id', season.id).eq('tick_date', tickDate).order('team_id'));
}

// #6504: a rider who has provably left the team (team_id is null now) is taken out
// of the date without alarm. The RPC re-checks team_id server-side and returns only
// the riders it accepted; the rest are quarantined by the caller as before.
// In the deploy window before auto-migrate has created the function (PGRST202),
// nobody is departed: the caller quarantines them exactly as before #6504.
export async function departTrainingDateRiders({ supabase, teamId, seasonId, tickDate, riderIds, now }) {
  const { data, error } = await supabase.rpc('depart_training_date_riders', {
    p_team_id: teamId, p_season_id: seasonId, p_tick_date: tickDate,
    p_rider_ids: riderIds, p_now: now.toISOString(),
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') return [];
  if (error) throw new Error(`depart released riders from training date: ${error.message}`);
  return data?.departed_rider_ids ?? [];
}

// #6470 regel 2: how many days back a quarantine may still be retried. A late settlement
// (the cause) happens within a day or two; older dates are left to review.
export const TRAINING_QUARANTINE_HEAL_DAYS = 7;

// #6470: at most this many dates healed per sweep (each call heals one date); the rest next sweep.
export const TRAINING_QUARANTINE_HEAL_CALLS = 20;

/**
 * #6470 regel 2 (Sentry CYCLINGZONE-A6): retry quarantined riders whose ONLY drift between the
 * frozen opening and now is the receipt of their latest earlier date (a late settlement). The
 * RPC decides from the database (database/2026-12-08-6470-training-chain-rebaseline.sql) and
 * heals at most one date per call, so it only ever holds one team's lock; a healed date stands
 * 'partial', and this sweep settles it as ordinary unfinished work.
 * Before auto-migrate has created the function (PGRST202/42883) nothing is healed: null.
 */
export async function healExplainedTrainingQuarantine({ supabase, now, logger = console }) {
  let since = copenhagenDateString(now);
  for (let i = 0; i < TRAINING_QUARANTINE_HEAL_DAYS; i++) since = previousCivilDate(since);
  const healed = [];
  for (let call = 0; call < TRAINING_QUARANTINE_HEAL_CALLS; call++) {
    const { data, error } = await supabase.rpc('heal_explained_training_quarantine', { p_since: since, p_now: now.toISOString() });
    if (error?.code === 'PGRST202' || error?.code === '42883') return null;
    if (error) throw new Error(`heal explained training quarantine: ${error.message}`);
    for (const row of data?.healed ?? []) {
      healed.push(row);
      // Info, not warn: a heal is the intended recovery, and stderr shows as error in Railway (log watch).
      logger.info?.('[training-date:heal] quarantine lifted, explained by an earlier date settlement', row.team_id, row.tick_date, row.rider_ids?.length ?? 0);
    }
    if (data?.more !== true) break;
  }
  return healed;
}

async function quarantineTrainingRiders({ supabase, teamId, seasonId, tickDate, riderIds, reason, now }) {
  return checked(supabase.rpc('quarantine_training_date_riders', {
    p_team_id: teamId, p_season_id: seasonId, p_tick_date: tickDate,
    p_rider_ids: riderIds, p_reason: reason, p_now: now.toISOString(),
  }), 'quarantine unprovable training inputs');
}

// #6004: division-less teams settle into one legacy row per (team, tick_date,
// game_day IS NULL). One lookup per date keeps a re-swept date from re-reserving
// those rows (unique-index 409 per team per tick).
async function loadLegacyRunTeamIds({ supabase, tickDate }) {
  const rows = await fetchAllRows(() => supabase.from('training_day_runs').select('team_id').eq('tick_date', tickDate).is('game_day', null).order('team_id'));
  return new Set(rows.map(row => row.team_id));
}

// Dates whose pass finished without waiting or failing. #7832: each entry remembers
// the teams that pass saw. A date swept before it ended can still gain a team (one
// created, or back from parking, later that evening), so while `open` the sweep checks
// for a new one and sweeps the date again, instead of skipping it until a restart.
// #8606: the same for a rider who joins a team after the pass (`riderTeams`).
const completedDates = new Map();
const NO_REGISTERED_TEAMS = new Set();
// #6004: dates whose full pass already ran in this process without a failure
// outside durable work. A forced retry of such a past date only revisits teams
// with pending/partial work instead of re-sweeping every team each tick.
const fullPassDates = new Set();
export function __resetNormalizedTrainingDateCacheForTests() { completedDates.clear(); fullPassDates.clear(); }

async function sendTrainingOpsAlarm({ tickDate, rows, now }) {
  // #9031 (ejer 4/12): træningspoint der ikke stemmer rammer spillerne, så afstemningen
  // pinger ejeren. Lazy import: tests and ordinary dates never initialise a Discord client.
  const [{ getOpsWebhook }, { attemptWebhookDelivery }, { assertDiscordWebhookUrl }, { withOpsMention }, { markOwnerAlert }] = await Promise.all([
    import('./discordNotifier.js'), import('./discordWebhookDelivery.js'), import('./urlSafety.js'), import('./opsWebhook.js'), import('./ownerAlertRouting.js'),
  ]);
  const url = await getOpsWebhook();
  if (!url) throw new Error('Training reconciliation ops webhook is not configured');
  const result = await attemptWebhookDelivery({ webhookUrl: assertDiscordWebhookUrl(url), payload: markOwnerAlert(withOpsMention({
    embeds: [{ title: 'Training settlement needs reconciliation',
      description: `Date: ${tickDate}. Affected teams: ${rows.length}. Available activity was settled; unavailable riders or missing activity evidence remain queued for review.`,
      timestamp: now.toISOString() }],
  })) });
  if (!result.ok) throw new Error(`Training reconciliation ops delivery failed (${result.status ?? 'network'})`);
}

export async function dispatchTrainingDateAlarms({ supabase, now, onAlarm, sendOps = sendTrainingOpsAlarm, logger = console }) {
  const cutoff = now.toISOString();
  const rows = await fetchAllRows(() => supabase.from('training_condition_timeout_outbox').select('id,tick_date,payload,updated_at').is('delivered_at', null).lte('updated_at', cutoff).order('id'));
  const byDate = new Map();
  for (const row of rows) { if (!byDate.has(row.tick_date)) byDate.set(row.tick_date, []); byDate.get(row.tick_date).push(row); }
  let failed = 0;
  for (const [tickDate, dateRows] of byDate) {
    let failure = null;
    try {
      if (!onAlarm) throw new Error('Training reconciliation Sentry callback is required');
      const pending = dateRows.flatMap(row => row.payload?.missing_evidence ?? []);
      await onAlarm(new Error('Training date requires reconciliation'), {
        tickDate, eventKey: `training-date:${tickDate}`,
        pending,
        // The cron wrapper nests extra fields. A string preserves actual reasons
        // through Sentry's normalization depth instead of becoming [Object].
        pendingEvidence: JSON.stringify(pending.slice(0, 20)),
      });
      await sendOps({ tickDate, rows: dateRows, now });
    } catch (error) {
      // best-effort: retain the durable outbox; alarm transport never rolls training back.
      failure = error.message; failed++;
      logger.error?.('[training-date:alarm] delivery retained for retry', failure);
    }
    await checked(supabase.rpc('mark_training_condition_alert_attempt', {
      p_tick_date: tickDate, p_cutoff: cutoff, p_attempted_at: now.toISOString(),
      p_delivered: failure === null, p_error: failure,
    }), 'training alert receipt');
  }
  return { dates: byDate.size, failed };
}

// #5911: run `fn` over `items` with at most `limit` in flight. limit 1 is the old
// sequential loop, in the same order. Teams are independent (disjoint frozen
// rosters, per-team rows), so each team's own call sequence is identical at any
// limit. A throw outside a team's own try stops new teams, lets the started ones
// finish, then rethrows, the same as the sequential loop aborting the sweep.
export async function forEachTeamBounded(items, limit, fn) {
  const width = Math.max(1, Math.min(Number.isSafeInteger(limit) ? limit : 1, items.length));
  let next = 0, failure = null;
  const worker = async () => {
    while (failure === null && next < items.length) {
      const item = items[next++];
      try { await fn(item); } catch (error) {
        // best-effort: not swallowed, rethrown below once the started teams finish.
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  if (failure) throw failure.error;
}

export async function runNormalizedTrainingDateSweep({
  supabase, now, runDay, loadDaySpans, onAlarm, logger = console,
  loadIndex = loadTrainingDateIndex, loadContext = loadTrainingDateContext,
  registerWork = registerTrainingDateWork, dispatchAlarms = dispatchTrainingDateAlarms,
  loadWorkRows = loadTrainingWorkRows, quarantineRiders = quarantineTrainingRiders, departRiders = departTrainingDateRiders,
  loadLegacyRuns = loadLegacyRunTeamIds, loadTeams = loadTrainingDateTeams,
  loadSeasonDivisions = loadSeasonStandingDivisions, loadParkedTeams = loadTeamsParkedAfter,
  refreshRankings = refreshRankingsAfterTrainingSettlement,
  // #8606: riders who joined after the date was registered.
  admitRiders = admitLateTrainingDateRiders, loadJoinedRiders = loadRidersJoinedOnDate,
  elapsedClock = () => performance.now(),
  // #5911: how many teams settle at once. 1 = the old sequential sweep.
  teamConcurrency = 1,
  // #6490 B: whether a team's race days share the press memory (read lazily, once per sweep).
  loadSweepMemory = isTrainingSweepMemoryEnabled,
  // #6470 regel 2: retry quarantines a late earlier settlement explains, before the index reads.
  healQuarantine = healExplainedTrainingQuarantine,
}) {
  const startedAt = elapsedClock();
  // Best-effort: a failed retry leaves the quarantine exactly as before and never stops the sweep.
  let healed = null;
  try { healed = await healQuarantine({ supabase, now, logger }); } catch (error) {
    // best-effort: the quarantine stays exactly as before; logged, and retried next sweep.
    // #9704: closed for the season cutover is expected, not a failure.
    if (!isTrainingLockedByCutover(error)) logger.error?.('[training-date:heal] quarantine retry failed', error.message);
  }
  // #6490 B: one switch read per sweep, and only when a team reaches its race days, so a
  // sweep with nothing to settle asks nothing more than before.
  let sweepMemoryPromise = null;
  const sweepMemoryOn = () => (sweepMemoryPromise ??= Promise.resolve().then(() => loadSweepMemory(supabase)).then(Boolean, () => false));
  const index = await loadIndex({ supabase, now });
  const summary = { ran: false, tickDate: index.today, gameDays: [], divisions: 0, planned: 0, swept: 0, alreadyRan: 0, failed: 0, failures: [], pending: 0, quarantined: 0, departed: 0, durationMs: 0 };
  // Only present when a rider was healed, so a sweep without one answers as before.
  const healedRiders = (healed ?? []).reduce((sum, row) => sum + (row.rider_ids?.length ?? 0), 0);
  if (healedRiders) summary.healed = healedRiders;
  const allDays = new Set(), divisions = new Set();
  // #7282/#7832: a team whose late date waits for its late RPC registers no later date
  // in this pass; a later row would stop the late RPC from keeping its snapshot.
  const deferredLateTeams = new Set();
  let settledToday = false, currentTeams = null;
  // #9435 kontrol 18/12: the dates whose closing triggered the refresh. At midnight that is
  // yesterday, so the ranking guard must look at yesterday's work, not only today's.
  const closingDates = new Set();
  for (const job of index.jobs) {
    const dateKey = `${job.season.id}:${job.tickDate}`;
    // #9704: the season is closed while its cutover runs; the date waits, untouched.
    if (isSeasonLocked(index.cutoverState ?? null, job.season.id)) {
      summary.awaitingCutover = (summary.awaitingCutover ?? 0) + 1;
      continue;
    }
    const cached = completedDates.get(dateKey);
    if (cached && !job.forceRetry) {
      if (!cached.open) continue;
      // #7832: one teams read per sweep, only while a cached date can still gain a team.
      const { end } = trainingDateBounds(job.tickDate);
      currentTeams ??= await loadTeams(supabase);
      const newTeam = currentTeams.some(team => !cached.teamIds.has(team.id) && isTrainingDateTeam(team, NO_REGISTERED_TEAMS, end));
      // #8606: a rider who joined a team after that pass (a new academy rider, a purchase).
      const newRider = !newTeam && cached.riderTeams
        && (await loadJoinedRiders({ supabase, tickDate: job.tickDate })).some(rider => !cached.riderTeams.has(`${rider.id}:${rider.team_id}`));
      if (!newTeam && !newRider) {
        // Read after the date ended: a team created or back later is not on this date.
        if (now >= end) cached.open = false;
        continue;
      }
    }
    const failuresBeforeDate = summary.failed, sweptBeforeDate = summary.swept;
    let waitingForDate = false, untrackedFailure = false, legacyRanPromise = null;
    // One lookup per date even when teams run in parallel; a failed lookup is
    // retried by the next division-less team, as in the sequential loop.
    // #6110 ejer 19/11: kontakten for reservevejen læses én gang pr. dato, kun når et hold uden division findes.
    let calendarAiOnlyPromise = null;
    const loadCalendarAiOnly = () => (calendarAiOnlyPromise ??= isCalendarTickAiOnly(supabase));
    let aiFrozenPromise = null; // #8614: læses én gang pr. dato, kun når et AI-hold nås
    const loadAiFrozen8614 = () => (aiFrozenPromise ??= readAiTeamFrozenState(supabase));
    const loadLegacyRan = () => (legacyRanPromise ??= Promise.resolve()
      .then(() => loadLegacyRuns({ supabase, tickDate: job.tickDate }))
      .catch((error) => { legacyRanPromise = null; throw error; }));
    // #6004: a forced retry of a past, already fully swept date is retry-only:
    // just the teams whose durable work is still pending/partial.
    const retryOnly = Boolean(job.forceRetry) && job.tickDate < index.today && fullPassDates.has(dateKey);
    const workRows = await loadWorkRows({ supabase, ...job });
    // #6924: a final date settled after season-end sees the season as it was at
    // the cutoff: the pools the teams raced in, and teams the season-end parking
    // sweep parked afterwards (their work is registered like any other team's).
    const final = job.finalSeasonDate ?? null;
    // #9704: an older open date of the season the cutover left. Settled with that season's
    // divisions, for registered teams only.
    const carried = !final && job.carriedSeasonDate === true;
    // #7470 (Fable hul A): the latest completed season's final date while its transition
    // has not finished (no final-date context yet, the next season already active) waits
    // instead of quarantining every registered rider as historical. It is retried on the
    // next run, and settles once the cutover is complete. Older dates are unchanged.
    if (!final && !carried && index.activeSeasonId !== undefined && index.activeSeasonId !== job.season.id &&
        job.tickDate >= previousCivilDate(index.today) && await isLatestCompletedSeason(supabase, job.season.id)) {
      summary.awaitingCutover = (summary.awaitingCutover ?? 0) + 1;
      continue;
    }
    const [seasonDivisions, parkedAfterCutoff] = final || carried
      ? await Promise.all([loadSeasonDivisions({ supabase, seasonId: job.season.id }), final ? loadParkedTeams({ supabase, cutoff: final.cutoff }) : []])
      : [new Map(), []];
    const registeredTeamIds = [...new Set([...workRows.map(row => row.team_id), ...parkedAfterCutoff])];
    const context = await loadContext({ supabase, ...job, loadDaySpans, registeredTeamIds });
    const workByTeam = new Map(workRows.map(row => [row.team_id, row]));
    // #8606: who already holds each rider on this date (same rule as register_training_date_work).
    const rosterOwner = new Map();
    for (const row of workRows) {
      for (const id of row.expected_rider_ids ?? []) if (!(row.quarantined_rider_ids ?? []).includes(id)) rosterOwner.set(id, row.team_id);
    }
    const riderById = new Map((context.riders ?? []).map(rider => [rider.id, rider]));
    await forEachTeamBounded(context.teams, teamConcurrency, async (team) => {
      const unsafeSeason = !final && !carried && index.activeSeasonId !== undefined && index.activeSeasonId !== job.season.id;
      if ((unsafeSeason || carried) && !workByTeam.has(team.id)) return;
      if (retryOnly && !['pending', 'partial'].includes(workByTeam.get(team.id)?.status)) return;
      if (workByTeam.get(team.id)?.status === 'needs_reconciliation') return;
      if (final && !workByTeam.has(team.id) && !existedAt(team, final.cutoff, ['created_at', 'comeback_at'])) return;
      const dateEnd = trainingDateBounds(job.tickDate).end;
      // #6924: riders created after the cutoff (the new season's intake) did not
      // exist in this season. A trade on the date still follows the usual rule.
      const createdBy = final?.cutoff ?? dateEnd;
      const currentIds = context.riders.filter(rider => rider.team_id === team.id &&
        (!rider.created_at || new Date(rider.created_at) < createdBy) &&
        (!rider.acquired_at || new Date(rider.acquired_at) < dateEnd)).map(rider => rider.id);
      // #8606: a settled date is only reopened for a rider who joined after it was registered.
      // #9935 (owner 26/12): also on a season's final date after its cutover has opened the next
      // season, so a free rider signed that day still trains. Not in a historical season, and not for bank, frozen
      // or test teams (they keep the alarm path), and only until the date's deadline (the RPC
      // refuses later, so an old date never costs a call per restart).
      const admissible = (!final || Boolean(final.openedAt)) && !carried && !unsafeSeason && !team.is_bank && !team.is_frozen && !team.is_test_account
        && now < trainingDateDeadline(job.tickDate);
      // #6439: a rider in another team's roster for the date trains there, so he is never a candidate.
      const lateFor = work => (admissible ? lateRiderIds(work, currentIds).filter(id => (rosterOwner.get(id) ?? team.id) === team.id) : []);
      if (workByTeam.get(team.id)?.status === 'complete' && !lateFor(workByTeam.get(team.id)).length) return;
      if (!currentIds.length && !workByTeam.has(team.id)) return;
      // #8614: med ai_team_frozen_state_8614 on træner et AI-hold ikke (ingen registrering, intet tick).
      // #8808 (Fable 26/11): registreret arbejde afsluttes kun på en dato, der var åben ved tændingen.
      const registered8614 = workByTeam.has(team.id), frozen8614 = team.is_ai === true ? await loadAiFrozen8614() : null;
      if (skipsFrozenAiTeamTick(team, { frozenOn: frozen8614?.on === true, registered: registered8614, tickDate: job.tickDate, onSince: frozen8614?.onSince })) {
        if (registered8614) reportFrozenAiWorkSkipped({ teamId: team.id, tickDate: job.tickDate, logger });
        return;
      }
      const divisionId = final || carried ? (seasonDivisions.get(team.id) ?? team.league_division_id) : team.league_division_id;
      const days = workByTeam.get(team.id)?.game_days ?? context.gameDaysByDivision.get(divisionId);
      // Division-less teams use the calendar-day fallback (isLegacyCalendarTickTeam). A parked team
      // never ticks (#6536). Switch off: an unparked human team without a division still ticks;
      // with training_calendar_tick_ai_only on, only AI teams do (#6110, owner 19/11).
      if (!divisionId && !workByTeam.has(team.id)) {
        if (!isLegacyCalendarTickTeam(team, { aiOnly: await loadCalendarAiOnly() })) return;
        try {
          const legacyRan = await loadLegacyRan();
          if (legacyRan.has(team.id)) return;
          const result = await runDay({ supabase, teamId: team.id, seasonId: job.season.id, seasonNumber: job.season.number, now, tickDateOverride: job.tickDate, gameDay: null, executedBy: 'assistant' });
          summary.ran = true; summary.planned++; if (result?.alreadyRan) summary.alreadyRan++; else summary.swept++;
        } catch (error) {
          // best-effort per team: failures are returned for cron.js's aggregated Sentry capture.
          summary.failed++; summary.failures.push({ teamId: team.id, tickDate: job.tickDate, message: error.message });
          untrackedFailure = true;
        }
        return;
      }
      if (!days?.length) return;
      if (deferredLateTeams.has(team.id) && !workByTeam.has(team.id)) { waitingForDate = true; return; }
      let tracked = workByTeam.has(team.id);
      // #6609: failure identity carries the race day being settled (or the date race days when it fails before the loop).
      let failingGameDay = null;
      try {
        // #7832 (owner 7/11): a team reached after the deadline (created after the
        // evening run) keeps its date: the late RPC keeps the opening snapshot when
        // nothing has trained the riders since, so the date settles instead of quarantine.
        // Not a season's final date (#6924): the transition's season-start resets have
        // already moved the riders, which the late RPC cannot see. #9704: after a cutover that
        // opened late (openedAt) those resets ARE the date's opening, so it uses the late RPC too;
        // the RPC still refuses when anything has trained the riders since.
        const late = !workByTeam.has(team.id) && now >= trainingDateDeadline(job.tickDate);
        const lateBridge = late && days.every(day => day < 0);
        let work = workByTeam.get(team.id) ?? await registerWork({ supabase, teamId: team.id, seasonId: job.season.id, tickDate: job.tickDate, gameDays: days, riderIds: currentIds, now, lateBridge, lateDate: late && !lateBridge && (!final || Boolean(final.openedAt)) });
        if (!work) { deferredLateTeams.add(team.id); waitingForDate = true; return; }
        tracked = true;
        // #8606: a rider who joined after the date was registered (in no roster on the date)
        // enters this team's roster with his condition now, so the date trains him too.
        const joinedLate = lateFor(work);
        if (joinedLate.length) {
          const admission = await admitRiders({ supabase, teamId: team.id, seasonId: job.season.id, tickDate: job.tickDate, riderIds: joinedLate, now });
          // No RPC yet (deploy window before auto-migrate): the riders are still waiting, so the
          // date must not be cached as inspected; the next sweep asks again once the RPC exists.
          if (admission == null) waitingForDate = true;
          if (admission?.work) work = admission.work;
          // Only present when someone was admitted, so a sweep without late riders answers as before.
          const admitted = admission?.admitted_rider_ids?.length ?? 0;
          if (admitted) summary.admitted = (summary.admitted ?? 0) + admitted;
        }
        if (work.status === 'complete') return;
        const remaining = work.expected_rider_ids.filter(id => !(work.quarantined_rider_ids ?? []).includes(id));
        // #6439 (owner 10/10): training follows the rider. A rider who changed team
        // after this date opened keeps his slot in the frozen roster and settles the
        // remaining race days here, from the date's opening condition, instead of
        // stopping at 4 of 5. Registration never hands him to the new team for the
        // same date (register_training_date_work), so only one team settles him.
        const followsRider = id => currentIds.includes(id) ||
          (riderById.get(id)?.team_id != null && work.opening_conditions?.[id] != null);
        const unavailable = remaining.filter(id => unsafeSeason || team.is_bank || team.is_frozen || team.is_test_account ||
          !followsRider(id) || (work.opening_conditions !== undefined && !work.opening_conditions[id]));
        // #6504: a rider who left the team (released, retired, graduated) is not a
        // reconciliation finding. Only for an ordinary team in the active season;
        // riderById may not hold a released rider, so unknown counts as a candidate
        // and the RPC decides from riders.team_id.
        const ordinaryTeam = !unsafeSeason && !team.is_bank && !team.is_frozen && !team.is_test_account;
        const leftTeam = ordinaryTeam
          ? unavailable.filter(id => !currentIds.includes(id) && riderById.get(id)?.team_id == null)
          : [];
        const departed = leftTeam.length
          ? await departRiders({ supabase, teamId: team.id, seasonId: job.season.id, tickDate: job.tickDate, riderIds: leftTeam, now })
          : [];
        summary.departed += departed.length;
        const toQuarantine = unavailable.filter(id => !departed.includes(id));
        if (toQuarantine.length) {
          await quarantineRiders({ supabase, teamId: team.id, seasonId: job.season.id, tickDate: job.tickDate,
            riderIds: toQuarantine, reason: unsafeSeason ? 'historical_season_requires_review' : 'roster_or_opening_evidence_unavailable', now });
          summary.quarantined += toQuarantine.length;
        }
        const available = remaining.filter(id => !unavailable.includes(id));
        const readiness = resolveTrainingDateReadiness({ ...context, tickDate: job.tickDate, now, riderIds: available });
        summary.pending += Object.keys(readiness.unresolvedSlotsByRider).length;
        if (!readiness.deadlineReached && Object.keys(readiness.unresolvedSlotsByRider).length) waitingForDate = true;
        if (!readiness.eligibleRiderIds.length) return;
        if (divisionId) divisions.add(divisionId);
        // #6490 B: one memory per team and date, gone with this call (never shared between
        // teams or sweeps). Every race day asks for the same ready riders, so the press plan
        // is the date's race days with that one list. Off: runDay gets exactly the old arguments.
        const memory = await sweepMemoryOn()
          ? { pressReads: true, pressMemory: createTrainNowPressMemory(),
            pressRuns: work.game_days.map(gameDay => ({ gameDay, riderIds: [...readiness.eligibleRiderIds] })) }
          : null;
        // #9704: after the opening the player's plans live in the new season (copied there). AI
        // teams have no copy, so they keep the plans of the date's own season.
        const planSeason = (final?.openedAt || carried) && team.is_ai !== true && index.activeSeasonId
          ? { planSeasonId: index.activeSeasonId } : null;
        // The cutover has moved the team to its next division, so the races ridden on the date are
        // found by the date itself.
        const racesByDate = final?.openedAt || carried ? { racesByDate: true } : null;
        for (const gameDay of work.game_days) {
          failingGameDay = gameDay;
          allDays.add(gameDay); summary.planned++;
          const result = await runDay({
            supabase, teamId: team.id, seasonId: job.season.id, seasonNumber: job.season.number,
            now, tickDateOverride: job.tickDate, gameDay, dateGameDays: work.game_days, executedBy: 'assistant',
            eligibleRiderIds: readiness.eligibleRiderIds, unresolvedSlotsByRider: readiness.unresolvedSlotsByRider,
            deadlineAt: readiness.deadlineAt.toISOString(), deadlineReached: readiness.deadlineReached,
            ...memory, ...planSeason, ...racesByDate,
          });
          summary.ran = true;
          if (result?.alreadyRan) summary.alreadyRan++; else summary.swept++;
        }
      } catch (error) {
        // #9704: the cutover started while this sweep was running. Nothing was written for the
        // team, and nothing is wrong: the date waits for the opening like the rest.
        if (isTrainingLockedByCutover(error)) {
          waitingForDate = true;
          if (!tracked) untrackedFailure = true; // the next full pass must still register the team
          summary.awaitingCutover = (summary.awaitingCutover ?? 0) + 1;
          return;
        }
        // best-effort per team: retain durable work and continue unaffected teams.
        summary.failed++; summary.failures.push({ teamId: team.id, tickDate: job.tickDate, gameDay: failingGameDay ?? (days.length === 1 ? days[0] : days.join(",")), message: error.message });
        if (!tracked) untrackedFailure = true;
        logger.error?.('[training-date] team retained for retry', team.id, error.message);
      }
    });
    // Capacity only: persisted unfinished work always bypasses this cache.
    if (!waitingForDate && summary.failed === failuresBeforeDate) {
      completedDates.set(dateKey, { teamIds: new Set(context.teams.map(team => team.id)), open: now < trainingDateBounds(job.tickDate).end,
        // #8606: every rider and his team as this pass saw them; a pair it did not see reopens the date.
        riderTeams: new Set((context.riders ?? []).map(rider => `${rider.id}:${rider.team_id}`)) });
    }
    // Failures without durable work are only found again by a full pass.
    if (!untrackedFailure) fullPassDates.add(dateKey);
    // #9435: at midnight the date just closed is yesterday.
    const closingDate = job.tickDate === index.today ||
      (job.tickDate === previousCivilDate(index.today) && isMidnightSettledDate(job.tickDate, index.midnightFrom));
    if (closingDate && summary.swept > sweptBeforeDate) { settledToday = true; closingDates.add(job.tickDate); }
  }
  // #5911: one ranking refresh once the closing date's last team has settled (best-effort).
  if (settledToday) await refreshRankings({ supabase, now, logger, settlementDates: [...closingDates].sort() });
  summary.gameDays = [...allDays].sort((a, b) => a - b);
  summary.divisions = divisions.size;
  summary.alarms = await dispatchAlarms({ supabase, now, onAlarm, logger });
  summary.durationMs = Math.max(0, elapsedClock() - startedAt);
  return summary;
}
