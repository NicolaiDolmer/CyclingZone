// #6470 / Sentry CYCLINGZONE-A6 ("Training date requires reconciliation"), prod 7/12.
// Forløbet genskabt mod en rigtig Postgres (PGlite = PostgreSQL 17) med prods afregnings-kæde
// (commit_training_date_tick som efter 2026-11-21-7947, = prod 8/12):
//   6/12 registreres 07:09 UTC, fire løbsdage afregnes 19:25, den sidste venter (A8).
//   7/12 registreres 11:02 UTC og fryser tilstanden fra FØR 6/12 er afregnet.
//   6/12's sidste løbsdag afregnes 13:30 (efter #9256) og skriver ny træthed.
//   7/12 afregnes 19:00: nu <> frosset -> karantæne (unsafe_current_state), needs_reconciliation.
// Regel 1: 6/12's afregning giver 7/12 den nye tilstand som udgangspunkt i samme transaktion.
// Regel 2: en karantæne, som kun 6/12's kvittering forklarer, genprøves og afregnes.
// Aliaser og opdigtede id'er, ingen prod-data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { makeLoggedDayCloseSpanLoader, gameDaySpansByDivision, TrainingDateSpanError, __resetTrainingDayCloseStateForTests } from './trainingDayCloseTrigger.js';
import { runNormalizedTrainingDateSweep, healExplainedTrainingQuarantine, TRAINING_QUARANTINE_HEAL_CALLS, __resetNormalizedTrainingDateCacheForTests } from './trainingDateClose.js';

