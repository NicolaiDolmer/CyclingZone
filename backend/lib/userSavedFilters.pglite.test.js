// #9116 · Gemte filtre på kontoen mod en rigtig Postgres (PGlite) med den
// rigtige migration: loft 10 i databasen, unikke navne, idempotent flytning fra
// localStorage uden tab, og at klientrollerne ikke kan læse tabellen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  listSavedFilters, createSavedFilter, deleteSavedFilter, importSavedFilters, MAX_SAVED_FILTERS,
} from "./userSavedFilters.js";

const USER = "00000000-0000-0000-0000-000000009116";
const OTHER = "00000000-0000-0000-0000-000000009117";

async function freshDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users VALUES ('${USER}'), ('${OTHER}');
  `);
  const sql = await readFile(new URL("../../database/2026-12-04-9116-user-saved-filters.sql", import.meta.url), "utf8");
  await db.exec(sql);
  await db.exec(sql); // idempotent
  return db;
}

function pgError(error) {
  return { code: error.code, message: error.message, details: error.detail ?? null, hint: error.hint ?? null };
}

/** Et supabase-js-lignende lag over PGlite (kun det userSavedFilters.js bruger). */
function supabaseOver(db) {
  return {
    from(table) {
      assert.equal(table, "user_saved_filters");
      const eqs = [];
      const notNull = [];
      let columns = "";
      let mode = "select";
      let row = null;
      const where = () => eqs.map(([c], i) => `${c} = $${i + 1}`).join(" AND ");
      const q = {
        select(cols) { if (mode === "select" && cols) columns = cols; return q; },
        not(column, op, value) { assert.equal(op, "is"); assert.equal(value, null); notNull.push(column); return q; },
        eq(column, value) { eqs.push([column, value]); return q; },
        order() { return q; },
        insert(value) { mode = "insert"; row = value; return q; },
        delete() { mode = "delete"; return q; },
        async limit() {
          try {
            const r = await db.query(`SELECT id, name, filters, created_at FROM public.user_saved_filters WHERE ${where()} ORDER BY created_at DESC, name`, eqs.map(([, v]) => v));
            return { data: r.rows, error: null };
          } catch (error) { return { data: null, error: pgError(error) }; }
        },
        async single() {
          assert.equal(mode, "insert");
          try {
            const r = await db.query(
              "INSERT INTO public.user_saved_filters (user_id, name, filters, client_id) VALUES ($1, $2, $3::jsonb, $4) RETURNING id, name, filters, created_at",
              [row.user_id, row.name, JSON.stringify(row.filters), row.client_id],
            );
            return { data: r.rows[0], error: null };
          } catch (error) { return { data: null, error: pgError(error) }; }
        },
        then(resolve, reject) {
          // delete().eq().eq().select() og select("client_id")...not() afsluttes med await på selve kæden.
          if (mode === "select") {
            assert.equal(columns, "client_id");
            const cond = [where(), ...notNull.map((c) => `${c} IS NOT NULL`)].join(" AND ");
            return db.query(`SELECT client_id FROM public.user_saved_filters WHERE ${cond}`, eqs.map(([, v]) => v))
              .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error: pgError(error) }))
              .then(resolve, reject);
          }
          assert.equal(mode, "delete");
          return db.query(`DELETE FROM public.user_saved_filters WHERE ${where()} RETURNING id`, eqs.map(([, v]) => v))
            .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error: pgError(error) }))
            .then(resolve, reject);
        },
      };
      return q;
    },
  };
}

test("gem, list og slet: kun egne rækker", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  const a = await createSavedFilter(supabase, USER, { name: "U25 climbers", filters: { rider_type: "climber", u25: true } });
  assert.equal(a.status, "created");
  await createSavedFilter(supabase, OTHER, { name: "Other", filters: {} });
  const list = await listSavedFilters(supabase, USER);
  assert.equal(list.available, true);
  assert.deepEqual(list.filters.map((f) => f.name), ["U25 climbers"]);
  assert.deepEqual(list.filters[0].filters, { rider_type: "climber", u25: true });
  // En anden bruger kan ikke slette mit filter.
  assert.equal((await deleteSavedFilter(supabase, OTHER, a.item.id)).deleted, false);
  assert.equal((await deleteSavedFilter(supabase, USER, a.item.id)).deleted, true);
  assert.equal((await listSavedFilters(supabase, USER)).filters.length, 0);
});

test("samme navn (store/små bogstaver) afvises", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  await createSavedFilter(supabase, USER, { name: "Cheap", filters: {} });
  assert.equal((await createSavedFilter(supabase, USER, { name: "cheap", filters: { u23: true } })).status, "duplicate_name");
});

test("loftet på 10 håndhæves af databasen", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  for (let i = 0; i < MAX_SAVED_FILTERS; i += 1) {
    assert.equal((await createSavedFilter(supabase, USER, { name: `F${i}`, filters: {} })).status, "created");
  }
  assert.equal((await createSavedFilter(supabase, USER, { name: "F10", filters: {} })).status, "over_limit");
  // Loftet er pr. bruger.
  assert.equal((await createSavedFilter(supabase, OTHER, { name: "F0", filters: {} })).status, "created");
});

test("flytning er idempotent og taber intet", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  await createSavedFilter(supabase, USER, { name: "Same", filters: { u25: true } });
  await createSavedFilter(supabase, USER, { name: "Clash", filters: { u23: true } });
  const items = [
    { client_id: "f-1", name: "New one", filters: { min_age: "20", bogus: { x: 1 } } },
    { client_id: "f-2", name: "same", filters: { u25: true } },
    { client_id: "f-3", name: "Clash", filters: { free_agent: true } },
  ];
  const first = await importSavedFilters(supabase, USER, items);
  assert.deepEqual(first.results.map((r) => [r.client_id, r.status, r.name]), [
    ["f-1", "imported", "New one"],
    ["f-2", "already", "Same"],
    ["f-3", "imported", "Clash (2)"],
  ]);
  // Anden kørsel (fx efter et tabt svar) giver ingen dubletter.
  const second = await importSavedFilters(supabase, USER, items);
  assert.ok(second.results.every((r) => r.status === "already"), JSON.stringify(second.results));
  const names = (await listSavedFilters(supabase, USER)).filters.map((f) => f.name).sort();
  assert.deepEqual(names, ["Clash", "Clash (2)", "New one", "Same"]);
  const moved = (await listSavedFilters(supabase, USER)).filters.find((f) => f.name === "New one");
  assert.deepEqual(moved.filters, { min_age: "20" }, "ukendte nøgler fjernes");
});

test("flytning over loftet: de overskydende meldes, intet andet ændres", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  for (let i = 0; i < 9; i += 1) await createSavedFilter(supabase, USER, { name: `S${i}`, filters: {} });
  const out = await importSavedFilters(supabase, USER, [
    { client_id: "f-a", name: "A", filters: {} },
    { client_id: "f-b", name: "B", filters: {} },
  ]);
  assert.deepEqual(out.results.map((r) => r.status), ["imported", "over_limit"]);
  assert.equal((await listSavedFilters(supabase, USER)).filters.length, 10);
});

test("#9139: et v1-navn over 50 tegn forkortes ved flytning i stedet for at blive afvist", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  const long = "Unge klatrere under 23 med høj værdi og lav løn i år 2026";
  const out = await importSavedFilters(supabase, USER, [{ client_id: "f-long", name: long, filters: { u23: true } }]);
  assert.equal(out.results[0].status, "imported");
  assert.equal(out.results[0].name, long.slice(0, 50).trimEnd());
  assert.equal((await listSavedFilters(supabase, USER)).filters[0].name.length <= 50, true);
});

test("#9139: et allerede flyttet filter tæller som flyttet, også ved fuldt loft", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  const first = await importSavedFilters(supabase, USER, [{ client_id: "f-x", name: "X", filters: {} }]);
  assert.equal(first.results[0].status, "imported");
  for (let i = 0; i < 9; i += 1) await createSavedFilter(supabase, USER, { name: `S${i}`, filters: {} });
  // Samme filter, men navnet er nu taget af et andet indhold: uden tjekket ville det
  // prøve "X (2)" og ramme loftet.
  const again = await importSavedFilters(supabase, USER, [{ client_id: "f-x", name: "X", filters: { u25: true } }]);
  assert.equal(again.results[0].status, "already");
});

test("#9139: et navn med \"client_id\" er en navnedublet, ikke en flyttet post", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  await createSavedFilter(supabase, USER, { name: "my client_id", filters: {} });
  assert.equal((await createSavedFilter(supabase, USER, { name: "my client_id", filters: { u25: true } })).status, "duplicate_name");
});

test("klientrollerne kan hverken læse eller skrive tabellen", async (t) => {
  const db = await freshDb(t);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.query("SELECT * FROM public.user_saved_filters"), /permission denied/);
    await assert.rejects(db.query(`INSERT INTO public.user_saved_filters (user_id, name) VALUES ('${USER}', 'x')`), /permission denied/);
    await db.exec("RESET ROLE");
  }
  const rls = await db.query("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.user_saved_filters'::regclass");
  assert.equal(rls.rows[0].relrowsecurity, true);
});

test("tabellen mangler (deploy før migration): available false", async () => {
  const missing = { from: () => ({ select() { return this; }, eq() { return this; }, order() { return this; }, async limit() { return { data: null, error: { code: "42P01", message: "relation does not exist" } }; } }) };
  assert.deepEqual(await listSavedFilters(missing, USER), { available: false, filters: [] });
  assert.deepEqual(await importSavedFilters(missing, USER, [{ client_id: "f", name: "x", filters: {} }]), { available: false, results: [] });
});

test("#9139: dublet-navnet \"X (2)\" skærer aldrig et emoji over", async (t) => {
  const supabase = supabaseOver(await freshDb(t));
  const name = `${"a".repeat(45)}\u{1F6B4}bcd`;
  await createSavedFilter(supabase, USER, { name, filters: { u23: true } });
  const out = await importSavedFilters(supabase, USER, [{ client_id: "f-emoji", name, filters: { u25: true } }]);
  const [r] = out.results;
  assert.equal(r.status, "imported", JSON.stringify(out.results));
  assert.equal(r.name, `${"a".repeat(45)} (2)`);
  assert.ok(r.name.isWellFormed());
});
