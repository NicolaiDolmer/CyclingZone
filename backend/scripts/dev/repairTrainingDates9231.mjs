// Refs #9240 #9231. Owner-operated repair of the two dates using the #6490
// calculator and atomic writer. Assumes the approved backup has been taken.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupSql, createResettlementClient, dryRunCancelledRaceResettlement } from './resettle6490CancelledRaceSlot.mjs';
import { runResettlement, validateResettleFile } from './applyResettlement6490.mjs';

import { fetchAllRows } from '../../lib/supabasePagination.js';
import { isManagerTeamForDevelopment } from '../../lib/managerTeamForDevelopment.js';
import { isTrainingDateTeam, trainingDateBounds } from '../../lib/trainingDateReadiness.js';

const FIRST_DATE = '2026-12-04';
const DATES = new Set([FIRST_DATE, '2026-12-05']);
const INCIDENT_RACE = '9b53c355-0b03-419d-a33f-57010af47835';

export function parseRepairArgs(argv) {
  const options = { apply: false, printBackup: false, verify: false };
  for (const arg of argv) {
    if (arg.startsWith('--tick-date=')) options.tickDate = arg.slice(12);
    else if (arg.startsWith('--as-of=')) options.asOf = arg.slice(8);
    else if (arg === '--print-backup-sql') options.printBackup = true;
    else if (arg === '--verify') options.verify = true;
    else if (arg === '--apply') options.apply = true;
    else if (arg.startsWith('--plan=')) options.path = arg.slice(7);
    else if (arg.startsWith('--approved-hash=')) options.hash = arg.slice(16);
    else if (arg === '--owner-go=kør') options.ownerGo = true;
    else throw new Error('Unsupported repair option');
  }
  if (!DATES.has(options.tickDate)) throw new Error('Select exactly one repair date: 2026-12-04 or 2026-12-05');
  if (Number(options.apply) + Number(options.verify) + Number(options.printBackup) > 1) throw new Error('Choose exactly one mode');
  if (options.apply) {
    if (!options.ownerGo || !options.path || !/^[a-f0-9]{64}$/.test(options.hash ?? '')) {
      throw new Error('Apply requires owner go, the reviewed plan and its exact SHA-256');
    }
    if (options.printBackup || options.asOf) throw new Error('Apply must use the previously reviewed dry run');
  } else {
    if (options.ownerGo || options.path || options.hash) throw new Error('Apply options require --apply');
    if (!options.printBackup && !options.verify && !Number.isFinite(Date.parse(options.asOf))) throw new Error('--as-of=ISO_TIMESTAMP required');
  }
  return options;
}

export function assertRepairPlanDate(plan, tickDate) {
  if (!DATES.has(tickDate) || plan.through !== tickDate ||
      plan.plans.some((rider) => !rider.days.length || rider.days.some((day) => day.tickDate !== tickDate))) {
    throw new Error('The plan contains work outside the selected repair date');
  }
}

export function summarizeActiveManagerDates({ teams, works, tickDate, seasonId }) {
  const { end } = trainingDateBounds(tickDate);
  const noneRegistered = new Set();
  const teamIds = new Set(teams.filter((team) =>
    isManagerTeamForDevelopment(team) && isTrainingDateTeam(team, noneRegistered, end)).map((team) => team.id));
  const workByTeam = new Map(works.filter((work) => work.season_id === seasonId && work.tick_date === tickDate)
    .map((work) => [work.team_id, work]));
  const statuses = {};
  let expectedRiders = 0, quarantinedRiders = 0;
  for (const teamId of teamIds) {
    const work = workByTeam.get(teamId);
    const status = work?.status ?? 'missing_registration';
    statuses[status] = (statuses[status] ?? 0) + 1;
    expectedRiders += work?.expected_rider_ids.length ?? 0;
    quarantinedRiders += work?.quarantined_rider_ids.length ?? 0;
  }
  return { teamIds, workByTeam, statuses, expectedRiders, quarantinedRiders };
}

async function loadScope(supabase, tickDate) {
  const [{ data: season, error }, teams, works] = await Promise.all([
    supabase.from('seasons').select('id').eq('number', 6).single(),
    // schema-columns-ok: teams.comeback_at is defined in database/2026-10-17-6811-team-comeback-at.sql.
    fetchAllRows(() => supabase.from('teams')
      .select('id,user_id,is_ai,is_bank,is_frozen,is_test_account,parked_at,created_at,comeback_at').order('id')),
    fetchAllRows(() => supabase.from('training_date_work')
      .select('team_id,season_id,tick_date,status,expected_rider_ids,quarantined_rider_ids,game_days')
      .eq('tick_date', tickDate).order('team_id').order('season_id')),
  ]);
  if (error || !season) throw new Error('Could not resolve the S6 training scope');
  return { ...summarizeActiveManagerDates({ teams, works, tickDate, seasonId: season.id }), seasonId: season.id };
}