const file = async name => (await readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const MIGRATION = '2026-12-08-6470-training-chain-rebaseline.sql';
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SEASON = id(900), TEAM = id(1), OTHER_TEAM = id(2);
const RIDERS = [id(11), id(12), id(13)];
const D6 = '2026-12-06', D7 = '2026-12-07', D8 = '2026-12-08';
const DAYS = { '2026-12-04': [24, 25, 26, 27, 28], '2026-12-05': [30, 31, 32, 33, 34], [D6]: [35, 36, 37, 38, 39], [D7]: [40, 41, 42, 43, 44], [D8]: [45, 46, 47, 48, 49] };
const AT = {
  registered6: '2026-12-06T07:09:36Z', evening6: '2026-12-06T19:25:32Z', registered7: '2026-12-07T11:02:29Z',
  late6: '2026-12-07T13:30:25Z', evening7: '2026-12-07T19:00:00Z', heal: '2026-12-08T09:00:00Z', registered8: '2026-12-08T08:00:00Z',
};
const FATIGUE_AFTER_6 = { [RIDERS[0]]: 18, [RIDERS[1]]: 17, [RIDERS[2]]: 18 };
const j = x => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`;
const arr = ids => `'{${ids.join(',')}}'::uuid[]`;

async function applyTrin1(db) {
  const sql = await file('2026-11-12-7982-commit-training-date-tick-samlet-tjek.sql');
  const commit = sql.indexOf('\nCOMMIT;\n') + '\nCOMMIT;\n'.length;
  const heal = sql.indexOf('END $$;', commit) + 'END $$;'.length;
  const tail = sql.slice(heal).replace(/^\s*--.*$/gm, '').trim();
  const [, wait, index] = tail.match(/^(SET lock_timeout = '\d+s';)\s*(CREATE INDEX CONCURRENTLY IF NOT EXISTS [^;]+;)$/) ?? [];
  await db.exec(sql.slice(0, commit)); await db.exec(sql.slice(commit, heal)); await db.exec(wait); await db.exec(index);
}

// Same chain as trainingLateRider8606.pglite.test.js: prods commit_training_date_tick after 21/11.
async function database({ withMigration = true } = {}) {
  const db = new PGlite();
  await db.exec(await readFile(new URL('./__fixtures__/trainingHeldSchema.sql', import.meta.url), 'utf8'));
  for (const name of ['2026-09-29-5928-training-condition-date.sql', '2026-09-29-5928-training-condition-partial.sql', '2026-09-29-5928-training-condition-recovery.sql', '2026-09-29-5928-training-condition-initialization.sql']) await db.exec(await file(name));
  await db.exec('ALTER TABLE race_results ADD COLUMN rider_id uuid; ALTER TABLE training_day_runs ADD COLUMN id uuid DEFAULT gen_random_uuid(); ALTER TABLE app_config ADD COLUMN description text');
  for (const name of ['2026-09-30-5860-shared-race-day-recovery.sql', '2026-10-10-6439-training-follows-rider.sql', '2026-10-01-traen-nu-locks.sql']) await db.exec(await file(name));
  await db.exec('CREATE TABLE race_entries(race_id uuid,rider_id uuid,team_id uuid,race_role text, PRIMARY KEY(race_id,rider_id))');
  await db.exec(await file('2026-11-09-7737-train-now-instant.sql'));
  await applyTrin1(db);
  for (const name of ['2026-11-13-7982-commit-training-date-tick-opslag-pr-rytter.sql', '2026-11-15-7982-settle-race-session.sql', '2026-11-18-7982-race-session-no-provisional.sql', '2026-11-21-7947-effort-executed-level.sql']) await db.exec(await file(name));
  // Prods register_training_date_work (#8089, = prod 8/12); kun den funktion fra migrationen.
  await db.exec('CREATE TABLE rider_training_seen(rider_id uuid PRIMARY KEY)');
  const v8089 = await file('2026-11-13-8089-ny-rytter-starttilstand.sql');
  const start = v8089.indexOf('CREATE OR REPLACE FUNCTION public.register_training_date_work(');
  await db.exec(v8089.slice(start, v8089.indexOf('$function$;', start) + '$function$;'.length));
  if (withMigration) await migrate(db);
  return db;
}
async function migrate(db) { await db.exec(await file(MIGRATION)); await db.exec(await file(MIGRATION)); } // idempotent

async function addRiders(db, riders = RIDERS, team = TEAM) {
  for (const rider of riders) {
    await db.exec(`INSERT INTO riders(id,team_id) VALUES('${rider}','${team}');
      INSERT INTO rider_derived_abilities VALUES('${rider}',50,'{}');
      INSERT INTO rider_condition(rider_id,form,fatigue,updated_at) VALUES('${rider}',50,20,'2026-12-06T13:15:03Z');`);
  }
}
const register = (db, date, at, riders = RIDERS, team = TEAM) => db.query(
  `SELECT register_training_date_work('${team}','${SEASON}','${date}','{${DAYS[date]}}',${arr(riders)},NULL,'${at}')`);
const workRow = async (db, date, team = TEAM) => (await db.query(
  'SELECT * FROM training_date_work WHERE team_id=$1 AND tick_date=$2', [team, date])).rows[0];
const condition = async (db, rider) => (await db.query('SELECT form,fatigue FROM rider_condition WHERE rider_id=$1', [rider])).rows[0];
const count = async (db, sql) => (await db.query(sql)).rows[0].n;

// The real save for one race day, shaped like the engine's report. The date's last race day
// settles the condition: `closing` gives each rider's settled condition (default: unchanged).
async function commitDay(db, { date, day, at, riders = RIDERS, team = TEAM, closing = {}, openings: read = null, raceLoads = [], observeReceipts = false }) {
  const openings = read ?? (await workRow(db, date, team)).opening_conditions;
  const current = Object.fromEntries((await db.query(`SELECT rider_id, to_jsonb(c) AS c FROM rider_condition c WHERE rider_id = ANY(${arr(riders)})`)).rows.map(r => [r.rider_id, r.c]));
  const receiptDays = new Map(observeReceipts ? (await db.query(
    'SELECT rider_id,array_agg(game_day ORDER BY game_day) AS days FROM training_rider_ticks WHERE season_id=$1 AND tick_date=$2 GROUP BY rider_id',
    [SEASON, date])).rows.map(row => [row.rider_id, row.days]) : []);
  const report = { condition_per_date: true, riders: riders.map(rider => ({
    rider_id: rider, game_day: day, intensity: raceLoads.some(load => load.rider_id === rider && load.game_day === day) ? 'race' : 'normal', condition_before_date: openings[rider], condition_observed: current[rider], missing_evidence: [],
    ...(observeReceipts ? { expected_date_receipt_days: receiptDays.get(rider) ?? [] } : {}),
  })) };
  const conditions = day === DAYS[date].at(-1)
    ? riders.map(rider => ({ ...openings[rider], rider_id: rider, ...(closing[rider] ?? {}), updated_at: at })) : [];
  return (await db.query(`SELECT commit_training_date_tick('${team}','${SEASON}','senior',${day},'${date}','{${DAYS[date]}}','assistant',${j(report)},'[]',${j(conditions)},'[]','[]','[]',${j(raceLoads)},false,'${at}') AS r`)).rows[0].r;
}

const closing6 = Object.fromEntries(RIDERS.map(rider => [rider, { fatigue: FATIGUE_AFTER_6[rider] }]));

// Prod 6/12 -> 7/12 up to the late settlement of 6/12's last race day.
async function upToLateSettlement(db) {
  await addRiders(db);
  await register(db, D6, AT.registered6);
  for (const day of DAYS[D6].slice(0, 4)) await commitDay(db, { date: D6, day, at: AT.evening6 });
  await register(db, D7, AT.registered7);
  const frozen7 = (await workRow(db, D7)).opening_conditions;
  for (const rider of RIDERS) assert.equal(frozen7[rider].fatigue, 20, '7/12 frøs tilstanden fra før 6/12 var afregnet');
  await commitDay(db, { date: D6, day: 39, at: AT.late6, closing: closing6 });
  for (const rider of RIDERS) assert.equal((await condition(db, rider)).fatigue, FATIGUE_AFTER_6[rider], '6/12 skrev ny træthed');
}
async function settle7(db, at = AT.evening7) {
  const results = [];
  for (const day of DAYS[D7]) results.push(await commitDay(db, { date: D7, day, at }));
  return results;
}

// ── Forløbet fra prod ──────────────────────────────────────────────────────

test('A6 repro (rød før): prods funktion sætter 7/12 i karantæne, selvom kun 6/12 ændrede rytterne', async () => {
  const db = await database({ withMigration: false });
  await upToLateSettlement(db);
  const [first] = await settle7(db);
  assert.deepEqual([...first.quarantined_rider_ids].sort(), [...RIDERS].sort());
  const work = await workRow(db, D7);
  assert.equal(work.status, 'needs_reconciliation');
  assert.deepEqual(work.quarantine_evidence.map(e => e.reason), RIDERS.map(() => 'unsafe_current_state'));
  assert.equal(await count(db, `SELECT count(*)::int n FROM training_condition_timeout_outbox WHERE tick_date='${D7}'`), 1, 'alarmen (A6) står i køen');
  await db.close();
});

test('regel 1 (grøn efter): 6/12s sene afregning giver 7/12 den nye tilstand, og 7/12 afregnes uden karantæne', async () => {
  const db = await database();
  await upToLateSettlement(db);
  const opening7 = (await workRow(db, D7)).opening_conditions;
  for (const rider of RIDERS) {
    assert.equal(opening7[rider].fatigue, FATIGUE_AFTER_6[rider], 'udgangspunktet er tilstanden efter 6/12');
    assert.deepEqual(opening7[rider], (await db.query('SELECT to_jsonb(c) c FROM rider_condition c WHERE rider_id=$1', [rider])).rows[0].c);
  }
  await settle7(db);
  const work = await workRow(db, D7);
  assert.equal(work.status, 'complete');
  assert.deepEqual(work.quarantined_rider_ids, []);
  assert.equal(await count(db, `SELECT count(*)::int n FROM training_condition_settlements WHERE tick_date='${D7}'`), 3);
  assert.equal(await count(db, `SELECT count(*)::int n FROM training_condition_timeout_outbox`), 0, 'ingen alarm');
  await db.close();
});

test('regel 1: kun når den senere dato frøs præcis samme udgangstilstand; ellers karantæne som før', async () => {
  const db = await database();
  await addRiders(db);
  await register(db, D6, AT.registered6);
  for (const day of DAYS[D6].slice(0, 4)) await commitDay(db, { date: D6, day, at: AT.evening6 });
  // Noget andet flyttede rytter 1 mellem 6/12's start og 7/12's registrering.
  await db.exec(`UPDATE rider_condition SET form=47 WHERE rider_id='${RIDERS[0]}'`);
  await register(db, D7, AT.registered7);
  await db.exec(`UPDATE rider_condition SET form=50 WHERE rider_id='${RIDERS[0]}'`);
  await commitDay(db, { date: D6, day: 39, at: AT.late6, closing: closing6 });
  const opening7 = (await workRow(db, D7)).opening_conditions;
  assert.equal(opening7[RIDERS[0]].form, 47, 'rytter 1 røres ikke');
  assert.equal(opening7[RIDERS[0]].fatigue, 20);
  for (const rider of RIDERS.slice(1)) assert.equal(opening7[rider].fatigue, FATIGUE_AFTER_6[rider], 'de andre får tilstanden efter 6/12');
  await settle7(db);
  const work = await workRow(db, D7);
  assert.deepEqual(work.quarantined_rider_ids, [RIDERS[0]], 'kun den uforklarede forskel går i karantæne');
  assert.equal(await count(db, `SELECT count(*)::int n FROM training_condition_settlements WHERE tick_date='${D7}'`), 2, 'de andre afregnes');
  await db.close();
});

test('regel 1: en senere dato med en kvittering for rytteren røres ikke', async () => {
  const db = await database();
  await addRiders(db);
  await register(db, D6, AT.registered6);
  for (const day of DAYS[D6].slice(0, 4)) await commitDay(db, { date: D6, day, at: AT.evening6 });
  await register(db, D7, AT.registered7);
  await db.exec(`INSERT INTO training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) VALUES('${RIDERS[0]}','${SEASON}',40,'${D7}','${TEAM}','{}')`);
  await commitDay(db, { date: D6, day: 39, at: AT.late6, closing: closing6 });
  const opening7 = (await workRow(db, D7)).opening_conditions;
  assert.equal(opening7[RIDERS[0]].fatigue, 20, 'kvitteringen er regnet fra den gamle tilstand: rør den ikke');
  assert.equal(opening7[RIDERS[1]].fatigue, FATIGUE_AFTER_6[RIDERS[1]]);
  await db.close();
});

// ── Regel 2: prods tilstand heles efter merge ──────────────────────────────

async function prodState() {
  const db = await database({ withMigration: false });
  await upToLateSettlement(db);
  await settle7(db);
  assert.equal((await workRow(db, D7)).status, 'needs_reconciliation');
  await migrate(db);
  return db;
}
// Like the sweep: one date per call, again while the function says there is more.
async function heal(db, at = AT.heal, since = '2026-12-01') {
  const healed = [];
  for (let call = 0; call < 20; call++) {
    const h = (await db.query(`SELECT heal_explained_training_quarantine('${since}','${at}') AS h`)).rows[0].h;
    healed.push(...h.healed);
    if (!h.more) return healed;
  }
  throw new Error('heal did not finish');
}

test('regel 2: prods tre karantæne-ryttere på 7/12 heles og afregnes, uden manuel rettelse', async () => {
  const db = await prodState();
  const healed = await heal(db);
  assert.equal(healed.length, 1);
  assert.deepEqual([...healed[0].rider_ids].sort(), [...RIDERS].sort());
  assert.equal(healed[0].work_status, 'partial');
  let work = await workRow(db, D7);
  assert.deepEqual(work.quarantined_rider_ids, []);
  assert.deepEqual(work.quarantine_evidence, []);
  assert.deepEqual(work.missing_evidence, []);
  for (const rider of RIDERS) assert.equal(work.opening_conditions[rider].fatigue, FATIGUE_AFTER_6[rider]);
  const archived = (await db.query('SELECT rider_id, prior_tick_date::text p, evidence FROM training_quarantine_heals ORDER BY rider_id')).rows;
  assert.deepEqual(archived.map(r => [r.rider_id, r.p]), RIDERS.map(r => [r, D6]), 'hver ophævelse er arkiveret');
  assert.equal(archived[0].evidence[0].reason, 'unsafe_current_state');
  assert.ok((await db.query(`SELECT delivered_at FROM training_condition_timeout_outbox WHERE tick_date='${D7}'`)).rows[0].delivered_at, 'alarmen er lukket');
  await settle7(db, '2026-12-08T09:05:00Z');
  work = await workRow(db, D7);
  assert.equal(work.status, 'complete');
  for (const rider of RIDERS) {
    assert.equal(await count(db, `SELECT count(*)::int n FROM training_rider_ticks WHERE rider_id='${rider}' AND tick_date='${D7}'`), 5);
    const settlement = (await db.query(`SELECT opening_condition FROM training_condition_settlements WHERE rider_id='${rider}' AND tick_date='${D7}'`)).rows[0];
    assert.equal(settlement.opening_condition.fatigue, FATIGUE_AFTER_6[rider], '7/12 regnes fra tilstanden efter 6/12');
  }
  assert.deepEqual(await heal(db, '2026-12-08T09:10:00Z'), [], 'intet at hele bagefter');
  await db.close();
});

test('regel 2: ingen heling, når noget andet end den tidligere kvittering forklarer forskellen', async () => {
  const cases = {
    'tilstanden er flyttet efter 6/12s afregning': db => db.exec(`UPDATE rider_condition SET fatigue=fatigue+1 WHERE rider_id='${RIDERS[0]}'`),
    'en skade siden': db => db.exec(`UPDATE rider_condition SET injured_until='2026-12-10', injury_cause='race_crash' WHERE rider_id='${RIDERS[0]}'`),
    'en kvittering på en senere dato': db => db.exec(`INSERT INTO training_rider_ticks(rider_id,season_id,game_day,tick_date,team_id,report) VALUES('${RIDERS[0]}','${SEASON}',45,'${D8}','${TEAM}','{}')`),
    'en afregning på en senere dato': db => db.exec(`INSERT INTO training_condition_settlements(rider_id,season_id,tick_date,team_id,status) VALUES('${RIDERS[0]}','${SEASON}','${D8}','${TEAM}','complete')`),
    'den tidligere afregning blev ikke ren': db => db.exec(`UPDATE training_condition_settlements SET status='needs_reconciliation' WHERE rider_id='${RIDERS[0]}' AND tick_date='${D6}'`),
    'datoen frøs ikke den tidligere dags udgangstilstand': db => db.exec(`UPDATE training_date_work SET opening_conditions=jsonb_set(opening_conditions,'{${RIDERS[0]},form}','49') WHERE tick_date='${D7}'`),
    'rytteren er pensioneret': db => db.exec(`UPDATE riders SET is_retired=true WHERE id='${RIDERS[0]}'`),
    'rytteren er løsladt': db => db.exec(`UPDATE riders SET team_id=NULL WHERE id='${RIDERS[0]}'`),
    'et løbsstyrt på datoen eller senere': db => db.exec(`INSERT INTO race_stage_schedule VALUES('${id(700)}',1,41,'2026-12-07T13:00:00Z');
      INSERT INTO race_incidents VALUES('${id(700)}',1,'${RIDERS[0]}','crash','abandon',0)`),
    'karantænen havde allerede kvitteringer': db => db.exec(`UPDATE training_date_work SET quarantine_evidence=(SELECT jsonb_agg(CASE WHEN e->>'rider_id'='${RIDERS[0]}'
      THEN jsonb_set(e,'{applied_receipt_days}','[40]') ELSE e END) FROM jsonb_array_elements(quarantine_evidence) e) WHERE tick_date='${D7}'`),
    'en anden karantæne-grund også': db => db.query(`UPDATE training_date_work SET quarantine_evidence=quarantine_evidence||$1::jsonb WHERE tick_date='${D7}'`,
      [JSON.stringify([{ rider_id: RIDERS[0], kind: 'quarantined', reason: 'roster_or_opening_evidence_unavailable', applied_receipt_days: [] }])]),
    'et andet hold har ham på datoen': async db => {
      await db.exec(`INSERT INTO training_date_work(team_id,season_id,tick_date,game_days,expected_rider_ids,deadline_at,status,opening_conditions)
        SELECT '${OTHER_TEAM}',season_id,tick_date,game_days,'{${RIDERS[0]}}',deadline_at,'pending','{}' FROM training_date_work WHERE tick_date='${D7}'`);
    },
  };
  for (const [label, arrange] of Object.entries(cases)) {
    const db = await prodState();
    await arrange(db);
    const healed = await heal(db);
    const ids = healed.flatMap(row => row.rider_ids);
    assert.ok(!ids.includes(RIDERS[0]), `${label}: rytter 1 forbliver i karantæne`);
    assert.deepEqual([...ids].sort(), [...RIDERS.slice(1)].sort(), `${label}: de to andre heles`);
    assert.deepEqual((await workRow(db, D7)).quarantined_rider_ids, [RIDERS[0]], label);
    await db.close();
  }
});

test('regel 2: en rytter heles højst én gang pr. dato, og kun inden for vinduet', async () => {
  let db = await prodState();
  assert.deepEqual(await heal(db, AT.heal, D8), [], 'datoen er uden for vinduet');
  assert.equal((await heal(db)).length, 1);
  // Gen-karantæne efter heling (fx en ny uforklaret forskel): ingen ny heling, ingen løkke.
  await db.query(`SELECT quarantine_training_date_riders('${TEAM}','${SEASON}','${D7}',${arr([RIDERS[0]])},'unsafe_current_state','2026-12-08T09:01:00Z')`);
  assert.deepEqual(await heal(db, '2026-12-08T09:02:00Z'), []);
  assert.deepEqual((await workRow(db, D7)).quarantined_rider_ids, [RIDERS[0]]);
  await db.close();
  db = await database();
  await assert.rejects(db.query(`SELECT heal_explained_training_quarantine(NULL,'${AT.heal}')`), /Heal window required/);
  await db.close();
});

test('regel 1 + 2 sammen: 8/12 frosset før 7/12 heles og afregnes, får 7/12s tilstand som udgangspunkt', async () => {
  const db = await prodState();
  await register(db, D8, AT.registered8);
  assert.equal((await workRow(db, D8)).opening_conditions[RIDERS[0]].fatigue, FATIGUE_AFTER_6[RIDERS[0]]);
  await heal(db);
  // 7/12 afregnes, og rytterne slutter dagen med 3 mere i træthed.
  for (const day of DAYS[D7]) {
    await commitDay(db, { date: D7, day, at: '2026-12-08T09:05:00Z', closing: Object.fromEntries(RIDERS.map(r => [r, { fatigue: FATIGUE_AFTER_6[r] + 3 }])) });
  }
  const opening8 = (await workRow(db, D8)).opening_conditions;
  for (const rider of RIDERS) assert.equal(opening8[rider].fatigue, FATIGUE_AFTER_6[rider] + 3, '8/12 starter efter 7/12');
  for (const day of DAYS[D8]) await commitDay(db, { date: D8, day, at: '2026-12-08T20:00:00Z' });
  assert.equal((await workRow(db, D8)).status, 'complete');
  await db.close();
});

test('migrationen: commit-funktionen er prods 11-21-krop plus kun de to regel 1-blokke, og kun service_role må kalde', async () => {
  const strip = s => s.replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ').trim();
  const body = (sql, name) => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    return sql.slice(start, sql.indexOf('$$;', sql.indexOf('AS $$', start)) + 3);
  };
  const before = body(await file('2026-11-21-7947-effort-executed-level.sql'), 'commit_training_date_tick');
  const after = body(await file(MIGRATION), 'commit_training_date_tick');
  // Exactly two additions: the stale-opening retry and the regel 1 block.
  const anchors = ["OR c.updated_at>p_now)) THEN RAISE EXCEPTION 'Condition injury source changed; retry with current injury and frozen date factors'; END IF;",
    'UPDATE public.training_race_loads SET consumed_at=p_now WHERE season_id=p_season_id AND tick_date=p_tick_date AND rider_id=ANY(v_settling);'];
  let rest = strip(after), expected = strip(before);
  const added = [];
  for (const anchor of anchors) {
    const [head, tail] = expected.split(anchor);
    assert.ok(rest.startsWith(head + anchor), anchor);
    const remaining = rest.slice((head + anchor).length);
    const next = anchors[anchors.indexOf(anchor) + 1];
    const until = next ? tail.split(next)[0] : tail;
    const cut = remaining.indexOf(until.slice(0, 80));
    added.push(remaining.slice(0, cut).trim());
    rest = remaining.slice(cut); expected = tail;
  }
  assert.equal(rest, expected, 'intet andet er ændret');
  assert.match(added[0], /^IF EXISTS\(.*condition_before_date.*RAISE EXCEPTION 'Training date opening changed; retry with the current opening'; END IF;$/);
  assert.match(added[1], /^WITH target AS \(.*FOR UPDATE SKIP LOCKED.*UPDATE public\.training_date_work w SET opening_conditions=w\.opening_conditions\|\|patch\.openings,updated_at=p_now FROM patch WHERE .*;$/);
  const db = await database();
  for (const sig of ['public.heal_explained_training_quarantine(date,timestamptz)',
    'public.training_quarantine_heal_candidates(uuid,uuid,date)',
    'public.commit_training_date_tick(uuid,uuid,text,integer,date,integer[],text,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,boolean,timestamptz)']) {
    const { rows } = await db.query(`SELECT has_function_privilege('anon','${sig}','EXECUTE') anon,
      has_function_privilege('authenticated','${sig}','EXECUTE') auth, has_function_privilege('service_role','${sig}','EXECUTE') service`);
    assert.deepEqual(rows[0], { anon: false, auth: false, service: true }, sig);
  }
  assert.doesNotMatch((await file(MIGRATION)).replace(/^--.*$/gm, ''), /SECURITY DEFINER|DROP |DELETE |TRUNCATE/i);
  await db.close();
});

// ── Afregningen kalder helingen før hver runde ────────────────────────────

test('sweepen hele før indekset læses; fejl og manglende funktion stopper intet', async () => {
  __resetNormalizedTrainingDateCacheForTests();
  const order = [];
  const base = {
    supabase: {}, now: new Date('2026-12-08T09:00:00Z'), elapsedClock: () => 0, logger: { error: (...a) => order.push(['error', a.join(' ')]) },
    loadIndex: async () => { order.push(['index']); return { jobs: [], today: D8, activeSeasonId: SEASON }; },
    dispatchAlarms: async () => ({ dates: 0, failed: 0 }), refreshRankings: async () => {},
  };
  let summary = await runNormalizedTrainingDateSweep({ ...base, healQuarantine: async () => { order.push(['heal']); return [{ rider_ids: RIDERS }]; } });
  assert.deepEqual(order.map(o => o[0]), ['heal', 'index']);
  assert.equal(summary.healed, 3);
  order.length = 0;
  summary = await runNormalizedTrainingDateSweep({ ...base, healQuarantine: async () => { throw new Error('boom'); } });
  assert.deepEqual(order.map(o => o[0]), ['error', 'index']);
  assert.equal(summary.healed, undefined);
  // Det rigtige kald: vindue 7 dage tilbage i dansk tid; før auto-migrate (PGRST202) heles intet.
  const calls = [];
  const rpc = response => ({ rpc: async (name, args) => { calls.push({ name, args }); return response; } });
  assert.equal(await healExplainedTrainingQuarantine({ supabase: rpc({ data: null, error: { code: 'PGRST202', message: 'missing' } }), now: base.now }), null);
  assert.deepEqual(calls[0], { name: 'heal_explained_training_quarantine', args: { p_since: '2026-12-01', p_now: '2026-12-08T09:00:00.000Z' } });
  assert.deepEqual(await healExplainedTrainingQuarantine({ supabase: rpc({ data: { healed: [], more: false }, error: null }), now: base.now }), []);
  // One date per call: called again while the function says there is more, at most TRAINING_QUARANTINE_HEAL_CALLS times.
  let left = 2;
  const more = { rpc: async () => ({ data: { healed: left-- > 0 ? [{ team_id: TEAM, tick_date: D7, rider_ids: [RIDERS[0]] }] : [], more: left >= 0 }, error: null }) };
  assert.equal((await healExplainedTrainingQuarantine({ supabase: more, now: base.now, logger: { info() {} } })).length, 2);
  let calls2 = 0;
  const endless = { rpc: async () => { calls2++; return { data: { healed: [], more: true }, error: null }; } };
  assert.deepEqual(await healExplainedTrainingQuarantine({ supabase: endless, now: base.now }), []);
  assert.equal(calls2, TRAINING_QUARANTINE_HEAL_CALLS);
  await assert.rejects(healExplainedTrainingQuarantine({ supabase: rpc({ data: null, error: { code: 'XX000', message: 'nope' } }), now: base.now }), /heal explained training quarantine: nope/);
});

test('regel 1: en kvittering regnet fra udgangspunktet FØR den sene afregning afvises og gen-forsøges', async () => {
  const db = await database();
  await addRiders(db);
  await register(db, D6, AT.registered6);
  for (const day of DAYS[D6].slice(0, 4)) await commitDay(db, { date: D6, day, at: AT.evening6 });
  await register(db, D7, AT.registered7);
  const stale = (await workRow(db, D7)).opening_conditions; // motoren læste 7/12 her
  await commitDay(db, { date: D6, day: 39, at: AT.late6, closing: closing6 });
  await assert.rejects(commitDay(db, { date: D7, day: 40, at: AT.evening7, openings: stale }), /Training date opening changed; retry with the current opening/);
  assert.equal(await count(db, `SELECT count(*)::int n FROM training_rider_ticks WHERE tick_date='${D7}'`), 0, 'intet gemt fra den gamle beregning');
  await settle7(db); // gen-forsøget læser det nye udgangspunkt
  assert.equal((await workRow(db, D7)).status, 'complete');
  await db.close();
});

test('aftenkørslen selv: helingen sker før indekset, og den helede dato afregnes efter fristen', async () => {
  __resetNormalizedTrainingDateCacheForTests();
  const db = await prodState();
  const supabase = { async rpc(name, args) {
    try {
      assert.equal(name, 'heal_explained_training_quarantine');
      const { rows } = await db.query('SELECT public.heal_explained_training_quarantine($1::date,$2::timestamptz) AS h', [args.p_since, args.p_now]);
      return { data: rows[0].h, error: null };
    } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
  } };
  const team = { id: TEAM, league_division_id: 'd1', is_ai: false, parked_at: null, is_bank: false, is_frozen: false, is_test_account: false, created_at: '2026-11-01T10:00:00Z', comeback_at: null };
  const riders = RIDERS.map(rider => ({ id: rider, team_id: TEAM, squad: 'senior', is_academy: false, is_retired: false, created_at: '2026-11-01T10:00:00Z', acquired_at: '2026-11-01T10:00:00Z' }));
  const ran = [], infos = [];
  const summary = await runNormalizedTrainingDateSweep({
    supabase, now: new Date(AT.heal), elapsedClock: () => 0, logger: { error: (...a) => assert.fail(a.join(' ')), warn: (...a) => assert.fail(a.join(' ')), info: (...a) => infos.push(a) },
    // The real index reads unfinished work; the healed date is 'partial' now, so it is a forced retry.
    loadIndex: async () => {
      const { rows } = await db.query(`SELECT tick_date::text d FROM training_date_work WHERE status IN ('pending','partial') ORDER BY tick_date`);
      return { jobs: rows.map(row => ({ season: { id: SEASON, number: 5 }, tickDate: row.d, forceRetry: true })), today: D8, activeSeasonId: SEASON };
    },
    loadContext: async ({ tickDate }) => ({ tickDate, teams: [{ ...team }], riders: riders.map(r => ({ ...r })), races: [], stages: [], runs: [], entries: [],
      results: [], incidents: [], loads: [], frozenEntries: [], candidateRiderIdsByRace: new Map(), gameDaysByDivision: new Map([['d1', DAYS[tickDate]]]) }),
    loadTeams: async () => [{ ...team }], loadJoinedRiders: async () => [],
    loadWorkRows: async ({ tickDate }) => (await db.query(
      'SELECT team_id,game_days,expected_rider_ids,status,opening_conditions,quarantined_rider_ids FROM training_date_work WHERE season_id=$1 AND tick_date=$2', [SEASON, tickDate])).rows,
    registerWork: async () => { throw new Error('no registration expected'); },
    quarantineRiders: async () => { throw new Error('no quarantine expected'); }, departRiders: async () => [],
    runDay: async ({ gameDay, tickDateOverride, eligibleRiderIds, now }) => {
      ran.push(gameDay);
      const result = await commitDay(db, { date: tickDateOverride, day: gameDay, at: now.toISOString(), riders: eligibleRiderIds });
      return { alreadyRan: result.already_ran === true };
    },
    refreshRankings: async () => {}, dispatchAlarms: async () => ({ dates: 0, failed: 0 }),
  });
  assert.equal(summary.healed, 3);
  assert.equal(infos.length, 1, 'helingen logges som info');
  assert.deepEqual(ran, DAYS[D7]);
  assert.equal((await workRow(db, D7)).status, 'complete');
  assert.equal(await count(db, `SELECT count(*)::int n FROM training_condition_settlements WHERE tick_date='${D7}'`), 3);
  await db.close();
});

const date4 = '2026-12-04', date5 = '2026-12-05';
const closeAt = date => date + 'T20:00:00Z';
const repairMigration = '2026-12-08-9240-owner-gated-training-repair.sql';

async function incidentDb(t) {
  const db = await database();
  t.after(() => db.close());
  await db.exec("ALTER TABLE races ADD COLUMN cancelled_at timestamptz; ALTER TABLE race_entries ADD COLUMN is_auto_filled boolean, ADD COLUMN auto_filled_source text");
  await db.exec((await file('2026-12-06-9231-start-list-owns-date.sql'))
    .replaceAll('clock_timestamp()', "'2026-12-05T10:00:00Z'::timestamptz"));
  await db.exec(await file('2026-12-07-9231-frozen-slot-skip-cancelled.sql'));
  await addRiders(db);
  await db.exec("UPDATE rider_condition SET updated_at='2026-12-03T10:00:00Z'");
  return db;
}

async function settleIncidentDate(db, date) {
  await register(db, date, date + 'T09:00:00Z');
  for (const day of DAYS[date]) await commitDay(db, { date, day, at: closeAt(date) });
}

async function dateSnapshot(db) {
  return (await db.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(w) ORDER BY tick_date, team_id) FROM training_date_work w) AS work,
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY tick_date, rider_id, game_day) FROM training_rider_ticks t) AS ticks,
    (SELECT jsonb_agg(to_jsonb(s) ORDER BY tick_date, rider_id) FROM training_condition_settlements s) AS settlements,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY rider_id) FROM rider_condition c) AS conditions,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY tick_date, team_id) FROM training_condition_timeout_outbox a) AS alarms`)).rows[0];
}

