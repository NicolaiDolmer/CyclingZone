// #9835: hele vejen fra tørkørsel til oprettede ryttere mod en ægte PostgreSQL (PGlite) med spillets egne
// tabeller, regler og triggere. Alle tal er opdigtede.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { RiderNation } from "../lib/riderNations/riderNations.ts";
import { tradition } from "../lib/riderNations/nameTradition.ts";
import { createTestDb, RACE_HUB_SCHEMA_FILES } from "../lib/testdb/createTestDb.js";
import type { TestDb } from "../lib/testdb/openTestDb.ts";
import { pgSupabase } from "../lib/testdb/pgSupabase.ts";
import { addProdShape } from "../lib/testdb/prodShape.ts";
import { approvedCohort, prepareCohort, sealCohort, writeCohort, type Cohort } from "./juniorCohort9835.ts";

const PARAMS = {
  anchors: { 1: [5, 14], 1.5: [15, 22], 2: [23, 30], 2.5: [31, 38], 3: [39, 46], 3.5: [47, 54], 4: [55, 62], 4.5: [63, 69], 5: [70, 75], 5.5: [76, 80], 6: [81, 84] },
  academyDecay: 0.8,
};
const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const NATIONS: RiderNation[] = [{
  iso2: "DK", federation: "DEN", weight: 1,
  traditions: [{ share: 1, names: tradition(letters.map((l) => `${l}uno`).join(), letters.map((l) => `${l}elsen`).join()) }],
}];
const SPEC = { runId: "proeve", seasonNumber: 6, ages: [{ age: 16, count: 40 }, { age: 17, count: 40 }], params: PARAMS as never, nations: NATIONS };
// Felter og regler for en ny rytter, som de er i driften.
const MIGRATIONS = [
  "2026-06-07-ability-system-v2.sql", "2026-08-04-3345-frozen-valuation-type.sql", "2026-08-09-3570-archetype-draw.sql",
  "2026-09-20-5443-value-event-backup.sql", "2026-09-22-5443-best-role-data.sql", "2026-10-30-7390-private-config.sql", "2026-11-04-6110-potential-estimates.sql",
];
const TABLES = ["riders", "rider_physiology_profiles", "rider_derived_abilities"] as const;

async function world(t: TestContext) {
  const db = await createTestDb({ files: [...RACE_HUB_SCHEMA_FILES, ...MIGRATIONS] }) as unknown as TestDb;
  t.after(() => db.close());
  await addProdShape(db);
  await db.exec("INSERT INTO seasons(id, number, status) VALUES (gen_random_uuid(), 6, 'active')");
  const supabase = pgSupabase(db) as unknown as SupabaseClient;
  /** Som filen: listen er lavet, låst og læst igen. */
  const list = async (): Promise<Cohort> => {
    const { json, sha256 } = sealCohort(await prepareCohort(supabase, SPEC, { now: "2026-12-24T12:00:00.000Z" }));
    return approvedCohort(json, sha256);
  };
  const rows = async () => Object.fromEntries(await Promise.all(TABLES.map(async (table) =>
    [table, (await db.query(`SELECT to_jsonb(x) - '{created_at,updated_at,generated_at${table === "riders" ? "" : ",id"}}'::text[] AS row
      FROM ${table} x ORDER BY ${table === "riders" ? "id" : "rider_id"}`)).rows.map(({ row }) => row)])));
  const empty = () => db.exec(`DELETE FROM rider_derived_abilities; DELETE FROM rider_physiology_profiles; DELETE FROM riders; DELETE FROM private_config;`);
  return { db, supabase, list, rows, empty };
}

