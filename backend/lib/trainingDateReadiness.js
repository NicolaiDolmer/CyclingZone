import { copenhagenDateString, copenhagenHour, copenhagenHourToUTC, copenhagenWeekdayKey } from './copenhagenTime.js';
import { SUNDAY_TRANSITION_FROM_SEASON } from './calendarStartDate.js';
import { fetchAllRows } from './supabasePagination.js';
import { resolveCalendarRaceDayTarget } from './trainingRaceDayTick.js';
import { isEligibleRider, raceSquadOf, ANY_SQUAD } from './riderEligibility.js';
import { teamPoolIdForSquad } from './raceBinding.js';
import { loadTrainNowLockedRidersByDate, loadTrainNowFrozenDateSlots } from './trainNowLock.js';
import { isRaceCancelled } from './raceCancellation.js';
import { withFixedDateGameDays } from './trainingFixedDateDays9727.js';

// #6006/#6139: a rider locked by a "Train now" press for the date is decided (I3).
// The assistant cannot add him afterwards, so only a real entry can still hold him
// back; he is free to settle now. Riders without a lock row stay candidates.
export function trainingAutopickCandidates(race, teams, riders, trainNowLockedRiderIds = new Set()) {
  const squad = raceSquadOf(race);
  const possibleTeams = new Set(teams.filter(team => (team.is_ai || team.assistant_autopick_enabled) &&
    teamPoolIdForSquad(team, squad) === race.league_division_id).map(team => team.id));
  return riders.filter(rider => possibleTeams.has(rider.team_id) && rider.pending_team_id == null &&
    !trainNowLockedRiderIds.has(rider.id) &&
    isEligibleRider(rider, { squad })).map(rider => rider.id);
}

export function nextCivilDate(date) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
}

