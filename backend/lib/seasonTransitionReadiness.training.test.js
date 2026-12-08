import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { PGlite } = await import(process.env.CZ_READINESS_PGLITE_MODULE || '@electric-sql/pglite');
import * as readiness from './seasonTransitionReadiness.js';
import { SUNDAY_TRANSITION_FROM_SEASON } from './calendarStartDate.js';

process.env.SUPABASE_URL ??= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY ??= 'test-service-key';
const { assertSeasonOverflowCapacity } = await import('./economyEngine.js');

const now = new Date('2026-10-25T19:00:00Z'); // 20:00 Copenhagen, after DST.
const season = { id: 's4', number: 4, end_date: null };
let db;
// Actual local PostgreSQL predicates and pagination, exposed through the read-only
// subset of the Supabase builder used by this gate. No network or credentials.
function client(failTable = null) {
  return { from(table) {
    const filters = [], params = [], orders = [];
    let columns = '*', rowLimit = null;
    const run = async (from = 0, to = null) => {
      if (table === failTable) return { data: null, error: { message: 'fixture read failure' } };
      const calendar = table === 'race_stage_schedule';
      const projection = calendar ? 'scheduled_at' : columns;
      const relation = calendar ? 'race_stage_schedule JOIN races ON races.id = race_stage_schedule.race_id' : table;
      const count = to === null ? rowLimit : to - from + 1;
      const result = await db.query(`SELECT ${projection} FROM ${relation}${filters.length ? ` WHERE ${filters.join(' AND ')}` : ''}${orders.length ? ` ORDER BY ${orders.join(',')}` : ''}${count === null ? '' : ` LIMIT ${count}`} OFFSET ${from}`, params);
      return { data: result.rows, error: null };
    };
    const bind = value => { params.push(value); return `$${params.length}`; };
    const chain = {
      select(value) { columns = value; return chain; },
      eq(key, value) { filters.push(`${key} = ${bind(value)}`); return chain; },
      in(key, values) { filters.push(`${key} = ANY(${bind(values)}::text[])`); return chain; },
      is(key, value) { assert.equal(value, null); filters.push(`${key} IS NULL`); return chain; },
      not(key, op, value) { assert.equal(op, 'is'); assert.equal(value, null); filters.push(`${key} IS NOT NULL`); return chain; },
      order(key, { ascending = true } = {}) { orders.push(`${key} ${ascending ? 'ASC' : 'DESC'}`); return chain; },
      limit(count) { rowLimit = count; return chain; },
      then(resolve, reject) { return run().then(resolve, reject); },
      range(from, to) { return run(from, to); },
      maybeSingle() { return run().then(r => ({ data: r.data?.[0] ?? null, error: r.error })); },
    };
    return chain;
  } };
}
before(async () => {
  db = new PGlite();
  const version = (await db.query('SHOW server_version')).rows[0].server_version;
  assert.match(version, /^(17|18)\./, 'embedded fixture PostgreSQL version');
  console.log(`Readiness fixture PostgreSQL ${version}`);
  await db.exec(`
    CREATE TABLE races(id text PRIMARY KEY, season_id text);
    CREATE TABLE race_stage_schedule(race_id text, scheduled_at timestamptz);
    CREATE TABLE teams(id text PRIMARY KEY, league_division_id text DEFAULT 'd1', u23_league_division_id text, junior_league_division_id text, is_ai boolean DEFAULT false, parked_at timestamptz, assistant_autopick_enabled boolean, is_bank boolean DEFAULT false, is_frozen boolean DEFAULT false, is_test_account boolean DEFAULT false, created_at timestamptz, comeback_at timestamptz);
    CREATE TABLE riders(id text PRIMARY KEY, team_id text, is_retired boolean DEFAULT false, created_at timestamptz, acquired_at timestamptz);
    CREATE TABLE training_date_work(team_id text, season_id text, tick_date text, status text, PRIMARY KEY(team_id,season_id,tick_date));
    CREATE TABLE training_day_runs(id text PRIMARY KEY, team_id text, tick_date text, game_day integer, report jsonb);
  `);
});
after(async () => db?.close());
beforeEach(async () => {
  await db.exec(`TRUNCATE races,race_stage_schedule,teams,riders,training_date_work,training_day_runs;
    INSERT INTO races VALUES('s4-last','s4'),('s4-first','s4'),('s5-first','s5');
    INSERT INTO race_stage_schedule VALUES('s4-first','2026-09-28T10:00Z'),('s4-last','2026-10-25T14:00Z'),('s5-first','2026-10-28T10:00Z');
    INSERT INTO teams(id) VALUES('a'),('b');
    INSERT INTO riders(id,team_id) VALUES('ra','a'),('rb','b');
    INSERT INTO training_date_work VALUES('a','s4','2026-10-25','complete'),('b','s4','2026-10-25','complete');`);
});
const assess = (supabase = client(), extra = {}) => readiness.assessFinalTrainingDateSettlement({ supabase, season, now, ...extra });

