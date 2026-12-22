import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveApiError } from "./apiError.js";

// Fake t() that resolves the auction error namespace and interpolates params.
function fakeT(key, params = {}) {
  const table = {
    "errors:api.cannot_bid_own_rider": "You can't bid on your own rider",
    "errors:api.bid_below_minimum": "Bid must be at least {min} CZ$",
    "errors:api.insufficient_balance_after_bids": "You have {available} CZ$ left after your existing bids",
  };
  const tmpl = table[key];
  if (tmpl == null) return key; // i18next returns the key unchanged when missing
  return tmpl.replace(/\{(\w+)\}/g, (_, k) => (params[k] ?? `{${k}}`));
}

test("resolves a coded error via the errors namespace", () => {
  const out = resolveApiError({ errorCode: "cannot_bid_own_rider", error: "Du kan ikke byde på din egen rytter" }, fakeT, "fallback");
  assert.equal(out, "You can't bid on your own rider");
});

test("formats numeric params with locale separators", () => {
  const out = resolveApiError({ errorCode: "bid_below_minimum", errorParams: { min: 1500000 } }, fakeT, "fallback");
  // formatBackendParams runs min through formatNumber (default locale 'en' under node)
  assert.equal(out, "Bid must be at least 1,500,000 CZ$");
});

test("falls back to legacy DA error when the code is unknown", () => {
  const out = resolveApiError({ errorCode: "totally_unknown_code", error: "Du kan ikke byde på din egen rytter" }, fakeT, "fallback");
  assert.equal(out, "Du kan ikke byde på din egen rytter");
});

test("uses legacy error string when no errorCode is present", () => {
  const out = resolveApiError({ error: "Auction has ended" }, fakeT, "fallback");
  assert.equal(out, "Auction has ended");
});

test("uses caller fallback when nothing else is available", () => {
  assert.equal(resolveApiError({}, fakeT, "Bidding failed"), "Bidding failed");
  assert.equal(resolveApiError(null, fakeT, "Bidding failed"), "Bidding failed");
});

test("returns empty string when there is nothing to show", () => {
  assert.equal(resolveApiError(undefined, fakeT), "");
});

// #9366: når det er klubloftet (ikke truppens loft), skal teksten sige det.
test("klubloftet får sin egen tekst, og truppens loft beholder sin", () => {
  const echo = (key, params = {}) => `${key} ${params.maxRiders ?? ""}`.trim();
  const text = (errorCode, maxRiders) => resolveApiError({ errorCode, errorParams: { maxRiders } }, echo);
  assert.equal(text("squad_full_bid", 60), "errors:api.club_full_bid 60");
  assert.equal(text("auto_accept_squad_full", 60), "errors:api.club_full_bid 60");
  assert.equal(text("squad_full", 60), "errors:api.club_full 60");
  assert.equal(text("buyer_squad_full", 60), "errors:api.buyer_club_full 60");
  for (const code of ["squad_full_bid", "auto_accept_squad_full", "squad_full", "buyer_squad_full"]) {
    assert.equal(text(code, 30), `errors:api.${code} 30`);
  }
  // En andens kode med samme tal er ikke et trupafslag.
  assert.equal(text("cannot_bid_own_rider", 60), "errors:api.cannot_bid_own_rider 60");
});

test("loftet læses også uden for errorParams (start af auktion)", () => {
  const echo = (key, params = {}) => `${key} ${params.maxRiders ?? ""}`.trim();
  assert.equal(resolveApiError({ errorCode: "squad_full_bid", maxRiders: 60 }, echo), "errors:api.club_full_bid 60");
  assert.equal(resolveApiError({ errorCode: "squad_full_bid", maxRiders: 30 }, echo), "errors:api.squad_full_bid 30");
});
