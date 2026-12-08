import test from 'node:test';
import assert from 'node:assert/strict';
import { publishReadySeasonCutover } from './seasonCutover9302.js';

const now = new Date('2026-12-27T14:00:00Z');
const season = { id: 's7', number: 7, start_date: '2026-12-27' };

test('S22/S23 #9302: scheduled and admin calls share the calendar gate and atomic publication', async () => {
  const calls = [];
  const supabase = { async rpc(name, args) {
    assert.equal(name, 'publish_ready_season_cutover');
    calls.push(args);
    const data = args.p_check_only
      ? { status: 'ready', from_season_id: 's6', to_season: season }
      : { status: 'published', from_season_id: 's6', to_season_id: 's7' };
    return { data };
  } };
  const expected = { p_from_season_id: 's6', p_to_season_id: 's7', p_now: now.toISOString() };
  const validateCalendar = async options => {
    assert.deepEqual(options, { supabase, season });
    calls.push('validated');
  };
  assert.equal((await publishReadySeasonCutover({ supabase, now, validateCalendar })).status, 'published');
  assert.equal((await publishReadySeasonCutover({
    supabase, now, fromSeasonId: 's6', toSeasonId: 's7', validateCalendar,
  })).status, 'published');
  assert.deepEqual(calls, [
    { ...expected, p_from_season_id: null, p_to_season_id: null, p_check_only: true },
    'validated',
    { ...expected, p_check_only: false },
    { ...expected, p_check_only: true },
    'validated',
    { ...expected, p_check_only: false },
  ]);
});

test('S22 #9302: invalid saved calendar fails before the publication write', async () => {
  const supabase = { async rpc(_name, args) {
    assert.equal(args.p_check_only, true);
    return { data: { status: 'ready', from_season_id: 's6', to_season: season } };
  } };
  const invalid = Object.assign(new Error('Invalid calendar'), { code: 'training_calendar_invalid' });
  await assert.rejects(publishReadySeasonCutover({
    supabase, now, validateCalendar: async () => { throw invalid; },
  }), { code: invalid.code });
});

test('S22 #9302: incomplete proof is retryable without falling back to legacy writes', async () => {
  const supabase = { async rpc(_name, args) {
    assert.equal(args.p_check_only, true);
    return { data: { status: 'waiting' } };
  } };
  assert.deepEqual(await publishReadySeasonCutover({ supabase, now }), { status: 'waiting' });
  await assert.rejects(publishReadySeasonCutover({
    supabase: { async rpc() { return { error: { code: 'PGRST202', message: 'publication RPC missing' } }; } },
    now, fromSeasonId: 's6',
  }), { code: 'PGRST202' });
});
