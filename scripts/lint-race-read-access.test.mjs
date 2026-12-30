import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanClient, scanMigration, clientFiles, closedInRequest } from './lint-race-read-access.mjs';

const client = (source) => scanClient('x.ts', source).map((f) => f.message);
const migration = (source, file = '2027-01-01-x.sql') => scanMigration(file, source).map((f) => f.message);
const ok = (source) => assert.deepEqual(client(source), []);
const bad = (source, word) => { const hits = client(source); assert.ok(hits.some((m) => m.includes(word)), `${word}: ${JSON.stringify(hits)}`); };

test('laesninger af de fire aabne felter er i orden, ogsaa over flere linjer og med indlejrede tabeller', () => {
  ok(`db.from("race_entries")\n  .select("rider_id, team_id, rider:rider_id(id, birthdate), team:team_id(id, name)")\n  .eq("race_id", raceId)`);
  ok(`supabase.from('race_entries').select('race_id, is_auto_filled').eq('team_id', id).in('race_id', ids).order('race_id')`);
  ok(`db.from("race_entries").select("race_id, race:race_id!inner(id, status)").eq("rider_id", r).eq("race.status", "scheduled").gt("race.stages_completed", 0).limit(5)`);
  ok(`supabase.from("race_entries").select("race_id, rider:riders(rider_condition(injured_until))", { count: "exact" }).abortSignal(signal)`);
  ok(`supabase.from("race_entries").select("race_id, rider:riders(lastname)").order("lastname", { referencedTable: "riders" })`);
  ok('supabase.from(`race_entries`).select(`race_id`)');
});

test('et lukket felt, hele raekken eller en ukendt liste afvises', () => {
  bad(`supabase.from("race_entries").select("race_id, race_role")`, 'race_role');
  bad(`supabase.from("race_entries").select("rolle:race_role::text")`, 'race_role');
  bad(`supabase.from("race_entries").select("race_id,created_at.max()")`, 'created_at');
  bad(`supabase.from("race_entries").select("*")`, '*');
  bad(`supabase.from("race_entries").select()`, 'select');
  bad(`supabase.from("race_entries").select(COLUMNS)`, 'select');
  bad('supabase.from("race_entries").select(`race_id, ${extra}`)', 'select');
  bad(`const q = supabase.from("race_entries");`, 'select');
});

test('et lukket felt som filter eller sortering afvises', () => {
  bad(`supabase.from("race_entries").select("race_id").eq("race_role", "captain")`, 'race_role');
  bad(`supabase.from("race_entries").select("race_id").order("created_at", { ascending: false })`, 'created_at');
  bad(`supabase.from("race_entries").select("race_id").not("auto_filled_source", "is", null)`, 'auto_filled_source');
  bad(`supabase.from("race_entries").select("race_id").or("race_role.eq.captain")`, 'or');
  bad(`supabase.from("race_entries").select("race_id").eq(column, 1)`, 'eq');
});

test('indlejring fra en anden tabel, raa adresser og tidslinjen afvises', () => {
  bad(`supabase.from("races").select("id, race_entries(race_role)")`, 'race_entries');
  bad('fetch(`${url}/rest/v1/race_entries?select=race_role`)', 'race_entries');
  bad(`supabase.from("race_stage_timelines").select("events")`, 'race_stage_timelines');
  bad(`channel.on("postgres_changes", { table: "race_entries" }, f)`, 'race_entries');
});

test('kommentarer taeller ikke, og en streng med // gemmer ikke resten af linjen', () => {
  ok(`// supabase.from("race_entries").select("*")\n/* race_stage_timelines */ const a = 1;`);
  bad(`const u = "https://x"; supabase.from("race_entries").select("*")`, '*');
});

