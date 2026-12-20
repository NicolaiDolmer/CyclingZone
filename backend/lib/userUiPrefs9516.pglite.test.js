// #9516 · Visningsvalg mod en rigtig Postgres (PGlite) med de rigtige migrationer.
//
// Codex-kontrollen af PR #9516 fandt to måder at tabe et valg på:
//   1. To samtidige skrivninger til FORSKELLIGE nøgler læste samme række og skrev
//      hver hele rækken tilbage; den sidste slettede den førstes nøgle.
//   2. En enhed med en forældet kopi af en kolonneliste overskrev et valg, en anden
//      enhed lige havde gemt (A skjulte Alder, B gemte "salary,sprint").
//
// Adapteren taler med PGlite som supabase-js taler med PostgREST (.from() og .rpc()).
// Hvert databasekald går gennem en barriere, der holder kaldene tilbage, til begge
// samtidige skrivninger er nået samme trin, så rækkefølgen er styret og ens hver gang.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { readUiPrefs, sanitizeUiPrefsPatch, writeUiPrefs } from "./userUiPrefs.js";

const USER = "00000000-0000-0000-0000-000000009516";
const HIDDEN = "table_hidden_columns_rider_database";
const ORDER = "table_column_order_rider_database";

async function migration(file) {
  return readFile(new URL(`../../database/${file}`, import.meta.url), "utf8");
}

