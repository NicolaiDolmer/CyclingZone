import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.CZ_PGLITE17
  ? pathToFileURL(process.env.CZ_PGLITE17).href
  : "@electric-sql/pglite");

const sql = (name) => readFile(new URL(`../../../database/${name}`, import.meta.url), "utf8");
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const visibleIds = [id(1601), id(1602), id(1603)];

test("rider database hides an oversized intake for admins before counts, pagination and ability sorting", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE
        AS $$ SELECT current_setting('fixture.is_admin', true) = 'true' $$;
      CREATE TABLE public.riders (
        id uuid PRIMARY KEY, team_id uuid, pending_team_id uuid,
        is_academy boolean NOT NULL DEFAULT false, is_retired boolean,
        firstname text, lastname text, birthdate date, salary numeric,
        market_value numeric, prize_earnings_bonus numeric,
        current_production_value numeric, is_u25 boolean,
        nationality_code text, primary_type text, secondary_type text,
        popularity numeric, reputation numeric, owner_is_ai boolean,
        best_role text, contract_end_season integer, best_role_rating integer, potentiale integer
      );
      CREATE TABLE public.academy_intake (rider_id uuid REFERENCES public.riders, status text);
      CREATE TABLE public.rider_derived_abilities (rider_id uuid PRIMARY KEY REFERENCES public.riders, climbing integer);
      ALTER TABLE public.riders ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.academy_intake ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Public read riders" ON public.riders FOR SELECT USING (true);
      GRANT SELECT (id, team_id, pending_team_id, is_retired, firstname, lastname, birthdate, salary,
        market_value, prize_earnings_bonus, current_production_value, is_u25, nationality_code,
        primary_type, secondary_type, popularity, reputation, owner_is_ai, best_role,
        contract_end_season, best_role_rating) ON public.riders TO authenticated;
      GRANT SELECT ON public.riders TO service_role;
      GRANT SELECT ON public.rider_derived_abilities TO authenticated;
      INSERT INTO public.riders(id, firstname, is_retired)
        SELECT lpad(n::text, 32, '0')::uuid, 'Fixture rider', false FROM generate_series(1, 1603) n;
      UPDATE public.riders SET team_id = '${id(1)}' WHERE id = '${id(1601)}';
      INSERT INTO public.academy_intake
        SELECT id, 'offered' FROM public.riders WHERE id < '${id(1602)}';
      INSERT INTO public.academy_intake VALUES ('${id(1)}', 'offered'), ('${id(1602)}', 'expired');
      INSERT INTO public.rider_derived_abilities
        SELECT id, CASE WHEN id < '${id(1601)}' THEN 99 ELSE 50 END FROM public.riders;
    `);
    await db.exec(await sql("2026-10-08-6341-riders-rls-per-row.sql"));
    const adminCount = async (relation) => (await db.query(
      `SELECT count(*)::int AS count FROM public.${relation} WHERE is_retired = false`,
    )).rows[0].count;

    await db.exec("SET ROLE authenticated; SET fixture.is_admin = 'true'");
    const baseline = await db.query(
      "EXPLAIN (ANALYZE, FORMAT JSON) SELECT count(*) FROM public.riders WHERE is_retired = false",
    );
    assert.equal(await adminCount("riders"), 1603);
    await db.exec("SET fixture.is_admin = 'false'");
    assert.equal(await adminCount("riders"), 3);
    console.log("PG baseline:", (await db.query("SHOW server_version")).rows[0].server_version,
      "admin=1603, player=3, execution ms=", baseline.rows[0]["QUERY PLAN"][0]["Execution Time"]);
    await db.exec("RESET ROLE");

    const databaseRelation = "rider_database_riders";
    const migration = await sql("2026-12-08-9138-rider-database-visibility.sql");
    await db.exec(migration);
    await db.exec(migration);

    await db.exec("SET ROLE authenticated; SET fixture.is_admin = 'true'");
    assert.equal(await adminCount(databaseRelation), 3);
    const page = await db.query(`SELECT r.id FROM public.rider_derived_abilities a
      JOIN public.${databaseRelation} r ON r.id = a.rider_id
      ORDER BY a.climbing DESC, r.id LIMIT 2 OFFSET 1`);
    assert.deepEqual(page.rows.map((row) => row.id), visibleIds.slice(1));
    assert.equal(await adminCount("riders"), 1603);
    await assert.rejects(db.query(`SELECT potentiale FROM public.${databaseRelation}`));
    await db.exec("SET fixture.is_admin = 'false'");
    assert.equal(await adminCount(databaseRelation), 3);
    await assert.rejects(db.query("SELECT public.rider_database_visible_ids(ARRAY[]::uuid[])"), { code: "42501" });
    await db.exec("RESET ROLE; SET ROLE service_role");
    const sortIds = await db.query(
      "SELECT public.rider_database_visible_ids($1::uuid[]) AS ids",
      [Array.from({ length: 1604 }, (_, n) => id(n + 1))],
    );
    assert.deepEqual(sortIds.rows[0].ids.sort(), visibleIds);
    await db.exec("RESET ROLE; SET ROLE anon");
    await assert.rejects(db.query(`SELECT id FROM public.${databaseRelation}`), { code: "42501" });
  } finally {
    await db.close();
  }
});
