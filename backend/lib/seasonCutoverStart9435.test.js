import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSeasonCutoverDue, CUTOVER_NOT_DUE, CUTOVER_TIME_INVALID, CUTOVER_WAITING_CODES, listSeasonCutoverBlockers, readPlannedCutoverAt } from './seasonCutoverStart9435.js';
import { withSeasonCutoverWorker } from './seasonCutoverWorker9302.js';

const START = '2026-12-26T17:00:00+01:00';
const fromSeason = { id: 's6', number: 6 };
const toSeason = { id: 's7', number: 7 };

/** Small query fake: applies the filters, so a wrong filter gives a wrong answer. */
function fakeDb({ planned = START, plannedError = null, tables = {}, receipt = null, cutoverState = null } = {}) {
  const calls = [];
  const data = {
    app_config: planned == null ? [] : [{ key: 'season_transition_planned_at', value: planned }],
    races: [{ id: 'r1', season_id: 's6', status: 'completed', league_division_id: 'd1' }],
    race_stage_schedule: [{ id: 'st1', race_id: 'r1', scheduled_at: '2026-12-26T14:00:00Z', stage_number: 1, races: { season_id: 's6' } }],
    race_results: [], riders: [], auctions: [], sale_escrows: [], pending_rider_releases: [],
    training_date_work: [], teams: [{ id: 't1', is_ai: false }, { id: 'ai', is_ai: true }],
    league_divisions: [{ id: 'd1' }],
    ...tables,
  };
  return { calls, async rpc(name) {
    calls.push(name);
    if (name === 'read_season_cutover_preparation') return { data: receipt, error: null };
    // #9704: null = the migration has not been applied yet.
    if (name === 'training_cutover_state') return cutoverState ? { data: cutoverState, error: null } : { data: null, error: { code: 'PGRST202', message: 'function not found' } };
    if (name === 'claim_season_cutover') return { data: { status: 'busy' }, error: null };
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  }, from(table) {
    calls.push(table);
    let rows = [...(data[table] ?? [])];
    let head = false;
    const get = (row, column) => column.split('.').reduce((value, key) => value?.[key], row);
    const q = {
      select(_columns, options) { head = options?.head === true; return q; },
      eq(c, v) { rows = rows.filter(row => get(row, c) === undefined || get(row, c) === v); return q; },
      neq(c, v) { rows = rows.filter(row => row[c] !== v); return q; },
      lt(c, v) { rows = rows.filter(row => row[c] < v); return q; },
      in(c, v) { rows = rows.filter(row => v.includes(row[c])); return q; },
      is(c, v) { rows = rows.filter(row => (row[c] ?? null) === v); return q; },
      not(c, op) {
        assert.equal(op, 'is');
        rows = rows.filter(row => row[c] != null);
        return q;
      },
      order() { return q; }, limit(n) { rows = rows.slice(0, n); return q; },
      range(a, b) { rows = rows.slice(a, b + 1); return q; },
      async maybeSingle() { return table === 'app_config' && plannedError ? { data: null, error: plannedError } : { data: rows[0] ?? null, error: null }; },
      then(resolve, reject) { return Promise.resolve(head ? { count: rows.length, data: null, error: null } : { data: rows, error: null }).then(resolve, reject); },
    };
    return q;
  } };
}

const due = (options, at) => assertSeasonCutoverDue({ supabase: fakeDb(options), fromSeason, now: new Date(at) });

test('#9435: the cutover cannot start at 16:59 and can from 17:00 Danish time', async () => {
  await assert.rejects(due({}, '2026-12-26T16:59:59+01:00'), { code: CUTOVER_NOT_DUE });
  assert.equal((await due({}, START)).toISOString(), '2026-12-26T16:00:00.000Z');
  await due({}, '2026-12-26T23:30:00+01:00');
});

test('#9435: a stored time before 17:00 on the right day still starts at 17:00', async () => {
  for (const planned of ['2026-12-26T14:30:00.000Z', '2026-12-26']) {
    await assert.rejects(due({ planned }, '2026-12-26T16:59:59+01:00'), { code: CUTOVER_NOT_DUE }, planned);
    assert.equal((await due({ planned }, START)).toISOString(), '2026-12-26T16:00:00.000Z');
  }
  assert.equal((await due({ planned: '2026-12-26T18:00:00+01:00' }, '2026-12-26T18:00:00+01:00')).toISOString(), '2026-12-26T17:00:00.000Z');
});

test('#9435: money held from a sale also stops a cutover that is being resumed', async () => {
  const supabase = fakeDb({ receipt: { from_season_id: 's6' }, tables: { sale_escrows: [{ id: 'e', status: 'held' }] } });
  await assert.rejects(runWorker(supabase, START), { code: 'held_sale_escrows' });
  assert.ok(!supabase.calls.includes('claim_season_cutover'));
});

