// #6490 / #9205: apply_training_resettlement_6490 mod en rigtig Postgres (PGlite = PostgreSQL 17).
// Writeren giver et `unknown_pending`-pas tilbage som træning, kun når slottet var ukendt på grund
// af et aflyst løb, der aldrig startede. Minimale tabeller med prods kolonner for det, funktionen
// læser og skriver. Kilde-hash-funktionen er en stub, der læser en testtabel, så en ændret kilde
// kan simuleres. Opdigtede id'er.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { closePgliteAfterTest } from './testdb/closePgliteAfterTest.ts';

const MIGRATION = '2026-12-05-6490-resettle-cancelled-race-slot.sql';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SEASON = id(900);
const TEAM = id(800);
const RACE = id(700);
const NOW = '2026-12-05T10:00:00Z';
const LOCK_TABLES = ['development_curve_b_transition_members', 'private_config', 'race_entry_days', 'race_simulation_runs',
  'race_stage_profiles', 'race_stage_schedule', 'rider_ownership_events', 'seasons', 'staff_derived_abilities', 'team_facilities',
  'team_staff', 'team_training_rules', 'teams', 'training_group_members', 'training_groups', 'training_plans', 'training_race_loads',
  'training_week_plans', 'users'];
const REQUIRED = ['app_config', 'development_curve_b_transition_members', 'private_config', 'race_entry_days', 'race_results',
  'race_simulation_runs', 'race_stage_profiles', 'race_stage_schedule', 'races', 'rider_ownership_events', 'riders', 'seasons',
  'staff_derived_abilities', 'team_facilities', 'team_staff', 'team_training_rules', 'teams', 'training_condition_settlements',
  'training_date_work', 'training_group_members', 'training_groups', 'training_plans', 'training_race_loads', 'training_rider_ticks',
  'training_week_plans', 'users'];
const HASHES = Object.fromEntries(REQUIRED.map((t) => [t, 'a'.repeat(64)]));

async function database() {
  const db = closePgliteAfterTest(new PGlite());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    ${LOCK_TABLES.map((t) => `CREATE TABLE public.${t} (id int);`).join('\n')}
    CREATE TABLE public.app_config (key text PRIMARY KEY, value jsonb);
    INSERT INTO public.app_config VALUES ('training_condition_per_date','"on"'), ('training_tick_per_race_day','"on"');
    CREATE TABLE public.races (id uuid PRIMARY KEY, stages_completed int NOT NULL DEFAULT 0, cancelled_at timestamptz);
    CREATE TABLE public.race_results (race_id uuid, rider_id uuid);
    CREATE TABLE public.riders (id uuid PRIMARY KEY, team_id uuid, is_retired boolean DEFAULT false);
    CREATE TABLE public.rider_derived_abilities (rider_id uuid PRIMARY KEY, flat int, climbing int, ability_progress jsonb);
    CREATE TABLE public.rider_condition (rider_id uuid PRIMARY KEY, form int, fatigue int, injured_until date);
    CREATE TABLE public.training_rider_ticks (rider_id uuid, season_id uuid, game_day int, tick_date date, team_id uuid, report jsonb,
      created_at timestamptz DEFAULT now(), PRIMARY KEY (rider_id, season_id, game_day));
    CREATE TABLE public.training_condition_settlements (rider_id uuid, season_id uuid, tick_date date, team_id uuid, status text,
      opening_condition jsonb, applied_condition jsonb, missing_evidence jsonb NOT NULL DEFAULT '[]', PRIMARY KEY (rider_id, season_id, tick_date));
    CREATE TABLE public.training_date_work (team_id uuid, season_id uuid, tick_date date, game_days int[], expected_rider_ids uuid[],
      quarantined_rider_ids uuid[] NOT NULL DEFAULT '{}', quarantine_evidence jsonb NOT NULL DEFAULT '[]', status text,
      missing_evidence jsonb NOT NULL DEFAULT '[]', opening_conditions jsonb, updated_at timestamptz, PRIMARY KEY (team_id, season_id, tick_date));
    CREATE TABLE public.training_compensation_receipts (rider_id uuid NOT NULL, season_id uuid NOT NULL, game_day integer NOT NULL,
      tick_date date NOT NULL, team_id uuid NOT NULL, plan_hash text NOT NULL, payload jsonb NOT NULL, applied_at timestamptz NOT NULL,
      PRIMARY KEY (rider_id, season_id, game_day));
    -- Stub: the real function digests 26 tables. Here one row decides, so a changed source can be simulated.
    CREATE TABLE public.test_source_hashes (hashes jsonb);
    CREATE FUNCTION public.training_compensation_6061_source_hashes(uuid[], uuid[], uuid[], date) RETURNS jsonb
      LANGUAGE sql STABLE AS $$ SELECT hashes FROM public.test_source_hashes $$;
  `);
  await db.query('INSERT INTO public.test_source_hashes VALUES ($1)', [HASHES]);
  const sql = (await readFile(new URL(`../../database/${MIGRATION}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  await db.exec(sql);
  return db;
}

