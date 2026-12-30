// #9704: a season cutover next to training on a real PostgreSQL (PGlite = 17), built from the
// real migrations: the settlement chain as it stands in the repo today, the cutover (#9302),
// the midnight date (#9435) and #9704 itself. `migrated: false` is the database as it is until
// auto-migrate has run. Teams, riders and numbers are made up.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { prepareSeasonStartResets } from '../seasonCutoverPreparation9302.js';

export const file = async name => (await readFile(new URL(`../../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
export const MIGRATION = '2026-12-22-9704-cutover-training-apart.sql';
export const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
export const S6 = id(906), S7 = id(907);
export const FRIDAY = '2026-12-25', FINAL = '2026-12-26', SUNDAY = '2026-12-27';
export const DAYS = { [FRIDAY]: [130, 131, 132, 133, 134], [FINAL]: [135, 136, 137, 138, 139], [SUNDAY]: [-5, -4, -3, -2, -1] };
// Danish winter time = UTC+1.
export const AT = {
  friday: '2026-12-25T10:00:00Z', morning: '2026-12-26T10:00:00Z', cutover: '2026-12-26T16:00:00Z', opened: '2026-12-26T16:10:00Z',
  evening: '2026-12-26T19:30:00Z', night: '2026-12-26T23:05:00Z', nightAgain: '2026-12-26T23:10:00Z', sunday: '2026-12-27T10:00:00Z',
};
/** One race day's fatigue in the stand-in engine; the reset's start level comes from the real reset. */
export const LOAD_PER_DAY = 2;
const j = value => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;

async function applyTrin1(db) {
  const sql = await file('2026-11-12-7982-commit-training-date-tick-samlet-tjek.sql');
  const commit = sql.indexOf('\nCOMMIT;\n') + '\nCOMMIT;\n'.length;
  const heal = sql.indexOf('END $$;', commit) + 'END $$;'.length;
  const tail = sql.slice(heal).replace(/^\s*--.*$/gm, '').trim();
  const [, wait, index] = tail.match(/^(SET lock_timeout = '\d+s';)\s*(CREATE INDEX CONCURRENTLY IF NOT EXISTS [^;]+;)$/) ?? [];
  for (const part of [sql.slice(0, commit), sql.slice(commit, heal), wait, index]) await db.exec(part);
}

export async function applyCutoverTraining(db) { const sql = await file(MIGRATION); await db.exec(sql); await db.exec(sql); } // idempotent

export async function buildDatabase(db, { migrated = true, midnightFrom = FINAL, activation = FINAL } = {}) {
  const apply = async (...names) => { for (const name of names) await db.exec(await file(name)); };
  await db.exec(await readFile(new URL('./trainingHeldSchema.sql', import.meta.url), 'utf8'));
  await apply('2026-09-29-5928-training-condition-date.sql', '2026-09-29-5928-training-condition-partial.sql',
    '2026-09-29-5928-training-condition-recovery.sql', '2026-09-29-5928-training-condition-initialization.sql');
  await db.exec('ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid(); ALTER TABLE app_config ADD COLUMN description text');
  await apply('2026-09-30-5860-shared-race-day-recovery.sql', '2026-10-10-6439-training-follows-rider.sql', '2026-10-01-traen-nu-locks.sql',
    '2026-10-12-6490-rider-training-seen.sql', '2026-10-27-7282-bridge-date-registration.sql');
  await db.exec('CREATE TABLE race_entries(race_id uuid,rider_id uuid,team_id uuid,race_role text, PRIMARY KEY(race_id,rider_id))');
  await apply('2026-11-07-7832-late-team-training-date.sql', '2026-11-09-7737-train-now-instant.sql');
  await applyTrin1(db);
  await apply('2026-11-13-7982-commit-training-date-tick-opslag-pr-rytter.sql', '2026-11-15-7982-settle-race-session.sql',
    '2026-11-18-7982-race-session-no-provisional.sql', '2026-11-21-7947-effort-executed-level.sql', '2026-12-08-6470-training-chain-rebaseline.sql');
  // The other tables the cutover and the sweep read, with the columns they use.
  await db.exec(`ALTER TABLE riders ADD COLUMN created_at timestamptz, ADD COLUMN acquired_at timestamptz, ADD COLUMN squad text DEFAULT 'senior',
      ADD COLUMN is_academy boolean DEFAULT false, ADD COLUMN pending_team_id uuid;
    ALTER TABLE races ADD COLUMN league_division_id integer, ADD COLUMN squad text DEFAULT 'senior', ADD COLUMN cancelled_at timestamptz;
    CREATE TABLE teams(id uuid PRIMARY KEY, division integer, league_division_id integer, u23_league_division_id integer, junior_league_division_id integer,
      is_ai boolean DEFAULT false, is_bank boolean DEFAULT false, is_frozen boolean DEFAULT false, is_test_account boolean DEFAULT false,
      assistant_autopick_enabled boolean DEFAULT false, parked_at timestamptz, comeback_at timestamptz, created_at timestamptz);
    CREATE TABLE seasons(id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL, start_date date, end_date date);
    CREATE TABLE season_standings(season_id uuid, team_id uuid, league_division_id integer);
    CREATE TABLE season_end_claims(season_id uuid PRIMARY KEY, claimed_at timestamptz NOT NULL);
    CREATE TABLE admin_log(id uuid DEFAULT gen_random_uuid(), action_type text, meta jsonb, created_at timestamptz DEFAULT now());
    CREATE TABLE sale_escrows(status text);
    CREATE TABLE training_plans(team_id uuid, rider_id uuid, season_id uuid, focus text, intensity text, PRIMARY KEY(team_id,rider_id,season_id));
    -- The rank rollover (#9302) has its own tests; here it only has to exist.
    CREATE FUNCTION apply_global_rank_season_rollover(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'applied' $$;`);
  await apply('2026-12-08-9302-season-cutover.sql', '2026-12-08-9302-season-resume.sql', '2026-12-18-9435-training-midnight-from.sql',
    '2026-12-22-9588-midnight-safe-read.sql');
  if (migrated) await applyCutoverTraining(db);
  await db.exec(`INSERT INTO seasons VALUES('${S6}',6,'active','2026-11-30',NULL),('${S7}',7,'upcoming','${SUNDAY}',NULL);
    INSERT INTO app_config(key,value) VALUES('training_condition_activation_date','"${activation}"'),('season_fatigue_reset_enabled','"on"') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value;
    UPDATE app_config SET value='"${midnightFrom}"' WHERE key='training_midnight_from';`);
  let race = 700;
  for (const [date, seasonId] of [[FRIDAY, S6], [FINAL, S6]]) for (const pool of [1, 2]) {
    const raceId = id(race++);
    await db.exec(`INSERT INTO races(id,season_id,league_division_id,status,stages_completed) VALUES('${raceId}','${seasonId}',${pool},'completed',5);
      INSERT INTO race_stage_schedule VALUES('${raceId}',1,${DAYS[date][2]},'${date}T14:00:00Z');
      INSERT INTO race_simulation_runs(race_id,stage_number,entrant_snapshot) VALUES('${raceId}',1,'[]');`);
  }
  return db;
}

/** A PostgREST-shaped client over the database: the filters and the one embed the code uses. */
export function restClient(db) {
  const lit = value => (value === null ? 'NULL' : typeof value === 'object' ? `'${JSON.stringify(value).replace(/'/g, "''")}'` : `'${String(value).replace(/'/g, "''")}'`);
  const failure = error => ({ data: null, error: { code: error.code, message: error.message } });
  return {
    async rpc(name, args = {}) {
      try {
        const keys = Object.keys(args);
        const call = `public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(',')})`;
        const { rows: [kind] } = await db.query('SELECT prorettype::regtype::text AS type FROM pg_proc WHERE proname=$1 LIMIT 1', [name]);
        const { rows } = await db.query(kind?.type === 'void' ? `SELECT ${call}::text AS r` : `SELECT to_jsonb(${call}) AS r`, keys.map(key => args[key]));
        return { data: kind?.type === 'void' ? null : rows[0].r, error: null };
      } catch (error) { /* best-effort: returned as the answer's error, as PostgREST does */ return failure(error); }
    },
    from(table) {
      const where = [], order = [];
      let joined = false, limit = null, offset = 0;
      const col = key => (key.includes('.') ? key : `t.${key}`);
      const run = async () => {
        try {
          const { rows } = await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t ${joined ? 'JOIN races ON races.id = t.race_id' : ''}
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${order.length ? `ORDER BY ${order.join(',')}` : ''}
            ${limit === null ? '' : `LIMIT ${limit}`} OFFSET ${offset}`);
          return { data: rows.map(({ row }) => row), error: null };
        } catch (error) { /* best-effort: same as rpc above */ return failure(error); }
      };
      const add = text => { where.push(text); return query; };
      const query = {
        select(columns = '') { joined = columns.includes('races!inner'); return query; },
        eq: (key, value) => add(`${col(key)} = ${lit(value)}`), neq: (key, value) => add(`${col(key)} <> ${lit(value)}`),
        gte: (key, value) => add(`${col(key)} >= ${lit(value)}`), lt: (key, value) => add(`${col(key)} < ${lit(value)}`), lte: (key, value) => add(`${col(key)} <= ${lit(value)}`),
        in: (key, values) => add(values.length ? `${col(key)} IN (${values.map(lit).join(',')})` : 'false'),
        is: key => add(`${col(key)} IS NULL`), not: key => add(`${col(key)} IS NOT NULL`), contains: (key, value) => add(`${col(key)} @> ${lit(value)}`),
        order(key, { ascending = true } = {}) { order.push(`${col(key)} ${ascending ? 'ASC' : 'DESC'}`); return query; },
        limit(count) { limit = count; return query; },
        range(from, to) { offset = from; limit = to - from + 1; return run(); },
        async maybeSingle() { const { data, error } = await run(); return { data: data?.[0] ?? null, error }; },
        single: () => query.maybeSingle(),
        then: (ok, fail) => run().then(ok, fail),
      };
      return query;
    },
  };
}

