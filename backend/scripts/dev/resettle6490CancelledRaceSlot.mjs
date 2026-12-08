// #6490 / #9205: dry-run of the resettlement of training slots that stood "unknown" because the
// race never started (ejer-valg A 5/12: "Ja, giv det tilbage"). On 4/12 five junior races had no
// field; the date's deadline wrote race day 27 as `unknown_pending` for 100 juniors and closed the
// date as `needs_reconciliation`. After #9205 those races are cancelled, so the slot was a free
// pass. This tool computes the pass with the engine's own development model and builds the payload
// for apply_training_resettlement_6490 (database/2026-12-05-6490-resettle-cancelled-race-slot.sql).
//
// It never writes to the database and has no apply flag: applyResettlement6490.mjs applies the
// approved payload after a separate production go from the owner (rule: the owner sees the live
// numbers first). Form, fatigue and injuries are never touched (as #5912/#6061).
//
// The calculation is the #6061/#8606 compensation path (calculate6061Compensation.mjs: current
// plans, current engine, development model per date, source hashes before and after the read).
// The only differences are in the input it is given:
//   * the unknown slot's tick is left out of the rider's receipts, so the slot counts as missing;
//     his four real passes on the date stay in and feed the date's gains and XP bar;
//   * the date's real opening condition is the condition the pass is computed from;
//   * a selection for a cancelled race does not bind the slot (the race never took place).
//
// Run (from backend/):
//   node scripts/dev/resettle6490CancelledRaceSlot.mjs --print-backup-sql --tick-date=2026-12-04
//   infisical run --env=prod --silent -- node scripts/dev/resettle6490CancelledRaceSlot.mjs \
//     --tick-date=2026-12-04 --as-of=<ISO now>
// Output: anonymous totals per team on stdout; review, inputs and payload in
// balance-internals/6490/<tick-date>/ (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAllRows, fetchAllRowsChunkedIn } from '../../lib/supabasePagination.js';
import { isManagerTeamForDevelopment } from '../../lib/managerTeamForDevelopment.js';
import { calculateCompensation, loadCompensationInputs } from './calculate6061Compensation.mjs';
import { captureSourceHashes, changedSourceTables, buildApplyPayload, serializeApplyPayload } from './compensation6061Source.mjs';
import { buildDevelopmentContexts, loadDevelopmentModel, summarizeByTeam, formatSummary } from './8606LateRiderCompensation.mjs';

export const RESETTLE_ISSUE = 6490;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Backup before the apply (rule 38: nothing changes without an archive). Run in the same session,
 * after the owner's go, before applyResettlement6490.mjs. One archive table per date.
 */
export function backupSql(tickDate, { incidentRepair = false } = {}) {
  if (!ISO_DATE.test(tickDate ?? '')) throw new Error('--tick-date=YYYY-MM-DD required');
  const table = `backup_${incidentRepair ? '9231' : '6490'}_resettle_${tickDate.replaceAll('-', '')}`;
  return `
CREATE TABLE ${incidentRepair ? '' : 'IF NOT EXISTS '}public.${table} AS
WITH s AS (
  SELECT rider_id, season_id FROM public.training_condition_settlements
  WHERE tick_date = DATE '${tickDate}' AND status = 'needs_reconciliation'
)
SELECT 'training_rider_ticks' AS src, to_jsonb(t) AS row FROM public.training_rider_ticks t JOIN s USING (rider_id, season_id) WHERE t.tick_date = DATE '${tickDate}'
UNION ALL SELECT 'training_condition_settlements', to_jsonb(x) FROM public.training_condition_settlements x JOIN s USING (rider_id, season_id) WHERE x.tick_date = DATE '${tickDate}'
UNION ALL SELECT 'training_date_work', to_jsonb(w) FROM public.training_date_work w WHERE w.tick_date = DATE '${tickDate}' AND w.status = 'needs_reconciliation'
UNION ALL SELECT 'rider_derived_abilities', to_jsonb(a) FROM public.rider_derived_abilities a WHERE a.rider_id IN (SELECT rider_id FROM s)
UNION ALL SELECT 'training_compensation_receipts', to_jsonb(c) FROM public.training_compensation_receipts c WHERE c.rider_id IN (SELECT rider_id FROM s);
ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.${table} FROM PUBLIC, anon, authenticated;
SELECT src, count(*) AS rows FROM public.${table} GROUP BY src ORDER BY src;`.trim();
}

