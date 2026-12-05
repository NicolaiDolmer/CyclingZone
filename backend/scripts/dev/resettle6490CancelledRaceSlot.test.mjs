// #6490 / #9205: the resettlement dry-run and writer client. All numbers are synthetic fixtures
// (hard rule 17); no prod data. The calculation itself is the #6061/#8606 path, tested there against
// the engine; here: that only the unknown slot is computed, as a free pass, on top of the date's
// real passes, and that every guard refuses rather than guesses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { VISIBLE_ABILITIES } from '../../lib/abilityDerivation.js';
import { validateDevelopmentXpParams } from '../../lib/developmentXp.ts';
import { XP_TEST_PARAMS } from '../../lib/__fixtures__/developmentXpOffScenarios.js';
import { calculateCompensation } from './calculate6061Compensation.mjs';
import { workFromRiderDates } from './prepare6061TrainingRecovery.mjs';
import { serializeApplyPayload, SOURCE_HASH_TABLES } from './compensation6061Source.mjs';
import { buildDevelopmentContexts } from './8606LateRiderCompensation.mjs';
import {
  selectResettleSlots, narrowInputsToSlots, assertOnlyUnknownSlots, buildResettlePayload, backupSql, parseResettleArgs,
} from './resettle6490CancelledRaceSlot.mjs';
import { validateResettleFile, parseResettleApplyArgs, runResettlement } from './applyResettlement6490.mjs';

const XP = validateDevelopmentXpParams(XP_TEST_PARAMS);
const T = '00000000-0000-4000-8000-00000000000a';
const S = '00000000-0000-4000-8000-0000000000f1';
const R1 = '00000000-0000-4000-8000-000000000001';
const R2 = '00000000-0000-4000-8000-000000000002';
const CANCELLED = '00000000-0000-4000-8000-0000000000c1';
const LIVE = '00000000-0000-4000-8000-0000000000c2';
const DATE = '2026-12-04';
const DAYS = [25, 26, 27, 28, 29];
const OPENING = { form: 52, fatigue: 18 };

const evidence = (raceId = CANCELLED) => [{ gameDay: 27, raceId, stageNumber: 1 }];
const tick = (rider, gameDay, report) => ({ rider_id: rider, season_id: S, game_day: gameDay, tick_date: DATE, team_id: T, report: { rider_id: rider, ...report } });
const realPass = (rider, gameDay) => tick(rider, gameDay, { intensity: 'hard', gains: {}, xp: { climbing: 6 }, xp_developed: true, xp_slot_seq: gameDay });
const unknownPass = (rider) => tick(rider, 27, { intensity: 'unknown_pending', gains: {}, xp: {} });
const ticksFor = (rider) => [25, 26, 28, 29].map((d) => realPass(rider, d)).concat(unknownPass(rider));

function slotSources({ raceCancelled = true, stagesCompleted = 0, unknownIntensity = 'unknown_pending' } = {}) {
  const ticks = [...ticksFor(R1), ...ticksFor(R2)];
  if (unknownIntensity !== 'unknown_pending') ticks.find((t) => t.rider_id === R2 && t.game_day === 27).report.intensity = unknownIntensity;
  return {
    tickDate: DATE,
    settlements: [R1, R2].map((r) => ({ rider_id: r, season_id: S, tick_date: DATE, team_id: T, status: 'needs_reconciliation', missing_evidence: evidence() })),
    ticks,
    races: [{ id: CANCELLED, cancelled_at: raceCancelled ? '2026-12-05T08:00:00Z' : null, stages_completed: stagesCompleted }],
    works: [{ team_id: T, season_id: S, tick_date: DATE, game_days: DAYS, opening_conditions: { [R1]: OPENING, [R2]: OPENING }, status: 'needs_reconciliation' }],
  };
}

