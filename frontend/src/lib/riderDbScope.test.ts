import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ABILITY_KEYS, ABILITY_SELECT_INNER } from "./abilities.js";
import { applyNameSearch } from "./riderNameSearch.js";
import { EMPTY_HIDDEN_RIDER_SCOPE, HIDDEN_RIDER_ID_CAP, excludeRiderIds, isAdminProfile, loadAdminHiddenRiderScope } from "./riderDbScope.ts";

// #9118: rytterdatabasen viser admin det samme som en spiller. RLS giver admin
// tilbudte akademi-kandidater (offered_intake_rider_ids); siden skal skjule dem.

type FakeOpts = { ids?: string[]; rpcError?: Error | null };

function fakeSupabase({ ids = [], rpcError = null }: FakeOpts) {
  const calls = { rpc: 0, range: [] as Array<[number, number]> };
  return {
    calls,
    rpc(name: string) {
      calls.rpc += 1;
      assert.equal(name, "offered_intake_rider_ids");
      return {
        // PostgREST-range er inklusiv i begge ender.
        range: async (from: number, to: number) => {
          calls.range.push([from, to]);
          return { data: rpcError ? null : ids.slice(from, to + 1), error: rpcError };
        },
      };
    },
  };
}

const idsOf = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);

test("admin får de tilbudte akademi-kandidaters id'er", async () => {
  const sb = fakeSupabase({ ids: ["a", "b"] });
  assert.deepEqual(await loadAdminHiddenRiderScope(sb), { ids: ["a", "b"], overCap: false });
});

test("henter højst loftet + 1 id, så 1000-loftet aldrig rammes", async () => {
  const sb = fakeSupabase({ ids: idsOf(5) });
  await loadAdminHiddenRiderScope(sb);
  assert.deepEqual(sb.calls.range, [[0, HIDDEN_RIDER_ID_CAP]]);
  assert.ok(HIDDEN_RIDER_ID_CAP < 1000);
});

test("præcis på loftet: alle id'er udelukkes", async () => {
  const scope = await loadAdminHiddenRiderScope(fakeSupabase({ ids: idsOf(HIDDEN_RIDER_ID_CAP) }));
  assert.equal(scope.overCap, false);
  assert.equal(scope.ids.length, HIDDEN_RIDER_ID_CAP);
});

test("over loftet: ingen id'er i URL'en, men overCap til admin-noten", async () => {
  const scope = await loadAdminHiddenRiderScope(fakeSupabase({ ids: idsOf(1600) }));
  assert.deepEqual(scope, { ids: [], overCap: true });
});

test("fejl i opslaget giver tom mængde, aldrig en tom side", async () => {
  const sb = fakeSupabase({ rpcError: new Error("boom") });
  const origError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await loadAdminHiddenRiderScope(sb), EMPTY_HIDDEN_RIDER_SCOPE);
  } finally {
    console.error = origError;
  }
});

test("kun rollen admin tæller som admin", () => {
  assert.equal(isAdminProfile({ role: "admin" }), true);
  assert.equal(isAdminProfile({ role: "manager" }), false);
  assert.equal(isAdminProfile(null), false);
  assert.equal(isAdminProfile(undefined), false);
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

test("RidersPage: rollen fra den delte profil, spillere venter ikke, admin venter på mængden", () => {
  assert.match(pageSource, /isAdminProfile\(viewerProfile\)/);
  assert.match(pageSource, /useState\(\s*\/\*\*[^*]*\*\/\s*\(EMPTY_HIDDEN_RIDER_SCOPE\)/);
  assert.match(pageSource, /if \(hiddenScope === null\) return;/);
  assert.match(pageSource, /seasonYear, hiddenRiderIds: hiddenScope\.ids,\s*\}\)/);
  assert.match(pageSource, /loadAdminHiddenRiderScope\(supabase\)/);
  // Intet eget users-opslag af rollen på siden (#9118 review-nit).
  assert.doesNotMatch(pageSource, /from\("users"\)\.select\("role/);
});

test("RidersPage viser admin-noten over loftet", () => {
  assert.match(pageSource, /hiddenScope\?\.overCap && \(/);
  assert.match(pageSource, /t\("adminIntakeOverCap", \{ cap: HIDDEN_RIDER_ID_CAP \}\)/);
});

test("loftet holder den rigtige rytter-URL under 8 KB, også med tunge filtre", () => {
  // Byg URL'en som postgrest-js gør (searchParams koder komma og parenteser),
  // med sidens egen select-streng og evne-joinet (den længste gren).
  const riderSelect = pageSource.match(/const riderSelect = "([^"]+)"/)?.[1];
  assert.ok(riderSelect, "riderSelect findes i RidersPage.jsx");
  const uuid = "00000000-0000-0000-0000-000000000000";
  const url = new URL("https://abcdefghijklmnopqrst.supabase.co/rest/v1/riders");
  url.searchParams.append("select", `${riderSelect}, ${ABILITY_SELECT_INNER}`);
  url.searchParams.append("is_retired", "eq.false");
  url.searchParams.append("id", `not.in.(${Array(HIDDEN_RIDER_ID_CAP).fill(uuid).join(",")})`);
  url.searchParams.append("order", "market_value.desc.nullslast");
  url.searchParams.append("offset", "0");
  url.searchParams.append("limit", "50");
  // Tunge brugerfiltre: navnesøgning på to ord med accenter (sidens egen
  // applyNameSearch), nation, type og fem evne-intervaller.
  const orParams: string[] = [];
  const fakeQuery = { or(value: string) { orParams.push(value); return fakeQuery; } };
  applyNameSearch(fakeQuery, "Jean-Christophe Péraud");
  assert.ok(orParams.length >= 2, "navnesøgningen giver et or-filter pr. ord");
  for (const value of orParams) url.searchParams.append("or", `(${value})`);
  url.searchParams.append("nationality_code", "eq.FR");
  url.searchParams.append("primary_type", "eq.climber");
  for (const key of ABILITY_KEYS.slice(0, 5)) {
    url.searchParams.append(`rider_derived_abilities.${key}`, "gte.60");
    url.searchParams.append(`rider_derived_abilities.${key}`, "lte.85");
  }
  const length = url.toString().length;
  assert.ok(length < 8000, `${length} tegn`);
});