/**
 * PURE: which unknown slots on the date are resettleable. A rider qualifies only when every piece
 * of missing evidence on his date settlement points at a race that is cancelled and never started,
 * and each such race day holds his `unknown_pending` tick. Anything else stays for manual review.
 */
export function selectResettleSlots({ tickDate, settlements, ticks, races, works, previewUncancelled = false }) {
  const raceById = new Map(races.map((r) => [r.id, r]));
  const workByKey = new Map(works.map((w) => [`${w.team_id}:${w.season_id}`, w]));
  const slots = [];
  const blocked = [];
  for (const s of settlements) {
    if (s.tick_date !== tickDate || s.status !== 'needs_reconciliation') continue;
    const evidence = Array.isArray(s.missing_evidence) ? s.missing_evidence : [];
    const reason = (() => {
      if (!evidence.length) return 'no_missing_evidence';
      const work = workByKey.get(`${s.team_id}:${s.season_id}`);
      if (!work) return 'no_date_work';
      for (const e of evidence) {
        const race = raceById.get(e.raceId);
        // Preview only: a race that has not started yet may be counted as if cancelled. Never in a payload.
        if (!race || (!race.cancelled_at && !previewUncancelled) || Number(race.stages_completed ?? 0) !== 0) return 'evidence_not_a_cancelled_race';
        const tick = ticks.find((t) => t.rider_id === s.rider_id && t.season_id === s.season_id && Number(t.game_day) === Number(e.gameDay));
        if (!tick || tick.tick_date !== tickDate || tick.report?.intensity !== 'unknown_pending') return 'slot_not_unknown_tick';
        if (tick.report?.resettle_6490) return 'already_resettled';
        if (tick.team_id !== s.team_id) return 'tick_on_other_team';
        if (!work.game_days.includes(Number(e.gameDay))) return 'slot_outside_date';
      }
      return null;
    })();
    if (reason) { blocked.push({ rider_id: s.rider_id, reason }); continue; }
    const work = workByKey.get(`${s.team_id}:${s.season_id}`);
    slots.push({
      rider_id: s.rider_id, team_id: s.team_id, season_id: s.season_id, tick_date: tickDate,
      game_days: [...work.game_days].sort((a, b) => a - b),
      resettle_game_days: [...new Set(evidence.map((e) => Number(e.gameDay)))].sort((a, b) => a - b),
      opening_condition: work.opening_conditions?.[s.rider_id] ?? null,
    });
  }
  return { slots, blocked };
}

/**
 * PURE: the compensation inputs, narrowed to the unknown slots. The unknown ticks leave the
 * receipts, the real opening condition goes on the date, and a selection for a cancelled race no
 * longer binds the slot. Nothing else is changed, so the engine's model and rules are untouched.
 */
export function narrowInputsToSlots({ inputs, slots, cancelledRaceIds }) {
  const slotKey = (riderId, seasonId, gameDay) => `${riderId}:${seasonId}:${Number(gameDay)}`;
  const unknown = new Set(slots.flatMap((s) => s.resettle_game_days.map((d) => slotKey(s.rider_id, s.season_id, d))));
  const opening = new Map(slots.map((s) => [`${s.rider_id}:${s.season_id}:${s.tick_date}`, s.opening_condition]));
  const ticks = inputs.state.ticks.filter((t) => !unknown.has(slotKey(t.rider_id, t.season_id, t.game_day)));
  // The riders stay on their own team's date: not a late rider following a transfer (#8606).
  const work = inputs.state.work.map((w) => ({
    ...w, follows_rider: false,
    opening_conditions: Object.fromEntries(w.quarantined_rider_ids
      .map((id) => [id, opening.get(`${id}:${w.season_id}:${w.tick_date}`)]).filter(([, c]) => c)),
  }));
  const cancelled = new Set(cancelledRaceIds);
  const boundBySlot = { ...inputs.boundBySlot };
  for (const key of unknown) {
    const [riderId, seasonId, gameDay] = key.split(':');
    const selections = (inputs.selections ?? []).filter((x) => x.rider_id === riderId && x.season_id === seasonId && Number(x.game_day) === Number(gameDay));
    if (selections.length && selections.every((x) => cancelled.has(x.race_id))) delete boundBySlot[key];
  }
  return { ...inputs, state: { ...inputs.state, work, ticks }, boundBySlot };
}