test('#6490 slots: only an unknown tick caused by a cancelled race that never started', () => {
  const ok = selectResettleSlots(slotSources());
  assert.deepEqual(ok.blocked, []);
  assert.deepEqual(ok.slots.map((s) => [s.rider_id, s.resettle_game_days, s.game_days, s.opening_condition]),
    [[R1, [27], DAYS, OPENING], [R2, [27], DAYS, OPENING]]);
  assert.deepEqual(selectResettleSlots(slotSources({ raceCancelled: false })).blocked.map((b) => b.reason), ['evidence_not_a_cancelled_race', 'evidence_not_a_cancelled_race']);
  assert.deepEqual(selectResettleSlots(slotSources({ stagesCompleted: 1 })).slots, [], 'a started race is never a free pass');
  assert.equal(selectResettleSlots({ ...slotSources({ raceCancelled: false }), previewUncancelled: true }).slots.length, 2, 'preview counts an unstarted race');
  assert.deepEqual(selectResettleSlots({ ...slotSources({ stagesCompleted: 1 }), previewUncancelled: true }).slots, [], 'never a started one, not even in preview');
  const mixed = selectResettleSlots(slotSources({ unknownIntensity: 'hard' }));
  assert.deepEqual(mixed.slots.map((s) => s.rider_id), [R1]);
  assert.deepEqual(mixed.blocked, [{ rider_id: R2, reason: 'slot_not_unknown_tick' }]);
  const done = slotSources();
  done.ticks.find((t) => t.rider_id === R1 && t.game_day === 27).report.resettle_6490 = { status: 'applied' };
  assert.deepEqual(selectResettleSlots(done).blocked, [{ rider_id: R1, reason: 'already_resettled' }], 'a second run finds nothing new');
  const live = slotSources();
  live.settlements[0].missing_evidence = evidence(LIVE);
  assert.deepEqual(selectResettleSlots(live).blocked, [{ rider_id: R1, reason: 'evidence_not_a_cancelled_race' }], 'unknown race = manual review');
});

// The #6061 calculation input for the two riders, as loadCompensationInputs returns it.
function loadedInputs({ selections = [] } = {}) {
  const { slots } = selectResettleSlots(slotSources());
  const riderDates = slots.map(({ rider_id, team_id, season_id, tick_date, game_days }) => ({ rider_id, team_id, season_id, tick_date, game_days }));
  const ids = [R1, R2];
  const loaded = {
    ids, scope: { rider_ids: ids, team_ids: [T], season_ids: [S] },
    hashesBefore: Object.fromEntries(SOURCE_HASH_TABLES.map((t) => [t, 'a'.repeat(64)])),
    state: {
      asOf: '2026-12-05T10:00:00Z', through: DATE, work: workFromRiderDates(riderDates),
      riders: ids.map((id) => ({ id, team_id: T })), conditions: ids.map((id) => ({ rider_id: id, form: 60, fatigue: 30 })),
      ticks: [...ticksFor(R1), ...ticksFor(R2)], settlements: [], legacyReports: [], loads: [],
      plans: ids.map((id) => ({ rider_id: id, team_id: T, focus: 'climbing', intensity: 'normal' })), weekPlans: [], dateRosters: [], compensations: [],
    },
    fullRiders: ids.map((id) => ({ id, team_id: T, birthdate: '2008-06-01', potentiale: 4, primary_type: 'climber', secondary_type: 'puncheur', is_academy: true })),
    abilityRows: ids.map((id) => ({ rider_id: id, ...Object.fromEntries(VISIBLE_ABILITIES.map((k) => [k, 40])), ability_progress: {} })),
    seasons: [{ id: S, number: 7 }],
    teamContexts: { [T]: { staff: null, facilityTier: 0, programsOn: false } },
    stageBySlot: {}, boundBySlot: Object.fromEntries(selections.map((x) => [`${x.rider_id}:${S}:27`, true])),
    selections: selections.map((x) => ({ ...x, season_id: S, game_day: 27, team_id: T })),
  };
  return { loaded, slots };
}
const model = { dates: [DATE], xpByDate: { [DATE]: XP }, xpFromDate: '2026-11-22', capPerDateOn: true, curveB: null, developmentScoreB: null, raceCatchUp: null };
async function calculate(inputs) {
  const developmentContexts = buildDevelopmentContexts({ riderIds: inputs.ids, ticks: inputs.state.ticks, model });
  return calculateCompensation({ ...inputs, developmentContexts, managerTeamIds: [T] });
}