async function baseDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users VALUES ('${USER}');
  `);
  return db;
}

async function freshDb(t) {
  const db = await baseDb(t);
  await db.exec(await migration("2026-11-12-7778-user-ui-prefs.sql"));
  await db.exec(await migration("2026-11-14-6515-seen-markers.sql"));
  const own = await migration("2026-12-18-9516-ui-prefs-merge.sql");
  await db.exec(own);
  await db.exec(own); // idempotent: anden kørsel må hverken fejle eller ændre noget
  return db;
}

/** Hvert kald venter, til `parties` kald er nået frem (eller kort tid er gået). */
function barrier(parties) {
  let waiting = [];
  let timer = null;
  const releaseAll = () => {
    clearTimeout(timer);
    timer = null;
    const release = waiting;
    waiting = [];
    for (const go of release) go();
  };
  return () => new Promise((resolve) => {
    waiting.push(resolve);
    if (waiting.length >= parties) releaseAll();
    else if (!timer) timer = setTimeout(releaseAll, 200);
  });
}

const pgError = (error) => ({ code: error.code, message: error.message });

/** Et supabase-js-lignende lag over PGlite (kun det userUiPrefs.js bruger). */
function supabaseOver(db, arrive = async () => {}) {
  return {
    from(table) {
      assert.equal(table, "user_ui_prefs");
      let userId = null;
      const query = {
        select() { return query; },
        eq(column, value) { assert.equal(column, "user_id"); userId = value; return query; },
        async limit() {
          await arrive();
          try {
            const r = await db.query("SELECT prefs FROM public.user_ui_prefs WHERE user_id = $1 LIMIT 1", [userId]);
            return { data: r.rows, error: null };
          } catch (error) { return { data: null, error: pgError(error) }; }
        },
        async upsert(value) {
          await arrive();
          try {
            await db.query(
              `INSERT INTO public.user_ui_prefs (user_id, prefs, updated_at) VALUES ($1, $2::jsonb, $3::timestamptz)
               ON CONFLICT (user_id) DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = EXCLUDED.updated_at`,
              [value.user_id, JSON.stringify(value.prefs), value.updated_at],
            );
            return { error: null };
          } catch (error) { return { error: pgError(error) }; }
        },
      };
      return query;
    },
    async rpc(name, args) {
      assert.equal(name, "merge_user_ui_prefs");
      await arrive();
      try {
        const r = await db.query(
          "SELECT public.merge_user_ui_prefs($1::uuid, $2::jsonb, $3::jsonb) AS out",
          [args.p_user_id, JSON.stringify(args.p_patch), args.p_expected === null ? null : JSON.stringify(args.p_expected)],
        );
        return { data: r.rows[0].out, error: null };
      } catch (error) { return { data: null, error: pgError(error) }; }
    },
  };
}

async function stored(db) {
  const r = await db.query("SELECT * FROM public.user_ui_prefs WHERE user_id = $1", [USER]);
  return r.rows[0] ?? null;
}

/** Som ruten: tjek body'en, og skriv med det, der kom igennem. */
async function put(supabase, body) {
  const checked = sanitizeUiPrefsPatch(body);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  return writeUiPrefs(supabase, USER, checked.patch, checked.expected);
}

test("to samtidige skrivninger til forskellige nøgler mod en tom række: begge bevares", async (t) => {
  const db = await freshDb(t);
  const supabase = supabaseOver(db, barrier(2));
  await Promise.all([
    put(supabase, { prefs: { [HIDDEN]: "salary" } }),
    put(supabase, { prefs: { [ORDER]: "age,rating" } }),
  ]);
  assert.deepEqual((await stored(db)).prefs, { [HIDDEN]: "salary", [ORDER]: "age,rating" });
});

test("to samtidige skrivninger til forskellige nøgler med en gemt række: alt andet står urørt", async (t) => {
  const db = await freshDb(t);
  await db.query(
    "INSERT INTO public.user_ui_prefs (user_id, prefs, seen_markers) VALUES ($1, $2::jsonb, $3::jsonb)",
    [USER, JSON.stringify({ race_route_hidden: true, table_column_order_future_table: "a,b" }), JSON.stringify({ patch_notes: "2026-12-01" })],
  );
  const supabase = supabaseOver(db, barrier(2));
  await Promise.all([
    put(supabase, { prefs: { [HIDDEN]: "salary" } }),
    put(supabase, { prefs: { race_route_hidden: false } }),
  ]);
  const row = await stored(db);
  // En nøgle, denne server ikke kender (#9466), bliver også stående.
  assert.deepEqual(row.prefs, { race_route_hidden: false, table_column_order_future_table: "a,b", [HIDDEN]: "salary" });
  assert.deepEqual(row.seen_markers, { patch_notes: "2026-12-01" });
});

test("Codex' fund: en enhed med en forældet liste overskriver ikke et valg, en anden enhed har gemt", async (t) => {
  const db = await freshDb(t);
  const supabase = supabaseOver(db);
  // Begge enheder har læst "salary". A skjuler Alder.
  assert.equal((await put(supabase, { prefs: { [HIDDEN]: "salary,age" }, expected: { [HIDDEN]: null } })).conflict, undefined);
  // B skjuler Sprint ud fra sin gamle kopi og bliver afvist med kontoens aktuelle valg.
  const stale = await put(supabase, { prefs: { [HIDDEN]: "salary,sprint" }, expected: { [HIDDEN]: "salary" } });
  assert.deepEqual(stale, { prefs: { [HIDDEN]: "salary,age" }, available: true, conflict: true });
  assert.deepEqual((await stored(db)).prefs, { [HIDDEN]: "salary,age" }, "intet skrevet");
  // B lægger sit klik oven på det aktuelle valg: begge enheders valg står.
  const rebuilt = await put(supabase, { prefs: { [HIDDEN]: "salary,age,sprint" }, expected: { [HIDDEN]: "salary,age" } });
  assert.deepEqual(rebuilt, { prefs: { [HIDDEN]: "salary,age,sprint" }, available: true });
  assert.deepEqual(await readUiPrefs(supabase, USER), { prefs: { [HIDDEN]: "salary,age,sprint" }, available: true });
});

test("to samtidige skrivninger bygget på samme værdi: kun den første lykkes, den anden får det nye valg", async (t) => {
  const db = await freshDb(t);
  await db.query("INSERT INTO public.user_ui_prefs (user_id, prefs) VALUES ($1, $2::jsonb)", [USER, JSON.stringify({ [HIDDEN]: "salary" })]);
  const supabase = supabaseOver(db, barrier(2));
  const [a, b] = await Promise.all([
    put(supabase, { prefs: { [HIDDEN]: "salary,age" }, expected: { [HIDDEN]: "salary" } }),
    put(supabase, { prefs: { [HIDDEN]: "salary,sprint" }, expected: { [HIDDEN]: "salary" } }),
  ]);
  const conflicts = [a, b].filter((out) => out.conflict);
  assert.equal(conflicts.length, 1, "præcis én bliver afvist");
  const row = await stored(db);
  assert.deepEqual(conflicts[0].prefs, row.prefs, "den afviste får rækken, som den står");
});

test("null som forventet værdi: kun hvis nøglen ikke er gemt endnu", async (t) => {
  const db = await freshDb(t);
  const supabase = supabaseOver(db);
  assert.equal((await put(supabase, { prefs: { [HIDDEN]: "age" }, expected: { [HIDDEN]: null } })).conflict, undefined);
  assert.equal((await put(supabase, { prefs: { [HIDDEN]: "value" }, expected: { [HIDDEN]: null } })).conflict, true);
  assert.deepEqual((await stored(db)).prefs, { [HIDDEN]: "age" });
});

test("kun service_role må kalde funktionen", async (t) => {
  const db = await freshDb(t);
  const grants = await db.query(`
    SELECT r.rolname, has_function_privilege(r.rolname, 'public.merge_user_ui_prefs(uuid,jsonb,jsonb)', 'EXECUTE') AS can
    FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') ORDER BY r.rolname`);
  assert.deepEqual(grants.rows.map((r) => [r.rolname, r.can]), [["anon", false], ["authenticated", false], ["service_role", true]]);
});

test("backend før migrationen: den gamle vej gemmer stadig og afviser en forældet liste", async (t) => {
  const db = await baseDb(t);
  await db.exec(await migration("2026-11-12-7778-user-ui-prefs.sql"));
  const supabase = supabaseOver(db);
  assert.deepEqual(await put(supabase, { prefs: { [HIDDEN]: "age" } }), { prefs: { [HIDDEN]: "age" }, available: true });
  assert.equal((await put(supabase, { prefs: { [HIDDEN]: "sprint" }, expected: { [HIDDEN]: null } })).conflict, true);
  assert.deepEqual((await stored(db)).prefs, { [HIDDEN]: "age" });
});

test("uden tabel: available false, intet kast", async (t) => {
  const db = await baseDb(t);
  assert.deepEqual(await put(supabaseOver(db), { prefs: { [HIDDEN]: "age" } }), { prefs: {}, available: false });
});