export async function addTeam(db, team, riders, { pool = 1, isAi = false } = {}) {
  await db.exec(`INSERT INTO teams(id,division,league_division_id,is_ai,created_at) VALUES('${team}',${pool},${pool},${isAi},'2026-11-01T10:00:00Z');
    INSERT INTO season_standings VALUES('${S6}','${team}',${pool});`);
  for (const rider of riders) await db.exec(`INSERT INTO riders(id,team_id,created_at,acquired_at) VALUES('${rider}','${team}','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z');
    INSERT INTO rider_derived_abilities VALUES('${rider}',50,'{}');
    INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${rider}',50,60,'2026-12-24T23:05:00Z');
    INSERT INTO training_plans VALUES('${team}','${rider}','${S6}','climbing','hard');`);
}

export const register = (client, { team, riders, date, season = S6, at }) => client.rpc('register_training_date_work', {
  p_team_id: team, p_season_id: season, p_tick_date: date, p_game_days: DAYS[date], p_expected_rider_ids: riders, p_registered_at: at });
export const workRow = async (db, team, date, season = S6) => (await db.query(
  'SELECT * FROM training_date_work WHERE team_id=$1 AND tick_date=$2 AND season_id=$3', [team, date, season])).rows[0];
export const condition = async (db, rider) => (await db.query('SELECT form,fatigue FROM rider_condition WHERE rider_id=$1', [rider])).rows[0];
/** Receipts per rider and race day; a duplicate would show as a longer list. */
export const receipts = async (db, rider, date) => (await db.query(
  'SELECT game_day FROM training_rider_ticks WHERE rider_id=$1 AND tick_date=$2 ORDER BY game_day', [rider, date])).rows.map(row => row.game_day);
