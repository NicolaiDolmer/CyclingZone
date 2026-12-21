import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeConsentDraft, recordWithdrawals, resolveConsentSync, revokeStoredGrants, withPendingWithdrawals,
} from "./consentSync.ts";

const granted = {
  analytics: true, marketing: true, email_marketing: true,
  updated_at: "2026-12-07T10:00:00Z",
};

test("en genindlæsning ser begge afvisninger, selv hvis fanerne lukkede i låsekøen", () => {
  const values = new Map<string, string>();
  const storage = {
    get length() { return values.size; },
    key(i: number) { return [...values.keys()][i] ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
    getItem(key: string) { return values.get(key) ?? null; },
  };
  const updated_at = "2026-12-17T10:00:00Z";
  recordWithdrawals(granted, { ...granted, analytics: false, updated_at }, storage);
  recordWithdrawals(granted, { ...granted, marketing: false }, storage);
  assert.deepEqual(withPendingWithdrawals(granted, storage), {
    ...granted, analytics: false, marketing: false, updated_at,
  });
});

test("en marketing-ændring genindfører ikke analytics fra en gammel kladde eller et gammelt lager", () => {
  const revoked = { ...granted, analytics: false };
  const expected = { ...revoked, marketing: false };
  assert.deepEqual(mergeConsentDraft(granted, { ...granted, marketing: false }, revoked), expected);
  assert.deepEqual(mergeConsentDraft(revoked, expected, granted), expected);
  assert.deepEqual(mergeConsentDraft(revoked, granted, revoked), granted);
});

test("en langsom klokke i kladdefanen tilbagedaterer ikke den gemte afvisning", () => {
  const revoked = { ...granted, analytics: false, updated_at: "2026-12-17T10:00:00Z" };
  const merged = mergeConsentDraft(granted, { ...granted, marketing: false }, revoked);
  assert.deepEqual(merged, { ...revoked, marketing: false });
  assert.equal(resolveConsentSync(merged, accept("2026-12-10T10:00:00Z")), "push-local");
});

test("samtidige afvisninger læser og skriver under samme lås uden at genaktivere hinanden", async () => {
  let stored = granted;
  const names: string[] = [];
  let held = false;
  let queue = Promise.resolve();
  const locks = {
    request(name: string, run: () => void) {
      names.push(name);
      queue = queue.then(() => {
        held = true;
        try { run(); } finally { held = false; }
      });
      return queue;
    },
  };
  const read = () => {
    assert.ok(held);
    return stored;
  };
  const write = (value: typeof granted) => {
    assert.ok(held);
    stored = value;
  };
  const analytics = revokeStoredGrants({ ...granted, analytics: false }, read, write, locks);
  const marketing = revokeStoredGrants({
    ...granted, marketing: false, updated_at: "2026-12-01T10:00:00Z",
  }, read, write, locks);
  assert.equal(stored, granted);
  await Promise.all([analytics, marketing]);
  assert.deepEqual(names, ["cz_consent_v1", "cz_consent_v1"]);
  assert.deepEqual(stored, { ...granted, analytics: false, marketing: false });
});

test("uden Web Locks gemmes en afvisning synkront og gentagne beskeder skriver ikke igen", async () => {
  let stored = { ...granted, analytics: false };
  let writes = 0;
  const revoke = () => revokeStoredGrants({ ...granted, marketing: false }, () => stored, (value) => {
    stored = value;
    writes++;
  }, null);
  const done = revoke();
  assert.deepEqual(stored, { ...granted, analytics: false, marketing: false });
  await done;
  await revoke();
  assert.equal(writes, 1);
});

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