async function repeatSweep(db, { dates, loadSpans, rpc }) {
  const today = dates.at(-1), team = { id: TEAM, league_division_id: 'd2' };
  const jobs = dates.map(tickDate => ({ tickDate, season: { id: SEASON, number: 6 } }));
  const result = await runNormalizedTrainingDateSweep({
    supabase: { rpc }, now: new Date(today + 'T21:00:00Z'), elapsedClock: () => 0,
    loadIndex: async () => ({ jobs, today, activeSeasonId: SEASON }),
    loadTeams: async () => [team],
    loadContext: async ({ tickDate }) => {
      if (loadSpans) await loadSpans({
        supabase: { rpc }, dayStart: new Date(tickDate + 'T00:00:00Z'),
        raceRows: [{ league_division_id: 'd2', squad: 'senior' }],
      });
      return { teams: [team], riders: RIDERS.map(id => ({ id, team_id: TEAM })) };
    },
    loadWorkRows: async ({ tickDate }) => [await workRow(db, tickDate)],
    loadJoinedRiders: async () => [],
    healQuarantine: async () => [],
    dispatchAlarms: async () => ({ dates: 0, failed: 0 }),
    refreshRankings: async () => {},
    runDay: async () => assert.fail('No completed training tick may run again'),
  });
  assert.equal(result.failed, 0);
  assert.equal(result.planned, 0);
}