/** Forbindelsen ryger ved den n'te skrivning, og derefter når intet mere databasen. */
function cut(supabase: SupabaseClient, at: number): { client: SupabaseClient; writes: () => number } {
  let writes = 0;
  const client = { from: (table: string) => {
    if (writes >= at) throw new Error("forbindelsen røg");
    const query = supabase.from(table);
    const upsert = query.upsert.bind(query);
    return Object.assign(query, { upsert: (...args: Parameters<typeof upsert>) => {
      if (++writes >= at) throw new Error("forbindelsen røg");
      return upsert(...args);
    } });
  } } as unknown as SupabaseClient;
  return { client, writes: () => writes };
}

test("den godkendte liste bliver til hele ryttere, og en gentagelse ændrer intet", async (t) => {
  const { supabase, list, rows } = await world(t);
  const cohort = await list();
  assert.deepEqual(await writeCohort(supabase, cohort), { created: 80, existing: 0 });
  const stored = await rows();
  assert.deepEqual(TABLES.map((table) => stored[table].length), [80, 80, 80]);
  const byId = new Map(stored.riders.map((row: { id: string }) => [row.id, row]));
  for (const rider of cohort.riders) {
    const row = byId.get(rider.id) as Record<string, unknown>;
    for (const field of ["firstname", "lastname", "nationality_code", "primary_type", "base_value", "potentiale", "team_id"]) assert.equal(String(row[field]), String(rider[field]), field);
  }
  assert.deepEqual(await writeCohort(supabase, cohort), { created: 0, existing: 80 });
  assert.deepEqual(await rows(), stored);
});

test("en afbrudt skrivning gøres færdig, uanset hvor den stopper", async (t) => {
  const { supabase, list, rows, empty } = await world(t);
  const cohort = await list();
  const whole = cut(supabase, Infinity);
  await writeCohort(whole.client, cohort);
  const expected = await rows();
  assert.ok(whole.writes() >= 7, "låsen og to portioner i tre tabeller");
  for (let at = 1; at <= whole.writes(); at++) {
    await empty();
    await assert.rejects(writeCohort(cut(supabase, at).client, cohort), /forbindelsen røg/);
    await writeCohort(supabase, cohort);
    assert.deepEqual(await rows(), expected, `stop ved skrivning ${at}`);
  }
});

test("to forskellige lister med samme navn, der køres på samme tid, kan ikke begge blive skrevet", async (t) => {
  const { db, supabase, list, rows } = await world(t);
  const lists = [await list(), await list()];
  // Begge har læst, at navnet er ledigt, før den første skriver.
  let waiting = 0;
  let go = () => {};
  const both = new Promise<void>((resolve) => { go = resolve; });
  const together = () => {
    let first = true;
    return { from: (table: string) => {
      const query = supabase.from(table);
      const upsert = query.upsert.bind(query);
      return Object.assign(query, { upsert: async (...args: Parameters<typeof upsert>) => {
        if (first) { first = false; if (++waiting === 2) go(); await both; }
        return upsert(...args);
      } });
    } } as unknown as SupabaseClient;
  };
  const results = await Promise.allSettled(lists.map((cohort) => writeCohort(together(), cohort)));
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason), /anden liste/);
  const winner = lists[results.findIndex((r) => r.status === "fulfilled")]!;
  const stored = await rows();
  assert.deepEqual(TABLES.map((table) => stored[table].length), [80, 80, 80]);
  assert.deepEqual(new Set(stored.riders.map((row: { id: string }) => row.id)), new Set(winner.riders.map((rider) => rider.id)));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM private_config")).rows[0].n, 1);
});

test("er et navn taget siden listen, skrives intet, og en ny liste kan stadig få navnet", async (t) => {
  const { db, supabase, list, rows } = await world(t);
  const cohort = await list();
  const { firstname, lastname } = cohort.riders[5]!;
  await db.query("INSERT INTO riders(firstname, lastname) VALUES ($1, $2)", [firstname, lastname]);
  await assert.rejects(writeCohort(supabase, cohort), /Lav listen igen/);
  assert.equal((await rows()).riders.length, 1);
  assert.deepEqual(await writeCohort(supabase, await list()), { created: 80, existing: 0 });
});
