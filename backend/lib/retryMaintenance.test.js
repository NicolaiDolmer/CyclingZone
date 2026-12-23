import assert from "node:assert/strict";
import test from "node:test";
import { retryMaintenance } from "./retryMaintenance.js";
import { takeGlobalRankWeeklySnapshotSafe } from "./globalRankWeeklySnapshot.js";

test("maintenance retries only once, preserving permanent errors and surfacing exhaustion", async () => {
  const waits = [];
  const wait = async ms => waits.push(ms);
  const forbidden = {code: "42501", message: "permission denied"};
  await assert.rejects(retryMaintenance(async () => ({error: forbidden}), wait), {code: "42501"});
  assert.deepEqual(waits, []);
  let attempts = 0;
  await assert.rejects(retryMaintenance(async () => {
    attempts++;
    throw new Error("fetch failed");
  }, wait), /fetch failed/);
  assert.deepEqual(waits, [5000]);
  assert.equal(attempts, 2);
});

test("weekly rank snapshot reports failure without replaying a potentially active RPC", async t => {
  t.mock.method(console, "warn", () => {});
  let calls = 0;
  const supabase = { async rpc(name) {
    assert.equal(name, "take_global_rank_weekly_snapshot");
    return ++calls === 1 ? {status: 522, error: {message: "timeout"}} : {error: null};
  } };
  assert.equal(await takeGlobalRankWeeklySnapshotSafe(supabase), false);
  assert.equal(calls, 1);
});