/** PURE: only the unknown slots may be paid, and only as a free training pass. */
export function assertOnlyUnknownSlots(result, slots) {
  const allowed = new Set(slots.flatMap((s) => s.resettle_game_days.map((d) => `${s.rider_id}:${s.season_id}:${d}`)));
  for (const plan of result.plans) {
    for (const day of plan.days) {
      if (!allowed.has(`${plan.rider_id}:${plan.season_id}:${day.gameDay}`)) throw new Error('Calculation reached a slot outside the unknown slots; refuse');
      if (day.kind !== 'free_slot') throw new Error('An unknown slot was not a free training pass; refuse');
    }
  }
  return result;
}

/** The writer's payload: the #6061 slim payload, stamped for #6490. */
export function buildResettlePayload(result, { scope, sourceHashes, tickDate }) {
  return { ...buildApplyPayload(result, { scope, sourceHashes }), issue: RESETTLE_ISSUE, case: { tick_date: tickDate } };
}

export function parseResettleArgs(argv) {
  const opts = {};
  for (const arg of argv) {
    if (arg === '--print-backup-sql') opts.printBackup = true;
    // Numbers before #9205 has cancelled the races: no payload is written, the writer would refuse it.
    else if (arg === '--preview-before-cancel') opts.preview = true;
    else if (arg.startsWith('--tick-date=')) opts.tickDate = arg.slice(12);
    else if (arg.startsWith('--as-of=')) opts.asOf = arg.slice(8);
    // No --apply here on purpose: this is the dry-run. applyResettlement6490.mjs writes.
    else throw new Error(`Unsupported argument: ${arg}; this tool is read-only`);
  }
  if (!ISO_DATE.test(opts.tickDate ?? '')) throw new Error('--tick-date=YYYY-MM-DD required');
  if (opts.printBackup) return opts;
  if (!opts.asOf || !Number.isFinite(Date.parse(opts.asOf))) throw new Error('--as-of=ISO_TIMESTAMP required');
  return opts;
}

export async function createResettlementClient() {
  const { createClient } = await import('@supabase/supabase-js');
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) throw new Error('Supabase credentials required');
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
}