test('en migration maa ikke aabne tabellerne igen', () => {
  for (const sql of [
    'GRANT SELECT ON public.race_entries TO authenticated;',
    'GRANT ALL ON TABLE race_entries TO anon;',
    'GRANT SELECT (race_id, race_role) ON public.race_entries TO anon, authenticated;',
    'GRANT SELECT, UPDATE ON public.races, public.race_entries TO PUBLIC;',
    'GRANT SELECT (events) ON public.race_stage_timelines TO authenticated;',
    'GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;',
    'CREATE POLICY laes ON public.race_stage_timelines FOR SELECT TO authenticated USING (true);',
    'CREATE POLICY laes ON public.race_stage_timelines USING (true);',
    'CREATE VIEW public.felt AS SELECT * FROM public.race_entries;',
    'CREATE OR REPLACE VIEW felt AS SELECT events FROM race_stage_timelines;',
    'CREATE MATERIALIZED VIEW felt AS SELECT race_role FROM race_entries;',
    `DO $$ BEGIN EXECUTE 'GRANT SELECT ON public.race_entries TO authenticated'; END $$;`,
    'ALTER PUBLICATION supabase_realtime ADD TABLE public.race_entries;',
    'CREATE PUBLICATION alt FOR ALL TABLES;',
    'ALTER PUBLICATION supabase_realtime ADD TABLES IN SCHEMA public;',
    'ALTER POLICY race_stage_timelines_admin_update ON public.race_stage_timelines TO authenticated;',
    'CREATE TABLE public.backup_x AS SELECT * FROM public.race_entries;',
    'CREATE TABLE IF NOT EXISTS backup_y AS TABLE race_stage_timelines;',
    'SELECT * INTO public.backup_z FROM public.race_entries;',
    'CREATE TABLE "public"."backup_q" AS SELECT * FROM public.race_entries;',
    'CREATE TABLE backup_c (a, b) AS SELECT race_id, race_role FROM race_entries;',
    'CREATE TABLE backup_w WITH (fillfactor = 90) AS SELECT * FROM race_entries;',
    'CREATE TABLE backup_l (LIKE public.race_entries INCLUDING ALL);',
    `CREATE TABLE public.backup_k AS SELECT * FROM public.race_entries;
-- REVOKE ALL ON public.backup_k FROM anon, authenticated;`,
    `DO $$ BEGIN EXECUTE format('GRANT SELECT ON public.%I TO authenticated', 'race_entries'); END $$;`,
  ]) assert.equal(migration(sql).length, 1, sql);
});

test('en migration maa give de aabne felter, serverens adgang og regler for skrivning', () => {
  for (const sql of [
    'GRANT SELECT (race_id, rider_id, team_id, is_auto_filled) ON public.race_entries TO anon, authenticated;',
    'GRANT ALL ON public.race_entries TO service_role;',
    'GRANT SELECT ON public.race_stage_timelines TO codex_readonly;',
    'GRANT SELECT ON public.race_results TO authenticated;',
    'CREATE POLICY ret ON public.race_stage_timelines FOR UPDATE TO authenticated USING (public.is_admin());',
    'CREATE VIEW public.andet AS SELECT id FROM public.races;',
    'CREATE TABLE public.backup_x AS SELECT * FROM public.race_entries; REVOKE ALL ON public.backup_x FROM anon, authenticated;',
    'CREATE TABLE public.backup_x AS SELECT * FROM public.race_entries; ALTER TABLE public.backup_x ENABLE ROW LEVEL SECURITY;',
    'ALTER PUBLICATION supabase_realtime DROP TABLE public.race_entries;',
    'CREATE TEMP TABLE kopi AS SELECT * FROM public.race_entries;',
    '-- GRANT SELECT ON public.race_entries TO authenticated;\nSELECT 1;',
  ]) assert.deepEqual(migration(sql), [], sql);
});

test('den gamle oprettelse af tidslinjen er kendt, men kun i sin egen fil', () => {
  const sql = 'CREATE POLICY "race_stage_timelines_read" ON public.race_stage_timelines FOR SELECT TO authenticated USING (true);';
  assert.deepEqual(migration(sql, '2026-08-17-2410-race-stage-timelines.sql'), []);
  assert.equal(migration(sql, '2027-01-01-x.sql').length, 1);
});

test('siderne i dag bliver laest: vagten finder de kendte opslag', () => {
  const files = clientFiles();
  assert.ok(files.length > 500, String(files.length));
  assert.ok(files.some((f) => f.endsWith('V6StartList.tsx')));
  assert.ok(!files.some((f) => /\.test\.|\/preview\//.test(f)));
});

test('en laesning fra browseren maales paa samme felter', () => {
  const closed = (query, table = 'race_entries') => closedInRequest(`https://x.test/rest/v1/${table}?${query}`);
  assert.deepEqual(closed('select=race_id,race:race_id!inner(id,status)&rider_id=eq.1&race.status=eq.scheduled&limit=5'), []);
  assert.deepEqual(closed('select=race_id%2Cis_auto_filled&team_id=eq.1&race_id=in.(1,2)&order=race_id.asc&offset=0'), []);
  assert.deepEqual(closed('select=race_id,race_role'), ['race_entries.race_role']);
  assert.deepEqual(closed(''), ['race_entries.*']);
  assert.deepEqual(closed('select=race_id&created_at=gt.1&order=binding_span.desc'), ['race_entries.created_at', 'race_entries.binding_span']);
  assert.equal(closed('select=race_id&or=(race_role.eq.captain)').length, 1);
  assert.equal(closed('select=events', 'race_stage_timelines').length, 1);
  assert.equal(closed('select=id,race_entries(race_role)', 'races').length, 1);
  assert.deepEqual(closed('select=id', 'races'), []);
});
