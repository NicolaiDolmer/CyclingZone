import test from "node:test";
import assert from "node:assert/strict";
import { resolveConsentSync } from "./consentSync.ts";

const accept = (at: string | null) => ({ analytics: true, updated_at: at });
const decline = (at: string | null) => ({ analytics: false, updated_at: at });

test("resolveConsentSync: intet i DB -> lokal vaerdi skubbes op (afvisning foer login)", () => {
  assert.equal(resolveConsentSync(decline("2026-12-07T10:00:00Z"), null), "push-local");
  assert.equal(resolveConsentSync(null, null), "none");
});

test("resolveConsentSync: nyere lokal afvisning overskrives aldrig af en aeldre accept i DB (#9081)", () => {
  assert.equal(resolveConsentSync(decline("2026-12-07T10:00:00Z"), accept("2026-12-01T10:00:00Z")), "push-local");
  assert.equal(resolveConsentSync(decline("2026-12-07T10:00:00Z"), accept(null)), "push-local");
});

test("resolveConsentSync: nyere accept i DB (anden enhed) vinder over en aeldre lokal afvisning", () => {
  assert.equal(resolveConsentSync(decline("2026-12-01T10:00:00Z"), accept("2026-12-07T10:00:00Z")), "use-remote");
});

test("resolveConsentSync: DB-afvisning gaelder altid; uden lokal vaerdi bruges DB", () => {
  assert.equal(resolveConsentSync(accept("2026-12-07T10:00:00Z"), decline("2026-12-01T10:00:00Z")), "use-remote");
  assert.equal(resolveConsentSync(null, accept("2026-12-01T10:00:00Z")), "use-remote");
});

test("resolveConsentSync: et aeldre nej i DB erstatter ikke den seneste lokale afvisning (#9020, kontrol 5)", () => {
  assert.equal(resolveConsentSync(decline("2026-12-07T10:00:00Z"), decline("2026-12-01T10:00:00Z")), "push-local");
  // Ens tidsstempel (fx lige efter push-local): ingen ny skrivning i ring.
  assert.equal(resolveConsentSync(decline("2026-12-07T10:00:00Z"), decline("2026-12-07T10:00:00Z")), "use-remote");
  // Et nyere nej i DB bruges som foer.
  assert.equal(resolveConsentSync(decline("2026-12-01T10:00:00Z"), decline("2026-12-07T10:00:00Z")), "use-remote");
});
