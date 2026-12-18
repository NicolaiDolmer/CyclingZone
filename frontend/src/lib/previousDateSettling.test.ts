import test from "node:test";
import assert from "node:assert/strict";
import { apiFetch, type ApiFetchImpl } from "./apiFetch.ts";
import {
  announcePreviousDateSettling, isPreviousDateSettlingError, isPreviousDateSettlingResponse,
  PREVIOUS_DATE_SETTLING, PREVIOUS_DATE_SETTLING_EVENT, saveResultOf, showsOwnSaveError, unlessSettling,
} from "./previousDateSettling.ts";

const json = (status: number, body: unknown): ReturnType<ApiFetchImpl> => {
  const res = { status, ok: status < 400, headers: { get: () => null }, json: async () => body, clone: () => res };
  return Promise.resolve(res);
};

test("#9435 genkender kun 409 med previous_date_settling", () => {
  assert.equal(isPreviousDateSettlingResponse(409, { error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING }), true);
  assert.equal(isPreviousDateSettlingResponse(409, { error: PREVIOUS_DATE_SETTLING }), true);
  assert.equal(isPreviousDateSettlingResponse(409, { error: "train_now_locked" }), false);
  assert.equal(isPreviousDateSettlingResponse(503, { errorCode: PREVIOUS_DATE_SETTLING }), false);
  assert.equal(isPreviousDateSettlingResponse(409, null), false);
});

test("#9435 announce sender hændelsen og tåler intet window", () => {
  const target = new EventTarget();
  let heard = 0;
  target.addEventListener(PREVIOUS_DATE_SETTLING_EVENT, () => { heard += 1; });
  announcePreviousDateSettling(target);
  assert.equal(heard, 1);
  assert.doesNotThrow(() => announcePreviousDateSettling(undefined));
});

test("#9435 apiFetch melder et afvist gem til striben, ellers intet", async () => {
  const target = new EventTarget();
  const original = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = target;
  let heard = 0;
  target.addEventListener(PREVIOUS_DATE_SETTLING_EVENT, () => { heard += 1; });
  try {
    const refused = await apiFetch("https://api.test/api/training/r1", { method: "POST" },
      { fetchImpl: () => json(409, { error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING }) });
    assert.deepEqual([refused.ok, refused.status, heard], [false, 409, 1]);
    await apiFetch("https://api.test/api/training/r2", { method: "POST" }, { fetchImpl: () => json(409, { error: "train_now_locked" }) });
    await apiFetch("https://api.test/api/training/r3", { method: "POST" }, { fetchImpl: () => json(200, { ok: true }) });
    assert.equal(heard, 1, "kun previous_date_settling melder");
  } finally {
    (globalThis as { window?: unknown }).window = original;
  }
});

// "Én besked øverst" (ejer 18/12): en flade viser ingen egen fejlbesked ved netop denne afvisning.
test("#9435 isPreviousDateSettlingError genkender koden og resultater med den", () => {
  assert.equal(isPreviousDateSettlingError(PREVIOUS_DATE_SETTLING), true);
  assert.equal(isPreviousDateSettlingError({ ok: false, error: PREVIOUS_DATE_SETTLING }), true);
  assert.equal(isPreviousDateSettlingError("failed"), false);
  assert.equal(isPreviousDateSettlingError({ ok: false, error: "network" }), false);
  assert.equal(isPreviousDateSettlingError(null), false);
  assert.equal(isPreviousDateSettlingError(undefined), false);
});

// Genkontrol 8a3d0ee0 (P1): afgørelsen hører til hvert kald for sig. Et samtidigt 409 på ét
// gem må ikke skjule et 500 på et andet.
test("#9435 samtidigt 409 og 500: 500-fejlen vises stadig", async () => {
  const [refused, broken] = await Promise.all([
    apiFetch("https://api.test/api/training/fatigue-rules/team", { method: "PUT" }, {
      fetchImpl: () => json(409, { error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING }),
    }),
    apiFetch("https://api.test/api/training/day-overrides", { method: "PUT" }, {
      fetchImpl: () => json(500, { error: "boom" }),
    }),
  ]);
  const refusedResult = saveResultOf(refused);
  const brokenResult = saveResultOf(broken);
  assert.deepEqual(refusedResult, { ok: false, error: PREVIOUS_DATE_SETTLING });
  assert.deepEqual(brokenResult, { ok: false, error: "boom" });
  // Hver flade spørger om sit eget kald: 500-fladen viser sin besked, 409-fladen ikke.
  assert.equal(unlessSettling(brokenResult, "error"), "error");
  assert.equal(unlessSettling(refusedResult, "error"), null);
  // En handling med flere gem: én 500 blandt afvisninger giver stadig den egne besked.
  assert.equal(showsOwnSaveError([refusedResult, brokenResult]), true);
  assert.equal(showsOwnSaveError([refusedResult, refusedResult]), false);
});

test("#9435 saveResultOf: gemt, kode fra errorCode eller error, ellers failed", () => {
  assert.deepEqual(saveResultOf({ ok: true, data: { ok: true } }), { ok: true });
  assert.deepEqual(saveResultOf({ ok: false, data: { errorCode: PREVIOUS_DATE_SETTLING, error: "x" } }), { ok: false, error: PREVIOUS_DATE_SETTLING });
  assert.deepEqual(saveResultOf({ ok: false, data: { error: "train_now_locked" } }), { ok: false, error: "train_now_locked" });
  assert.deepEqual(saveResultOf({ ok: false, data: null }), { ok: false, error: "failed" });
});
