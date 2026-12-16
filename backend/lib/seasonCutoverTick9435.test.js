import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSeasonCutoverTick } from './seasonCutoverTick9435.js';

const planned = new Date('2026-12-26T17:00:00+01:00');
const at = time => new Date(`2026-12-26T${time}:00+01:00`);

function setup({ enabled = true, start = planned, result = { status: 'published' }, blockers = [] } = {}) {
  const state = { now: at('17:00'), advanced: 0, reports: [], result, blockers, start };
  const tick = createSeasonCutoverTick({
    isEnabled: async () => enabled, readPlannedAt: async () => state.start, clock: () => state.now,
    advance: async () => { state.advanced += 1; return typeof state.result === 'function' ? state.result() : state.result; },
    listBlockers: async () => { if (state.listError) throw state.listError; return state.blockers; }, report: async alarm => { state.reports.push(alarm); },
  });
  return { state, tick };
}

test('#9435: nothing runs while the switch is off, or before 17:00', async () => {
  const off = setup({ enabled: false });
  await off.tick();
  assert.equal(off.state.advanced, 0);
  const { state, tick } = setup();
  state.now = at('16:59');
  await tick();
  assert.equal(state.advanced, 0);
  state.now = at('17:00');
  assert.deepEqual(await tick(), { status: 'published' });
  assert.equal(state.reports.filter(({ ok }) => !ok).length, 0);
});

test('#9435: the check is sent once at 16:45 and once at 16:55 and lists what is open', async () => {
  const { state, tick } = setup({ blockers: [{ reason: 'auctions', detail: 'Åbne auktioner: 2' }] });
  for (const time of ['16:44', '16:45', '16:46', '16:54']) { state.now = at(time); await tick(); }
  assert.equal(state.reports.length, 1);
  assert.match(state.reports[0].detail, /Åbne auktioner: 2/);
  state.blockers = [];
  for (const time of ['16:55', '16:59']) { state.now = at(time); await tick(); }
  assert.equal(state.reports.length, 2);
  assert.equal(state.reports[1].ok, true);
});

test('#9435: a check that cannot be made is reported, and sent as soon as it works', async () => {
  const { state, tick } = setup();
  state.now = at('16:45');
  state.blockers = null;
  state.listError = new Error('timeout');
  await tick();
  assert.match(state.reports[0].title, /ikke gennemføres/);
  assert.equal(state.reports[0].ok ?? false, false);
  state.listError = null;
  state.blockers = [];
  await tick();
  assert.equal(state.reports[1].ok, true);
});

test('#9435: a run stuck in another process raises an alarm after five minutes', async () => {
  const { state, tick } = setup({ result: { status: 'busy' } });
  for (const time of ['17:00', '17:04']) { state.now = at(time); await tick(); }
  assert.equal(state.reports.length, 0);
  state.now = at('17:05');
  await tick();
  assert.equal(state.reports[0].key, 'busy');
  state.result = { status: 'waiting', code: 'season_cutover_not_due' };
  await tick();
  state.result = { status: 'busy' };
  await tick();
  assert.equal(state.reports.length, 1);
});

test('#9435: the owner is told once when the new season has opened, also after an admin run', async () => {
  for (const status of ['published', 'already_published']) {
    const { state, tick } = setup({ result: { status } });
    await tick();
    await tick();
    assert.deepEqual(state.reports.map(({ ok, title }) => [ok, title]), [[true, 'Sæsonskiftet er gennemført']]);
  }
  const old = setup({ start: new Date('2026-11-28T16:00:00Z'), result: { status: 'already_published' } });
  await old.tick();
  assert.equal(old.state.reports.length, 0);
});

test('#9435: waiting after 17:00 raises an alarm with the reason', async () => {
  const { state, tick } = setup({ result: { status: 'waiting', code: 'season_end_incomplete', detail: 'Åbne auktioner: 1', blockers: ['auctions'] } });
  await tick();
  assert.equal(state.reports[0].detail, 'Åbne auktioner: 1');
  assert.match(state.reports[0].key, /auctions/);
  state.result = { status: 'waiting' };
  await tick();
  assert.equal(state.reports.length, 2);
});

test('#9435: ordinary days are silent, a wrong start time is not', async () => {
  const { state, tick } = setup({ start: new Date('2026-11-28T14:30:00Z'), result: { status: 'waiting' } });
  await tick();
  assert.equal(state.reports.length, 0);
  state.result = { status: 'waiting', code: 'season_cutover_not_due', detail: 'x' };
  await tick();
  assert.equal(state.reports.length, 0);
  state.result = { status: 'waiting', code: 'season_cutover_time_invalid', detail: 'forkert dag' };
  await tick();
  assert.equal(state.reports[0].detail, 'forkert dag');
});

test('#9435: two runs never overlap, and a failed run is reported and tried again', async () => {
  let finish;
  const { state, tick } = setup({ result: () => new Promise(resolve => { finish = resolve; }) });
  const first = tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await tick(), { skipped: 'running' });
  finish({ status: 'published' });
  await first;
  state.result = () => { throw Object.assign(new Error('connection lost'), { code: 'X' }); };
  assert.deepEqual(await tick(), { failed: true });
  assert.match(state.reports.at(-1).detail, /connection lost/);
  state.result = { status: 'published' };
  assert.deepEqual(await tick(), { status: 'published' });
  assert.equal(state.advanced, 3);
});

test('#9435: the cutover has its own job and no longer hangs on the training sweep', () => {
  const cron = readFileSync(new URL('../cron.js', import.meta.url), 'utf8');
  const sweep = cron.slice(cron.indexOf('async function runTrainingDayCloseCron()'), cron.indexOf('// ─── Sæsonskiftet (#9302, #9435)'));
  assert.ok(sweep.length > 500);
  assert.doesNotMatch(sweep, /advanceSeasonCutover/);
  assert.match(cron, /trackedTick\("season cutover", runSeasonCutoverCron\),\s*\{ periodMs: 60 \* 1000/);
});
