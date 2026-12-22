// #9435 (AGENTS regel 43): hele kl. 24-forløbet mod en rigtig Postgres (PGlite = PostgreSQL 17)
// med prods afregnings-kæde (commit_training_date_tick som efter 2026-11-21-7947) og #9435-
// migrationen. Det rigtige indeks (loadTrainingDateIndex) afgør, hvornår datoen er forfalden,
// og registrering og afregning går gennem de rigtige RPC'er:
//   1. Datoen registreres kl. 11, og en løbssession afregner en del af den (partial).
//   2. Kl. 20 er datoen stadig åben: med kontakten tændt afregnes den ikke om aftenen.
//   3. Kl. 00.05 afregnes den som gårsdag, men kørslen afbrydes midtvejs (delvist afregnet).
//   4. Kl. 00.10 genoptages den og bliver færdig: alle fem sessioner for hver rytter,
//      præcis én kvittering pr. rytter og løbsdag, og et nyt tryk kører intet igen.
// Med kontakten slukket afregnes samme dato kl. 20 som før (kontrol).
// Aliaser og opdigtede id'er, ingen prod-data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  runNormalizedTrainingDateSweep, loadTrainingDateIndex, registerTrainingDateWork, __resetNormalizedTrainingDateCacheForTests,
} from './trainingDateClose.js';

const file = async name => (await readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const MIGRATION = '2026-12-18-9435-training-midnight-from.sql';
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SEASON = id(900), TEAM = id(1), RIDERS = [id(11), id(12)];
const DATE = '2026-11-22', DAYS = [125, 126, 127, 128, 129];
// November: dansk tid = UTC+1.
const REGISTERED = '2026-11-22T10:00:00Z'; // 11.00
const RACE_SESSION = '2026-11-22T15:01:00Z'; // 16.01
const EVENING = '2026-11-22T19:00:00Z'; // 20.00
const AFTER_MIDNIGHT = '2026-11-22T23:05:00Z'; // 00.05 den 23/11
const RESUMED = '2026-11-22T23:10:00Z'; // 00.10
const LATER = '2026-11-22T23:20:00Z'; // 00.20
const j = x => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`;

async function applyTrin1(db) {
  const sql = await file('2026-11-12-7982-commit-training-date-tick-samlet-tjek.sql');
  const commit = sql.indexOf('\nCOMMIT;\n') + '\nCOMMIT;\n'.length;
  const heal = sql.indexOf('END $$;', commit) + 'END $$;'.length;
  const tail = sql.slice(heal).replace(/^\s*--.*$/gm, '').trim();
  const [, wait, index] = tail.match(/^(SET lock_timeout = '\d+s';)\s*(CREATE INDEX CONCURRENTLY IF NOT EXISTS [^;]+;)$/) ?? [];
  await db.exec(sql.slice(0, commit)); await db.exec(sql.slice(commit, heal)); await db.exec(wait); await db.exec(index);
}

// Same chain as trainingLateRider8606.pglite.test.js, plus the #9435 migration.
async function database() {
  const db = new PGlite();
  await db.exec(await readFile(new URL('./__fixtures__/trainingHeldSchema.sql', import.meta.url), 'utf8'));
  for (const name of ['2026-09-29-5928-training-condition-date.sql', '2026-09-29-5928-training-condition-partial.sql', '2026-09-29-5928-training-condition-recovery.sql', '2026-09-29-5928-training-condition-initialization.sql']) await db.exec(await file(name));
  await db.exec('ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid(); ALTER TABLE app_config ADD COLUMN description text');
  for (const name of ['2026-09-30-5860-shared-race-day-recovery.sql', '2026-10-10-6439-training-follows-rider.sql', '2026-10-01-traen-nu-locks.sql', '2026-10-12-6490-rider-training-seen.sql']) await db.exec(await file(name));
  await db.exec('CREATE TABLE race_entries(race_id uuid,rider_id uuid,team_id uuid,race_role text, PRIMARY KEY(race_id,rider_id))');
  await db.exec(await file('2026-11-09-7737-train-now-instant.sql'));
  await applyTrin1(db);
  for (const name of ['2026-11-13-7982-commit-training-date-tick-opslag-pr-rytter.sql', '2026-11-15-7982-settle-race-session.sql', '2026-11-18-7982-race-session-no-provisional.sql', '2026-11-21-7947-effort-executed-level.sql']) await db.exec(await file(name));
  await db.exec('ALTER TABLE riders ADD COLUMN created_at timestamptz, ADD COLUMN acquired_at timestamptz');
  // Tabellerne, #9435-vagten læser (prods kolonner, kun dem funktionen bruger).
  await db.exec(`CREATE TABLE IF NOT EXISTS teams(id uuid PRIMARY KEY, league_division_id uuid, is_bank boolean, is_frozen boolean,
      is_test_account boolean, parked_at timestamptz, comeback_at timestamptz, created_at timestamptz);
    CREATE TABLE IF NOT EXISTS seasons(id uuid PRIMARY KEY, number integer, status text, start_date date, end_date date);
    CREATE TABLE IF NOT EXISTS season_standings(season_id uuid, team_id uuid, league_division_id uuid);
    CREATE TABLE IF NOT EXISTS season_end_claims(season_id uuid, claimed_at timestamptz);
    CREATE TABLE IF NOT EXISTS admin_log(id uuid DEFAULT gen_random_uuid(), action_type text, meta jsonb, created_at timestamptz DEFAULT now());
    ALTER TABLE races ADD COLUMN IF NOT EXISTS league_division_id uuid;
    INSERT INTO teams(id,created_at) VALUES('${TEAM}','2026-11-01T10:00:00Z');
    INSERT INTO seasons VALUES('${SEASON}',5,'active','2026-11-01','2026-12-31');`);
  const migration = await file(MIGRATION);
  await db.exec(migration); await db.exec(migration); // idempotent
  for (const rider of RIDERS) {
    await db.exec(`INSERT INTO riders(id,team_id,created_at,acquired_at) VALUES('${rider}','${TEAM}','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z');
      INSERT INTO rider_derived_abilities VALUES('${rider}',50,'{}');
      INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${rider}',50,20,'2026-11-01T10:00:00Z');`);
  }
  return db;
}