test('25/10 20:00: all settled allows season-end (including needs_reconciliation)', async () => {
  await db.exec(`UPDATE training_date_work SET status='needs_reconciliation' WHERE team_id='b'`);
  const result = await assess();
  assert.equal(result.blocked, false);
  assert.equal(result.tick_date, '2026-10-25');
});
for (const status of ['pending', 'partial', 'unknown']) {
  test(`25/10 20:00: one ${status} blocks with date, team and status`, async () => {
    await db.query('UPDATE training_date_work SET status=$1 WHERE team_id=$2', [status, 'b']);
    const result = await assess();
    assert.equal(result.blocked, true);
    assert.match(result.detail, /2026-10-25/);
    assert.match(result.detail, new RegExp(`b.*${status}`));
  });
}
for (const allMissing of [false, true]) {
  test(`25/10 20:00: ${allMissing ? 'all registrations' : 'one registration'} missing blocks`, async () => {
    await db.exec(`DELETE FROM training_date_work${allMissing ? '' : " WHERE team_id='b'"}`);
    const result = await assess();
    assert.equal(result.blocked, true);
    assert.match(result.detail, /b.*missing_registration/);
  });
}
test('evidence for another season/date does not cover final date', async () => {
  await db.exec(`UPDATE training_date_work SET tick_date='2026-10-24' WHERE team_id='a'; UPDATE training_date_work SET season_id='s3' WHERE team_id='b'`);
  assert.equal((await assess()).blocked, true);
});
test('registered pending work still blocks after team is parked or loses all riders', async () => {
  await db.exec(`UPDATE teams SET parked_at='2026-10-25T18:00Z'; DELETE FROM riders; UPDATE training_date_work SET status='partial' WHERE team_id='b'`);
  assert.equal((await assess()).blocked, true);
});
test('missing work excludes inactive teams, teams not yet created/comeback and teams without riders', async () => {
  await db.exec(`DELETE FROM training_date_work; UPDATE teams SET parked_at='2026-10-24T10:00Z' WHERE id='a'; DELETE FROM riders WHERE team_id='b';
    INSERT INTO teams(id,is_bank) VALUES('bank',true);
    INSERT INTO teams(id,is_frozen) VALUES('frozen',true);
    INSERT INTO teams(id,is_test_account) VALUES('test',true);
    INSERT INTO teams(id,created_at) VALUES('new','2026-10-25T23:00Z');
    INSERT INTO teams(id,comeback_at) VALUES('return','2026-10-25T23:00Z');
    INSERT INTO riders(id,team_id) SELECT id,id FROM teams WHERE id NOT IN ('a','b');`);
  assert.equal((await assess()).blocked, false);
});
test('riders created/acquired after final date or retired do not require work', async () => {
  await db.exec(`DELETE FROM training_date_work; UPDATE riders SET is_retired=true WHERE team_id='a'; UPDATE riders SET acquired_at='2026-10-25T23:00Z' WHERE team_id='b'`);
  assert.equal((await assess()).blocked, false);
});
test('division-less fallback requires a finished report, not just a reservation', async () => {
  await db.exec(`UPDATE teams SET league_division_id=null WHERE id='b'; DELETE FROM training_date_work WHERE team_id='b';
    INSERT INTO training_day_runs VALUES('legacy','b','2026-10-25',null,'{"pending":true,"stage":"writing"}');`);
  assert.equal((await assess()).blocked, true);
  await db.exec(`UPDATE training_day_runs SET report='{"riders":[],"tick_date":"2026-10-25","game_day":null}'`);
  assert.equal((await assess()).blocked, false);
});
test('a legacy report cannot cover missing division-based work', async () => {
  await db.exec(`DELETE FROM training_date_work WHERE team_id='b'; INSERT INTO training_day_runs VALUES('legacy','b','2026-10-25',null,'{"riders":[],"tick_date":"2026-10-25","game_day":null}')`);
  assert.equal((await assess()).blocked, true);
});
for (const table of ['race_stage_schedule', 'teams', 'riders', 'training_date_work', 'training_day_runs']) {
  test(`read failure on ${table} is fail-closed`, async () => {
    if (table === 'training_day_runs') await db.exec(`UPDATE teams SET league_division_id=null; DELETE FROM training_date_work`);
    await assert.rejects(() => assess(client(table)), /fixture read failure/);
  });
}
test('missing calendar fails closed with a clear reason even when end_date exists', async () => {
  await db.exec("DELETE FROM race_stage_schedule WHERE race_id IN ('s4-last','s4-first')");
  const result = await assess(client(), { season: { ...season, end_date: '2026-10-25' } });
  assert.equal(result.blocked, true);
  assert.match(result.detail, /sidste træningsdato.*løbskalender/i);
});
test('future calendar date blocks and season zero stays exempt', async () => {
  await db.exec("UPDATE race_stage_schedule SET scheduled_at='2026-10-26T14:00Z' WHERE race_id='s4-last'");
  assert.equal((await assess()).blocked, true);
  assert.equal((await assess(client(), { season: { id: 's0', number: 0 } })).blocked, false);
});
test('calendar date uses Copenhagen, not the timestamp UTC date', async () => {
  await db.exec("UPDATE race_stage_schedule SET scheduled_at='2026-10-25T23:30Z' WHERE race_id='s4-last'");
  const result = await assess();
  assert.equal(result.blocked, true);
  assert.equal(result.tick_date, '2026-10-26');
});

