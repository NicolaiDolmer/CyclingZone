import { test } from "node:test";
import assert from "node:assert/strict";
import { deadlineCountdown } from "./deadlineCountdown.ts";

const now = new Date("2026-12-04T10:00:00Z");

test("#7928 F5 deadlineCountdown: dage over et doegn, timer under, snart ved passeret frist", () => {
  assert.deepEqual(deadlineCountdown("2026-12-06T09:00:00Z", now), { unit: "days", count: 2 });
  assert.deepEqual(deadlineCountdown("2026-12-04T15:00:00Z", now), { unit: "hours", count: 5 });
  assert.deepEqual(deadlineCountdown("2026-12-04T10:30:00Z", now), { unit: "soon" });
  assert.deepEqual(deadlineCountdown("2026-12-04T08:00:00Z", now), { unit: "soon" });
  assert.equal(deadlineCountdown(null, now), null);
  assert.equal(deadlineCountdown("ikke-en-dato", now), null);
});