export function countIncompleteRiderDates({ scope, settlements, ticks, eligibleRiders = [], incidentStarters = [] }) {
  const settlementByRider = new Map(settlements.map((row) => [row.rider_id, row]));
  const daysByRider = new Map();
  for (const tick of ticks) {
    if (!daysByRider.has(tick.rider_id)) daysByRider.set(tick.rider_id, new Set());
    daysByRider.get(tick.rider_id).add(tick.game_day);
  }
  const incomplete = new Set();
  const assessed = new Set();
  const hasCompleteDate = (riderId) => settlementByRider.get(riderId)?.status === 'complete' && daysByRider.get(riderId)?.size === 5;
  for (const teamId of scope.teamIds) {
    const work = scope.workByTeam.get(teamId);
    if (!work) continue; // Missing team registrations are counted separately.
    for (const riderId of work.expected_rider_ids) {
      assessed.add(riderId);
      const settlement = settlementByRider.get(riderId);
      const days = daysByRider.get(riderId);
      if (!hasCompleteDate(riderId) || settlement.team_id !== teamId ||
          work.game_days.length !== 5 || !work.game_days.every((day) => days.has(day))) incomplete.add(riderId);
    }
  }
  for (const { id } of eligibleRiders) {
    if (!assessed.has(id) && !hasCompleteDate(id)) incomplete.add(id);
  }
  for (const { rider_id } of incidentStarters) {
    if (!hasCompleteDate(rider_id)) incomplete.add(rider_id);
  }
  return incomplete.size;
}

async function verifyDate(supabase, scope, tickDate) {
  const { end } = trainingDateBounds(tickDate);
  const [settlements, ticks, currentRiders, incidentStarters] = await Promise.all([
    fetchAllRows(() => supabase.from('training_condition_settlements').select('rider_id,team_id,status')
      .eq('season_id', scope.seasonId).eq('tick_date', tickDate).order('rider_id')),
    fetchAllRows(() => supabase.from('training_rider_ticks').select('rider_id,game_day')
      .eq('season_id', scope.seasonId).eq('tick_date', tickDate).order('rider_id').order('game_day')),
    fetchAllRows(() => supabase.from('riders').select('id,team_id,created_at,acquired_at')
      .eq('is_retired', false).not('team_id', 'is', null).order('id')),
    tickDate === FIRST_DATE
      ? fetchAllRows(() => supabase.from('race_entries').select('rider_id').eq('race_id', INCIDENT_RACE).order('rider_id'))
      : [],
  ]);
  const eligibleRiders = currentRiders.filter((rider) => scope.teamIds.has(rider.team_id) &&
    (!rider.created_at || new Date(rider.created_at) < end) && (!rider.acquired_at || new Date(rider.acquired_at) < end));
  const incompleteRiderDates = countIncompleteRiderDates({ scope, settlements, ticks, eligibleRiders, incidentStarters });
  const expectedIncidentField = tickDate !== FIRST_DATE || incidentStarters.length === 6;
  const complete = scope.teamIds.size > 0 && scope.statuses.complete === scope.teamIds.size &&
    scope.quarantinedRiders === 0 && incompleteRiderDates === 0 && expectedIncidentField;
  console.log(JSON.stringify({ complete, incompleteRiderDates, incidentStarters: incidentStarters.length }));
  if (!complete) process.exitCode = 1;
}

async function main() {
  const opts = parseRepairArgs(process.argv.slice(2));
  if (opts.printBackup) {
    console.log('BEGIN;\n' + backupSql(opts.tickDate, { incidentRepair: true }) + '\nCOMMIT;');
    return;
  }
  const raw = opts.apply ? readFileSync(resolve(opts.path), 'utf8') : null;
  const now = new Date().toISOString();
  const plan = opts.apply ? validateResettleFile(raw, opts.hash, now) : null;
  if (plan) assertRepairPlanDate(plan, opts.tickDate);
  const supabase = await createResettlementClient();
  const scope = await loadScope(supabase, opts.tickDate);
  if (!plan) {
    console.log(JSON.stringify({ date: opts.tickDate, activeManagerTeams: scope.teamIds.size, statuses: scope.statuses,
      expectedRiders: scope.expectedRiders, quarantinedRiders: scope.quarantinedRiders }));
    if (opts.verify) return verifyDate(supabase, scope, opts.tickDate);
    return dryRunCancelledRaceResettlement({ ...opts, supabase, scope });
  }
  if (plan.plans.some((rider) => rider.season_id !== scope.seasonId || !scope.teamIds.has(rider.team_id))) {
    throw new Error('The plan includes a team outside the active manager scope; repeat the dry run');
  }
  console.log(JSON.stringify(await runResettlement({ supabase, raw, hash: opts.hash, now, apply: true, ownerGo: opts.ownerGo })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
