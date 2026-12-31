// #9435 / #9588 (AGENTS regel 43): hele kl. 24-natten mod en rigtig Postgres (PGlite =
// PostgreSQL 17) med prods afregnings-kæde: commit_training_date_tick som efter
// 2026-12-08-6470, #9435-migrationen og den sikre læsning fra 2026-12-22-9588.
// Det rigtige indeks (loadTrainingDateIndex) afgør, hvornår datoen er forfalden, det rigtige
// Træn nu-tryk (runTrainNow) og den rigtige gem-vagt spørger de rigtige RPC'er, og kontakten
// står ét sted: i databasens app_config. Kun motorens beregning er erstattet (runDay), men
// den læser planen, når den kører, og gemmer gennem den rigtige commit-RPC.
//
// Dækket: tændt dag, delvis afregning + fejl + genoptagelse, tryk kl. 23.59, automatisk
// træning efter 24, plan ændret efter midnat, slukning når alle gårsdage er lukket.
// Aliaser og opdigtede id'er, ingen prod-data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  runNormalizedTrainingDateSweep, loadTrainingDateIndex, registerTrainingDateWork, __resetNormalizedTrainingDateCacheForTests,
} from './trainingDateClose.js';
import { runTrainNow } from './trainNow.js';
import { createMidnightSaveGuard } from './trainingMidnightSaveGuard.js';