test('#9435: a missing, unreadable or outdated start time never opens the gate', async () => {
  for (const planned of [null, '', 'lørdag kl. 17', 17, '2026-11-28T14:30:00.000Z', '2026-12-27T17:00:00+01:00']) {
    await assert.rejects(due({ planned }, '2026-12-26T18:00:00+01:00'), { code: CUTOVER_TIME_INVALID }, String(planned));
  }
  await assert.rejects(due({ plannedError: { message: 'timeout' } }, '2026-12-26T18:00:00+01:00'), /timeout/);
  assert.equal(await readPlannedCutoverAt(fakeDb({ planned: null })), null);
  assert.ok(CUTOVER_WAITING_CODES.includes(CUTOVER_NOT_DUE) && CUTOVER_WAITING_CODES.includes(CUTOVER_TIME_INVALID));
});

test('#9435: the list names every open item, and is empty when all is closed', async () => {
  assert.deepEqual(await listSeasonCutoverBlockers({ supabase: fakeDb(), fromSeason, now: new Date(START) }), []);
  const supabase = fakeDb({ tables: {
    auctions: [{ id: 'a1', status: 'active' }, { id: 'a2', status: 'extended' }, { id: 'a3', status: 'completed' }],
    riders: [{ id: 'x', pending_team_id: 't1' }, { id: 'y', pending_team_id: null }],
    pending_rider_releases: [{ id: 'p', status: 'pending' }],
    sale_escrows: [{ id: 'e', status: 'held' }],
    training_date_work: [
      { season_id: 's6', team_id: 't1', tick_date: '2026-12-25', status: 'partial' },
      { season_id: 's6', team_id: 't1', tick_date: '2026-12-04', status: 'needs_reconciliation' },
      { season_id: 's6', team_id: 'ai', tick_date: '2026-12-24', status: 'pending' },
      { season_id: 's6', team_id: 't1', tick_date: '2026-12-26', status: 'pending' },
    ],
  } });
  const blockers = await listSeasonCutoverBlockers({ supabase, fromSeason, now: new Date(START) });
  assert.deepEqual(blockers.map(({ reason }) => reason),
    ['held_sales', 'auctions', 'pending_transfers', 'pending_releases', 'earlier_training_dates', 'final_training']);
  assert.match(blockers[1].detail, /: 2$/);
  assert.match(blockers[4].detail, /: 1$/);
  assert.equal(blockers[0].code, 'held_sale_escrows');
});

const openTraining = [
  { season_id: 's6', team_id: 't1', tick_date: '2026-12-25', status: 'partial' },
  { season_id: 's6', team_id: 't1', tick_date: '2026-12-26', status: 'pending' },
];

test('#9704: open training holds the cutover back only until the migration is applied', async () => {
  const list = cutoverState => listSeasonCutoverBlockers({
    supabase: fakeDb({ cutoverState, tables: { training_date_work: openTraining } }), fromSeason, now: new Date(START) });
  assert.deepEqual((await list(null)).map(({ reason }) => reason), ['earlier_training_dates', 'final_training']);
  assert.deepEqual(await list({ supported: true }), [], 'players decide when they train; the cutover does not wait');
});

test('#9704: with the migration the worker reaches its claim although training is open', async () => {
  const supabase = fakeDb({ cutoverState: { supported: true }, tables: { training_date_work: openTraining } });
  assert.deepEqual(await withSeasonCutoverWorker({ supabase, fromSeason, toSeason: { ...toSeason, status: 'upcoming', start_date: '2026-12-27' },
    now: new Date(START), clock: () => new Date(START), work: async () => assert.fail('no work') }), { status: 'busy' });
  assert.ok(supabase.calls.includes('claim_season_cutover'));
});

test('#9704: an unreadable cutover state stops the cutover instead of guessing', async () => {
  const supabase = fakeDb();
  const rpc = supabase.rpc;
  supabase.rpc = async name => name === 'training_cutover_state' ? { data: null, error: { code: '57014', message: 'timeout' } } : rpc(name);
  await assert.rejects(listSeasonCutoverBlockers({ supabase, fromSeason, now: new Date(START) }), /training cutover state: timeout/);
});

const runWorker = (supabase, at) => withSeasonCutoverWorker({
  supabase, fromSeason, toSeason, now: new Date(at), clock: () => new Date(at), work: async () => assert.fail('no work'),
});

test('#9435: the worker itself holds the gate, so admin buttons cannot pass it, and it writes nothing', async () => {
  const supabase = fakeDb();
  await assert.rejects(runWorker(supabase, '2026-12-26T16:59:00+01:00'), { code: CUTOVER_NOT_DUE });
  assert.ok(!supabase.calls.includes('claim_season_cutover'));
  assert.ok(!supabase.calls.includes('seasons'));
});

test('#9435: an open auction at 17:00 makes the worker wait and say why', async () => {
  const supabase = fakeDb({ tables: { auctions: [{ id: 'a1', status: 'active' }] } });
  await assert.rejects(runWorker(supabase, START), error => {
    assert.equal(error.code, 'season_end_incomplete');
    assert.deepEqual(error.blockers, ['auctions']);
    return true;
  });
});

test('#9435: a cutover that has started resumes without asking for the start time again', async () => {
  const supabase = fakeDb({ planned: null, receipt: { from_season_id: 's6' } });
  assert.deepEqual(await runWorker(supabase, '2026-12-26T16:00:00+01:00'), { status: 'busy' });
  assert.ok(!supabase.calls.includes('app_config'));
});
