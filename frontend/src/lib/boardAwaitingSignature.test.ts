import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBoardAwaitingSignature } from "./boardAwaitingSignature.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const meeting = (hoursLeft: number | null, seasonNumber: number | null = 7) => ({
  mandate: { seasonNumber, deadlineAt: hoursLeft == null ? null : new Date(NOW + hoursLeft * HOUR).toISOString() },
});
const resolve = (p: Parameters<typeof resolveBoardAwaitingSignature>[0]) => resolveBoardAwaitingSignature({ nowMs: NOW, ...p });

test("open meeting after an expired plan: waiting for signature, days rounded up", () => {
  assert.deepEqual(
    resolve({ annualMeeting: meeting(4.2 * 24), boardPlanMissing: true, boardPlanExpired: true }),
    { season: 7, days: 5, underOneDay: false },
  );
});

test("exactly one day, under one day and passed deadline", () => {
  assert.deepEqual(resolve({ annualMeeting: meeting(24) }), { season: 7, days: 1, underOneDay: false });
  assert.deepEqual(resolve({ annualMeeting: meeting(23) }), { season: 7, days: null, underOneDay: true });
  assert.deepEqual(resolve({ annualMeeting: meeting(-2) }), { season: 7, days: null, underOneDay: true });
});

test("missing deadline: still waiting, no day count", () => {
  assert.deepEqual(resolve({ annualMeeting: meeting(null) }), { season: 7, days: null, underOneDay: false });
});

test("unchanged card: no meeting, signed mandate, new team, unknown season", () => {
  assert.equal(resolve({ annualMeeting: null, boardPlanExpired: true }), null);
  assert.equal(resolve({ annualMeeting: { mandate: null } }), null);
  assert.equal(resolve({ annualMeeting: meeting(48), boardPlanMissing: true, boardPlanExpired: false }), null);
  assert.equal(resolve({ annualMeeting: meeting(48, null) }), null);
});