const file = async name => (await readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SEASON = id(900), TEAM = id(1), DIVISION = id(700), RIDERS = [id(11), id(12)];
const DATE = '2026-11-22', NEXT = '2026-11-23';
const DAYS = { [DATE]: [125, 126, 127, 128, 129], [NEXT]: [130, 131, 132, 133, 134] };
// November: dansk tid = UTC+1.
const REGISTERED = '2026-11-22T10:00:00Z'; // 11.00
const RACE_SESSION = '2026-11-22T15:01:00Z'; // 16.01
const EVENING = '2026-11-22T19:00:00Z'; // 20.00
const LAST_MINUTE = '2026-11-22T22:59:00Z'; // 23.59
const JUST_AFTER = '2026-11-22T23:00:30Z'; // 00.00.30 den 23/11
const AFTER_MIDNIGHT = '2026-11-22T23:05:00Z'; // 00.05
const RESUMED = '2026-11-22T23:10:00Z'; // 00.10
const LATER = '2026-11-22T23:20:00Z'; // 00.20
const NEXT_MORNING = '2026-11-23T08:00:00Z'; // 09.00
const NEXT_EVENING = '2026-11-23T19:00:00Z'; // 20.00
const NEXT_AFTER_MIDNIGHT = '2026-11-23T23:05:00Z'; // 00.05 den 24/11
// Træthed efter en afregnet dato: åbningen + 5, så næste datos udgangspunkt kan kendes.
const START_FATIGUE = 20, FATIGUE_PER_DATE = 5;
const j = x => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`;

async function applyTrin1(db) {
  const sql = await file('2026-11-12-7982-commit-training-date-tick-samlet-tjek.sql');
  const commit = sql.indexOf('\nCOMMIT;\n') + '\nCOMMIT;\n'.length;
  const heal = sql.indexOf('END $$;', commit) + 'END $$;'.length;
  const tail = sql.slice(heal).replace(/^\s*--.*$/gm, '').trim();
  const [, wait, index] = tail.match(/^(SET lock_timeout = '\d+s';)\s*(CREATE INDEX CONCURRENTLY IF NOT EXISTS [^;]+;)$/) ?? [];
  await db.exec(sql.slice(0, commit)); await db.exec(sql.slice(commit, heal)); await db.exec(wait); await db.exec(index);
}
const twice = async (db, name) => { const sql = await file(name); await db.exec(sql); await db.exec(sql); }; // idempotent

// Same chain as trainingChainRebaseline6470.pglite.test.js, plus the #9435 and #9588 migrations.
async function database({ safeRead = true } = {}) {
  const db = new PGlite();
  await db.exec(await readFile(new URL('./__fixtures__/trainingHeldSchema.sql', import.meta.url), 'utf8'));
  for (const name of ['2026-09-29-5928-training-condition-date.sql', '2026-09-29-5928-training-condition-partial.sql', '2026-09-29-5928-training-condition-recovery.sql', '2026-09-29-5928-training-condition-initialization.sql']) await db.exec(await file(name));
  await db.exec('ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid(); ALTER TABLE app_config ADD COLUMN description text');
  for (const name of ['2026-09-30-5860-shared-race-day-recovery.sql', '2026-10-10-6439-training-follows-rider.sql', '2026-10-01-traen-nu-locks.sql', '2026-10-12-6490-rider-training-seen.sql']) await db.exec(await file(name));
  await db.exec('CREATE TABLE race_entries(race_id uuid,rider_id uuid,team_id uuid,race_role text, PRIMARY KEY(race_id,rider_id))');
  for (const name of ['2026-10-25-6461-train-now-whole-day.sql', '2026-11-09-7737-train-now-instant.sql']) await db.exec(await file(name));
  await applyTrin1(db);
  for (const name of ['2026-11-13-7982-commit-training-date-tick-opslag-pr-rytter.sql', '2026-11-15-7982-settle-race-session.sql', '2026-11-18-7982-race-session-no-provisional.sql', '2026-11-21-7947-effort-executed-level.sql']) await db.exec(await file(name));
  await twice(db, '2026-12-08-6470-training-chain-rebaseline.sql');
  await db.exec('ALTER TABLE riders ADD COLUMN created_at timestamptz, ADD COLUMN acquired_at timestamptz');
  // Tabellerne, #9435-vagten læser (prods kolonner, kun dem funktionen bruger), og holdets plan.
  await db.exec(`CREATE TABLE IF NOT EXISTS teams(id uuid PRIMARY KEY, league_division_id uuid, is_ai boolean, is_bank boolean, is_frozen boolean,
      is_test_account boolean, parked_at timestamptz, comeback_at timestamptz, created_at timestamptz);
    CREATE TABLE IF NOT EXISTS seasons(id uuid PRIMARY KEY, number integer, status text, start_date date, end_date date);
    CREATE TABLE IF NOT EXISTS season_standings(season_id uuid, team_id uuid, league_division_id uuid);
    CREATE TABLE IF NOT EXISTS season_end_claims(season_id uuid, claimed_at timestamptz);
    CREATE TABLE IF NOT EXISTS admin_log(id uuid DEFAULT gen_random_uuid(), action_type text, meta jsonb, created_at timestamptz DEFAULT now());
    CREATE TABLE test_plan(team_id uuid PRIMARY KEY, intensity text NOT NULL);
    ALTER TABLE races ADD COLUMN IF NOT EXISTS league_division_id uuid;
    INSERT INTO teams(id,league_division_id,created_at) VALUES('${TEAM}','${DIVISION}','2026-11-01T10:00:00Z');
    INSERT INTO seasons VALUES('${SEASON}',5,'active','2026-11-01','2026-12-31');
    INSERT INTO test_plan VALUES('${TEAM}','normal');
    INSERT INTO races(id,season_id,league_division_id) VALUES('${id(800)}','${SEASON}','${DIVISION}');
    INSERT INTO race_stage_schedule(race_id,stage_number,game_day,scheduled_at)
      VALUES('${id(800)}',1,125,'2026-11-22T14:00:00Z'),('${id(800)}',2,130,'2026-11-23T14:00:00Z');
    INSERT INTO app_config(key,value) VALUES('training_condition_activation_date',${j(DATE)}),
      ('training_condition_per_date','"on"'),('training_tick_per_race_day','"on"')
      ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value;`);
  await twice(db, '2026-12-18-9435-training-midnight-from.sql');
  if (safeRead) await twice(db, '2026-12-22-9588-midnight-safe-read.sql');
  for (const rider of RIDERS) {
    await db.exec(`INSERT INTO riders(id,team_id,created_at,acquired_at) VALUES('${rider}','${TEAM}','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z');
      INSERT INTO rider_derived_abilities VALUES('${rider}',50,'{}');
      INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${rider}',50,${START_FATIGUE},'2026-11-01T10:00:00Z');`);
  }
  return db;
}