test('P12: sweep, late race load and selection preserve a complete date', async (t) => {
  const db = await incidentDb(t);
  await settleIncidentDate(db, date4);
  const before = await dateSnapshot(db);
  const race = id(930), rider = RIDERS[0];
  const loads = [{ rider_id: rider, load: 10 }];
  await db.query("INSERT INTO races(id,season_id) VALUES($1,$2)", [race, SEASON]);
  await db.query("INSERT INTO race_stage_schedule VALUES($1,1,27,'2026-12-04T14:20:00Z')", [race]);
  await db.query("INSERT INTO race_simulation_runs(race_id,stage_number,entrant_snapshot,condition_load_snapshot) VALUES($1,1,$2,$3)",
    [race, JSON.stringify([rider]), JSON.stringify(loads)]);
  await assert.rejects(db.query('SELECT record_training_race_load($1,1,$2)', [race, JSON.stringify(loads)]),
    /Race load arrived after date settlement/);
  const anotherRace = id(931);
  await db.query("INSERT INTO races(id,season_id) VALUES($1,$2)", [anotherRace, SEASON]);
  await db.query("INSERT INTO race_stage_schedule VALUES($1,1,27,'2026-12-04T15:20:00Z')", [anotherRace]);
  const rejected = err => err.code === '23514' && /selection_rider_date_settled/.test(err.message);
  await assert.rejects(db.query("INSERT INTO race_entries(race_id,rider_id,team_id,race_role) VALUES($1,$2,$3,'helper')",
    [anotherRace, rider, TEAM]), rejected);
  for (const source of ['hub', 'assistant']) {
    await assert.rejects(db.query('SELECT replace_team_race_entries($1,$2,$3)', [TEAM, anotherRace,
      JSON.stringify([{ rider_id: rider, race_role: 'helper', auto_filled_source: source }])]), rejected);
  }
  __resetNormalizedTrainingDateCacheForTests();
  await repeatSweep(db, { dates: [date4] });
  assert.deepEqual(await dateSnapshot(db), before);
  assert.equal(await count(db, 'SELECT count(*)::int n FROM training_race_loads'), 0);
});

