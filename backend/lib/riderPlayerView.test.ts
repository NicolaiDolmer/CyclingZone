// #1162: svaret om en rytter må kun indeholde det, databasen også lader en spiller læse.
// Ruten køres med en falsk database, så prøven måler det, der sendes ud, ikke hvordan koden ser ud.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ALLOWLIST_HIDDEN_COLUMNS, findAddColumns } from "../../scripts/lint-riders-column-grant.mjs";
import { RIDER_COLUMNS_HIDDEN_FROM_PLAYERS, riderForPlayer } from "./riderPlayerView.ts";

const root = resolve(import.meta.dirname, "../..");
const api = readFileSync(resolve(root, "backend/routes/api.js"), "utf8");

const HIDDEN_ROW = Object.fromEntries(RIDER_COLUMNS_HIDDEN_FROM_PLAYERS.map((c, i) => [c, `skjult-${i}`]));
const RIDER = { id: "r1", firstname: "Ada", lastname: "Test", birthdate: "2010-06-15", market_value: 5, team: { id: "t1", name: "Hold" }, ...HIDDEN_ROW };

/** Kør GET /riders/:id som den står i api.js, med rytteren ovenfor i databasen. */
async function getRider({ admin }: { admin: boolean }) {
  const start = api.indexOf('router.get("/riders/:id", requireAuth');
  assert.ok(start !== -1, "GET /riders/:id skal findes");
  const block = api.slice(start, api.indexOf("\n});", start) + 4);
  const priced: Record<string, unknown>[] = [];
  const chain = (data: unknown) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) q[m] = () => q;
    q.single = q.maybeSingle = async () => ({ data, error: null });
    return q;
  };
  const deps = {
    requireAuth: null,
    supabase: { from: (table: string) => chain(table === "riders" ? { ...RIDER } : { sprint: 1 }) },
    isViewerAdmin: async () => admin,
    getValuationModel: async () => ({ fitted_at: "2026-01-01" }),
    getActiveSeasonNumber: async () => 6,
    ageForSeason: () => 21,
    predictBaseValue: (rider: Record<string, unknown>) => { priced.push({ ...rider }); return 42; },
    captureException: (e: unknown) => { throw e; },
    riderForPlayer,
  };
  let handler: ((req: object, res: object) => Promise<unknown>) | undefined;
  const router = { get: (_path: string, _auth: unknown, fn: typeof handler) => { handler = fn; } };
  new Function("router", ...Object.keys(deps), block)(router, ...Object.values(deps));
  let body: Record<string, unknown> | undefined;
  const res = { status: () => res, json: (b: Record<string, unknown>) => { body = b; } };
  await handler!({ params: { id: "r1" } }, res);
  return { body: body!, priced };
}

test("en spiller får ingen af de skjulte kolonner i svaret om en rytter", async () => {
  const { body } = await getRider({ admin: false });
  assert.deepEqual(RIDER_COLUMNS_HIDDEN_FROM_PLAYERS.filter((c) => c in body), []);
  assert.equal(body.firstname, "Ada");
  assert.deepEqual(body.team, { id: "t1", name: "Hold" });
  assert.equal(body.base_value_preview, 42);
});

test("en administrator får hele rækken", async () => {
  const { body } = await getRider({ admin: true });
  for (const c of RIDER_COLUMNS_HIDDEN_FROM_PLAYERS) assert.equal(body[c], (HIDDEN_ROW as Record<string, string>)[c]);
});

test("prisen i svaret regnes på hele rækken, også når spilleren ikke må se den", async () => {
  const { priced } = await getRider({ admin: false });
  assert.equal(priced.length, 1);
  assert.equal(priced[0].potentiale, (HIDDEN_ROW as Record<string, string>).potentiale);
  assert.equal(priced[0].valuation_type, (HIDDEN_ROW as Record<string, string>).valuation_type);
});

test("alle kolonner på riders, som databasen skjuler for spillere, står på listen", () => {
  // En ny skjult kolonne skal enten stå på vagtens liste eller have en begrundelse i sin migration
  // (lint-riders-column-grant.mjs fejler ellers i CI). Begge dele skal følges af listen her.
  const hidden = new Set(Object.keys(ALLOWLIST_HIDDEN_COLUMNS).filter((k) => k.startsWith("riders.")).map((k) => k.slice("riders.".length)));
  const dir = resolve(root, "database");
  for (const file of readdirSync(dir).filter((f) => /^\d{4}-.*\.sql$/.test(f))) {
    const sql = readFileSync(resolve(dir, file), "utf8");
    for (const m of sql.matchAll(/--[^\n]*riders-column-grant-ok[^\n]*\n([\s\S]*?);/g)) {
      for (const { table, column } of findAddColumns(m[1])) if (table === "riders") hidden.add(column);
    }
  }
  assert.ok(hidden.size >= 6, `forventede mindst 6 skjulte kolonner, fandt ${[...hidden].join(", ")}`);
  assert.deepEqual([...hidden].filter((c) => !RIDER_COLUMNS_HIDDEN_FROM_PLAYERS.includes(c)), []);
});