const setSwitch = (db, value) => db.query("UPDATE app_config SET value=$1::jsonb WHERE key='training_midnight_from'", [JSON.stringify(value)]);
const workRow = async (db, date = DATE) => (await db.query(
  'SELECT status,opening_conditions FROM training_date_work WHERE team_id=$1 AND tick_date=$2', [TEAM, date])).rows[0];
// Hver kvittering: én række pr. rytter og løbsdag; en dublet ville give to.
const receipts = async (db, date = DATE) => (await db.query(
  'SELECT rider_id::text, game_day, count(*)::int AS n FROM training_rider_ticks WHERE tick_date=$1 GROUP BY 1,2 ORDER BY 1,2', [date])).rows;
const everyReceiptOnce = (date = DATE) => RIDERS.flatMap(rider => DAYS[date].map(day => ({ rider_id: rider, game_day: day, n: 1 })));
const intensities = async (db, date) => (await db.query(
  "SELECT DISTINCT report->>'intensity' AS i FROM training_rider_ticks WHERE tick_date=$1 ORDER BY 1", [date])).rows.map(row => row.i);
const fatigues = async db => (await db.query('SELECT fatigue::int AS f FROM rider_condition ORDER BY rider_id')).rows.map(row => row.f);
// Præcis tallene i opskriften (docs/TRAINING_RULES.md §1.2): hold, der venter på gårsdagen (også
// dem, natten ikke har registreret endnu), åbne ældre datoer og felter uden kvittering.
const recipe = async (db, today) => (await db.query(`SELECT
  (SELECT count(*)::int FROM teams t WHERE t.is_ai IS NOT TRUE AND public.training_previous_date_open(t.id,$1::date)) AS waiting,
  (SELECT count(*)::int FROM training_date_work w WHERE w.status IN ('pending','partial') AND w.tick_date<$1::date) AS open,
  (SELECT count(*)::int FROM training_date_work w CROSS JOIN LATERAL unnest(w.expected_rider_ids) r(id)
    WHERE w.tick_date=$1::date-1 AND NOT r.id=ANY(w.quarantined_rider_ids)
      AND (SELECT count(*) FROM training_rider_ticks k WHERE k.rider_id=r.id AND k.season_id=w.season_id AND k.tick_date=w.tick_date)<>5) AS missing`, [today])).rows[0];
const ALL_CLOSED = { waiting: 0, open: 0, missing: 0 };

// The real save for one race day (same shape as the engine's report). The plan is read now,
// like the engine does; the date's last race day writes the date's one condition update.
async function commitDay(db, { riders, date, day, at, executedBy = 'assistant' }) {
  const { opening_conditions: openings } = await workRow(db, date);
  const { intensity } = (await db.query('SELECT intensity FROM test_plan WHERE team_id=$1', [TEAM])).rows[0];
  const report = { condition_per_date: true, riders: riders.map(rider => ({
    rider_id: rider, game_day: day, intensity, condition_before_date: openings[rider], condition_observed: openings[rider], missing_evidence: [],
  })) };
  const conditions = day === DAYS[date].at(-1)
    ? riders.map(rider => ({ ...openings[rider], fatigue: openings[rider].fatigue + FATIGUE_PER_DATE, rider_id: rider, updated_at: at })) : [];
  return (await db.query(`SELECT commit_training_date_tick('${TEAM}','${SEASON}','senior',${day},'${date}','{${DAYS[date]}}','${executedBy}',${j(report)},'[]',${j(conditions)},'[]','[]','[]','[]',false,'${at}') AS r`)).rows[0].r;
}

