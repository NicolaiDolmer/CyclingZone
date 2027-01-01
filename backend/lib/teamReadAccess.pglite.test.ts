// Holdtabellens adgang efter migrationen, proevet mod en rigtig Postgres med den rigtige migration.
// Alt lever og doer i testens egen database.
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openTestDb } from "./testdb/openTestDb.ts";

const read = (name: string) => readFileSync(new URL(`../../database/${name}`, import.meta.url), "utf8");
const MIGRATION = read("2027-01-01-team-read-access.sql");
const COLUMNS: string[] = JSON.parse(read("schema-snapshot.json")).relations.teams.columns;
const ME = "00000000-0000-4000-8000-000000000001";
const MY_TEAM = "00000000-0000-4000-8000-000000000011";
const DENIED = { code: "42501" };

/** Alle felter fra driften (typen er uden betydning for adgangen) og Supabases standardadgang. */
async function freshDb(t: TestContext, { migrated = true } = {}) {
  const { db } = await openTestDb(t);
  const uuids = ["id", "user_id"];
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.teams (${COLUMNS.map((c) => `"${c}" ${uuids.includes(c) ? "uuid" : "text"}`).join(", ")});
    ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Public read teams" ON public.teams FOR SELECT USING (true);
    CREATE TABLE public.loans (id int, team_id uuid);
    ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "Managers can view own loans" ON public.loans FOR SELECT
      USING (team_id IN (SELECT teams.id FROM public.teams WHERE teams.user_id = (SELECT auth.uid())));
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT SELECT (league_division_id, livery) ON public.teams TO anon, authenticated; -- adgang til enkelte felter fra aeldre migrationer
    INSERT INTO public.teams (id, user_id, name) VALUES ('${MY_TEAM}', '${ME}', 'E2E Racing');
    INSERT INTO public.loans VALUES (1, '${MY_TEAM}');`);
  if (migrated) { await db.exec(MIGRATION); await db.exec(MIGRATION); } // anden koersel er uden virkning
  return db;
}
type Db = Awaited<ReturnType<typeof freshDb>>;

async function as(db: Db, role: string, query: string) {
  await db.exec("BEGIN");
  try {
    await db.exec(`SET LOCAL test.uid = '${role === "authenticated" ? ME : ""}'; SET LOCAL ROLE ${role}`);
    return (await db.query(query)).rows;
  } finally { await db.exec("ROLLBACK"); }
}

test("intet felt kan laeses uden login, heller ikke som filter, sortering eller antal", async (t) => {
  const db = await freshDb(t);
  await assert.rejects(as(db, "anon", "SELECT * FROM teams"), DENIED);
  await assert.rejects(as(db, "anon", "SELECT count(*) FROM teams"), DENIED);
  await assert.rejects(as(db, "anon", "SELECT row_to_json(x) FROM teams x"), DENIED);
  assert.ok(COLUMNS.length > 10);
  for (const column of COLUMNS) {
    await assert.rejects(as(db, "anon", `SELECT "${column}" FROM teams`), DENIED, column);
    await assert.rejects(as(db, "anon", `SELECT 1 FROM teams WHERE "${column}" IS NULL`), DENIED, column);
    await assert.rejects(as(db, "anon", `SELECT 1 FROM teams ORDER BY "${column}"`), DENIED, column);
  }
});

test("proeven kan fejle: med testens standardadgang svarer databasen", async (t) => {
  const db = await freshDb(t, { migrated: false });
  assert.equal((await as(db, "anon", "SELECT id FROM teams")).length, 1);
});

test("indloggede og serveren er uaendrede, ogsaa hvor en anden tabels regel slaar op i teams", async (t) => {
  const db = await freshDb(t);
  for (const role of ["authenticated", "service_role"]) {
    assert.equal((await as(db, role, "SELECT * FROM teams")).length, 1, role);
    assert.equal((await as(db, role, "SELECT id FROM loans")).length, 1, role);
  }
  await assert.rejects(as(db, "anon", "SELECT id FROM loans"), DENIED);
});

test("et nyt felt er lukket uden login", async (t) => {
  const db = await freshDb(t);
  await db.exec("ALTER TABLE public.teams ADD COLUMN new_field text");
  await assert.rejects(as(db, "anon", "SELECT new_field FROM teams"), DENIED);
  assert.equal((await as(db, "authenticated", "SELECT new_field FROM teams")).length, 1);
});

test("migrationen roerer kun laesning uden login", async (t) => {
  const db = await freshDb(t, { migrated: false });
  const access = async () => (await db.query<{ role: string; priv: string; kan: boolean }>(`SELECT r.role, p.priv, a.attname, has_column_privilege(r.role, a.attrelid, a.attname, p.priv) AS kan
    FROM pg_attribute a, (VALUES ('anon'), ('authenticated'), ('service_role')) r(role), (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) p(priv)
    WHERE a.attrelid = 'teams'::regclass AND a.attnum > 0 ORDER BY 1, 2, 3`)).rows;
  const others = (rows: Awaited<ReturnType<typeof access>>) => rows.filter((row) => row.role !== "anon" || row.priv !== "SELECT");
  const before = await access();
  await db.exec(MIGRATION);
  assert.deepEqual(others(await access()), others(before));
});