test('#6490 calculation: only race day 27 is computed, as a free pass from the opening condition', async () => {
  const { loaded, slots } = loadedInputs();
  const inputs = narrowInputsToSlots({ inputs: loaded, slots, cancelledRaceIds: [CANCELLED] });
  assert.equal(inputs.state.ticks.length, 8, 'the unknown ticks leave; the four real passes per rider stay');
  assert.ok(inputs.state.work.every((w) => w.follows_rider === false), 'own team date, not a late rider');
  const result = assertOnlyUnknownSlots(await calculate(inputs), slots);
  assert.deepEqual(result.blocked, []);
  assert.equal(result.summary.rider_days, 2);
  for (const plan of result.plans) {
    assert.deepEqual(plan.days.map((d) => [d.gameDay, d.kind]), [[27, 'free_slot']]);
    assert.deepEqual([plan.days[0].formBefore, plan.days[0].fatigueBefore], [OPENING.form, OPENING.fatigue], 'the date\'s opening condition, not today\'s');
    assert.equal(plan.perDay[0].model, 'xp');
    assert.ok(Object.values(plan.perDay[0].xp ?? {}).some((n) => n > 0), 'the pass develops the rider');
  }
});

test('#6490 calculation: a selection for the cancelled race does not bind; a live race does', async () => {
  const cancelled = loadedInputs({ selections: [{ rider_id: R1, race_id: CANCELLED }] });
  const free = narrowInputsToSlots({ inputs: cancelled.loaded, slots: cancelled.slots, cancelledRaceIds: [CANCELLED] });
  assert.equal(free.boundBySlot[`${R1}:${S}:27`], undefined);
  assert.deepEqual((await calculate(free)).plans.find((p) => p.rider_id === R1).days[0].kind, 'free_slot');
  const liveSel = loadedInputs({ selections: [{ rider_id: R1, race_id: CANCELLED }, { rider_id: R1, race_id: LIVE }] });
  const bound = narrowInputsToSlots({ inputs: liveSel.loaded, slots: liveSel.slots, cancelledRaceIds: [CANCELLED] });
  assert.equal(bound.boundBySlot[`${R1}:${S}:27`], true, 'a live race on the slot keeps it bound');
  await assert.rejects(async () => assertOnlyUnknownSlots(await calculate(bound), liveSel.slots), /not a free training pass/);
});

test('#6490 calculation: the date\'s real passes feed the pass (same rider, empty date gives a different bar)', async () => {
  const { loaded, slots } = loadedInputs();
  const withDate = await calculate(narrowInputsToSlots({ inputs: loaded, slots, cancelledRaceIds: [CANCELLED] }));
  const bare = narrowInputsToSlots({ inputs: loaded, slots, cancelledRaceIds: [CANCELLED] });
  bare.state = { ...bare.state, ticks: [] };
  const alone = await calculate(bare);
  const a = withDate.plans.find((p) => p.rider_id === R1).perDay[0];
  const b = alone.plans.find((p) => p.rider_id === R1).perDay[0];
  assert.notDeepEqual(a, b, 'the four real passes are part of the date the pass is computed in');
});

test('#6490 calculation refuses any slot other than the unknown one', () => {
  const plan = { rider_id: R1, season_id: S, days: [{ gameDay: 28, kind: 'free_slot' }] };
  assert.throws(() => assertOnlyUnknownSlots({ plans: [plan] }, [{ rider_id: R1, season_id: S, resettle_game_days: [27] }]), /outside the unknown slots/);
});

async function approvedFile() {
  const { loaded, slots } = loadedInputs();
  const inputs = narrowInputsToSlots({ inputs: loaded, slots, cancelledRaceIds: [CANCELLED] });
  const result = await calculate(inputs);
  return serializeApplyPayload(buildResettlePayload(result, { scope: inputs.scope, sourceHashes: inputs.hashesBefore, tickDate: DATE }));
}