// Two riders on one team date: rider 1 and 2 both lost race day 27 to the cancelled race.
async function seed(db, { cancelled = true, stagesCompleted = 0, intensity = 'unknown_pending' } = {}) {
  await db.query('INSERT INTO public.races VALUES ($1, $2, $3)', [RACE, stagesCompleted, cancelled ? '2026-12-05T08:00:00Z' : null]);
  const riders = [id(1), id(2)];
  for (const r of riders) {
    await db.query('INSERT INTO public.riders VALUES ($1, $2, false)', [r, TEAM]);
    await db.query(`INSERT INTO public.rider_derived_abilities VALUES ($1, 40, 30, '{"flat": 10}')`, [r]);
    await db.query('INSERT INTO public.rider_condition VALUES ($1, 55, 20, NULL)', [r]);
    for (const gd of [25, 26, 27, 28, 29]) {
      const report = gd === 27 ? { rider_id: r, intensity } : { rider_id: r, intensity: 'hard' };
      await db.query('INSERT INTO public.training_rider_ticks (rider_id, season_id, game_day, tick_date, team_id, report) VALUES ($1, $2, $3, $4, $5, $6)',
        [r, SEASON, gd, '2026-12-04', TEAM, report]);
    }
    await db.query(`INSERT INTO public.training_condition_settlements VALUES ($1, $2, '2026-12-04', $3, 'needs_reconciliation', '{}', '{}', $4)`,
      [r, SEASON, TEAM, JSON.stringify([{ gameDay: 27, raceId: RACE, stageNumber: 1 }])]);
  }
  const missing = riders.map((r) => ({ gameDay: 27, raceId: RACE, stageNumber: 1, rider_id: r }));
  await db.query(`INSERT INTO public.training_date_work (team_id, season_id, tick_date, game_days, expected_rider_ids, status, missing_evidence)
    VALUES ($1, $2, '2026-12-04', '{25,26,27,28,29}', $3, 'needs_reconciliation', $4)`, [TEAM, SEASON, riders, JSON.stringify(missing)]);
}