const workRow = async db => (await db.query(
  'SELECT status,opening_conditions FROM training_date_work WHERE team_id=$1 AND tick_date=$2', [TEAM, DATE])).rows[0];
// Hver kvittering: én række pr. rytter og løbsdag; en dublet ville give to.
const receipts = async db => (await db.query(
  'SELECT rider_id::text, game_day, count(*)::int AS n FROM training_rider_ticks WHERE tick_date=$1 GROUP BY 1,2 ORDER BY 1,2', [DATE])).rows;

// The real save for one race day (same shape as the engine's report).
async function commitDay(db, { riders, day, at }) {
  const { opening_conditions: openings } = await workRow(db);
  const report = { condition_per_date: true, riders: riders.map(rider => ({
    rider_id: rider, game_day: day, intensity: 'normal', condition_before_date: openings[rider], condition_observed: openings[rider], missing_evidence: [],
  })) };
  const conditions = day === DAYS.at(-1) ? riders.map(rider => ({ ...openings[rider], rider_id: rider })) : [];
  return (await db.query(`SELECT commit_training_date_tick('${TEAM}','${SEASON}','senior',${day},'${DATE}','{${DAYS}}','assistant',${j(report)},'[]',${j(conditions)},'[]','[]','[]','[]',false,'${at}') AS r`)).rows[0].r;
}

