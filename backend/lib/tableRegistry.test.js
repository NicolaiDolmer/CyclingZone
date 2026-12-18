// #9329/#9466 · Tabellernes register: samme liste på begge sider, én kontakt pr. tabel, og alle starter slukket.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { TABLES, TABLE_FLAG_IDS, TABLE_FLAG_KEYS, TABLE_IDS, tableFlagKey } from "./tableRegistry.js";
import { isStageFlagKey, PLAYER_VISIBLE_BINARY_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS } from "./stageFlagCatalog.js";
import { readPlayerFeatureFlags } from "../api/featureFlagsApi.js";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), "utf8");

/** Strengene i en `export const NAVN = [ ... ]` fra den spejlede TypeScript-fil. */
function listIn(source, name) {
  const body = source.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))?.[1] ?? "";
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("frontend og backend har de samme tabeller og de samme kontakter", () => {
  const source = read("frontend/src/lib/tableRegistry.ts");
  const flagged = listIn(source, "TABLE_FLAG_IDS");
  assert.deepEqual(flagged, [...TABLE_FLAG_IDS]);
  assert.deepEqual([...flagged, ...listIn(source, "LATER_TABLE_IDS")].sort(), [...TABLE_IDS].sort());
});

test("id'erne er entydige og kan stå i en nøgle", () => {
  assert.equal(new Set(TABLE_IDS).size, TABLES.length);
  for (const id of TABLE_IDS) assert.match(id, /^[a-z][a-z0-9_]*$/);
});

test("hver kontakt står på admin-tavlen, er synlig for spillerens browser og har en beta-dag", () => {
  for (const key of TABLE_FLAG_KEYS) {
    assert.equal(isStageFlagKey(key), true, key);
    assert.equal(PLAYER_VISIBLE_FLAG_KEYS.includes(key), true, key);
    assert.equal(PLAYER_VISIBLE_BINARY_FLAG_KEYS.includes(key), false, `${key} skal kunne stå på beta`);
  }
});

test("migrationerne seeder hver kontakt slukket og overskriver aldrig ejerens valg", () => {
  const sql = readdirSync(fileURLToPath(new URL("database/", root)))
    .filter((name) => /-9329-.*\.sql$/.test(name))
    .map((name) => read(`database/${name}`))
    .join("\n");
  for (const key of TABLE_FLAG_KEYS) {
    assert.match(sql, new RegExp(`'${key}',\\s*'"off"'::jsonb`), `${key} mangler i migrationen`);
  }
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING;/);
  assert.doesNotMatch(sql, /"(?:beta|on)"'::jsonb|\b(?:UPDATE|DELETE|DROP|ALTER)\b\s+(?:public|TABLE|FROM)/i);
});

test("kontakterne er uafhængige: én tabel på beta tænder kun den, og kun for beta-testere", async () => {
  const stages = { [tableFlagKey("auctions")]: "beta" };
  const supabase = {
    from: () => ({
      select: () => ({
        in: async (_column, keys) => ({
          data: keys.filter((key) => key in stages).map((key) => ({ key, value: stages[key] })),
          error: null,
        }),
      }),
    }),
  };
  const everyone = await readPlayerFeatureFlags(supabase);
  const beta = await readPlayerFeatureFlags(supabase, { isBetaTester: true });
  for (const key of TABLE_FLAG_KEYS) {
    assert.equal(everyone[key], false, key);
    assert.equal(beta[key], key === tableFlagKey("auctions"), key);
  }
});
