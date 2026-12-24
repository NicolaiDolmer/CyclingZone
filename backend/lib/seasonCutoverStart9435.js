// #9435: when may the season cutover start, and what is it waiting for?
// The worker, the 16:45 check and the alarms all read the rules from here.
import { copenhagenDateString, copenhagenHourToUTC } from './copenhagenTime.js';
import { countActivePendingReleases } from './riderReleaseDefer8153.js';
import { countHeldSaleEscrowsForForce } from './saleEscrowView6181.js';
import { SEASON_TRANSITION_PLANNED_AT_KEY, TRANSITION_FALLBACK_HOUR_COPENHAGEN } from './seasonTransitionBoundary.js';
import { assessFinalTrainingDateSettlement, assessSeasonEndBlockers, countPendingRaceResults, loadFinalTrainingDate } from './seasonTransitionReadiness.js';
import { fetchAllRows } from './supabasePagination.js';
import { loadTrainingDateTeams } from './trainingDateReadiness.js';
import { loadTrainingCutoverState } from './trainingCutoverState9704.ts';
import { countAuctionsBlockingSeasonChange } from './auctionSeasonBlockers8875.ts';

export const CUTOVER_NOT_DUE = 'season_cutover_not_due';
export const CUTOVER_TIME_INVALID = 'season_cutover_time_invalid';

/** Codes that mean "try again next minute", not "something is broken". */
export const CUTOVER_WAITING_CODES = Object.freeze([
  'season_end_incomplete', 'training_settlement_blocked', 'held_sale_escrows', CUTOVER_NOT_DUE, CUTOVER_TIME_INVALID,
]);

export function cutoverBlocked(detail, code = 'season_end_incomplete', blockers = []) {
  return Object.assign(new Error(detail), { code, blockers });
}

/**
 * The stored start time, or null when it is missing or not a timestamp. Read errors throw:
 * fetchSeasonTransitionBoundary answers "no limit" on an error, which must never open this gate.
 * Never earlier than 17:00 Danish time: the calendar build may store the last stage plus 30 minutes.
 */
export async function readPlannedCutoverAt(supabase) {
  const { data, error } = await supabase.from('app_config').select('value')
    .eq('key', SEASON_TRANSITION_PLANNED_AT_KEY).maybeSingle();
  if (error) throw new Error(`Could not read ${SEASON_TRANSITION_PLANNED_AT_KEY}: ${error.message}`);
  if (typeof data?.value !== 'string' || !data.value) return null;
  const planned = new Date(data.value);
  if (Number.isNaN(planned.getTime())) return null;
  const earliest = copenhagenHourToUTC(copenhagenDateString(planned), TRANSITION_FALLBACK_HOUR_COPENHAGEN);
  return planned < earliest ? earliest : planned;
}

/**
 * A new cutover may only start at or after the planned time, and that time must lie on the
 * outgoing season's final training date. A value left over from an earlier season is in the
 * past and would otherwise open the gate at once.
 */
export async function assertSeasonCutoverDue({ supabase, fromSeason, now }) {
  const planned = await readPlannedCutoverAt(supabase);
  if (!planned) {
    throw cutoverBlocked(`Starttidspunktet (${SEASON_TRANSITION_PLANNED_AT_KEY}) mangler eller er ugyldigt`,
      CUTOVER_TIME_INVALID, ['start_time']);
  }
  const finalDate = await loadFinalTrainingDate({ supabase, seasonId: fromSeason.id });
  if (!finalDate) throw cutoverBlocked('Sæsonens sidste træningsdato kan ikke findes', 'season_end_incomplete', ['final_date']);
  if (copenhagenDateString(planned) !== finalDate) {
    throw cutoverBlocked(`Starttidspunktet ${planned.toISOString()} ligger ikke på sæsonens sidste dag ${finalDate}`,
      CUTOVER_TIME_INVALID, ['start_time']);
  }
  if (now < planned) throw cutoverBlocked(`Skiftet starter først ${planned.toISOString()}`, CUTOVER_NOT_DUE);
  return planned;
}

async function countRows(query) {
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  if (!Number.isInteger(count)) throw new Error('Season cutover count is missing');
  return count;
}

async function countOpenEarlierTrainingDates(supabase, seasonId, finalDate) {
  const [rows, teams] = await Promise.all([
    fetchAllRows(() => supabase.from('training_date_work').select('team_id,tick_date,status')
      .eq('season_id', seasonId).lt('tick_date', finalDate)
      .in('status', ['pending', 'partial']).order('tick_date').order('team_id')),
    loadTrainingDateTeams(supabase),
  ]);
  // Same teams as assessFinalTrainingDateSettlement's strict cutover check.
  const managers = new Set(teams.filter(team => team.is_ai === false && !team.is_bank && !team.is_frozen &&
    !team.is_test_account && !team.parked_at).map(team => team.id));
  return new Set(rows.filter(row => managers.has(row.team_id)).map(row => row.tick_date)).size;
}

/**
 * Everything that must be closed before the first write. Read-only.
 * #9704 (owner 22/12): training is not on the list. Players train when they want, and the
 * dates still open settle after the opening. Only until the database can do that (the
 * migration has not been applied yet) does open training hold the cutover back as before.
 * @returns {Promise<Array<{reason: string, code: string, detail: string}>>}
 */
export async function listSeasonCutoverBlockers({ supabase, fromSeason, now }) {
  const finalDate = await loadFinalTrainingDate({ supabase, seasonId: fromSeason.id });
  const seasonRaces = await fetchAllRows(() =>
    supabase.from('races').select('id').eq('season_id', fromSeason.id).order('id'));
  const waitsForTraining = finalDate && await loadTrainingCutoverState(supabase) === null;
  const [escrows, races, results, transfers, auctions, releases, earlierDates, finalTraining] = await Promise.all([
    countHeldSaleEscrowsForForce(supabase),
    assessSeasonEndBlockers({ supabase, seasonId: fromSeason.id }),
    countPendingRaceResults(supabase, seasonRaces.map(({ id }) => id)),
    countRows(supabase.from('riders').select('id', { count: 'exact', head: true }).not('pending_team_id', 'is', null)),
    countAuctionsBlockingSeasonChange({ supabase, seasonId: fromSeason.id }),
    countActivePendingReleases(supabase),
    waitsForTraining ? countOpenEarlierTrainingDates(supabase, fromSeason.id, finalDate) : 0,
    waitsForTraining ? assessFinalTrainingDateSettlement({ supabase, season: fromSeason, now, strictCutover: true }) : { blocked: false },
  ]);
  const blockers = [];
  const add = (blocking, reason, detail, code = 'season_end_incomplete') => {
    if (blocking) blockers.push({ reason, code, detail });
  };
  add(escrows, 'held_sales', `Holdte beløb fra salg: ${escrows}`, 'held_sale_escrows');
  add(races.blocked, 'races', races.detail);
  add(results, 'race_results', `Løb, der mangler resultater: ${results}`);
  // #8875: with the switch on, only the auctions the change must wait for.
  add(auctions, 'auctions', `Åbne auktioner: ${auctions}`);
  add(transfers, 'pending_transfers', `Ventende handler: ${transfers}`);
  add(releases, 'pending_releases', `Ventende frigivelser: ${releases}`);
  add(earlierDates, 'earlier_training_dates', `Tidligere træningsdatoer, der ikke er regnet ud: ${earlierDates}`, 'training_settlement_blocked');
  add(finalTraining.blocked, 'final_training', finalTraining.detail, 'training_settlement_blocked');
  add(!finalDate, 'final_date', 'Sæsonens sidste træningsdato kan ikke findes');
  return blockers;
}