export function previousCivilDate(date) {
  return new Date(Date.parse(date + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
}

export function trainingDateBounds(date) {
  return { start: copenhagenHourToUTC(date, 0), end: copenhagenHourToUTC(nextCivilDate(date), 0) };
}

export function trainingDateDeadline(date) {
  const next = nextCivilDate(date);
  const midnight = copenhagenHourToUTC(next, 0);
  // First occurrence on the autumn overlap; first valid time after the spring gap.
  for (let hours = 0; hours <= 5; hours++) {
    const candidate = new Date(midnight.getTime() + hours * 3600000);
    if (copenhagenDateString(candidate) === next && copenhagenHour(candidate) >= 2) return candidate;
  }
  throw new Error('Cannot resolve Copenhagen settlement deadline');
}

// #7282 (owner 26/10, "Vi har aftalt, at der ikke er sæsonpause"): the day after the
// previous season's last date belongs to the new season. Dates before the new season's
// first race date are pure training dates worth BRIDGE_SLOTS_PER_DATE race days without
// races, for every division. They take negative game days counted back from the first
// race date (the date before it is -5..-1), so they never collide with the race-day
// axis, which starts at 0 on the first race date.
export const BRIDGE_SLOTS_PER_DATE = 5;

export function bridgeGameDays({ tickDate, firstRaceDate, previousEndDate }) {
  const first = typeof firstRaceDate === 'string' ? firstRaceDate.slice(0, 10) : null;
  const prevEnd = typeof previousEndDate === 'string' ? previousEndDate.slice(0, 10) : null;
  if (!first || !prevEnd || !(tickDate > prevEnd) || !(tickDate < first)) return [];
  const datesBefore = Math.round((Date.parse(`${first}T12:00:00Z`) - Date.parse(`${tickDate}T12:00:00Z`)) / 86400000);
  const start = -datesBefore * BRIDGE_SLOTS_PER_DATE;
  return Array.from({ length: BRIDGE_SLOTS_PER_DATE }, (_, i) => start + i);
}

// The season's own first date and the previous season's last date. Callers that did
// not select them (Train now reads only id/number) get them looked up here.
export async function loadSeasonBridgeBounds(supabase, season) {
  let { start_date: startDate, number, previous_end_date: previousEndDate } = season ?? {};
  if (startDate === undefined || number === undefined) {
    const own = await must(supabase.from('seasons').select('number,start_date').eq('id', season.id).maybeSingle(), 'season bounds');
    startDate = own?.start_date ?? null; number = own?.number;
  }
  if (Number(number) >= SUNDAY_TRANSITION_FROM_SEASON) {
    const sunday = startDate?.slice(0, 10);
    if (!sunday || copenhagenWeekdayKey(sunday) !== 'sun') {
      throw new Error(`season ${number}: expected a Sunday transition date, got ${startDate}`);
    }
    // A delayed completion can be recorded on Sunday. The planned season dates own the training slots.
    return { firstRaceDate: nextCivilDate(sunday), previousEndDate: previousCivilDate(sunday) };
  }
  if (previousEndDate === undefined) {
    const previous = Number.isInteger(Number(number)) && Number(number) > 1
      ? await must(supabase.from('seasons').select('end_date').eq('number', Number(number) - 1).maybeSingle(), 'previous season end')
      : null;
    previousEndDate = previous?.end_date ?? null;
  }
  return { firstRaceDate: startDate ?? null, previousEndDate: previousEndDate ?? null };
}

export function stageEntrantSnapshotIds(run) {
  if (!Array.isArray(run?.entrant_snapshot)) return null;
  const ids = run.entrant_snapshot.map(entry => typeof entry === 'string' ? entry : entry?.rider_id);
  return ids.every(id => typeof id === 'string' && id.length > 0) ? ids : null;
}

export function resolveTrainingDateReadiness({
  tickDate, now, riderIds, stages = [], races = [], runs = [], entries = [],
  results = [], incidents = [], loads = [], candidateRiderIdsByRace = new Map(), frozenEntries = [],
}) {
  const unresolvedSlotsByRider = {};
  const owned = new Set(riderIds);
  for (const stage of stages) {
    const race = races.find(row => row.id === stage.race_id);
    // #9205 / #6490: a cancelled race (no field at the first start) was never held.
    // None of its stages is an activity, so no rider waits for evidence from it.
    if (isRaceCancelled(race)) continue;
    const match = row => row.race_id === stage.race_id && Number(row.stage_number) === Number(stage.stage_number);
    const snapshot = stageEntrantSnapshotIds(runs.find(match));
    const selected = entries.filter(row => row.race_id === stage.race_id).map(row => row.rider_id);
    const reserved = frozenEntries.filter(row => row.slots.some(slot => slot.raceId === stage.race_id && Number(slot.stageNumber) === Number(stage.stage_number))).map(row => row.rider_id);
    const candidates = snapshot ?? [...new Set([...selected, ...(candidateRiderIdsByRace.get(stage.race_id) ?? []), ...reserved])];
    const closed = race && Number(race.stages_completed) >= Number(stage.stage_number) && race.finalize_state == null;
    for (const riderId of candidates) {
      if (!owned.has(riderId)) continue;
      const hasLoad = loads.some(row => match(row) && row.rider_id === riderId);
      const hasResult = results.some(row => match(row) && row.rider_id === riderId &&
        (row.result_type === 'stage' || (race?.race_type === 'single' && row.result_type === 'gc')));
      const abandoned = incidents.some(row => match(row) && row.rider_id === riderId && row.outcome === 'abandon');
      if (hasLoad && (closed || hasResult || abandoned)) continue;
      (unresolvedSlotsByRider[riderId] ??= []).push({ raceId: stage.race_id, stageNumber: Number(stage.stage_number), gameDay: stage.game_day });
    }
  }
  const resolvedFrozenSlotsByRider = {};
  for (const row of frozenEntries) {
    if (!owned.has(row.rider_id)) continue;
    resolvedFrozenSlotsByRider[row.rider_id] = row.slots.filter(slot => !(unresolvedSlotsByRider[row.rider_id] ?? [])
      .some(open => open.raceId === slot.raceId && Number(open.stageNumber) === Number(slot.stageNumber)));
  }
  const deadlineAt = trainingDateDeadline(tickDate);
  const deadlineReached = now.getTime() >= deadlineAt.getTime();
  return { deadlineAt, deadlineReached, unresolvedSlotsByRider, resolvedFrozenSlotsByRider,
    eligibleRiderIds: riderIds.filter(id => deadlineReached || !unresolvedSlotsByRider[id]) };
}

/**
 * #7982 (afregning efter etapen): klarhed pr. session i stedet for "alle rytterens
 * sessioner eller ingen". For hver loebsdag paa datoen: de ryttere, hvis etape den dag
 * er afgjort og kan afregnes nu. Kun en lukket etape taeller (alle etaper til og med
 * denne er koert, ingen halv afslutning, startlisten er gemt), og kun en rytter paa
 * startlisten med etapens belastning i bogen. Rytterens andre sessioner roeres ikke.
 * Ren funktion; resolveTrainingDateReadiness ovenfor er uaendret.
 * @returns {Map<number, string[]>} loebsdag → rytter-id'er, sorteret
 */
export function resolveRaceSessionReadiness({ riderIds, stages = [], races = [], runs = [], loads = [] }) {
  const owned = new Set(riderIds);
  const byDay = new Map();
  for (const stage of stages) {
    const race = races.find(row => row.id === stage.race_id);
    if (!race || race.finalize_state != null || !(Number(race.stages_completed) >= Number(stage.stage_number))) continue;
    const match = row => row.race_id === stage.race_id && Number(row.stage_number) === Number(stage.stage_number);
    const snapshot = stageEntrantSnapshotIds(runs.find(match));
    if (!snapshot || !Number.isInteger(Number(stage.game_day))) continue;
    for (const riderId of snapshot) {
      if (!owned.has(riderId)) continue;
      if (!loads.some(row => match(row) && row.rider_id === riderId && Number(row.game_day) === Number(stage.game_day))) continue;
      const day = Number(stage.game_day);
      if (!byDay.has(day)) byDay.set(day, new Set());
      byDay.get(day).add(riderId);
    }
  }
  return new Map([...byDay].sort((a, b) => a[0] - b[0]).map(([day, ids]) => [day, [...ids].sort()]));
}

async function must(query, name) {
  const { data, error } = await query;
  if (error) throw new Error(`${name}: ${error.message}`);
  return data ?? [];
}

/**
 * Hvilke hold en traeningsdato regner med. Registreret arbejde afregnes altid
 * faerdigt; ellers kun rigtige, aktive hold oprettet foer datoens slut.
 * #6536: et parkeret hold er uroert, ogsaa hvis det stadig har en division.
 * #6811: et hold der er kommet tilbage (comeback_at), regnes som et hold oprettet
 * paa det tidspunkt: datoer der sluttede foer comebacket, var holdets parkerings-
 * periode. Reglen bor i en DB-kolonne, saa den overlever en genstart, hvor
 * loadTrainingDateIndex gennemgaar alle saesonens datoer igen.
 */
export function isTrainingDateTeam(team, registered, end) {
  if (registered.has(team.id)) return true;
  if (team.is_bank || team.is_frozen || team.is_test_account || team.parked_at) return false;
  if (team.comeback_at && new Date(team.comeback_at) >= end) return false;
  return !team.created_at || new Date(team.created_at) < end;
}

// #6811: comeback_at kommer med database/2026-10-17-6811-team-comeback-at.sql. I
// deploy-vinduet foer auto-migrate (#2642) falder selecten tilbage til kolonnerne
// uden den, saa sweepen ikke fejler (holdet regnes da som foer #6811, uden grænsen).
export function isMissingComebackAtSelect(error) {
  if (error?.code !== '42703' && error?.code !== 'PGRST204') return false;
  return String(error?.message ?? '').includes('comeback_at');
}

export async function loadTrainingDateTeams(supabase) {
  try {
    // schema-columns-ok: comeback_at tilfoejes af database/2026-10-17-6811-team-comeback-at.sql, applied post-merge.
    return await fetchAllRows(() => supabase.from('teams').select('id,league_division_id,u23_league_division_id,junior_league_division_id,is_ai,parked_at,assistant_autopick_enabled,is_bank,is_frozen,is_test_account,created_at,comeback_at').order('id'));
  } catch (error) {
    if (!isMissingComebackAtSelect(error)) throw error;
    console.warn('[comeback] teams.comeback_at mangler endnu; traeningssweepen laeser hold uden (#6811)');
    return fetchAllRows(() => supabase.from('teams').select('id,league_division_id,u23_league_division_id,junior_league_division_id,is_ai,parked_at,assistant_autopick_enabled,is_bank,is_frozen,is_test_account,created_at').order('id'));
  }
}

// #9205: cancelled_at kommer med database/2026-12-05-9205-race-cancelled-no-field.sql. I
// deploy-vinduet foer auto-migrate (#2642) falder selecten tilbage til kolonnerne uden
// den, saa sweepen ikke fejler (intet loeb er aflyst endnu, saa udfaldet er det samme).
export function isMissingCancelledAtSelect(error) {
  if (error?.code !== '42703' && error?.code !== 'PGRST204') return false;
  return String(error?.message ?? '').includes('cancelled_at');
}

export async function loadTrainingDateRaces(supabase, seasonId) {
  try {
    // schema-columns-ok: cancelled_at tilfoejes af database/2026-12-05-9205-race-cancelled-no-field.sql, applied post-merge.
    return await fetchAllRows(() => supabase.from('races').select('id,league_division_id,race_type,squad,stages_completed,finalize_state,cancelled_at').eq('season_id', seasonId).order('id'));
  } catch (error) {
    if (!isMissingCancelledAtSelect(error)) throw error;
    console.warn('[race-cancel] races.cancelled_at mangler endnu; traeningssweepen laeser loeb uden (#9205)');
    return fetchAllRows(() => supabase.from('races').select('id,league_division_id,race_type,squad,stages_completed,finalize_state').eq('season_id', seasonId).order('id'));
  }
}

export async function loadTrainingDateContext({ supabase, season, tickDate, loadDaySpans, registeredTeamIds = [] }) {
  const { start, end } = trainingDateBounds(tickDate);
  const [races, allTeams, riders, stageRows, loads, frozenEntries] = await Promise.all([
    loadTrainingDateRaces(supabase, season.id),
    loadTrainingDateTeams(supabase),
    fetchAllRows(() => supabase.from('riders').select('id,team_id,squad,is_academy,is_retired,pending_team_id,created_at,acquired_at').eq('is_retired', false).not('team_id', 'is', null).order('id')),
    // pagination-safe: one calendar date; season is filtered inside PostgREST.
    must(supabase.from('race_stage_schedule').select('race_id,stage_number,game_day,scheduled_at,races!inner(season_id)').eq('races.season_id', season.id).gte('scheduled_at', start.toISOString()).lt('scheduled_at', end.toISOString()), 'stage schedule'),
    fetchAllRows(() => supabase.from('training_race_loads').select('rider_id,race_id,stage_number,game_day,load').eq('season_id', season.id).eq('tick_date', tickDate).order('rider_id').order('game_day')),
    loadTrainNowFrozenDateSlots({ supabase, seasonId: season.id, tickDate }),
  ]);
  const registered = new Set(registeredTeamIds);
  const teams = allTeams.filter(team => isTrainingDateTeam(team, registered, end));
  const stages = stageRows.map(({ races: _joined, ...row }) => row);
  const raceIds = [...new Set(stages.map(row => row.race_id))];
  const pending = stages.filter(stage => {
    const race = races.find(row => row.id === stage.race_id);
    if (isRaceCancelled(race)) return false; // #9205: never held, nothing to wait for
    return !race || Number(race.stages_completed) < stage.stage_number || race.finalize_state != null;
  });
  const [runs, entries, spans] = await Promise.all([
    raceIds.length ? fetchAllRows(() => supabase.from('race_simulation_runs').select('race_id,stage_number,entrant_snapshot').in('race_id', raceIds).order('race_id').order('stage_number')) : [],
    raceIds.length ? fetchAllRows(() => supabase.from('race_entries').select('race_id,rider_id,team_id').in('race_id', raceIds).order('race_id').order('rider_id')) : [],
    loadDaySpans({ supabase, raceRows: races, todaysStages: stages, dayStart: start, dayEnd: end, raceDaysPerSeason: () => resolveCalendarRaceDayTarget({ seasonNumber: season.number }) }),
  ]);
  const results = [], incidents = [];
  for (const stage of pending) {
    const [stageResults, stageIncidents] = await Promise.all([
      fetchAllRows(() => supabase.from('race_results').select('race_id,stage_number,rider_id,result_type').eq('race_id', stage.race_id).eq('stage_number', stage.stage_number).in('result_type', ['stage', 'gc']).order('id')),
      fetchAllRows(() => supabase.from('race_incidents').select('race_id,stage_number,rider_id,outcome').eq('race_id', stage.race_id).eq('stage_number', stage.stage_number).eq('outcome', 'abandon').order('id')),
    ]);
    results.push(...stageResults); incidents.push(...stageIncidents);
  }
  const trainNowLockedRiderIds = raceIds.length
    ? (await loadTrainNowLockedRidersByDate({ supabase, dates: [tickDate] })).get(tickDate) ?? new Set() : new Set();
  const candidateRiderIdsByRace = new Map();
  for (const race of races.filter(row => raceIds.includes(row.id))) {
    candidateRiderIdsByRace.set(race.id, trainingAutopickCandidates(race, teams, riders, trainNowLockedRiderIds));
  }
  const riderById = new Map(riders.map(rider => [rider.id, rider]));
  const validEntries = entries.filter(entry => isEligibleRider(riderById.get(entry.rider_id), { teamId: entry.team_id, squad: ANY_SQUAD }));
  // #9727: a new pool has the date's race days from its creation, also without a stage today.
  const gameDaysByDivision = new Map(await withFixedDateGameDays({
    supabase, season, tickDate, races, teams, stages, gameDaysByDivision: new Map([...spans].map(([id, span]) => [id, span.gameDays])),
  }));
  // #7282: a bridge date has no stages, so no spans; every division gets the bridge days.
  if (!stages.length) {
    const bridgeDays = bridgeGameDays({ tickDate, ...await loadSeasonBridgeBounds(supabase, season) });
    if (bridgeDays.length) {
      for (const team of teams) if (team.league_division_id) gameDaysByDivision.set(team.league_division_id, bridgeDays);
    }
  }
  return { tickDate, races, teams, riders, stages, runs, entries: validEntries, results, incidents, loads, candidateRiderIdsByRace, frozenEntries,
    gameDaysByDivision };
}