test('P13: sweeping both settled dates after restart adds no ticks, log claims or alarms', async (t) => {
  const db = await incidentDb(t);
  const logMigration = await file('2026-12-08-9240-training-date-cap-log.sql');
  await db.exec(logMigration);
  await db.exec(logMigration);
  await settleIncidentDate(db, date4);
  await settleIncidentDate(db, date5);
  const before = await dateSnapshot(db);
  const rpc = async (name, args) => {
    assert.equal(name, 'claim_training_date_cap_log');
    const { rows } = await db.query('SELECT claim_training_date_cap_log($1,$2) AS claimed', [args.p_tick_date, args.p_skipped]);
    return { data: rows[0].claimed, error: null };
  };
  const logs = [];
  for (let boot = 0; boot < 2; boot++) {
    __resetNormalizedTrainingDateCacheForTests();
    __resetTrainingDayCloseStateForTests();
    const loadSpans = makeLoggedDayCloseSpanLoader({
      logger: { info: line => logs.push(line) },
      load: async () => new Map([['d2', { perDateSkippedGameDays: [23] }]]),
    });
    await repeatSweep(db, { loadSpans, rpc, dates: [date4, date5] });
    assert.equal(logs.length, 2, 'one log per date despite alternating dates and resetting process state');
    assert.equal(await count(db, 'SELECT count(*)::int n FROM training_date_cap_log'), 2);
    assert.deepEqual(await dateSnapshot(db), before);
  }
});