test('population and work pagination catch a missing registration after row 1000', async () => {
  await db.exec(`INSERT INTO teams(id) SELECT 'x'||lpad(n::text,4,'0') FROM generate_series(1,1001) n;
    INSERT INTO riders(id,team_id) SELECT id,id FROM teams WHERE id LIKE 'x%';
    INSERT INTO training_date_work SELECT id,'s4','2026-10-25','complete' FROM teams WHERE id LIKE 'x%' AND id != 'x1001';`);
  const result = await assess();
  assert.equal(result.blocked, true);
  assert.match(result.detail, /x1001.*missing_registration/);
});
test('season-end route checks settlement before claim and irreversible work', () => {
  const source = readFileSync(new URL('../routes/api.js', import.meta.url), 'utf8');
  const route = source.slice(source.indexOf('router.post("/admin/seasons/:id/end"'), source.indexOf('router.post("/admin/seasons/:id/end"') + 6500);
  assert.match(route, /assessFinalTrainingDateSettlement\(\{ supabase, season, now/);
  assert.ok(route.indexOf('if (trainingSettlement.blocked)') < route.indexOf('claimSeasonEndOrReject(supabase'));
  assert.ok(route.indexOf('if (trainingSettlement.blocked)') < route.indexOf('await processSeasonEnd(seasonId)'));
});



// Exercise the actual async route body with a fixed Date constructor, local SQL
// reads and a claim sentinel. A blocked request must never reach the first write.
for (const scenario of ['complete', 'pending', 'partial', 'missing', 'read_error']) {
  test(`season-end API at fixed 20:00: ${scenario} stops at the correct boundary`, async (t) => {
    await db.exec('CREATE TABLE app_config(key text PRIMARY KEY, value jsonb)');
    t.after(() => db.exec('DROP TABLE app_config'));
    if (scenario === 'pending' || scenario === 'partial') await db.query('UPDATE training_date_work SET status=$1 WHERE team_id=$2', [scenario, 'b']);
    if (scenario === 'missing') await db.exec('DELETE FROM training_date_work');
    const source = readFileSync(new URL('../routes/api.js', import.meta.url), 'utf8');
    const start = source.indexOf('router.post("/admin/seasons/:id/end"');
    const bodyStart = source.indexOf('async (req, res) => {', start) + 'async (req, res) => {'.length;
    const bodyEnd = source.indexOf('\n});', bodyStart);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const handler = new AsyncFunction('req', 'res', 'supabase', 'Date', 'assessSeasonEndBlockers', 'assessFinalTrainingDateSettlement', 'claimSeasonEndOrReject', 'captureApiRouteError', 'saleEscrowTransitionGuard', 'assertSeasonOverflowCapacity', 'SUNDAY_TRANSITION_FROM_SEASON', source.slice(bodyStart, bodyEnd));
    const fixture = client(scenario === 'read_error' ? 'riders' : null);
    const supabase = { from(table) {
      if (table === 'seasons') {
        const chain = { select: () => chain, eq: () => chain, single: async () => ({ data: { ...season, status: 'active' }, error: null }) };
        return chain;
      }
      if (table === 'races') return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      return fixture.from(table);
    } };
    class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [now.toISOString()])); } }
    let claimed = false, status = 200, response;
    const res = { status(value) { status = value; return res; }, json(value) { response = value; return res; } };
    await handler({ params: { id: season.id } }, res, supabase, FixedDate,
      async () => ({ blocked: false }), readiness.assessFinalTrainingDateSettlement,
      async () => { claimed = true; return false; }, () => {}, async () => ({ blocked: false, held: 0 }),
      assertSeasonOverflowCapacity, SUNDAY_TRANSITION_FROM_SEASON);
    assert.equal(claimed, scenario === 'complete');
    if (scenario !== 'complete') {
      assert.equal(status, scenario === 'read_error' ? 500 : 400);
      assert.match(response.error, scenario === 'read_error' ? /fixture read failure/ : /2026-10-25/);
    }
  });
}

