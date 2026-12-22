// #9302: the season cutover closes the extra signup pools in one database call. Each AI team's
// "is it in a race?" read the whole race_entries table, several times per team. The migration
// writes the question so the indexes are used. The real migrations on PostgreSQL (PGlite): the
// same world is consolidated by the old and the new functions, and must end the same. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = '2026-12-23-9302-ai-retirement-entry-lookup.sql';
const NOW = '2026-12-26T16:00:00Z';
const SEASON = '00000000-0000-0000-0000-000000000906';
const FUNCTIONS = ['ai_team_retirement_reason', 'consolidate_signup_overflow', 'plan_ai_pool_retirements',
  'replace_retired_ai_youth_group', 'reserve_ai_pool_retirements', 'smart_place_signup'];
const RACES = Number(process.env.CZ_9302_RACES ?? 120), POOLS = 4, FREE_SEATS = 3;

const sql = async (name: string) => (await readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

async function openWorld(t: test.TestContext, { migrated }: { migrated: boolean }) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('./testFixtures/aiPoolRetirement.sql', import.meta.url), 'utf8'));
  await db.exec(`
    CREATE TABLE seasons(id uuid PRIMARY KEY, number integer, status text);
    CREATE TABLE season_end_claims(season_id uuid PRIMARY KEY REFERENCES seasons);
    CREATE TABLE private_config(key text PRIMARY KEY, value jsonb);
    CREATE TABLE ops_alert_state(alert_key text PRIMARY KEY, signature text, last_alerted_at timestamptz, updated_at timestamptz);
    ALTER TABLE league_divisions ADD COLUMN squad text DEFAULT 'senior';
    ALTER TABLE teams ADD COLUMN division integer, ADD COLUMN manager_name text, ADD COLUMN balance integer, ADD COLUMN sponsor_income integer;
    ALTER TABLE races ADD COLUMN season_id uuid, ADD COLUMN league_division_id bigint;
    CREATE TABLE race_stage_schedule(race_id uuid, stage_number integer, scheduled_at timestamptz, game_day integer);
    CREATE TABLE race_stage_profiles(race_id uuid, stage_number integer);
    CREATE TABLE rider_physiology_profiles(rider_id uuid);
    CREATE TABLE rider_derived_abilities(rider_id uuid);
    CREATE INDEX idx_race_entries_team_id ON race_entries(team_id);
    CREATE INDEX idx_race_entries_rider_id ON race_entries(rider_id);
    CREATE INDEX idx_riders_team ON riders(team_id);`);
  for (const name of ['2026-09-09-4753-ai-pool-retirement.sql', '2026-09-25-4592-d4-retire-pools.sql', '2026-09-28-4753-youth-pool-retirement-replacement.sql',
    '2026-10-22-7039-youth-retire-vacate-fallback.sql', '2026-12-08-9307-smart-signup-placement.sql', '2026-12-08-9307-smart-signup-z-overflow.sql']) {
    await db.exec(await sql(name));
  }
  const acl = await grants(db);
  if (migrated) {
    await db.exec(await sql(MIGRATION));
    await db.exec(await sql(MIGRATION)); // idempotent
    assert.deepEqual(await grants(db), acl, 'who may call the functions is unchanged');
  }
  // Ordinary pools with a few AI teams each, and one extra pool with two managers and 22 AI teams.
  await db.exec(`
    INSERT INTO seasons VALUES('${SEASON}',6,'active');
    INSERT INTO league_divisions(id,tier,pool_index,label) SELECT i,3,i,'Pool '||i FROM generate_series(1,${POOLS}) i;
    INSERT INTO league_divisions(id,tier,pool_index,label,overflow_season_id) VALUES(50,3,50,'Extra','${SEASON}');
    INSERT INTO teams(id,name,user_id,is_ai,division,league_division_id)
      SELECT md5('team'||p||'-'||i)::uuid,'Team '||p||'-'||i, CASE WHEN i<=humans THEN md5('user'||p||'-'||i)::uuid END, i>humans, 3, p
      FROM (SELECT p, CASE WHEN p=50 THEN 2 ELSE 24-${FREE_SEATS} END AS humans FROM unnest(ARRAY[1,2,3,4,50]) p) pools, generate_series(1,24) i;
    INSERT INTO riders(id,team_id,firstname,lastname) SELECT md5(t.id::text||n)::uuid,t.id,'R',n::text FROM teams t, generate_series(1,20) n;
    -- Raced and completed in the old season; the new season's calendar has entries but nothing has started.
    INSERT INTO races(id,season_id,league_division_id,status,stages_completed)
      SELECT md5('race'||n)::uuid,'${SEASON}',50,CASE WHEN n%3=0 THEN 'scheduled' ELSE 'completed' END,CASE WHEN n%3=0 THEN 0 ELSE 1 END FROM generate_series(1,${RACES}) n;
    INSERT INTO race_entries(race_id,rider_id,team_id) SELECT r.id,x.id,x.team_id FROM races r, riders x WHERE hashtext(r.id::text||x.id::text)%4=0;
    UPDATE races SET league_division_id=1 WHERE status='scheduled';
    -- One of the extra AI teams also holds a place in a full U23 and a full junior group; a spare AI team takes both over.
    INSERT INTO league_divisions(id,tier,pool_index,label,squad) VALUES(21,1,0,'U23','u23'),(33,1,0,'Junior','junior');
    UPDATE teams SET u23_league_division_id=21, junior_league_division_id=33 WHERE id=md5('team50-3')::uuid OR id IN (SELECT id FROM teams WHERE NOT is_ai AND league_division_id<50 ORDER BY id LIMIT 23);
    INSERT INTO riders(id,team_id,firstname,lastname,squad,is_academy) SELECT md5('youth'||n)::uuid,md5('team4-24')::uuid,'Y',n::text,CASE WHEN n<=6 THEN 'u23' ELSE 'junior' END,true FROM generate_series(1,12) n;
    ANALYZE;`);
  return db;
}