test('P14b: otherwise explainable quarantines on both incident dates stay owner-gated', async (t) => {
  const db = await incidentDb(t);
  for (const [date, rider] of [[date4, RIDERS[0]], [date5, RIDERS[1]]]) {
    await register(db, date, date + 'T09:00:00Z', [rider]);
    await db.query(`INSERT INTO training_condition_settlements(rider_id,season_id,tick_date,team_id,status,opening_condition,applied_condition)
      SELECT $1,$2,DATE '2026-12-03',$3,'complete',opening_conditions->($1::uuid::text),opening_conditions->($1::uuid::text)
      FROM training_date_work WHERE tick_date=$4`, [rider, SEASON, TEAM, date]);
    await db.query('SELECT quarantine_training_date_riders($1,$2,$3,$4,$5,$6)',
      [TEAM, SEASON, date, [rider], 'unsafe_current_state', closeAt(date)]);
    assert.equal((await db.query('SELECT * FROM training_quarantine_heal_candidates($1,$2,$3)', [TEAM, SEASON, date])).rows.length, 1);
  }
  const before = await dateSnapshot(db);
  await db.exec(await file(repairMigration));
  assert.deepEqual(await heal(db), []);
  assert.deepEqual(await dateSnapshot(db), before);
});

test('P15: the date lifecycle preserves the race-or-training invariant from pending through complete', async (t) => {
  const db = await incidentDb(t);
  const activeRace = id(930), cancelledRace = id(931), rider = RIDERS[0];
  await db.query("INSERT INTO races(id,season_id,stages) VALUES($1,$3,2),($2,$3,3)", [activeRace, cancelledRace, SEASON]);
  await db.query(`INSERT INTO race_stage_schedule VALUES
    ($1,1,31,'2026-12-05T14:20:00Z'),($1,2,37,'2026-12-06T14:20:00Z'),
    ($2,1,32,'2026-12-05T14:20:00Z')`, [activeRace, cancelledRace]);
  const loads = [{ rider_id: rider, race_id: activeRace, stage_number: 1, game_day: 31, load: 10 }];
  const recordLoad = () => db.query('SELECT record_training_race_load($1,1,$2)', [activeRace, JSON.stringify(loads)]);
  for (const [raceId, entrant, day] of [[activeRace, rider, 31], [cancelledRace, RIDERS[1], 32]]) {
    await db.query("INSERT INTO race_entries(race_id,rider_id,team_id,race_role) VALUES($1,$2,$3,'helper')", [raceId, entrant, TEAM]);
    await db.query(`INSERT INTO training_train_now_locks(rider_id,team_id,season_id,tick_date,instant_at,instant_entry_snapshot)
      VALUES($1,$2,$3,$4,'2026-12-05T09:00:00Z',$5)`,
    [entrant, TEAM, SEASON, date5, JSON.stringify({ slots: [{ raceId, stageNumber: 1, gameDay: day }] })]);
  }
  await register(db, date5, date5 + 'T09:00:00Z');
  assert.equal((await workRow(db, date5)).status, 'pending');
  await commitDay(db, { date: date5, day: 30, at: closeAt(date5), observeReceipts: true });
  assert.equal((await workRow(db, date5)).status, 'partial');
  await assert.rejects(commitDay(db, { date: date5, day: 31, at: closeAt(date5), observeReceipts: true }), /Frozen training slot requires current race evidence/);
  await db.query("UPDATE races SET cancelled_at='2026-12-05T16:00:00Z' WHERE id=$1", [cancelledRace]);
  await commitDay(db, { date: date5, day: 32, at: closeAt(date5), observeReceipts: true, riders: [RIDERS[1]] });
  await db.query("INSERT INTO race_simulation_runs(race_id,stage_number,entrant_snapshot,condition_load_snapshot) VALUES($1,1,$2,$3)",
    [activeRace, JSON.stringify([rider]), JSON.stringify(loads)]);
  await db.query("UPDATE races SET stages_completed=1 WHERE id=$1", [activeRace]);
  await recordLoad();
  for (const day of DAYS[date5].slice(1)) await commitDay(db, { date: date5, day, at: closeAt(date5), observeReceipts: true, raceLoads: loads });
  assert.equal((await workRow(db, date5)).status, 'complete');
  const { rows } = await db.query(`SELECT t.rider_id,t.game_day,t.report->>'intensity' AS intensity, l.load IS NOT NULL AS raced
    FROM training_rider_ticks t LEFT JOIN training_race_loads l USING (rider_id,season_id,game_day,tick_date)
    WHERE t.tick_date=$1`, [date5]);
  assert.equal(rows.length, 15);
  assert.equal(rows.filter(row => row.raced).length, 1);
  assert.ok(rows.every(row => row.intensity === (row.raced ? 'race' : 'normal')));
  const before = await dateSnapshot(db);
  await recordLoad();
  assert.equal((await commitDay(db, { date: date5, day: 31, at: closeAt(date5), observeReceipts: true, raceLoads: loads })).already_ran, true);
  assert.deepEqual(await dateSnapshot(db), before);
  assert.throws(() => gameDaySpansByDivision(
    [{ race_id: activeRace, game_day: 29 }, { race_id: activeRace, game_day: 34 }],
    new Map([[activeRace, 'd2']]), new Map([['d2', 28]])), TrainingDateSpanError);
});

