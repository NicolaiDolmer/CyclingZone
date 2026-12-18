import test from "node:test";
import assert from "node:assert/strict";
import { apiFetch, type ApiFetchImpl } from "./apiFetch.ts";
import {
  announcePreviousDateSettling, isPreviousDateSettlingResponse,
  PREVIOUS_DATE_SETTLING, PREVIOUS_DATE_SETTLING_EVENT,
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