// PostgREST-lignende klient: seasons og app_config fra state, training_date_work og RPC'erne fra PGlite.
function client(db, state) {
  return {
    async rpc(name, args) {
      // #9704: the world before the cutover migration; everything behaves as before.
      if (name === 'training_cutover_state') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      try {
        const { rows } = await db.query(`SELECT public.${name}($1::uuid,$2::uuid,$3::date,$4::int[],$5::uuid[],$6::timestamptz,$7::timestamptz) AS w`,
          [args.p_team_id, args.p_season_id, args.p_tick_date, `{${args.p_game_days.join(',')}}`, `{${args.p_expected_rider_ids.join(',')}}`, args.p_deadline_at, args.p_registered_at]);
        return { data: rows[0].w, error: null };
      } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    },
    from(table) {
      const filters = [];
      const rows = async () => {
        if (table === 'training_date_work') {
          return (await db.query("SELECT team_id,season_id,tick_date::text,status FROM training_date_work WHERE status IN ('pending','partial')")).rows;
        }
        return (state[table] ?? []).filter(row => filters.every(([col, value]) => String(row[col]) === String(value)));
      };
      const result = async () => ({ data: await rows(), error: null });
      return {
        select() { return this; },
        eq(col, value) { filters.push([col, value]); return this; },
        in() { return this; }, not() { return this; }, is() { return this; },
        gte() { return this; }, lt() { return this; }, order() { return this; },
        limit() { return this; }, contains() { return this; },
        range() { return result(); },
        async maybeSingle() { return { data: (await rows())[0] ?? null, error: null }; },
        single() { return this.maybeSingle(); },
        then(ok, fail) { return result().then(ok, fail); },
      };
    },
  };
}

async function scenario({ midnightFrom }) {
  __resetNormalizedTrainingDateCacheForTests();
  const db = await database();
  await db.query("UPDATE app_config SET value=$1::jsonb WHERE key='training_midnight_from'", [JSON.stringify(midnightFrom)]);
  const state = {
    seasons: [{ id: SEASON, number: 5, start_date: '2026-11-01', end_date: '2026-12-31', status: 'active' }],
    app_config: [{ key: 'training_condition_activation_date', value: DATE }, { key: 'training_midnight_from', value: midnightFrom }],
  };
  const supabase = client(db, state);
  const team = { id: TEAM, league_division_id: 'd1', is_ai: false, parked_at: null, is_bank: false, is_frozen: false,
    is_test_account: false, assistant_autopick_enabled: false, created_at: '2026-11-01T10:00:00Z', comeback_at: null };
  const riders = RIDERS.map(rider => ({ id: rider, team_id: TEAM, squad: 'senior', is_academy: false, is_retired: false,
    pending_team_id: null, created_at: '2026-11-01T10:00:00Z', acquired_at: '2026-11-01T10:00:00Z' }));
  const ran = [], rankings = [];
  let crashOn = null;
  const runDay = async ({ gameDay, eligibleRiderIds, now }) => {
    // Kørslen dør midt i datoen (genstart, timeout): de tidligere løbsdage er gemt.
    if (gameDay === crashOn) { crashOn = null; throw new Error('worker restarted'); }
    ran.push({ gameDay, riderIds: [...eligibleRiderIds].sort(), at: now.toISOString() });
    const result = await commitDay(db, { riders: eligibleRiderIds, day: gameDay, at: now.toISOString() });
    return { alreadyRan: result.already_ran === true };
  };
  const options = {
    supabase, elapsedClock: () => 0, logger: { error() {}, warn() {}, info() {} },
    loadIndex: loadTrainingDateIndex,
    healQuarantine: async () => [],
    loadContext: async ({ tickDate }) => ({ tickDate, teams: [{ ...team }], riders: riders.map(rider => ({ ...rider })),
      races: [], stages: [], runs: [], entries: [], results: [], incidents: [], loads: [], frozenEntries: [], candidateRiderIdsByRace: new Map(),
      gameDaysByDivision: new Map([['d1', DAYS]]) }),
    loadTeams: async () => [{ ...team }],
    loadJoinedRiders: async () => [],
    loadWorkRows: async ({ tickDate }) => (await db.query(
      'SELECT team_id,game_days,expected_rider_ids,status,opening_conditions,quarantined_rider_ids FROM training_date_work WHERE season_id=$1 AND tick_date=$2 ORDER BY team_id',
      [SEASON, tickDate])).rows,
    registerWork: registerTrainingDateWork,
    admitRiders: async () => { throw new Error('no late rider in this scenario'); },
    quarantineRiders: async () => { throw new Error('no rider in this scenario is unavailable'); },
    departRiders: async () => [],
    runDay,
    refreshRankings: async args => { rankings.push(args.settlementDates); },
    dispatchAlarms: async () => ({ dates: 0, failed: 0 }),
  };
  const sweep = at => runNormalizedTrainingDateSweep({ ...options, now: new Date(at) });
  // 11.00: Træn nu registrerer datoen; 16.01: en løbssession afregner den ene rytters første løbsdag.
  await registerTrainingDateWork({ supabase, teamId: TEAM, seasonId: SEASON, tickDate: DATE, gameDays: DAYS, riderIds: RIDERS, now: new Date(REGISTERED) });
  await commitDay(db, { riders: [RIDERS[0]], day: DAYS[0], at: RACE_SESSION });
  assert.equal((await workRow(db)).status, 'partial');
  return { db, ran, rankings, sweep, crashAt: day => { crashOn = day; } };
}