// En lille PostgREST oven på PGlite: samme kald som supabase-js, hver tabel og funktion fra databasen.
const array = value => (Array.isArray(value) ? `{${value.join(',')}}` : value);
function client(db) {
  const calls = [];
  const answer = async run => {
    try { return { data: await run(), error: null }; } catch (error) {
      return { data: null, error: { code: error.code, message: error.message } };
    }
  };
  return {
    calls,
    async rpc(name, args) {
      // #9704: the world before the cutover migration; everything behaves as before.
      if (name === 'training_cutover_state') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      calls.push(name);
      const keys = Object.keys(args);
      const result = await answer(async () => (await db.query(
        `SELECT to_jsonb(public.${name}(${keys.map((key, i) => `${key}=>$${i + 1}`).join(',')})) AS r`, keys.map(key => array(args[key])))).rows[0].r);
      return result.error?.code === '42883'
        ? { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}` } } : result;
    },
    from(table) {
      const where = [], values = [];
      let order = '', limit = '', write = null;
      const add = (sql, value) => { values.push(value); where.push(sql.replace('?', `$${values.length}`)); };
      const run = () => answer(async () => {
        const filter = where.length ? ` WHERE ${where.join(' AND ')}` : '';
        if (write) return write(filter);
        return (await db.query(`SELECT to_jsonb(t) AS row FROM (SELECT * FROM public.${table}${filter}${order}${limit}) t`, values)).rows.map(r => r.row);
      });
      const query = {
        select() { return query; },
        eq(col, value) { add(`${col}=?`, value); return query; },
        lt(col, value) { add(`${col}<?`, value); return query; },
        gte(col, value) { add(`${col}>=?`, value); return query; },
        in(col, list) { add(`${col}::text=ANY(?::text[])`, array(list)); return query; },
        is(col, value) { where.push(`${col} IS ${value === null ? 'NULL' : value}`); return query; },
        order(col, { ascending = true } = {}) { order += `${order ? ',' : ' ORDER BY'} ${col}${ascending ? '' : ' DESC'}`; return query; },
        limit(n) { limit = ` LIMIT ${n}`; return query; },
        range(from, to) { limit = ` LIMIT ${to - from + 1} OFFSET ${from}`; return query; },
        async maybeSingle() { const { data, error } = await run(); return { data: data?.[0] ?? null, error }; },
        single() { return query.maybeSingle(); },
        upsert(rows) {
          write = async () => { for (const row of rows) {
            const cols = Object.keys(row);
            await db.query(`INSERT INTO public.${table}(${cols}) VALUES(${cols.map((_, i) => `$${i + 1}`)}) ON CONFLICT DO NOTHING`, Object.values(row));
          } return null; };
          return query;
        },
        update(patch) {
          write = async filter => {
            const cols = Object.keys(patch), at = values.length;
            await db.query(`UPDATE public.${table} SET ${cols.map((col, i) => `${col}=$${at + i + 1}`)}${filter}`, [...values, ...Object.values(patch)]);
            return null;
          };
          return query;
        },
        then(ok, fail) { return run().then(ok, fail); },
      };
      return query;
    },
  };
}

async function world({ midnightFrom }) {
  __resetNormalizedTrainingDateCacheForTests();
  const db = await database();
  await setSwitch(db, midnightFrom);
  const supabase = client(db);
  const team = { id: TEAM, league_division_id: DIVISION, is_ai: false, parked_at: null, is_bank: false, is_frozen: false,
    is_test_account: false, assistant_autopick_enabled: false, created_at: '2026-11-01T10:00:00Z', comeback_at: null };
  const riders = RIDERS.map(rider => ({ id: rider, team_id: TEAM, squad: 'senior', is_academy: false, is_retired: false,
    pending_team_id: null, created_at: '2026-11-01T10:00:00Z', acquired_at: '2026-11-01T10:00:00Z' }));
  const ran = [], rankings = [];
  let crashOn = null;
  const runDay = async ({ gameDay, eligibleRiderIds, now, tickDateOverride, executedBy }) => {
    // Kørslen dør midt i datoen (genstart, timeout): de tidligere løbsdage er gemt.
    if (gameDay === crashOn) { crashOn = null; throw new Error('worker restarted'); }
    ran.push({ date: tickDateOverride, gameDay, by: executedBy });
    const result = await commitDay(db, { riders: eligibleRiderIds, date: tickDateOverride, day: gameDay, at: now.toISOString(), executedBy });
    return { alreadyRan: result.already_ran === true };
  };
  const loadContext = async ({ tickDate }) => ({ tickDate, teams: [{ ...team }], riders: riders.map(rider => ({ ...rider })),
    races: [], stages: [], runs: [], entries: [], results: [], incidents: [], loads: [], frozenEntries: [], candidateRiderIdsByRace: new Map(),
    gameDaysByDivision: new Map([[DIVISION, DAYS[tickDate]]]) });
  const options = {
    supabase, elapsedClock: () => 0, logger: { error() {}, warn() {}, info() {} },
    loadIndex: loadTrainingDateIndex, loadContext,
    loadTeams: async () => [{ ...team }],
    loadJoinedRiders: async () => [],
    registerWork: registerTrainingDateWork,
    admitRiders: async () => { throw new Error('no late rider in this scenario'); },
    quarantineRiders: async () => { throw new Error('no rider in this scenario is unavailable'); },
    departRiders: async () => [],
    runDay,
    refreshRankings: async args => { rankings.push(args.settlementDates); },
    dispatchAlarms: async () => ({ dates: 0, failed: 0 }),
  };
  const sweep = at => runNormalizedTrainingDateSweep({ ...options, now: new Date(at) });
  const press = at => runTrainNow({ supabase, team, season: { id: SEASON, number: 5, start_date: '2026-11-01' }, now: new Date(at),
    isBetaTester: true, runDay, loadContext, loadDaySpans: async () => new Map(), loadShortRaces: async () => [], logger: null });
  // Et gem af planen gennem den rigtige gem-vagt: 200 = gemt, ellers vagtens svar.
  const savePlan = async (at, intensity) => {
    let status = 200, body = null;
    const res = { status(code) { status = code; return res; }, json(value) { body = value; return res; } };
    let saved = false;
    await createMidnightSaveGuard({ supabase, now: () => new Date(at), captureExceptionFn: error => { throw error; } })(
      { team: { id: TEAM } }, res, () => { saved = true; });
    if (saved) await db.query('UPDATE test_plan SET intensity=$1 WHERE team_id=$2', [intensity, TEAM]);
    return { status, error: body?.error ?? null };
  };
  return { db, supabase, ran, rankings, sweep, press, savePlan, crashAt: day => { crashOn = day; } };
}

// 11.00: datoen registreres; 16.01: en løbssession afregner den ene rytters første løbsdag.
async function partialDay(s) {
  await registerTrainingDateWork({ supabase: s.supabase, teamId: TEAM, seasonId: SEASON, tickDate: DATE, gameDays: DAYS[DATE], riderIds: RIDERS, now: new Date(REGISTERED) });
  await commitDay(s.db, { riders: [RIDERS[0]], date: DATE, day: DAYS[DATE][0], at: RACE_SESSION });
  assert.equal((await workRow(s.db)).status, 'partial');
}

test('#9435 PGlite-forløb: åben kl. 20, delvist efter midnat, genoptaget og færdig uden dobbelte kvitteringer', async () => {
  const s = await world({ midnightFrom: DATE });
  await partialDay(s);
  // 20.00: datoen afregnes ved midnat, så aftenkørslen rører den ikke.
  const evening = await s.sweep(EVENING);
  assert.equal(evening.failed, 0);
  assert.deepEqual(s.ran, [], 'intet afregnes kl. 20');
  assert.equal((await workRow(s.db)).status, 'partial', 'datoen er stadig åben');
  // 00.05: datoen er nu gårsdag og afregnes, men kørslen dør på tredje løbsdag.
  s.crashAt(DAYS[DATE][2]);
  const first = await s.sweep(AFTER_MIDNIGHT);
  assert.ok(first.failed >= 1, 'den afbrudte kørsel tælles som fejlet');
  assert.equal((await workRow(s.db)).status, 'partial', 'delvist afregnet efter midnat');
  assert.deepEqual(s.ran.map(r => r.gameDay), DAYS[DATE].slice(0, 2));
  assert.deepEqual(await recipe(s.db, NEXT), { waiting: 1, open: 1, missing: 2 }, 'opskriften viser den åbne gårsdag');
  // 00.10: næste kørsel genoptager og gør datoen færdig.
  const resumed = await s.sweep(RESUMED);
  assert.equal(resumed.failed, 0);
  assert.equal((await workRow(s.db)).status, 'complete');
  assert.deepEqual(await recipe(s.db, NEXT), ALL_CLOSED);
  // Hver rytter har alle fem løbsdage, præcis én kvittering hver, også rytteren fra løbssessionen.
  assert.deepEqual(await receipts(s.db), everyReceiptOnce());
  assert.deepEqual(await fatigues(s.db), [START_FATIGUE + FATIGUE_PER_DATE, START_FATIGUE + FATIGUE_PER_DATE], 'datoens tilstand skrives én gang');
  // Ranglisten fik besked om gårsdagens afregning (#9571).
  assert.ok(s.rankings.some(dates => dates?.includes(DATE)), JSON.stringify(s.rankings));
  // 00.20: intet køres igen.
  const before = s.ran.length;
  await s.sweep(LATER);
  assert.equal(s.ran.length, before);
  assert.deepEqual(await receipts(s.db), everyReceiptOnce());
});

test('#9435 PGlite-forløb: slukket afregnes datoen ved aftenkørslen kl. 20 som før', async () => {
  const s = await world({ midnightFrom: 'off' });
  await partialDay(s);
  const evening = await s.sweep(EVENING);
  assert.equal(evening.failed, 0);
  assert.equal((await workRow(s.db)).status, 'complete');
  assert.deepEqual(await receipts(s.db), everyReceiptOnce());
  const before = s.ran.length;
  await s.sweep(AFTER_MIDNIGHT);
  assert.equal(s.ran.length, before, 'intet afregnes igen efter midnat');
});

test('#9588 tændt samme dag: holdet trykker aldrig, og spillet træner det automatisk efter kl. 24', async () => {
  const s = await world({ midnightFrom: 'off' });
  // Kontakten tændes om eftermiddagen, før kl. 20. Ingen har rørt datoen.
  await setSwitch(s.db, DATE);
  await s.sweep(EVENING);
  assert.equal(await workRow(s.db), undefined, 'kl. 20 er datoen hverken registreret eller afregnet');
  await s.sweep(LAST_MINUTE);
  assert.deepEqual(s.ran, [], 'heller ikke kl. 23.59');
  const night = await s.sweep(AFTER_MIDNIGHT);
  assert.equal(night.failed, 0);
  assert.equal((await workRow(s.db)).status, 'complete');
  assert.deepEqual(await receipts(s.db), everyReceiptOnce());
  assert.ok(s.ran.every(r => r.by === 'assistant' && r.date === DATE), 'kun gårsdagen, og automatisk');
  assert.equal(await workRow(s.db, NEXT), undefined, 'den nye dag er ikke rørt');
});

test('#9588 tryk kl. 23.59: holdet er trænet, natten gør intet om, og den nye dag er åben med det samme', async () => {
  const s = await world({ midnightFrom: DATE });
  await s.sweep(EVENING);
  const pressed = await s.press(LAST_MINUTE);
  assert.equal(pressed.status, 200, JSON.stringify(pressed.body));
  assert.equal(pressed.body.tickDate, DATE, 'trykket gælder dagen, der er ved at slutte');
  assert.equal((await workRow(s.db)).status, 'complete');
  assert.deepEqual(await receipts(s.db), everyReceiptOnce());
  assert.ok(s.ran.every(r => r.by === 'manager'));
  const before = s.ran.length;
  await s.sweep(AFTER_MIDNIGHT);
  assert.equal(s.ran.length, before, 'natten træner ikke holdet igen');
  assert.deepEqual(await receipts(s.db), everyReceiptOnce());
  // Gårsdagen er lukket, så både gem og et nyt tryk går igennem uden ventetid.
  assert.equal((await s.savePlan(LATER, 'hard')).status, 200);
  const next = await s.press(LATER);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.tickDate, NEXT);
  assert.deepEqual(await receipts(s.db, NEXT), everyReceiptOnce(NEXT));
});

test('#9588 tryk kl. 23.59, der bliver afbrudt: natten gør det færdigt, og et tryk lige efter midnat venter', async () => {
  const s = await world({ midnightFrom: DATE });
  s.crashAt(DAYS[DATE][3]);
  await assert.rejects(s.press(LAST_MINUTE), /worker restarted/);
  assert.equal((await workRow(s.db)).status, 'partial');
  // 00.00.30: gårsdagen er åben. Trykket afvises, og den nye dag får ingen række.
  const early = await s.press(JUST_AFTER);
  assert.deepEqual([early.status, early.body.error], [409, 'previous_date_open']);
  assert.equal(await workRow(s.db, NEXT), undefined);
  const night = await s.sweep(AFTER_MIDNIGHT);
  assert.equal(night.failed, 0);
  assert.equal((await workRow(s.db)).status, 'complete');
  assert.deepEqual(await receipts(s.db), everyReceiptOnce(), 'hvert felt præcis én gang på tværs af tryk og nat');
  // Den nye dag starter fra gårsdagens færdige tilstand, ikke fra den gamle.
  assert.equal((await s.press(LATER)).status, 200);
  for (const rider of RIDERS) assert.equal((await workRow(s.db, NEXT)).opening_conditions[rider].fatigue, START_FATIGUE + FATIGUE_PER_DATE);
});

test('#9588 plan ændret efter midnat: gemmet venter, og gårsdagen trænes på planen fra før kl. 24', async () => {
  const s = await world({ midnightFrom: DATE });
  // Kl. 23.59 må planen stadig ændres: den gælder dagen, der trænes kl. 24.
  assert.equal((await s.savePlan(LAST_MINUTE, 'easy')).status, 200);
  // 00.00.30: holdet er ikke registreret endnu, men natten vil gøre det. Både gem og tryk venter,
  // og opskriften tæller holdet med, selv om der endnu ikke er en åben dato i tabellen.
  assert.deepEqual(await recipe(s.db, NEXT), { waiting: 1, open: 0, missing: 0 });
  assert.deepEqual(await s.savePlan(JUST_AFTER, 'hard'), { status: 409, error: 'previous_date_settling' });
  assert.equal((await s.press(JUST_AFTER)).body.error, 'previous_date_open');
  // Afregningen dør midtvejs; gemmet venter stadig, så resten af gårsdagen får samme plan.
  s.crashAt(DAYS[DATE][2]);
  await s.sweep(AFTER_MIDNIGHT);
  assert.deepEqual(await s.savePlan(AFTER_MIDNIGHT, 'hard'), { status: 409, error: 'previous_date_settling' });
  await s.sweep(RESUMED);
  assert.deepEqual(await intensities(s.db, DATE), ['easy'], 'alle fem felter fulgte planen fra før midnat');
  // Lukket: planen kan gemmes, og den gælder den nye dag.
  assert.equal((await s.savePlan(LATER, 'hard')).status, 200);
  await s.sweep(NEXT_AFTER_MIDNIGHT);
  assert.deepEqual(await intensities(s.db, NEXT), ['hard']);
  assert.deepEqual(await intensities(s.db, DATE), ['easy']);
});

test('#9588 slukket igen, når alle gårsdage er lukket: den nye dag afregnes kl. 20 som før, uden huller', async () => {
  const s = await world({ midnightFrom: DATE });
  await s.sweep(AFTER_MIDNIGHT);
  assert.deepEqual(await recipe(s.db, NEXT), ALL_CLOSED, 'opskriftens tal er 0: der må slukkes');
  await setSwitch(s.db, 'off');
  const asked = s.supabase.calls.filter(name => name === 'training_previous_date_open').length;
  assert.equal((await s.savePlan(NEXT_MORNING, 'hard')).status, 200);
  assert.equal(s.supabase.calls.filter(name => name === 'training_previous_date_open').length, asked, 'slukket spørger gem-vagten ikke databasen');
  await s.sweep(NEXT_MORNING);
  assert.equal(await workRow(s.db, NEXT), undefined, 'dagen er åben til kl. 20');
  const evening = await s.sweep(NEXT_EVENING);
  assert.equal(evening.failed, 0);
  assert.equal((await workRow(s.db, NEXT)).status, 'complete');
  await s.sweep(NEXT_AFTER_MIDNIGHT);
  for (const date of [DATE, NEXT]) assert.deepEqual(await receipts(s.db, date), everyReceiptOnce(date), date);
  assert.deepEqual(await fatigues(s.db), RIDERS.map(() => START_FATIGUE + 2 * FATIGUE_PER_DATE), 'to datoer, to opdateringer');
});

test('#9588 slukkes der, mens en gårsdag er åben, kan et gem ændre den: derfor kræver opskriften 0 åbne', async () => {
  const s = await world({ midnightFrom: DATE });
  s.crashAt(DAYS[DATE][2]);
  await s.sweep(AFTER_MIDNIGHT);
  assert.equal((await recipe(s.db, NEXT)).waiting, 1);
  await setSwitch(s.db, 'off');
  assert.equal((await s.savePlan(RESUMED, 'hard')).status, 200);
  await s.sweep(LATER);
  assert.deepEqual(await intensities(s.db, DATE), ['hard', 'normal'], 'gårsdagen blev trænet på to planer');
  assert.deepEqual(await receipts(s.db), everyReceiptOnce(), 'men stadig præcis én gang pr. felt');
});

// #9588 punkt 3: en ødelagt transition_at i admin_log må ikke stoppe registrering og gem for alle.
async function finalDate(options) {
  const db = await database(options);
  await setSwitch(db, DATE);
  await db.exec(`UPDATE seasons SET status='completed', end_date='${DATE}';
    INSERT INTO seasons VALUES('${id(901)}',6,'active','${NEXT}','2027-01-31');
    DELETE FROM race_stage_schedule WHERE game_day=130;`);
  const open = async () => (await db.query(`SELECT training_previous_date_open('${TEAM}','${NEXT}') AS open`)).rows[0].open;
  const log = at => db.query("INSERT INTO admin_log(action_type,meta) VALUES('season_transition',jsonb_build_object('from_season_id',$1::uuid,'transition_at',$2::text))", [SEASON, at]);
  return { db, open, log };
}
const BROKEN = [`${DATE}Tfoo`, `${DATE}T25:99:00Z`, `${DATE}T17:00:00 Nowhere/City`];

test('#9588 uden den sikre læsning fejler hele funktionen på ét ødelagt tidspunkt (rød før)', async () => {
  for (const value of BROKEN) {
    const { open, log } = await finalDate({ safeRead: false });
    assert.equal(await open(), true);
    await log(value);
    await assert.rejects(open(), undefined, value);
  }
});

test('#9588 et ødelagt skiftetidspunkt springes over; et gyldigt gælder stadig', async () => {
  const { db, open, log } = await finalDate();
  for (const value of BROKEN) await log(value);
  assert.equal(await open(), true, 'finaldagen er stadig åben for holdet');
  // Skiftet skete kl. 18 (17Z); et hold oprettet kl. 21 hører til den nye sæson og venter ikke.
  await log(`${DATE}T17:00:00Z`);
  assert.equal(await open(), true, 'holdet fandtes før skiftet');
  await db.exec(`UPDATE teams SET created_at='${DATE}T20:00:00Z'`);
  assert.equal(await open(), false, 'det gyldige tidspunkt er skæringstiden');
});