async function payload(db, { riders = [id(1), id(2)], kind = 'free_slot', patch = { flat: 41, ability_progress: { flat: 3 } } } = {}) {
  const plans = [];
  for (const r of riders) {
    const abilities = (await db.query('SELECT to_jsonb(a) AS j FROM public.rider_derived_abilities a WHERE rider_id = $1', [r])).rows[0].j;
    const condition = (await db.query('SELECT to_jsonb(c) AS j FROM public.rider_condition c WHERE rider_id = $1', [r])).rows[0].j;
    plans.push({ rider_id: r, team_id: TEAM, season_id: SEASON, current_condition: condition, expected_abilities: abilities, patch,
      days: [{ key: `6061:${SEASON}:27:${r}`, gameDay: 27, tickDate: '2026-12-04', kind, progress: { flat: 3 }, gains: { flat: 1 } }] });
  }
  const plan = { issue: 6490, policy: 'current_plans_current_engine', through: '2026-12-04', calculation_hash: 'x',
    source_scope: { rider_ids: riders, team_ids: [TEAM], season_ids: [SEASON] }, source_hashes: HASHES,
    summary: { riders: plans.length, rider_days: plans.length }, plans, case: { tick_date: '2026-12-04' } };
  const raw = JSON.stringify(plan);
  return { raw, hash: createHash('sha256').update(raw).digest('hex') };
}
const apply = async (db, { raw, hash }, now = NOW) => (await db.query('SELECT public.apply_training_resettlement_6490($1, $2, $3) AS r', [raw, hash, now])).rows[0].r;
const rejects = (promise, pattern) => assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });

test('gives the unknown pass back: abilities, receipt, marker, settlement and team date complete', async () => {
  const db = await database();
  await seed(db);
  const p = await payload(db);
  const result = await apply(db, p);
  assert.deepEqual(result, { already_applied: false, rider_days: 2, settlements_completed: 2, dates_completed: 1 });
  const ability = (await db.query('SELECT flat, climbing, ability_progress FROM public.rider_derived_abilities WHERE rider_id = $1', [id(1)])).rows[0];
  assert.deepEqual(ability, { flat: 41, climbing: 30, ability_progress: { flat: 3 } });
  const tick = (await db.query('SELECT report FROM public.training_rider_ticks WHERE rider_id = $1 AND game_day = 27', [id(1)])).rows[0].report;
  assert.equal(tick.intensity, 'unknown_pending', 'the original receipt stays; the marker records what was given back');
  assert.equal(tick.resettle_6490.status, 'applied');
  assert.equal(tick.resettle_6490.plan_hash, p.hash);
  const receipt = (await db.query('SELECT game_day, plan_hash, payload FROM public.training_compensation_receipts WHERE rider_id = $1', [id(1)])).rows[0];
  assert.equal(receipt.game_day, 27);
  assert.equal(receipt.payload.issue, 6490);
  assert.deepEqual(receipt.payload.resolved_evidence, [{ gameDay: 27, raceId: RACE, stageNumber: 1 }], 'the reason the slot was unknown is kept');
  const settlement = (await db.query('SELECT status, missing_evidence FROM public.training_condition_settlements WHERE rider_id = $1', [id(1)])).rows[0];
  assert.deepEqual(settlement, { status: 'complete', missing_evidence: [] });
  const work = (await db.query('SELECT status, missing_evidence FROM public.training_date_work')).rows[0];
  assert.deepEqual(work, { status: 'complete', missing_evidence: [] });
  const condition = (await db.query('SELECT form, fatigue FROM public.rider_condition WHERE rider_id = $1', [id(1)])).rows[0];
  assert.deepEqual(condition, { form: 55, fatigue: 20 }, 'form and fatigue are never touched');
});

test('idempotent: the same approved file again is a no-op', async () => {
  const db = await database();
  await seed(db);
  const p = await payload(db);
  await apply(db, p);
  assert.deepEqual(await apply(db, p), { already_applied: true, rider_days: 2 });
  assert.equal((await db.query('SELECT flat FROM public.rider_derived_abilities WHERE rider_id = $1', [id(1)])).rows[0].flat, 41);
});

test('one rider resettled, the other still open: the team date stays needs_reconciliation', async () => {
  const db = await database();
  await seed(db);
  const result = await apply(db, await payload(db, { riders: [id(1)] }));
  assert.equal(result.dates_completed, 0);
  const work = (await db.query('SELECT status, missing_evidence FROM public.training_date_work')).rows[0];
  assert.equal(work.status, 'needs_reconciliation');
  assert.deepEqual(work.missing_evidence.map((e) => e.rider_id), [id(2)]);
});