const grants = async (db: PGlite) => (await db.query(`SELECT p.oid::regprocedure::text AS f, p.proacl::text AS acl, p.proconfig::text AS config, p.prosecdef
  FROM pg_proc p WHERE proname = ANY($1) ORDER BY 1`, [FUNCTIONS])).rows;

async function consolidate(db: PGlite) {
  const { rows: members } = await db.query(`SELECT id AS "teamId", league_division_id::int AS "poolId" FROM teams WHERE NOT is_ai ORDER BY id`);
  const { rows: extra } = await db.query<{ id: string }>(`SELECT id FROM teams WHERE NOT is_ai AND league_division_id=50 ORDER BY id`);
  const moves = extra.map(({ id }, i) => ({ teamId: id, fromPoolId: 50, toPoolId: i + 1, division: 3 }));
  const started = performance.now();
  const { rows } = await db.query<{ r: unknown }>('SELECT public.consolidate_signup_overflow($1,$2,$3,$4) AS r', [SEASON, JSON.stringify(members), JSON.stringify(moves), NOW]);
  return { result: rows[0].r, seconds: (performance.now() - started) / 1000 };
}

async function world(db: PGlite) {
  const read = async (query: string) => (await db.query(query)).rows;
  return {
    teams: await read('SELECT to_jsonb(t) AS t FROM teams t ORDER BY id'),
    riders: await read('SELECT id,team_id,is_retired,pending_team_id FROM riders ORDER BY id'),
    entries: await read('SELECT * FROM race_entries ORDER BY race_id,rider_id'),
    pools: await read('SELECT id,retired_at FROM league_divisions ORDER BY id'),
  };
}
const scans = async (db: PGlite) => {
  await db.query('SELECT pg_stat_force_next_flush()');
  return Number((await db.query<{ n: string }>(`SELECT seq_scan AS n FROM pg_stat_user_tables WHERE relname='race_entries'`)).rows[0].n);
};

test('#9302 closing the extra pool ends the same as before, and no longer reads every entry per team', async (t) => {
  const measure = async (migrated: boolean) => {
    const db = await openWorld(t, { migrated });
    const before = await scans(db);
    const { result, seconds } = await consolidate(db);
    const reads = await scans(db) - before;
    t.diagnostic(`${migrated ? 'new' : 'old'}: ${seconds.toFixed(1)} s, ${reads} full reads of race_entries`);
    return { result, reads, end: await world(db) };
  };
  const [old, now] = [await measure(false), await measure(true)];
  assert.deepEqual(now.result, { applied: true, retired_pools: 1 });
  assert.deepEqual(now.result, old.result);
  assert.deepEqual(now.end, old.end);
  const spare = (now.end.teams as { t: { name: string; u23_league_division_id: number | null } }[]).find(({ t: team }) => team.name === 'Team 4-24');
  assert.equal(spare?.t.u23_league_division_id, 21, 'the youth places went to the spare team');
  assert.ok(old.reads > 24, `the old form reads the whole table for every team (${old.reads})`);
  assert.equal(now.reads, 0);
});