export async function dryRunCancelledRaceResettlement(opts) {
  if (opts.printBackup) { console.log(backupSql(opts.tickDate)); return; }
  const supabase = opts.supabase ?? await createResettlementClient();
  const tickDate = opts.tickDate;

  // 1. The slots: settlements awaiting reconciliation, their evidence, ticks, races and dates.
  const dateSettlements = await fetchAllRows(() => supabase.from('training_condition_settlements')
    .select('rider_id,season_id,tick_date,team_id,status,missing_evidence').eq('tick_date', tickDate).eq('status', 'needs_reconciliation').order('rider_id'));
  const settlements = opts.scope ? dateSettlements.filter((row) => row.season_id === opts.scope.seasonId && opts.scope.teamIds.has(row.team_id)) : dateSettlements;
  if (!settlements.length) { console.log('Intet at genafregne: ingen afregninger venter på afstemning på datoen.'); return; }
  const riderIds = [...new Set(settlements.map((s) => s.rider_id))];
  const raceIds = [...new Set(settlements.flatMap((s) => (s.missing_evidence ?? []).map((e) => e.raceId)).filter(Boolean))];
  const [ticks, races, works] = await Promise.all([
    fetchAllRowsChunkedIn(riderIds, (c) => supabase.from('training_rider_ticks').select('rider_id,season_id,game_day,tick_date,team_id,report').eq('tick_date', tickDate).in('rider_id', c).order('rider_id').order('game_day')),
    loadEvidenceRaces(supabase, raceIds, { preview: opts.preview === true }),
    fetchAllRows(() => supabase.from('training_date_work').select('team_id,season_id,tick_date,game_days,opening_conditions,status').eq('tick_date', tickDate).order('team_id')),
  ]);
  const eligibleWork = opts.scope ? works.filter((work) => work.status === 'needs_reconciliation') : works;
  const { slots, blocked: slotBlocked } = selectResettleSlots({ tickDate, settlements, ticks, races, works: eligibleWork, previewUncancelled: opts.preview === true });
  if (!slots.length) { console.log(JSON.stringify({ resettleable: 0, blocked: slotBlocked.length, reasons: countBy(slotBlocked) })); return; }

  // 2. The #6061/#8606 calculation on the narrowed inputs (hash, read, hash again).
  const riderDates = slots.map(({ rider_id, team_id, season_id, tick_date, game_days }) => ({ rider_id, team_id, season_id, tick_date, game_days }));
  const loaded = await loadCompensationInputs(supabase, { through: tickDate, asOf: opts.asOf, riderDates });
  const evidenceRaceIds = races.filter((r) => r.cancelled_at || (opts.preview && Number(r.stages_completed ?? 0) === 0)).map((r) => r.id);
  const inputs = narrowInputsToSlots({ inputs: loaded, slots, cancelledRaceIds: evidenceRaceIds });
  const { ids, scope, hashesBefore, state, fullRiders, abilityRows, seasons, teamContexts, stageBySlot, boundBySlot } = inputs;
  const model = await loadDevelopmentModel(supabase, { dates: [tickDate], riderIds: ids, riders: fullRiders, abilityRows });
  const developmentContexts = buildDevelopmentContexts({ riderIds: ids, ticks: state.ticks, model });
  const currentTeamIds = [...new Set(fullRiders.map((r) => r.team_id).filter(Boolean))];
  const teams = await fetchAllRowsChunkedIn(currentTeamIds, (c) => supabase.from('teams').select('id,user_id,is_ai,is_bank,is_test_account').in('id', c).order('id'));
  const managerTeamIds = teams.filter((t) => isManagerTeamForDevelopment(t)).map((t) => t.id);
  const result = assertOnlyUnknownSlots(await calculateCompensation({ state, fullRiders, abilityRows, seasons, teamContexts, stageBySlot, boundBySlot, developmentContexts, managerTeamIds }), slots);
  const changed = changedSourceTables(hashesBefore, await captureSourceHashes(supabase, scope, tickDate));
  if (changed.length) throw new Error(`Source changed during calculation (${changed.join(',')}); repeat dry-run`);
  result.source_scope = scope; result.source_hashes = hashesBefore; result.case_filter = { issue: RESETTLE_ISSUE, tick_date: tickDate, slots: slots.length };

  // 3. The chain: later dates already settled on top of this date (condition is not touched, so
  //    only their abilities matter, and the writer's expected_abilities guard covers that).
  const later = await fetchAllRowsChunkedIn(ids, (c) => supabase.from('training_condition_settlements').select('rider_id,tick_date').gt('tick_date', tickDate).in('rider_id', c).order('rider_id'));
  const summary = summarizeByTeam({ state, result });
  const directory = resolve(fileURLToPath(new URL('../../..', import.meta.url)), 'balance-internals', '6490', tickDate);
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, 'resettle-plans.json'), JSON.stringify({ ...result, team_summary: summary, slot_blocked: slotBlocked }, null, 2));
  writeFileSync(resolve(directory, 'resettle-inputs.json'), JSON.stringify({ ...inputs, model, developmentContexts, managerTeamIds, slots }, null, 2));
  for (const line of formatSummary(summary)) console.log(line);
  console.log(JSON.stringify({
    slots: slots.length, slot_blocked: slotBlocked.length, slot_blocked_reasons: countBy(slotBlocked),
    riders_with_later_settled_dates: new Set(later.map((r) => r.rider_id)).size,
    later_settled_rider_dates: later.length,
  }));
  if (!result.plans.length) { console.log('Intet at skrive: alle slots er blokeret.'); return; }
  if (opts.preview) { console.log('Preview: ingen payload skrevet. Kør igen uden --preview-before-cancel, når løbene er aflyst.'); return; }
  const payload = serializeApplyPayload(buildResettlePayload(result, { scope, sourceHashes: hashesBefore, tickDate }));
  // The only file the writer accepts. Approve its exact sha256, not the review file.
  writeFileSync(resolve(directory, 'resettle-apply-payload.json'), payload.raw);
  console.log(JSON.stringify({ ...result.summary, apply_payload_bytes: payload.bytes, apply_payload_sha256: payload.sha256 }));
}

// Before #9205's migration the column is missing; only a preview may go on without it.
async function loadEvidenceRaces(supabase, raceIds, { preview }) {
  try {
    // schema-columns-ok: races.cancelled_at is added by #9205's migration (2026-12-05-9205-race-cancelled-no-field.sql); the snapshot predates it.
    return await fetchAllRowsChunkedIn(raceIds, (c) => supabase.from('races').select('id,cancelled_at,stages_completed').in('id', c).order('id'));
  } catch (error) {
    if (!preview || !String(error?.message ?? '').includes('cancelled_at')) throw error;
    const rows = await fetchAllRowsChunkedIn(raceIds, (c) => supabase.from('races').select('id,stages_completed').in('id', c).order('id'));
    return rows.map((r) => ({ ...r, cancelled_at: null }));
  }
}

function countBy(rows) {
  return rows.reduce((acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] ?? 0) + 1 }), {});
}

async function main() {
  return dryRunCancelledRaceResettlement(parseResettleArgs(process.argv.slice(2)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
