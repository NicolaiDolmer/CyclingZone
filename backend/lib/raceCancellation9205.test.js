// #9205 / #6490: et løb uden felt ved første start aflyses varigt, og træningen
// venter ikke på bevis fra det. Prod 4/12: fem junior-OWT-løb (etape 1, spildag 27)
// fik 0 tilmeldte, fejlede "No start list" hvert minut, og 100 juniorers træningspas
// stod i kø som "manglende bevis".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cancelRaceWithoutField, cancelEmptyRaceAtStart, buildRaceCancelledNotification,
  teamsInRacePool, isRaceCancelled,
} from './raceCancellation.js';
import { resolveTrainingDateReadiness, isMissingCancelledAtSelect, loadTrainingDateRaces } from './trainingDateReadiness.js';

// AGENTS rule 16: every call gets a fixed clock, never the wall-clock default.
const NOW = new Date('2026-12-04T14:21:00Z');

const rpcClient = (response) => {
  const calls = [];
  return { calls, rpc: async (name, args) => { calls.push({ name, args }); return response; } };
};

test('cancelRaceWithoutField: reads the RPC outcome; only a cancellation counts', async () => {
  const now = new Date('2026-12-04T14:21:00Z');
  const accepted = rpcClient({ data: 'cancelled', error: null });
  assert.equal(await cancelRaceWithoutField({ supabase: accepted, race: { id: 'r1' }, now }), 'cancelled');
  assert.deepEqual(accepted.calls, [{ name: 'cancel_race_without_field', args: { p_race_id: 'r1', p_now: now.toISOString() } }]);
  assert.equal(await cancelRaceWithoutField({ supabase: rpcClient({ data: 'already_cancelled', error: null }), race: { id: 'r1' }, now }), 'already_cancelled');
  assert.equal(await cancelRaceWithoutField({ supabase: rpcClient({ data: 'refused', error: null }), race: { id: 'r1' }, now }), null);
  assert.equal(await cancelRaceWithoutField({ supabase: rpcClient({ data: null, error: null }), race: { id: 'r1' }, now }), null);
});

test('cancelRaceWithoutField: before the migration (function missing) it changes nothing', async () => {
  for (const code of ['PGRST202', '42883']) {
    assert.equal(await cancelRaceWithoutField({ supabase: rpcClient({ data: null, error: { code, message: 'missing' } }), race: { id: 'r1' }, now: NOW }), null);
  }
});

test('cancelRaceWithoutField: any other RPC error is thrown, never read as cancelled', async () => {
  await assert.rejects(
    cancelRaceWithoutField({ supabase: rpcClient({ data: null, error: { code: '57014', message: 'timeout' } }), race: { id: 'r1' }, now: NOW }),
    /cancel_race_without_field: timeout/,
  );
});

test('cancelEmptyRaceAtStart: notifies after a cancellation; a notice error never undoes it', async () => {
  const race = { id: 'r1', name: 'Junior race' };
  let notified = 0;
  assert.equal(await cancelEmptyRaceAtStart({ supabase: {}, race, now: NOW, cancel: async () => 'cancelled', notifyCancelled: async () => { notified++; } }), true);
  assert.equal(notified, 1);
  assert.equal(await cancelEmptyRaceAtStart({ supabase: {}, race, now: NOW, cancel: async () => true, notifyCancelled: async () => { throw new Error('mail down'); } }), true);
  notified = 0;
  assert.equal(await cancelEmptyRaceAtStart({ supabase: {}, race, now: NOW, cancel: async () => null, notifyCancelled: async () => { notified++; } }), false);
  assert.equal(notified, 0, 'no notice when the race was not cancelled');
});

test('cancelEmptyRaceAtStart: a repeat call on an already cancelled race sends no second notice', async () => {
  const race = { id: 'r1', name: 'Junior race' };
  let notified = 0;
  assert.equal(await cancelEmptyRaceAtStart({ supabase: {}, race, now: NOW, cancel: async () => 'already_cancelled', notifyCancelled: async () => { notified++; } }), true);
  assert.equal(notified, 0);
});

test('cancelEmptyRaceAtStart: every cancellation clears the cached race calendar', async () => {
  const race = { id: 'r1', name: 'Junior race' };
  for (const outcome of ['cancelled', 'already_cancelled']) {
    const cleared = [];
    await cancelEmptyRaceAtStart({ supabase: {}, race, now: NOW, cancel: async () => outcome, notifyCancelled: async () => {}, invalidate: (ns) => cleared.push(ns) });
    assert.deepEqual(cleared, ['calendar'], outcome);
  }
  const cleared = [];
  await cancelEmptyRaceAtStart({ supabase: {}, race, now: NOW, cancel: async () => null, invalidate: (ns) => cleared.push(ns) });
  assert.deepEqual(cleared, [], 'nothing to clear when the race was not cancelled');
});