test('#6490 payload: stamped for the resettlement writer, the same input gives the same file', async () => {
  const first = await approvedFile();
  const again = await approvedFile();
  assert.equal(first.sha256, again.sha256);
  const plan = JSON.parse(first.raw);
  assert.equal(plan.issue, 6490);
  assert.equal(plan.policy, 'current_plans_current_engine');
  assert.deepEqual(plan.case, { tick_date: DATE });
  assert.equal(plan.summary.rider_days, 2);
  assert.ok(plan.plans.every((p) => p.current_condition && p.expected_abilities && p.patch));
});

test('#6490 apply client: validates the exact file; writes only with --apply and the owner go', async () => {
  const { raw, sha256 } = await approvedFile();
  const now = '2026-12-05T10:00:00Z';
  assert.equal(validateResettleFile(raw, sha256, now).issue, 6490);
  assert.throws(() => validateResettleFile(raw, 'b'.repeat(64), now), /hash mismatch/);
  assert.throws(() => validateResettleFile(raw, sha256, '2026-12-04T12:00:00Z'), /closed cutoff/);
  const other = JSON.stringify({ ...JSON.parse(raw), issue: 6061 });
  assert.throws(() => validateResettleFile(other, createHash('sha256').update(other).digest('hex'), now), /Verified resettlement plan/);
  const bound = JSON.parse(raw); bound.plans[0].days[0].kind = 'bound_rest';
  const boundRaw = JSON.stringify(bound);
  assert.throws(() => validateResettleFile(boundRaw, createHash('sha256').update(boundRaw).digest('hex'), now), /free training slots/);

  assert.throws(() => parseResettleApplyArgs([`--plan=x`, `--approved-hash=${sha256}`, '--apply']), /owner-go/);
  assert.throws(() => parseResettleApplyArgs([`--plan=x`, `--approved-hash=${sha256}`, '--owner-go=6061-production']), /Unknown/);
  const calls = [];
  const supabase = { rpc: async (name, args) => { calls.push([name, args.p_approved_hash]); return { data: { already_applied: false, rider_days: 2 }, error: null }; } };
  assert.equal((await runResettlement({ supabase, raw, hash: sha256, now })).dry_run, true);
  assert.deepEqual(calls, [], 'no call without --apply');
  await assert.rejects(runResettlement({ supabase, raw, hash: sha256, now, apply: true }), /owner-go/);
  assert.deepEqual(await runResettlement({ supabase, raw, hash: sha256, now, apply: true, ownerGo: true }), { already_applied: false, rider_days: 2 });
  assert.deepEqual(calls, [['apply_training_resettlement_6490', sha256]]);
  const failing = { rpc: async () => ({ data: null, error: { message: 'Resettlement source changed (training_rider_ticks); repeat dry-run' } }) };
  await assert.rejects(runResettlement({ supabase: failing, raw, hash: sha256, now, apply: true, ownerGo: true }), /source changed \(training_rider_ticks\)/);
});

test('#6490 CLI and backup: the dry-run is read-only; the backup archives before anything changes', () => {
  assert.throws(() => parseResettleArgs(['--tick-date=2026-12-04', '--as-of=2026-12-05T10:00:00Z', '--apply']), /read-only/);
  assert.throws(() => parseResettleArgs(['--as-of=2026-12-05T10:00:00Z']), /tick-date/);
  assert.deepEqual(parseResettleArgs(['--tick-date=2026-12-04', '--print-backup-sql']), { tickDate: DATE, printBackup: true });
  assert.equal(parseResettleArgs(['--tick-date=2026-12-04', '--as-of=2026-12-05T10:00:00Z', '--preview-before-cancel']).preview, true);
  const sql = backupSql(DATE);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.backup_6490_resettle_20261204 AS/);
  for (const table of ['training_rider_ticks', 'training_condition_settlements', 'training_date_work', 'rider_derived_abilities', 'training_compensation_receipts']) {
    assert.match(sql, new RegExp(`'${table}'`), `${table} is archived`);
  }
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT|DROP|TRUNCATE)\b/i, 'the backup only copies');
  assert.match(sql, /REVOKE ALL ON public\.backup_6490_resettle_20261204 FROM PUBLIC, anon, authenticated/);
  assert.throws(() => backupSql('4/12'), /tick-date/);
});
