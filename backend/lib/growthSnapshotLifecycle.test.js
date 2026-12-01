import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GROWTH_SNAPSHOT_WALL_CLOCK,
  growthSnapshotDates,
  runGrowthSnapshotTick,
  unfinishedGrowthSnapshotDates,
} from "./growthSnapshotLifecycle.js";
import { nextWallClockSlotMs } from "./wallClockScheduler.js";

test("growth snapshots switch at UTC midnight, independent of local dates", () => {
  assert.deepEqual(growthSnapshotDates(new Date("2026-03-01T00:59:59+01:00")), {
    today: "2026-02-28",
    yesterday: "2026-02-27",
  });
  assert.deepEqual(growthSnapshotDates(new Date("2026-03-01T00:00:00Z")), {
    today: "2026-03-01",
    yesterday: "2026-02-28",
  });
});

test("only an after-midnight calculation closes the day and gaps are reported", () => {
  const rows = [
    { snapshot_date: "2026-02-26", generated_at: "2026-02-27T00:00:00Z" },
    { snapshot_date: "2026-02-28", generated_at: "2026-02-28T23:59:59.999Z" },
    { snapshot_date: "2026-03-01", generated_at: "2026-03-01T00:05:00Z" },
  ];
  assert.deepEqual(unfinishedGrowthSnapshotDates(rows, "2026-02-26", "2026-03-01"), [
    "2026-02-27", "2026-02-28",
  ]);
  rows[1].generated_at = "2026-03-01T00:00:00Z";
  assert.deepEqual(unfinishedGrowthSnapshotDates(rows, "2026-02-26", "2026-03-01"), [
    "2026-02-27",
  ]);
});


test("the first slot is 00:05 UTC and refreshes recur hourly", () => {
  const next = after => new Date(nextWallClockSlotMs(Date.parse(after), GROWTH_SNAPSHOT_WALL_CLOCK)).toISOString();
  assert.equal(next("2026-03-28T23:59:59Z"), "2026-03-29T00:05:00.000Z");
  assert.equal(next("2026-03-29T00:05:00Z"), "2026-03-29T01:05:00.000Z");
  assert.equal(next("2026-10-25T00:05:00Z"), "2026-10-25T01:05:00.000Z");
});

test("boot and the schedule use the prior day for finalization and the current day for refresh", async () => {
  const calls = [];
  const supabase = { async rpc(name, args) {
    calls.push([name, args]);
    return { error: null };
  } };
  await runGrowthSnapshotTick({ supabase, now: new Date("2026-03-02T00:05:00Z") });
  assert.deepEqual(calls, [
    ["refresh_growth_snapshot_utc", { p_snapshot_date: "2026-03-01", p_finalize: true }],
    ["refresh_growth_snapshot_utc", { p_snapshot_date: "2026-03-02", p_finalize: false }],
  ]);
});

test("a failed previous-day calculation does not prevent refreshing today", async () => {
  const calls = [];
  const supabase = { async rpc(_name, args) {
    calls.push(args.p_snapshot_date);
    return { error: args.p_finalize ? { message: "close failed" } : null };
  } };
  await assert.rejects(runGrowthSnapshotTick({ supabase, now: new Date("2026-03-02T00:05:00Z") }), /close failed/);
  assert.deepEqual(calls, ["2026-03-01", "2026-03-02"]);
});