// #6924: before the evening run is due on the final date, unsettled training
// defers to the evening run (which now also settles a just-completed season).
const at18 = new Date('2026-10-25T17:00:00Z'); // 18:00 Copenhagen
for (const scenario of ['one missing', 'all missing']) {
  test(`#6924: 25/10 18:00 ${scenario} registration defers to the evening run instead of blocking`, async () => {
    await db.exec(`DELETE FROM training_date_work${scenario === 'all missing' ? '' : " WHERE team_id='b'"}`);
    const result = await assess(client(), { now: at18 });
    assert.equal(result.blocked, false);
    assert.equal(result.deferred, true);
    assert.equal(result.tick_date, '2026-10-25');
    assert.ok(result.blockers.some(row => row.team_id === 'b'));
    assert.match(result.detail, /2026-10-25.*kl\. 20/);
  });
}
// Codex P1 on #7143: registered work froze its opening condition before the
// season-start resets, so it must settle before the season ends (see
// trainingFinalDateReset6924.integration.test.js for the live RPC behaviour).
for (const status of ['pending', 'partial']) {
  test(`#6924: 25/10 18:00 registered ${status} work still blocks, also next to a missing registration`, async () => {
    await db.query('UPDATE training_date_work SET status=$1 WHERE team_id=$2', [status, 'b']);
    const alone = await assess(client(), { now: at18 });
    assert.equal(alone.blocked, true);
    assert.equal(alone.deferred, undefined);
    assert.ok(alone.detail.includes(` b: ${status}`), alone.detail);
    await db.exec(`DELETE FROM training_date_work WHERE team_id='a'`);
    const mixed = await assess(client(), { now: at18 });
    assert.equal(mixed.blocked, true);
    assert.ok(mixed.detail.includes(' a: missing_registration'), mixed.detail);
  });
}
// #7470 (ejer 27/11): with every season-start reset switched off for the transition,
// registered work defers to the evening run too; it trains on the old season's state,
// and the resets run afterwards (scripts/seasonStartResets7470.js).
for (const status of ['pending', 'partial']) {
  test(`#7470: 25/10 18:00 registered ${status} work defers when the season-start resets are off`, async () => {
    await db.exec(`CREATE TABLE IF NOT EXISTS app_config (key text PRIMARY KEY, value jsonb)`);
    await db.exec(`DELETE FROM app_config WHERE key IN ('season_fatigue_reset_enabled','season_injury_reset_mode','season_form_reset_mode')`);
    await db.query('UPDATE training_date_work SET status=$1 WHERE team_id=$2', [status, 'b']);
    const setFlags = (fatigue, injury) => db.query(
      `INSERT INTO app_config(key,value) VALUES ('season_fatigue_reset_enabled',$1::jsonb),('season_injury_reset_mode',$2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(fatigue), JSON.stringify(injury)]);
    await setFlags('on', 'clear');
    assert.equal((await assess(client(), { now: at18 })).blocked, true, 'resets on: registered work still blocks');
    await setFlags('off', 'clear');
    assert.equal((await assess(client(), { now: at18 })).blocked, true, 'one reset still on: blocks');
    await setFlags('off', 'off');
    const deferred = await assess(client(), { now: at18 });
    assert.equal(deferred.blocked, false);
    assert.equal(deferred.deferred, true);
    assert.ok(deferred.blockers.some(row => row.team_id === 'b' && row.reason === status));
    await db.query(`INSERT INTO app_config(key,value) VALUES ('season_form_reset_mode','"band"'::jsonb)`);
    assert.equal((await assess(client(), { now: at18 })).blocked, true, 'form reset on: blocks');
    await db.exec(`DELETE FROM app_config WHERE key='season_form_reset_mode'`);
    assert.equal((await assess(client(), { now: new Date('2026-10-25T19:00:00Z') })).blocked, true, '20:00: proof required as before');
    await assert.rejects(() => assess(client('riders'), { now: at18 }), /fixture read failure/);
    await db.exec(`DELETE FROM app_config WHERE key IN ('season_fatigue_reset_enabled','season_injury_reset_mode')`);
  });
}
test('#6924: settled at 18:00 is not deferred; 19:59 still defers; 20:00 and the next day require proof', async () => {
  assert.equal((await assess(client(), { now: at18 })).deferred, undefined);
  await db.exec('DELETE FROM training_date_work');
  assert.equal((await assess(client(), { now: new Date('2026-10-25T18:59:00Z') })).blocked, false);
  assert.equal((await assess(client(), { now: new Date('2026-10-25T19:00:00Z') })).blocked, true);
  const nextDay = await assess(client(), { now: new Date('2026-10-26T09:00:00Z') });
  assert.equal(nextDay.blocked, true);
  assert.equal(nextDay.deferred, undefined);
  await assert.rejects(() => assess(client('riders'), { now: at18 }), /fixture read failure/, 'read failures stay fail-closed');
});
test('#6924: season-end API at 18:00 with no registrations reaches the claim', async () => {
  await db.exec('CREATE TABLE IF NOT EXISTS app_config(key text PRIMARY KEY, value jsonb)');
  await db.exec('DELETE FROM training_date_work');
  const source = readFileSync(new URL('../routes/api.js', import.meta.url), 'utf8');
  const start = source.indexOf('router.post("/admin/seasons/:id/end"');
  const bodyStart = source.indexOf('async (req, res) => {', start) + 'async (req, res) => {'.length;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const handler = new AsyncFunction('req', 'res', 'supabase', 'Date', 'assessSeasonEndBlockers', 'assessFinalTrainingDateSettlement', 'claimSeasonEndOrReject', 'captureApiRouteError', 'saleEscrowTransitionGuard', 'assertSeasonOverflowCapacity', 'SUNDAY_TRANSITION_FROM_SEASON', source.slice(bodyStart, source.indexOf('\n});', bodyStart)));
  const fixture = client();
  const supabase = { from(table) {
    if (table === 'seasons') {
      const chain = { select: () => chain, eq: () => chain, single: async () => ({ data: { ...season, status: 'active' }, error: null }) };
      return chain;
    }
    if (table === 'races') return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
    return fixture.from(table);
  } };
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [at18.toISOString()])); } }
  let claimed = false;
  const res = { status() { return res; }, json() { return res; } };
  await handler({ params: { id: season.id } }, res, supabase, FixedDate, async () => ({ blocked: false }),
    readiness.assessFinalTrainingDateSettlement, async () => { claimed = true; return false; }, () => {}, async () => ({ blocked: false, held: 0 }),
    assertSeasonOverflowCapacity, SUNDAY_TRANSITION_FROM_SEASON);
  assert.equal(claimed, true);
});
test('#6924: active-source transition at 18:00 reaches its first write before the evening run', async () => {
  await db.exec('DELETE FROM training_date_work');
  const source = readFileSync(new URL('./seasonTransition.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function transitionToNextSeason(');
  const prefix = source.slice(start, source.indexOf('  const log = [];', start)).replace('export async function', 'async function');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('buildTransitionPlan', 'assessFinalTrainingDateSettlement', 'args',
    prefix + '\nreturn { reachedFirstWrite: true };\n}\nreturn transitionToNextSeason(args);');
  const plan = { from_season: { ...season, status: 'active' }, to_season: { id: 's5' } };
  assert.deepEqual(await run(async () => plan, readiness.assessFinalTrainingDateSettlement,
    { supabase: client(), fromSeasonId: 's4', transitionAt: at18 }), { reachedFirstWrite: true });
});

test('calendar is authoritative even if end_date is stale', async () => {
  const result = await assess(client(), { season: { ...season, end_date: '2026-10-24T00:00:00+00:00' } });
  assert.equal(result.blocked, false);
  assert.equal(result.tick_date, '2026-10-25');
});
for (const status of ['active', 'completed']) {
  test(`direct/forced transition protects active source but preserves ${status} resume`, async () => {
    await db.exec('DELETE FROM training_date_work');
    const source = readFileSync(new URL('./seasonTransition.js', import.meta.url), 'utf8');
    const start = source.indexOf('export async function transitionToNextSeason(');
    const end = source.indexOf('  const log = [];', start);
    const prefix = source.slice(start, end).replace('export async function', 'async function');
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const run = new AsyncFunction('buildTransitionPlan', 'assessFinalTrainingDateSettlement', 'args',
      prefix + '\nreturn { reachedFirstWrite: true };\n}\nreturn transitionToNextSeason(args);');
    const plan = { from_season: { ...season, status }, to_season: { id: 's5' } };
    const args = { supabase: client(), fromSeasonId: 's4', transitionAt: now };
    if (status === 'active') {
      await assert.rejects(() => run(async () => plan, readiness.assessFinalTrainingDateSettlement, args), /2026-10-25.*missing_registration/);
      const preview = await run(async () => plan, readiness.assessFinalTrainingDateSettlement,
        { ...args, dryRun: true, deps: { carryOverManagerSetup: async () => ({}) } });
      assert.equal(preview.dryRun, true);
    } else {
      assert.deepEqual(await run(async () => plan, readiness.assessFinalTrainingDateSettlement, args), { reachedFirstWrite: true });
    }
  });
}

// #6900: the supplied transition instant is the only settlement clock. The
// machine clock is injected lexically into the real pre-write function body,
// without changing global Date or reading the actual test runner's wall clock.
for (const machineTime of ['2026-10-19T08:00:00Z', '2026-10-26T08:00:00Z', '2030-01-01T00:00:00Z']) {
  for (const asString of [false, true]) {
    test(`transitionAt 25/10 21:00 Copenhagen ignores machine ${machineTime} (${asString ? 'ISO' : 'Date'})`, async () => {
      const source = readFileSync(new URL('./seasonTransition.js', import.meta.url), 'utf8');
      const start = source.indexOf('export async function transitionToNextSeason(');
      const end = source.indexOf('  const log = [];', start);
      const prefix = source.slice(start, end).replace('export async function', 'async function');
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const run = new AsyncFunction('buildTransitionPlan', 'assessFinalTrainingDateSettlement', 'args', 'Date',
        prefix + '\nreturn { reachedFirstWrite: true };\n}\nreturn transitionToNextSeason(args);');
      let machineClockReads = 0;
      class MachineDate extends Date {
        constructor(...args) {
          if (!args.length) machineClockReads++;
          super(...(args.length ? args : [machineTime]));
        }
        static [Symbol.hasInstance](value) { return value instanceof Date; }
        static now() { throw new Error('Unexpected wall-clock read'); }
      }
      const plan = { from_season: { ...season, status: 'active' }, to_season: { id: 's5' } };
      const transitionAt = asString ? '2026-10-25T21:00:00+01:00' : new Date('2026-10-25T20:00:00Z');
      const result = await run(async () => plan, readiness.assessFinalTrainingDateSettlement,
        { supabase: client(), fromSeasonId: 's4', transitionAt }, MachineDate);
      assert.deepEqual(result, { reachedFirstWrite: true });
      assert.equal(machineClockReads, 0, 'explicit transitionAt must never consult machine time');
    });
  }
}

test('settlement does not use a second conflicting deps.now clock', async () => {
  const source = readFileSync(new URL('./seasonTransition.js', import.meta.url), 'utf8');
  const start = source.indexOf('export async function transitionToNextSeason(');
  const prefix = source.slice(start, source.indexOf('  const log = [];', start)).replace('export async function', 'async function');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('buildTransitionPlan', 'assessFinalTrainingDateSettlement', 'args',
    prefix + '\nreturn { reachedFirstWrite: true };\n}\nreturn transitionToNextSeason(args);');
  const plan = { from_season: { ...season, status: 'active' }, to_season: { id: 's5' } };
  const result = await run(async () => plan, readiness.assessFinalTrainingDateSettlement, {
    supabase: client(), fromSeasonId: 's4', transitionAt: '2026-10-25T21:00:00+01:00',
    deps: { now: new Date('2026-10-19T08:00:00Z') },
  });
  assert.deepEqual(result, { reachedFirstWrite: true });
});

// Run the real route body and the real transition prefix together: the write
// sentinel starts exactly where the production transition's first writes begin.
for (const scenario of ['pending', 'partial', 'missing', 'complete', 'dry_run', 'audit_error', 'held_sale_escrows']) {
  test(`forced transition audit follows settlement: ${scenario}`, async () => {
    if (scenario === 'pending' || scenario === 'partial') {
      await db.query('UPDATE training_date_work SET status=$1 WHERE team_id=$2', [scenario, 'b']);
    }
    if (scenario === 'missing' || scenario === 'dry_run') await db.exec('DELETE FROM training_date_work');
    const routeSource = readFileSync(new URL('../routes/api.js', import.meta.url), 'utf8');
    const routeStart = routeSource.indexOf('router.post("/admin/season-transition",');
    const bodyStart = routeSource.indexOf('async (req, res) => {', routeStart) + 'async (req, res) => {'.length;
    const bodyEnd = routeSource.indexOf('\n});', bodyStart);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const handler = new AsyncFunction('req', 'res', 'supabase', 'Date', 'assessTransitionReadiness',
      'transitionToNextSeason', 'formatForceOverrideDescription', 'TRANSITION_BLOCKED_ERROR',
      'ADMIN_ACTION_TYPE', 'captureException', 'logTransitionPhaseSafe', 'TRANSITION_PHASE_STATUS',
      'captureApiRouteError', 'runValuesAfterTransition', 'countHeldSaleEscrowsForForce', 'SALE_ESCROW_FORCE_BLOCKED_ERROR', 'SUNDAY_TRANSITION_FROM_SEASON', routeSource.slice(bodyStart, bodyEnd));
    const transitionSource = readFileSync(new URL('./seasonTransition.js', import.meta.url), 'utf8');
    const transitionStart = transitionSource.indexOf('export async function transitionToNextSeason(');
    const prefix = transitionSource.slice(transitionStart, transitionSource.indexOf('  const log = [];', transitionStart))
      .replace('export async function', 'async function');
    const runTransition = new AsyncFunction('buildTransitionPlan', 'assessFinalTrainingDateSettlement', 'args', 'writeSentinel',
      prefix + '\nreturn writeSentinel();\n}\nreturn transitionToNextSeason(args);');
    const audit = [], order = [];
    let transitionWrites = 0, settlementReads = 0, guardDetail = null, status = 200, response, valueRuns = 0;
    const fixture = client();
    const supabase = { from(table) {
      if (table === 'seasons') {
        const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: season }) };
        return chain;
      }
      if (table === 'admin_log') return { async insert(row) {
        if (scenario === 'audit_error') return { error: { message: 'fixture audit failure' } };
        audit.push(row); order.push('manual_override');
        return { error: null };
      } };
      return fixture.from(table);
    } };
    const transition = args => runTransition(
      async () => ({ from_season: { ...season, status: 'active' }, to_season: { id: 's5' } }),
      async options => {
        settlementReads++; order.push('settlement');
        const result = await readiness.assessFinalTrainingDateSettlement(options);
        guardDetail = result.detail;
        return result;
      },
      { ...args, deps: { ...args.deps, carryOverManagerSetup: async () => ({}) } },
      () => { transitionWrites++; order.push('transition_write'); return { ok: true }; });
    class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : ['2026-10-25T20:00:00Z'])); } }
    const res = { status(value) { status = value; return res; }, json(value) { response = value; return res; } };
    await handler({ body: { fromSeasonId: 's4', force: true, dryRun: scenario === 'dry_run', transitionAt: '2026-10-25T21:00:00+01:00' }, user: { id: 'admin' } },
      res, supabase, FixedDate,
      async () => ({ ready: false, failed_critical: ['season_end_completed'] }), transition,
      readiness.formatForceOverrideDescription, readiness.TRANSITION_BLOCKED_ERROR,
      { MANUAL_OVERRIDE: 'manual_override' }, () => {},
      async () => { audit.push({ action_type: 'failed' }); }, { FAILED: 'failed' }, () => {},
      async () => { valueRuns++; return { ran: false }; },
      async () => (scenario === 'held_sale_escrows' ? 2 : 0), 'held sale escrows block force', SUNDAY_TRANSITION_FROM_SEASON); // #6181
    if (['pending', 'partial', 'missing'].includes(scenario)) {
      assert.equal(status, 400);
      assert.equal(response.error, guardDetail);
      assert.equal(audit.length, 0, 'a blocked force transition must not create any audit row');
      assert.equal(transitionWrites, 0);
      assert.equal(settlementReads, 1);
    } else if (scenario === 'complete') {
      assert.equal(status, 200);
      assert.equal(audit.filter(row => row.action_type === 'manual_override').length, 1);
      assert.deepEqual(order, ['settlement', 'manual_override', 'transition_write']);
      assert.equal(transitionWrites, 1);
      // #5842 (ejer 25/10): værdierne startes straks efter et fuldført skifte.
      assert.equal(valueRuns, 1);
    } else if (scenario === 'held_sale_escrows') {
      // #6181 (ejer 13/11): force kan aldrig tvinge et skifte forbi laaste salg.
      assert.equal(status, 409);
      assert.equal(response.code, 'held_sale_escrows');
      assert.equal(audit.length, 0);
      assert.equal(transitionWrites, 0);
      assert.equal(settlementReads, 0);
    } else if (scenario === 'dry_run') {
      assert.equal(status, 200);
      assert.equal(audit.length, 0);
      assert.equal(transitionWrites, 0);
      assert.equal(valueRuns, 0, 'dry-run starter aldrig værdikørslen');
    } else {
      assert.equal(status, 500);
      assert.match(response.error, /fixture audit failure/);
      assert.equal(audit.filter(row => row.action_type === 'manual_override').length, 0);
      assert.equal(transitionWrites, 0, 'audit failure still prevents the transition');
    }
  });
}

test('#6110 training_calendar_tick_ai_only on: a human team without a division needs no calendar report; an AI team still does', async () => {
  await db.exec(`CREATE TABLE IF NOT EXISTS app_config(key text PRIMARY KEY, value jsonb);
    DELETE FROM app_config; INSERT INTO app_config VALUES('training_calendar_tick_ai_only','"on"'::jsonb);
    UPDATE teams SET league_division_id=null WHERE id='b'; DELETE FROM training_date_work WHERE team_id='b';`);
  try {
    assert.equal((await assess()).blocked, false, 'human team without a division does not train, so no proof is required');
    await db.exec(`UPDATE teams SET is_ai=true WHERE id='b'`);
    assert.equal((await assess()).blocked, true, 'an AI team without a division still needs its calendar report');
    await db.exec(`UPDATE teams SET is_ai=false WHERE id='b'; UPDATE app_config SET value='"off"'::jsonb`);
    assert.equal((await assess()).blocked, true, 'switch off: as before, the report is required');
  } finally {
    await db.exec(`DROP TABLE IF EXISTS app_config`);
  }
});

test('S5/S12 strict cutover prerequisite (#9302): requires complete active-manager work without rewriting history', async () => {
  await db.exec("UPDATE training_date_work SET status='needs_reconciliation' WHERE team_id='b'");
  await db.exec("INSERT INTO teams(id,is_ai) VALUES('ai',true); INSERT INTO riders(id,team_id) VALUES('ai-rider','ai')");
  const result = await assess(client(), { strictCutover: true });
  assert.equal(result.blocked, true);
  assert.deepEqual(result.blockers, [{ team_id: 'b', reason: 'needs_reconciliation' }]);
  assert.equal((await db.query("SELECT status FROM training_date_work WHERE team_id='b'")).rows[0].status, 'needs_reconciliation');
  await db.exec("UPDATE training_date_work SET status='complete' WHERE team_id='b'");
  assert.equal((await assess(client(), { strictCutover: true })).blocked, false);
});
