// #9704: "Train now" while the season cutover runs, and just after it opened the new season.
// The database side (the lock itself, the settlement) is in cutoverTraining9704.pglite.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrainNowRouter } from '../routes/trainNow.js';
import { loadTrainNowStatus, runTrainNow } from './trainNow.js';

const TEAM = { id: 'team-a', league_division_id: 1 };
const SEASON = { id: 's6', number: 6 };
const NOW = new Date('2026-12-26T16:05:00Z');

/** Answers every read with the rows of its table; the only filter the tests need is the switch's key. */
function client(tables = {}) {
  const writes = [];
  const rows = { app_config: ['training_train_now', 'training_condition_per_date', 'training_tick_per_race_day'].map(key => ({ key, value: 'on' })), ...tables };
  const from = table => {
    let key = null;
    const read = () => (rows[table] ?? []).filter(row => key === null || row.key === key);
    const query = new Proxy({}, { get: (_target, name) => {
      if (name === 'then') return (ok, fail) => Promise.resolve({ data: read(), error: null }).then(ok, fail);
      if (name === 'maybeSingle' || name === 'single') return async () => ({ data: read()[0] ?? null, error: null });
      if (name === 'eq') return (column, value) => { if (column === 'key') key = value; return query; };
      return (...args) => { if (['insert', 'upsert', 'update', 'delete'].includes(name)) writes.push([table, name, args]); return query; };
    } });
    return query;
  };
  return { from, writes, rpc: async () => ({ data: [], error: null }) };
}

test('#9704 status: training is closed and the page is told which season opens', async () => {
  const supabase = client();
  const open = await loadTrainNowStatus({ supabase, team: TEAM, seasonId: SEASON.id, now: NOW });
  assert.deepEqual([open.available, open.reason, 'openingSeason' in open], [true, null, false]);
  const closed = await loadTrainNowStatus({ supabase, team: TEAM, seasonId: SEASON.id, now: NOW, openingSeasonNumber: 7 });
  assert.deepEqual([closed.enabled, closed.available, closed.reason, closed.openingSeason], [true, false, 'season_opening', 7]);
});

test('#9704 status: a date that is already settled or locked keeps saying so', async () => {
  const settled = client({ training_date_work: [{ status: 'complete' }] });
  const status = await loadTrainNowStatus({ supabase: settled, team: TEAM, seasonId: SEASON.id, now: NOW, openingSeasonNumber: 7 });
  assert.deepEqual([status.reason, status.settled, 'openingSeason' in status], ['date_settled', true, false]);
});

test('#9704 press: refused while the cutover runs, before anything is read or written', async () => {
  const supabase = client();
  const refuse = async () => { throw new Error('must not be reached'); };
  const result = await runTrainNow({ supabase, team: TEAM, season: SEASON, now: NOW, openingSeasonNumber: 7,
    loadDaySpans: refuse, loadContext: refuse, registerWork: refuse, runDay: refuse, logger: null });
  assert.deepEqual(result, { status: 409, body: { error: 'season_opening', openingSeason: 7 } });
  assert.deepEqual(supabase.writes, []);
});

test('#9704 press: the cutover starts during the press, and the database refuses the write', async () => {
  const press = message => runTrainNow({ supabase: client(), team: TEAM, season: SEASON, now: NOW, logger: null,
    loadDaySpans: async () => new Map(), loadContext: async () => { throw new Error(message); } });
  assert.deepEqual(await press('Training is waiting for season publication'), { status: 409, body: { error: 'season_opening', openingSeason: 7 } });
  // Any other failure is still a failure.
  await assert.rejects(press('connection lost'), /connection lost/);
});

test('#9704 press: a rider created after the cutover is not part of the old season\'s final date', async () => {
  const riders = [{ id: 'old', created_at: '2026-11-01T10:00:00Z' }, { id: 'new', created_at: '2026-12-26T16:01:00Z' }].map(row => ({ ...row, team_id: TEAM.id }));
  const registered = async rosterCutoff => {
    let ids = null;
    await assert.rejects(runTrainNow({ supabase: client(), team: TEAM, season: SEASON, now: NOW, logger: null, loadShortRaces: async () => [],
      ...(rosterCutoff ? { rosterCutoff, planSeasonId: 's7' } : {}), loadDaySpans: async () => new Map(),
      loadContext: async () => ({ riders, teams: [TEAM], gameDaysByDivision: new Map([[1, [135]]]) }),
      registerWork: async ({ riderIds }) => { ids = riderIds; throw new Error('stop here'); } }), /stop here/);
    return ids;
  };
  assert.deepEqual(await registered(new Date('2026-12-26T16:00:00Z')), ['old']);
  assert.deepEqual(await registered(null), ['old', 'new'], 'any other day: as before');
});

/** Runs one route handler without a server. */
async function call(router, method) {
  const { route } = router.stack.find(layer => layer.route?.methods[method]);
  const response = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await route.stack.at(-1).handle({ team: TEAM, body: {} }, response);
  return response;
}

test('#9704 route: the panel and the press use the same season, division and plans', async () => {
  const seen = [];
  const oldTeam = { ...TEAM, league_division_id: 2 };
  const router = createTrainNowRouter({
    supabase: {}, requireAuth: () => {}, isViewerBetaTester: async () => false, loadDaySpans: async () => new Map(), clock: () => NOW,
    loadActiveSeason: async () => ({ id: 's7', number: 7 }),
    resolveSeason: async ({ activeSeason, team, now }) => {
      assert.deepEqual([activeSeason.id, team, now], ['s7', TEAM, NOW]);
      return { season: SEASON, team: oldTeam, planSeasonId: 's7', rosterCutoff: NOW };
    },
    status: async args => { seen.push(args); return { enabled: true }; },
    run: async args => { seen.push(args); return { status: 200, body: {} }; },
  });
  assert.equal((await call(router, 'get')).code, 200);
  assert.equal((await call(router, 'post')).code, 200);
  assert.deepEqual([seen[0].seasonId, seen[0].team, seen[0].now], ['s6', oldTeam, NOW]);
  assert.deepEqual([seen[1].season, seen[1].team, seen[1].now, seen[1].planSeasonId, seen[1].rosterCutoff], [SEASON, oldTeam, NOW, 's7', NOW]);
});

test('#9704 route: an unreadable cutover state stops the press instead of guessing', async () => {
  const errors = [];
  let pressed = false;
  const router = createTrainNowRouter({
    supabase: {}, requireAuth: () => {}, isViewerBetaTester: async () => false, loadDaySpans: async () => new Map(), clock: () => NOW,
    loadActiveSeason: async () => SEASON, resolveSeason: async () => { throw new Error('timeout'); },
    captureExceptionFn: error => errors.push(error.message), run: async () => { pressed = true; },
  });
  const response = await call(router, 'post');
  assert.deepEqual([response.code, response.body, errors, pressed], [500, { error: 'train_now_failed' }, ['timeout'], false]);
});