test('fail-closed: the race is not cancelled, or it started', async () => {
  for (const options of [{ cancelled: false }, { stagesCompleted: 1 }]) {
    const db = await database();
    await seed(db, options);
    await rejects(apply(db, await payload(db)), /not a cancelled race that never started/);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM public.training_compensation_receipts")).rows[0].n, 0);
  }
});

test('fail-closed: a race with a result is never treated as cancelled-before-start', async () => {
  const db = await database();
  await seed(db);
  await db.query('INSERT INTO public.race_results VALUES ($1, $2)', [RACE, id(1)]);
  await rejects(apply(db, await payload(db)), /not a cancelled race that never started/);
});

test('fail-closed: a settlement with evidence on a day outside the plan is never half-credited', async () => {
  const db = await database();
  await seed(db);
  await db.query(`UPDATE public.training_condition_settlements SET missing_evidence = missing_evidence || $2::jsonb WHERE rider_id = $1`,
    [id(1), JSON.stringify([{ gameDay: 28, raceId: RACE, stageNumber: 2 }])]);
  await rejects(apply(db, await payload(db)), /Settlement not fully resolved/);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.training_compensation_receipts")).rows[0].n, 0);
});

test('fail-closed: the slot is not an unknown deadline tick', async () => {
  const db = await database();
  await seed(db, { intensity: 'hard' });
  await rejects(apply(db, await payload(db)), /not an unknown deadline tick/);
});

test('fail-closed: only a free training slot, never a race or bound rest', async () => {
  const db = await database();
  await seed(db);
  await rejects(apply(db, await payload(db, { kind: 'bound_rest' })), /Only a free training slot/);
});

test('fail-closed: abilities, condition or source changed since the dry-run', async () => {
  const db = await database();
  await seed(db);
  const p = await payload(db);
  await db.query('UPDATE public.rider_derived_abilities SET climbing = 31 WHERE rider_id = $1', [id(2)]);
  await rejects(apply(db, p), /Current abilities changed/);
  await db.query('UPDATE public.rider_derived_abilities SET climbing = 30 WHERE rider_id = $1', [id(2)]);
  await db.query('UPDATE public.rider_condition SET fatigue = 21 WHERE rider_id = $1', [id(1)]);
  await rejects(apply(db, p), /condition or injury changed/);
  await db.query('UPDATE public.rider_condition SET fatigue = 20 WHERE rider_id = $1', [id(1)]);
  await db.query(`UPDATE public.test_source_hashes SET hashes = jsonb_set(hashes, '{training_rider_ticks}', '"${'b'.repeat(64)}"')`);
  await rejects(apply(db, p), /source changed \(training_rider_ticks\)/);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.training_compensation_receipts")).rows[0].n, 0, 'nothing is written');
});

test('fail-closed: wrong hash, wrong issue, open cutoff, reduced ability', async () => {
  const db = await database();
  await seed(db);
  const p = await payload(db);
  await rejects(apply(db, { raw: p.raw, hash: 'c'.repeat(64) }), /Approved file hash mismatch/);
  const asIssue = (issue) => { const raw = JSON.stringify({ ...JSON.parse(p.raw), issue }); return { raw, hash: createHash('sha256').update(raw).digest('hex') }; };
  await rejects(apply(db, asIssue(6061)), /Verified resettlement plan required/);
  await rejects(apply(db, p, '2026-12-04T20:00:00Z'), /Closed resettlement cutoff required/);
  await rejects(apply(db, await payload(db, { patch: { flat: 39 } })), /cannot reduce/);
});

test('only service_role may call the writer', async () => {
  const db = await database();
  const grant = (role) => db.query(`SELECT has_function_privilege($1, 'public.apply_training_resettlement_6490(text,text,timestamptz)', 'EXECUTE') AS ok`, [role]);
  assert.equal((await grant('authenticated')).rows[0].ok, false);
  assert.equal((await grant('anon')).rows[0].ok, false);
  assert.equal((await grant('service_role')).rows[0].ok, true);
});