test('#9435 PGlite-forløb: åben kl. 20, delvist efter midnat, genoptaget og færdig uden dobbelte kvitteringer', async () => {
  const s = await scenario({ midnightFrom: DATE });
  // 20.00: datoen afregnes ved midnat, så aftenkørslen rører den ikke.
  const evening = await s.sweep(EVENING);
  assert.equal(evening.failed, 0);
  assert.deepEqual(s.ran, [], 'intet afregnes kl. 20');
  assert.equal((await workRow(s.db)).status, 'partial', 'datoen er stadig åben');
  // 00.05: datoen er nu gårsdag og afregnes, men kørslen dør på tredje løbsdag.
  s.crashAt(DAYS[2]);
  const first = await s.sweep(AFTER_MIDNIGHT);
  assert.ok(first.failed >= 1, 'den afbrudte kørsel tælles som fejlet');
  assert.equal((await workRow(s.db)).status, 'partial', 'delvist afregnet efter midnat');
  assert.deepEqual(s.ran.map(r => r.gameDay), DAYS.slice(0, 2));
  // 00.10: næste kørsel genoptager og gør datoen færdig.
  const resumed = await s.sweep(RESUMED);
  assert.equal(resumed.failed, 0);
  assert.equal((await workRow(s.db)).status, 'complete');
  // Hver rytter har alle fem løbsdage, præcis én kvittering hver, også rytteren fra løbssessionen.
  const expected = RIDERS.flatMap(rider => DAYS.map(day => ({ rider_id: rider, game_day: day, n: 1 })));
  assert.deepEqual(await receipts(s.db), expected);
  // Ranglisten fik besked om gårsdagens afregning (#9571).
  assert.ok(s.rankings.some(dates => dates?.includes(DATE)), JSON.stringify(s.rankings));
  // 00.20: intet køres igen.
  const before = s.ran.length;
  await s.sweep(LATER);
  assert.equal(s.ran.length, before);
  assert.deepEqual(await receipts(s.db), expected);
});

test('#9435 PGlite-forløb: slukket afregnes datoen ved aftenkørslen kl. 20 som før', async () => {
  const s = await scenario({ midnightFrom: 'off' });
  const evening = await s.sweep(EVENING);
  assert.equal(evening.failed, 0);
  assert.equal((await workRow(s.db)).status, 'complete');
  assert.deepEqual(await receipts(s.db), RIDERS.flatMap(rider => DAYS.map(day => ({ rider_id: rider, game_day: day, n: 1 }))));
  const before = s.ran.length;
  await s.sweep(AFTER_MIDNIGHT);
  assert.equal(s.ran.length, before, 'intet afregnes igen efter midnat');
});