test('P7: the cancelled junior race does not block the sweep or any frozen training slot', async (t) => {
  const db = await incidentDb(t);
  const raceId = id(930);
  await db.query("INSERT INTO races(id,season_id,stages) VALUES($1,$2,3)", [raceId, SEASON]);
  await db.query("INSERT INTO race_stage_schedule VALUES($1,1,27,'2026-12-04T14:20:00Z')", [raceId]);
  for (const rider of RIDERS) {
    await db.query("INSERT INTO race_entries(race_id,rider_id,team_id,race_role) VALUES($1,$2,$3,'helper')", [raceId, rider, TEAM]);
    await db.query(`INSERT INTO training_train_now_locks(rider_id,team_id,season_id,tick_date,instant_at,instant_entry_snapshot)
      VALUES($1,$2,$3,$4,'2026-12-04T09:00:00Z',$5)`,
    [rider, TEAM, SEASON, date4, JSON.stringify({ slots: [{ raceId, stageNumber: 1, gameDay: 27 }] })]);
  }
  await db.query("UPDATE races SET cancelled_at='2026-12-04T15:00:00Z' WHERE id=$1", [raceId]);
  await register(db, date4, date4 + 'T09:00:00Z');
  __resetNormalizedTrainingDateCacheForTests();
  const result = await runNormalizedTrainingDateSweep({
    supabase: {}, now: new Date(closeAt(date4)), elapsedClock: () => 0,
    loadIndex: async () => ({ jobs: [{ tickDate: date4, season: { id: SEASON, number: 6 } }], today: date4, activeSeasonId: SEASON }),
    loadContext: async () => ({
      teams: [{ id: TEAM, league_division_id: 'd2' }],
      riders: RIDERS.map(id => ({ id, team_id: TEAM })),
      races: [{ id: raceId, cancelled_at: '2026-12-04T15:00:00Z', stages_completed: 0, squad: 'junior' }],
      stages: [{ race_id: raceId, stage_number: 1, game_day: 27 }],
      entries: RIDERS.map(rider_id => ({ rider_id, race_id: raceId })),
    }),
    loadWorkRows: async () => [await workRow(db, date4)],
    loadSweepMemory: async () => false,
    healQuarantine: async () => [],
    dispatchAlarms: async () => ({ dates: 0, failed: 0 }),
    refreshRankings: async () => {},
    runDay: async ({ gameDay, eligibleRiderIds }) => {
      assert.deepEqual(eligibleRiderIds, RIDERS);
      return commitDay(db, { date: date4, day: gameDay, at: closeAt(date4), observeReceipts: true });
    },
  });
  assert.equal(result.failed, 0);
  assert.equal(result.pending, 0);
  assert.equal((await workRow(db, date4)).status, 'complete');
  assert.equal(await count(db, "SELECT count(*)::int n FROM training_rider_ticks WHERE report->>'intensity'='normal'"), 15);
  assert.equal(await count(db, 'SELECT count(*)::int n FROM training_condition_timeout_outbox'), 0);
});