// Dirigent 7/12: en dato mere end 4/12, og writeren tager rytter-dato-låsen
// ('training-condition:<rytter>:<dato>'), som commit_training_date_tick og startliste-triggeren
// (#9231) bruger. En sen startliste-række kan så aldrig krydse flippet til 'complete'.
test('two dates (3/12 and 4/12): both slots are given back, and every rider-date lock is held', async () => {
  const db = await database();
  await seed(db); // 4/12, løbsdag 27
  const RACE2 = id(701);
  await db.query('INSERT INTO public.races VALUES ($1, 0, $2)', [RACE2, '2026-12-05T08:00:00Z']);
  const riders = [id(1), id(2)];
  for (const r of riders) {
    for (const gd of [20, 21, 22, 23, 24]) {
      const report = gd === 22 ? { rider_id: r, intensity: 'unknown_pending' } : { rider_id: r, intensity: 'hard' };
      await db.query('INSERT INTO public.training_rider_ticks (rider_id, season_id, game_day, tick_date, team_id, report) VALUES ($1, $2, $3, $4, $5, $6)',
        [r, SEASON, gd, '2026-12-03', TEAM, report]);
    }
    await db.query(`INSERT INTO public.training_condition_settlements VALUES ($1, $2, '2026-12-03', $3, 'needs_reconciliation', '{}', '{}', $4)`,
      [r, SEASON, TEAM, JSON.stringify([{ gameDay: 22, raceId: RACE2, stageNumber: 1 }])]);
  }
  await db.query(`INSERT INTO public.training_date_work (team_id, season_id, tick_date, game_days, expected_rider_ids, status, missing_evidence)
    VALUES ($1, $2, '2026-12-03', '{20,21,22,23,24}', $3, 'needs_reconciliation', $4)`,
  [TEAM, SEASON, riders, JSON.stringify(riders.map((r) => ({ gameDay: 22, raceId: RACE2, stageNumber: 1, rider_id: r })))]);
  const base = JSON.parse((await payload(db)).raw);
  for (const plan of base.plans) {
    plan.days.push({ key: `6061:${SEASON}:22:${plan.rider_id}`, gameDay: 22, tickDate: '2026-12-03', kind: 'free_slot', progress: { flat: 3 }, gains: { flat: 1 } });
  }
  base.summary.rider_days = 4;
  const raw = JSON.stringify(base);
  const hash = createHash('sha256').update(raw).digest('hex');
  await db.exec('BEGIN');
  const result = (await db.query('SELECT public.apply_training_resettlement_6490($1, $2, $3) AS r', [raw, hash, NOW])).rows[0].r;
  assert.deepEqual(result, { already_applied: false, rider_days: 4, settlements_completed: 4, dates_completed: 2 });
  const held = async (rider, date) => (await db.query(`SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND granted
    AND ((classid::bigint << 32) | objid::bigint) = hashtextextended('training-condition:' || $1 || ':' || $2, 0)) AS h`, [rider, date])).rows[0].h;
  for (const r of riders) for (const date of ['2026-12-03', '2026-12-04']) assert.equal(await held(r, date), true, `lock ${r} ${date}`);
  await db.exec('COMMIT');
  const statuses = (await db.query("SELECT tick_date::text d, status FROM public.training_condition_settlements ORDER BY tick_date, rider_id")).rows;
  assert.deepEqual(statuses.map((x) => x.status), ['complete', 'complete', 'complete', 'complete']);
  const work = (await db.query('SELECT tick_date::text d, status FROM public.training_date_work ORDER BY tick_date')).rows;
  assert.deepEqual(work, [{ d: '2026-12-03', status: 'complete' }, { d: '2026-12-04', status: 'complete' }]);
});