export const stamp = (db, { team, riders, date, at }) => db.exec(riders.map(rider =>
  `INSERT INTO training_train_now_locks(rider_id,tick_date,season_id,team_id,pressed_at,instant_at) VALUES('${rider}','${date}','${S6}','${team}','${at}','${at}');`).join(''));

/**
 * One race day through the real settlement RPC, with a report shaped like the engine's. The
 * stand-in engine adds LOAD_PER_DAY fatigue per race day to the date's OPENING, as the real one
 * computes a date, so a wrong opening shows in the final numbers. A stamped rider writes the
 * provisional state after every race day and closes with the one that fills his last gap.
 */
export async function trainDay(db, { team, season = S6, date, day, riders, at, by = 'assistant' }) {
  const work = await workRow(db, team, date, season);
  const list = `'{${riders.join(',')}}'::uuid[]`;
  const current = Object.fromEntries((await db.query(`SELECT rider_id, to_jsonb(c) AS c FROM rider_condition c WHERE rider_id = ANY(${list})`)).rows.map(row => [row.rider_id, row.c]));
  const stamped = new Set((await db.query(`SELECT rider_id FROM training_train_now_locks WHERE tick_date='${date}' AND instant_at IS NOT NULL AND rider_id = ANY(${list})`)).rows.map(row => row.rider_id));
  const open = [];
  for (const rider of riders) {
    const done = await receipts(db, rider, date);
    if (!done.includes(day) && !work.quarantined_rider_ids.includes(rider)) open.push({ rider, done });
  }
  if (!open.length) return { already_ran: true };
  const report = { condition_per_date: true, riders: open.map(({ rider, done }) => ({ rider_id: rider, game_day: day, intensity: 'normal',
    condition_before_date: work.opening_conditions[rider], condition_observed: current[rider], expected_date_receipt_days: done, missing_evidence: [] })) };
  const conditions = open.flatMap(({ rider, done }) => {
    const opening = work.opening_conditions[rider];
    if (!opening) return [];
    const state = { ...opening, rider_id: rider, fatigue: opening.fatigue + LOAD_PER_DAY * (done.length + 1), updated_at: at };
    if (stamped.has(rider)) return [done.length === 4 ? state : { rider_id: rider, form: state.form, fatigue: state.fatigue, provisional: true }];
    return day === DAYS[date].at(-1) ? [state] : [];
  });
  // The engine sends the stage loads it counted; the settlement refuses a date whose loads differ (#9935).
  const loads = (await db.query(`SELECT rider_id,race_id,stage_number,game_day,load FROM training_race_loads WHERE season_id='${season}' AND tick_date='${date}' AND rider_id = ANY(${list})`)).rows;
  return (await db.query(`SELECT commit_training_date_tick('${team}','${season}','senior',${day},'${date}','{${DAYS[date]}}','${by}',${j(report)},'[]',${j(conditions)},'[]','[]','[]',${j(loads)},false,'${at}') AS r`)).rows[0].r;
}

