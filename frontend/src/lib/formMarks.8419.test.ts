import { test } from "node:test";
import assert from "node:assert/strict";
import { formMarksForRace } from "./planningWorkbench.ts";
import { raceCardPeakOverlay } from "../../../backend/lib/plannerBoard.js";
import { RACE_V3_TUNING } from "../../../backend/lib/raceRoles.js";

const PAYBACK = Number(RACE_V3_TUNING.PEAK_PAYBACK_DAYS);
const ord = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const plus = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const DATE = "2026-12-20";
const plan = (targetRaceId: string | null, windowEnd: string, extra = {}) => ({ targetRaceId, windowEnd, value: { payback: -4 }, ...extra });

test("topper her, formhul her, og graenserne foelger serverens regel for den gamle side", () => {
  const riders = [
    { id: "peak", peaks: [plan("r1", plus(DATE, 1))] },
    { id: "both", peaks: [plan("r0", plus(DATE, -1)), plan("r1", plus(DATE, 1))] },
    { id: "first", peaks: [plan("r0", plus(DATE, -1))] },
    { id: "last", peaks: [plan("r0", plus(DATE, -PAYBACK))] },
    { id: "over", peaks: [plan("r0", plus(DATE, -PAYBACK - 1))] },
    { id: "same", peaks: [plan("r0", DATE)] },
    { id: "orphan", peaks: [plan(null, plus(DATE, -1))] },
    { id: "none" },
  ];
  const marks = formMarksForRace({ riders, races: [{ id: "r1", name: "R1", date: DATE }], raceId: "r1", paybackDays: PAYBACK });
  assert.deepEqual([...marks].map(([id, m]) => [id, m.kind, m.points]), [
    ["peak", "peak", null], ["both", "peak", null], ["first", "dip", -4], ["last", "dip", -4],
  ]);
  const server = raceCardPeakOverlay({
    raceId: "r1",
    raceOrdinal: ord(DATE),
    plans: riders.flatMap((r) => (r.peaks ?? []).map((p) => ({ riderId: r.id, targetRaceId: p.targetRaceId, windowEndOrd: ord(p.windowEnd) }))),
  });
  assert.deepEqual([...marks].filter(([, m]) => m.kind === "peak").map(([id]) => id).sort(), server.peakRiderIds);
  assert.deepEqual([...marks].filter(([, m]) => m.kind === "dip").map(([id]) => id).sort(), server.paybackRiders.map((p: { riderId: string }) => p.riderId).sort());
});

test("assistentens forslag og et loeb uden dato giver intet formhul", () => {
  const riders = [{ id: "a", peaks: [plan("r0", plus(DATE, -1), { isSuggestion: true })] }, { id: "b", peaks: [plan("r0", plus(DATE, -1))] }];
  assert.deepEqual([...formMarksForRace({ riders, races: [{ id: "r1", name: "R1", date: DATE }], raceId: "r1", paybackDays: 7 }).keys()], ["b"]);
  assert.equal(formMarksForRace({ riders, races: [{ id: "r1", name: "R1" }], raceId: "r1", paybackDays: 7 }).size, 0);
});
