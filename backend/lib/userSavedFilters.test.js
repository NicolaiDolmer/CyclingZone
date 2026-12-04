// #9116 · Rute-handlers og validering for gemte filtre (uden database).
import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeFilters, sanitizeSavedFilterInput, createSavedFiltersHandlers, ALLOWED_FILTER_KEYS, legacyImportName,
} from "./userSavedFilters.js";

// Fast ur: tests maa aldrig laese vaeguret (AGENTS.md).
const NOW = () => Date.parse("2026-12-04T12:00:00Z");

function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test("sanitizeFilters beholder kun kendte nøgler med skalare værdier", () => {
  const key = [...ALLOWED_FILTER_KEYS].find((k) => k.endsWith("_min"));
  assert.deepEqual(
    sanitizeFilters({ rider_type: "climber", u25: true, [key]: 40, page: 3, evil: "x", min_age: { a: 1 }, q: "x".repeat(65) }),
    { rider_type: "climber", u25: true, [key]: 40 },
  );
  assert.deepEqual(sanitizeFilters(null), {});
  assert.deepEqual(sanitizeFilters([1]), {});
});

test("sider-egne felter er med på allowlisten (fælles liste, ejer 4/12)", () => {
  for (const k of ["min_auction_price", "max_asking_price", "min_value_deviation_pct", "show_ai"]) assert.ok(ALLOWED_FILTER_KEYS.has(k), k);
});

test("auto-pris-filtrene fra Transfers overlever gemning (#9162)", () => {
  assert.deepEqual(
    sanitizeFilters({ auto_price_only: true, min_auto_price: "100.000", max_auto_price: "500.000" }),
    { auto_price_only: true, min_auto_price: "100.000", max_auto_price: "500.000" },
  );
});

test("navn: trimmes, tomt og over 50 tegn afvises", () => {
  assert.equal(sanitizeSavedFilterInput({ name: "  Hi  " }).name, "Hi");
  assert.equal(sanitizeSavedFilterInput({ name: "   " }).errorCode, "saved_filter_name_empty");
  assert.equal(sanitizeSavedFilterInput({ name: "x".repeat(51) }).errorCode, "saved_filter_name_too_long");
});

test("oprettelse kræver aktiv Pro på serveren", async () => {
  let inserted = false;
  const supabase = { from: () => { inserted = true; throw new Error("må ikke kaldes"); } };
  const h = createSavedFiltersHandlers({ supabase, isPro: async () => false, now: NOW });
  const res = fakeRes();
  await h.create({ user: { id: "u" }, team: { id: "t" }, body: { name: "A", filters: {} } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.errorCode, "pro_required");
  assert.equal(inserted, false);

  const res2 = fakeRes();
  await h.importLocal({ user: { id: "u" }, team: { id: "t" }, body: { items: [{ name: "A" }] } }, res2);
  assert.equal(res2.statusCode, 403);
});

test("uden hold: 400, ingen Pro-opslag", async () => {
  const h = createSavedFiltersHandlers({ supabase: {}, isPro: async () => { throw new Error("må ikke kaldes"); }, now: NOW });
  const res = fakeRes();
  await h.create({ user: { id: "u" }, team: null, body: { name: "A" } }, res);
  assert.equal(res.statusCode, 400);
});

test("import afviser tom eller for stor liste", async () => {
  const h = createSavedFiltersHandlers({ supabase: {}, isPro: async () => true, now: NOW });
  for (const items of [undefined, [], Array.from({ length: 21 }, () => ({ name: "x" }))]) {
    const res = fakeRes();
    await h.importLocal({ user: { id: "u" }, team: { id: "t" }, body: { items } }, res);
    assert.equal(res.statusCode, 400);
  }
});

test("sletning afviser et id der ikke er et uuid", async () => {
  const h = createSavedFiltersHandlers({ supabase: {}, now: NOW });
  const res = fakeRes();
  await h.remove({ user: { id: "u" }, params: { id: "1; drop" } }, res);
  assert.equal(res.statusCode, 400);
  const res2 = fakeRes();
  await h.remove({ user: { id: "u" }, params: { id: "-".repeat(36) } }, res2);
  assert.equal(res2.statusCode, 400, "#9139: 36 bindestreger er ikke et uuid");
});

test("#9139: forkortelse skærer aldrig et emoji over (gyldig Unicode, inden for loftet)", () => {
  const name = legacyImportName(`${"a".repeat(49)}\u{1F6B4}bc`);
  assert.equal(name, "a".repeat(49));
  assert.ok(name.isWellFormed());
  assert.equal(sanitizeSavedFilterInput({ name }).errorCode, undefined);
  const exact = legacyImportName(`${"a".repeat(48)}\u{1F6B4}bc`);
  assert.equal(exact, `${"a".repeat(48)}\u{1F6B4}`);
  assert.ok(exact.isWellFormed());
});