/**
 * The cutover through the real RPCs and the real reset code, in the worker's order
 * (seasonCutoverWorker9302 + seasonTransition). `between(phase)` runs after each commit.
 */
export async function runCutover(db, client, { at = AT.cutover, openedAt = AT.opened, promote = [], stopAfter = null, between = async () => {} } = {}) {
  const token = randomUUID();
  const must = async (name, args) => {
    const { data, error } = await client.rpc(name, args);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return data;
  };
  const identity = { p_from: S6, p_to: S7, p_token: token };
  const progress = await must('claim_season_cutover', { ...identity, p_now: at });
  if (progress.status !== 'claimed') return progress;
  const mark = phase => must('record_season_cutover_progress', { ...identity, p_phase: phase, p_now: at });
  const steps = [
    ['claim', async () => {}],
    ['standings', () => progress.standings_completed_at || mark('standings')],
    ['movement', async () => {
      if (progress.movement_completed_at) return;
      for (const { team, pool } of promote) await must('move_cutover_team', { p_from: S6, p_token: token, p_now: at, p_team_id: team, p_division: pool, p_pool_id: pool });
      await mark('movement');
    }],
    ['season_end', () => progress.season_end_completed_at || mark('season_end')],
    ['resets', () => prepareSeasonStartResets({ supabase: client, fromSeasonId: S6, season: { id: S7, number: 7, start_date: SUNDAY }, now: new Date(at) })],
    ['season_start', () => progress.start_completed_at || mark('season_start')],
    ['opened', () => must('publish_ready_season_cutover', { p_from_season_id: S6, p_to_season_id: S7, p_now: openedAt, p_check_only: false })],
  ];
  for (const [phase, step] of steps) {
    await step();
    await between(phase);
    if (phase === stopAfter) return { status: 'stopped', phase };
  }
  return { status: 'published' };
}