test('#9302 every obligation still keeps an AI team, and the answers are the same', async (t) => {
  const answers = async (migrated: boolean) => {
    const db = await openWorld(t, { migrated });
    const { rows: ai } = await db.query<{ id: string }>('SELECT id FROM teams WHERE is_ai AND league_division_id=50 ORDER BY id LIMIT 9');
    const rider = (team: number) => `(SELECT id FROM riders WHERE team_id='${ai[team].id}' ORDER BY id LIMIT 1)`;
    // 0: his own entry in a started race. 1: a rider entered for ANOTHER team. 2: only a claimed stage. 3: a future race. 4: nothing.
    // 5: his rider's entry has no team. 6: the rider has left the team, the entry has not. 7: no riders, but an entry. 8: no riders and no entries.
    await db.exec(`DELETE FROM race_entries WHERE team_id IN (${ai.map(({ id }) => `'${id}'`)}) AND race_id IN (SELECT id FROM races WHERE status='scheduled');
      INSERT INTO races(id,status,stages_completed) VALUES(md5('live')::uuid,'scheduled',1),(md5('claimed')::uuid,'scheduled',0),(md5('future')::uuid,'scheduled',0);
      INSERT INTO race_stage_claims VALUES(md5('claimed')::uuid,1,now(),'x');
      INSERT INTO race_entries VALUES(md5('live')::uuid,${rider(0)},'${ai[0].id}'),(md5('live')::uuid,${rider(1)},(SELECT id FROM teams WHERE NOT is_ai LIMIT 1)),
        (md5('claimed')::uuid,${rider(2)},'${ai[2].id}'),(md5('future')::uuid,${rider(3)},'${ai[3].id}'),
        (md5('live')::uuid,${rider(5)},NULL),(md5('live')::uuid,${rider(6)},'${ai[6].id}'),(md5('live')::uuid,${rider(7)},'${ai[7].id}');
      UPDATE riders SET team_id=(SELECT id FROM teams WHERE NOT is_ai LIMIT 1) WHERE id=${rider(6)} OR team_id='${ai[7].id}';
      UPDATE riders SET team_id=NULL WHERE team_id='${ai[8].id}';`);
    return Promise.all(ai.map(async ({ id }) => (await db.query<{ r: string }>('SELECT ai_team_retirement_reason($1) AS r', [id])).rows[0].r));
  };
  const now = await answers(true);
  assert.deepEqual(now, ['inflight_entries', 'inflight_entries', 'inflight_entries', null, null,
    'inflight_entries', 'inflight_entries', 'inflight_entries', null]);
  assert.deepEqual(now, await answers(false));
});

test('#9302 the migration changes those expressions and nothing else, and refuses an unknown version', async (t) => {
  const bodies = async (db: PGlite) => (await db.query<{ d: string }>(`SELECT pg_get_functiondef(p.oid) AS d FROM pg_proc p WHERE proname = ANY($1) ORDER BY p.oid::regprocedure::text`, [FUNCTIONS])).rows.map(({ d }) => d);
  const db = await openWorld(t, { migrated: false });
  const old = await bodies(db);
  await db.exec(await sql(MIGRATION));
  const now = await bodies(db);
  assert.notDeepEqual(now, old);
  // Turned back by hand, the new bodies are the old ones (line breaks aside).
  const back = (d: string) => d.replace(/= ANY\(ARRAY(\(\s*SELECT\s+id\s+FROM\s+public\.riders\s+WHERE\s+team_id\s*=\s*[a-z_.]+\s*\))\)/g, 'IN $1')
    .replace(/0 < \(SELECT count\(\*\) (FROM\s+public\.race_entries\s+e\s+JOIN)/g, 'EXISTS (SELECT 1 $1');
  const flat = (d: string) => d.replace(/\s+/g, ' ');
  assert.deepEqual(now.map((d) => flat(back(d))), old.map(flat));
  assert.equal(now.join('').match(/0 < \(SELECT count\(\*\)/g)?.length, 3);
  assert.equal(now.join('').match(/e\.rider_id\s+= ANY\(ARRAY\(/g)?.length, 10);
  assert.doesNotMatch(now.join(''), /e\.rider_id\s+IN/);

  const rollback = await sql('rollback/2026-12-23-9302-ai-retirement-entry-lookup-rollback.sql');
  await db.exec(rollback);
  await db.exec(rollback); // idempotent
  assert.deepEqual((await bodies(db)).map(flat), old.map(flat), 'the way back');

  await db.exec(`CREATE OR REPLACE FUNCTION public.ai_team_retirement_reason(p_team_id uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text $$`);
  await assert.rejects(db.exec(await sql(MIGRATION)), /ai_team_retirement_reason\(uuid\) is not the version/);
});
