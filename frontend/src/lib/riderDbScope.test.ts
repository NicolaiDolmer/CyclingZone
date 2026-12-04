import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { excludeRiderIds, loadPlayerHiddenRiderIds } from "./riderDbScope.ts";

// #9118: rytterdatabasen viser admin det samme som en spiller. RLS giver admin
// tilbudte akademi-kandidater (offered_intake_rider_ids); siden skal skjule dem.

type FakeOpts = { role?: string; ids?: string[]; roleError?: Error | null; rpcError?: Error | null };

function fakeSupabase({ role, ids = [], roleError = null, rpcError = null }: FakeOpts) {
  const calls = { rpc: 0 };
  return {
    calls,
    from(table: string) {
      assert.equal(table, "users");
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: role ? { role } : null, error: roleError }),
      };
      return chain;
    },
    async rpc(name: string) {
      calls.rpc += 1;
      assert.equal(name, "offered_intake_rider_ids");
      return { data: ids, error: rpcError };
    },
  };
}

test("admin får de tilbudte akademi-kandidaters id'er", async () => {
  const sb = fakeSupabase({ role: "admin", ids: ["a", "b"] });
  assert.deepEqual(await loadPlayerHiddenRiderIds(sb, "u1"), ["a", "b"]);
});

test("spillere får en tom liste uden ekstra kald (RLS skjuler allerede)", async () => {
  const sb = fakeSupabase({ role: "manager", ids: ["a"] });
  assert.deepEqual(await loadPlayerHiddenRiderIds(sb, "u1"), []);
  assert.equal(sb.calls.rpc, 0);
});

test("uden bruger: tom liste", async () => {
  assert.deepEqual(await loadPlayerHiddenRiderIds(fakeSupabase({ role: "admin" }), null), []);
});

test("fejl i opslaget giver tom liste, aldrig en tom side", async () => {
  const sb = fakeSupabase({ role: "admin", rpcError: new Error("boom") });
  const origError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await loadPlayerHiddenRiderIds(sb, "u1"), []);
  } finally {
    console.error = origError;
  }
});

test("excludeRiderIds lægger et NOT IN-filter på den rigtige kolonne", () => {
  const seen: string[][] = [];
  type Q = { not: (column: string, operator: string, value: string) => Q };
  const q: Q = { not: (...args) => { seen.push(args); return q; } };
  excludeRiderIds(q, ["a", "b"], "riders.id");
  assert.deepEqual(seen, [["riders.id", "in", "(a,b)"]]);
});

test("excludeRiderIds er et no-op ved tom liste", () => {
  type Q = { not: (column: string, operator: string, value: string) => Q };
  const q: Q = { not: () => { throw new Error("må ikke kaldes"); } };
  assert.equal(excludeRiderIds(q, [], "id"), q);
  assert.equal(excludeRiderIds(q, undefined, "id"), q);
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const filtersSource = readFileSync(join(__dirname, "useRiderFilters.js"), "utf8");
const pageSource = readFileSync(join(__dirname, "..", "pages", "RidersPage.jsx"), "utf8");

test("fælles kolonnefilter udelukker id'erne, så alle sorteringsveje er dækket", () => {
  const body = filtersSource.slice(filtersSource.indexOf("function applyRiderColumnFilters"));
  assert.match(body.slice(0, 600), /excludeRiderIds\(query, filters\[EXCLUDED_RIDER_IDS\], col\("id"\)\)/);
  assert.match(filtersSource, /\[EXCLUDED_RIDER_IDS\]: hiddenRiderIds/);
});

test("RidersPage venter på mængden og sender den til fetchRidersPage", () => {
  assert.match(pageSource, /if \(hiddenRiderIds === null\) return;/);
  assert.match(pageSource, /seasonYear, hiddenRiderIds,\s*\}\)/);
  assert.match(pageSource, /loadPlayerHiddenRiderIds\(supabase, user\?\.id\)/);
});