test('notice carries i18n codes, EN fallback and the race id', () => {
  const n = buildRaceCancelledNotification({ raceId: 'r1', raceName: 'Junior race' });
  assert.equal(n.title, 'Race cancelled');
  assert.match(n.message, /^Junior race was cancelled: no team was able to start\./);
  assert.equal(n.relatedId, 'r1');
  assert.equal(n.metadata.titleCode, 'notif.raceCancelledNoField.title');
  assert.equal(n.metadata.messageCode, 'notif.raceCancelledNoField.message');
  assert.deepEqual(n.metadata.messageParams, { race: 'Junior race' });
});

test('notice goes to human teams in the race squad pool only', () => {
  const teams = [
    { id: 'h1', is_ai: false, league_division_id: 's1', junior_league_division_id: 'j1' },
    { id: 'h2', is_ai: false, league_division_id: 's1', junior_league_division_id: 'j2' },
    { id: 'ai', is_ai: true, league_division_id: 's1', junior_league_division_id: 'j1' },
    { id: 'h3', is_ai: false, league_division_id: 'j1', junior_league_division_id: null },
  ];
  assert.deepEqual(teamsInRacePool({ squad: 'junior', league_division_id: 'j1' }, teams), ['h1']);
  assert.deepEqual(teamsInRacePool({ squad: 'junior', league_division_id: null }, teams), []);
});

// Prod-formen 4/12: ingen startliste, ingen tilmeldte, autopick-kandidater fra
// menneskehold, fristen er passeret.
function emptyRaceDate({ cancelled }) {
  return {
    tickDate: '2026-12-04', now: new Date('2026-12-05T01:00:00Z'), riderIds: ['junior-a', 'junior-b'],
    stages: [{ race_id: 'owt', stage_number: 1, game_day: 27 }],
    races: [{ id: 'owt', race_type: 'stage_race', stages_completed: 0, finalize_state: null, cancelled_at: cancelled ? '2026-12-04T14:20:30Z' : null }],
    runs: [], entries: [], results: [], incidents: [], loads: [],
    candidateRiderIdsByRace: new Map([['owt', ['junior-a', 'junior-b']]]),
  };
}

test('#6490 root cause: an unheld race without a cancellation still holds its candidates as missing evidence', () => {
  const result = resolveTrainingDateReadiness(emptyRaceDate({ cancelled: false }));
  assert.deepEqual(Object.keys(result.unresolvedSlotsByRider).sort(), ['junior-a', 'junior-b']);
});

test('#9205: a cancelled race is never an activity, so no rider waits for its evidence', () => {
  const result = resolveTrainingDateReadiness(emptyRaceDate({ cancelled: true }));
  assert.deepEqual(result.unresolvedSlotsByRider, {});
  assert.deepEqual(result.eligibleRiderIds, ['junior-a', 'junior-b']);
});

test('#9205: a cancelled race also releases real selections and frozen reservations', () => {
  const input = emptyRaceDate({ cancelled: true });
  input.entries = [{ race_id: 'owt', rider_id: 'junior-a', team_id: 't' }];
  input.frozenEntries = [{ rider_id: 'junior-b', slots: [{ raceId: 'owt', stageNumber: 1 }] }];
  assert.deepEqual(resolveTrainingDateReadiness(input).unresolvedSlotsByRider, {});
});

test('isRaceCancelled reads cancelled_at only', () => {
  assert.equal(isRaceCancelled({ cancelled_at: '2026-12-04T14:20:30Z' }), true);
  assert.equal(isRaceCancelled({ status: 'completed', cancelled_at: null }), false);
  assert.equal(isRaceCancelled(undefined), false);
});

test('deploy window: races.cancelled_at missing falls back to the old select', async () => {
  assert.equal(isMissingCancelledAtSelect({ code: '42703', message: 'column races.cancelled_at does not exist' }), true);
  assert.equal(isMissingCancelledAtSelect({ code: '42703', message: 'column races.other does not exist' }), false);
  const selects = [];
  const supabase = {
    from: () => {
      let cols = '';
      const q = {
        select(c) { cols = c; selects.push(c); return q; }, eq() { return q; }, order() { return q; },
        range() {
          return Promise.resolve(cols.includes('cancelled_at')
            ? { data: null, error: { code: '42703', message: 'column races.cancelled_at does not exist' } }
            : { data: [{ id: 'r' }], error: null });
        },
      };
      return q;
    },
  };
  const original = console.warn; console.warn = () => {};
  try {
    assert.deepEqual(await loadTrainingDateRaces(supabase, 'season'), [{ id: 'r' }]);
  } finally { console.warn = original; }
  assert.equal(selects.length, 2);
  assert.ok(!selects[1].includes('cancelled_at'));
});
