import test from "node:test";
import assert from "node:assert/strict";

import {
  groupRaceDaysByRace,
  splitResultBonusRow,
  buildBonusRows,
  computeResultsCapUsage,
} from "./sponsorIncomeBreakdown.js";

const RATE = 500;

function raceDayTx({ id, raceId, raceName, amount, createdAt }) {
  return { id, type: "sponsor_race_day", raceId, raceName, amount, createdAt };
}

test("groupRaceDaysByRace — sums a single race with one row, computes days from rate", () => {
  const { total, count, rows } = groupRaceDaysByRace(
    [raceDayTx({ id: "t1", raceId: "r1", raceName: "Tour Test", amount: 1500, createdAt: "2026-06-01" })],
    RATE,
  );
  assert.equal(total, 1500);
  assert.equal(count, 1);
  assert.deepEqual(rows[0], { raceId: "r1", raceName: "Tour Test", amount: 1500, createdAt: "2026-06-01", rate: RATE, days: 3 });
});

test("groupRaceDaysByRace — sums multiple rows for the SAME race defensively and sorts newest-first", () => {
  const { total, count, rows } = groupRaceDaysByRace(
    [
      raceDayTx({ id: "t1", raceId: "r1", raceName: "Old Race", amount: 500, createdAt: "2026-05-01" }),
      raceDayTx({ id: "t2", raceId: "r2", raceName: "New Race", amount: 1000, createdAt: "2026-06-10" }),
      raceDayTx({ id: "t3", raceId: "r1", raceName: null, amount: 500, createdAt: "2026-05-02" }),
    ],
    RATE,
  );
  assert.equal(total, 2000);
  assert.equal(count, 2);
  // newest-first: r2 (06-10) before r1 (latest occurrence 05-02)
  assert.equal(rows[0].raceId, "r2");
  assert.equal(rows[1].raceId, "r1");
  assert.equal(rows[1].amount, 1000); // 500 + 500 summed defensively
  assert.equal(rows[1].raceName, "Old Race"); // keeps first non-null name
  assert.equal(rows[1].days, 2);
});

test("groupRaceDaysByRace — rate <= 0 yields days = null instead of Infinity/NaN", () => {
  const { rows } = groupRaceDaysByRace(
    [raceDayTx({ id: "t1", raceId: "r1", raceName: "Tour Test", amount: 500, createdAt: "2026-06-01" })],
    0,
  );
  assert.equal(rows[0].days, null);
});

test("groupRaceDaysByRace — ignores non-race-day transactions and empty input", () => {
  assert.deepEqual(groupRaceDaysByRace([{ id: "x", type: "sponsor", amount: 1000 }], RATE), { total: 0, count: 0, rows: [] });
  assert.deepEqual(groupRaceDaysByRace([], RATE), { total: 0, count: 0, rows: [] });
  assert.deepEqual(groupRaceDaysByRace(undefined, RATE), { total: 0, count: 0, rows: [] });
});

const contractWithClauses = {
  per_race_day_rate: RATE,
  bonus_clauses: [
    { type: "stage_win", amount: 100 },
    { type: "podium", amount: 40 },
    { type: "results_cap", amount: 1000 },
  ],
  results_bonus_paid: 250,
};

test("splitResultBonusRow — wins only, full amount attributed to stageWin", () => {
  const tx = { id: "b1", raceId: "r1", raceName: "Tour Test", amount: 200, createdAt: "2026-06-01", metadata: { params: { wins: 2, podiums: 0 } } };
  const rows = splitResultBonusRow(tx, contractWithClauses);
  assert.deepEqual(rows, [{ id: "b1:stageWin", kind: "stageWin", amount: 200, count: 2, raceId: "r1", raceName: "Tour Test", createdAt: "2026-06-01" }]);
});

test("splitResultBonusRow — podiums only, full amount attributed to podium", () => {
  const tx = { id: "b2", raceId: "r1", raceName: "Tour Test", amount: 80, createdAt: "2026-06-01", metadata: { params: { wins: 0, podiums: 2 } } };
  const rows = splitResultBonusRow(tx, contractWithClauses);
  assert.deepEqual(rows, [{ id: "b2:podium", kind: "podium", amount: 80, count: 2, raceId: "r1", raceName: "Tour Test", createdAt: "2026-06-01" }]);
});

test("splitResultBonusRow — wins + podiums split proportionally and sum EXACTLY to tx.amount (uncapped)", () => {
  // raw: 1 win * 100 + 1 podium * 40 = 140, uncapped tx.amount = 140
  const tx = { id: "b3", raceId: "r1", raceName: "Tour Test", amount: 140, createdAt: "2026-06-01", metadata: { params: { wins: 1, podiums: 1 } } };
  const rows = splitResultBonusRow(tx, contractWithClauses);
  assert.equal(rows.length, 2);
  const stageWin = rows.find((r) => r.kind === "stageWin");
  const podium = rows.find((r) => r.kind === "podium");
  assert.equal(stageWin.amount, 100);
  assert.equal(podium.amount, 40);
  assert.equal(stageWin.amount + podium.amount, tx.amount);
});

test("splitResultBonusRow — CAPPED amount scales both shares proportionally and still sums exactly", () => {
  // raw total would be 140, but the results_cap only left 70 remaining → tx.amount = 70.
  const tx = { id: "b4", raceId: "r1", raceName: "Tour Test", amount: 70, createdAt: "2026-06-01", metadata: { params: { wins: 1, podiums: 1 } } };
  const rows = splitResultBonusRow(tx, contractWithClauses);
  const stageWin = rows.find((r) => r.kind === "stageWin");
  const podium = rows.find((r) => r.kind === "podium");
  assert.equal(stageWin.amount + podium.amount, 70);
  // proportional: win share ~= round(70 * 100/140) = 50, podium = 20
  assert.equal(stageWin.amount, 50);
  assert.equal(podium.amount, 20);
});

test("splitResultBonusRow — missing metadata falls back to a single generic row for the full amount", () => {
  const tx = { id: "b5", raceId: "r1", raceName: "Tour Test", amount: 90, createdAt: "2026-06-01" };
  const rows = splitResultBonusRow(tx, contractWithClauses);
  assert.deepEqual(rows, [{ id: "b5:generic", kind: "resultBonus", amount: 90, wins: 0, podiums: 0, raceId: "r1", raceName: "Tour Test", createdAt: "2026-06-01" }]);
});

test("splitResultBonusRow — both counts present but clause amounts unknown (0) falls back to generic instead of guessing", () => {
  const contractNoClauseAmounts = { bonus_clauses: [{ type: "stage_win", amount: 0 }, { type: "podium", amount: 0 }] };
  const tx = { id: "b6", raceId: "r1", raceName: "Tour Test", amount: 60, createdAt: "2026-06-01", metadata: { params: { wins: 1, podiums: 1 } } };
  const rows = splitResultBonusRow(tx, contractNoClauseAmounts);
  assert.deepEqual(rows, [{ id: "b6:generic", kind: "resultBonus", amount: 60, wins: 1, podiums: 1, raceId: "r1", raceName: "Tour Test", createdAt: "2026-06-01" }]);
});

test("buildBonusRows — combines signing/objective/result-bonus rows, sorted newest-first", () => {
  const rows = buildBonusRows(
    [
      { id: "s1", type: "sponsor_signing_bonus", amount: 5000, createdAt: "2026-05-01" },
      { id: "o1", type: "sponsor_objective_bonus", amount: 8000, createdAt: "2026-07-01" },
      { id: "b1", type: "sponsor_result_bonus", raceId: "r1", raceName: "Tour Test", amount: 100, createdAt: "2026-06-01", metadata: { params: { wins: 1, podiums: 0 } } },
    ],
    contractWithClauses,
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.kind), ["objective", "stageWin", "signing"]);
});

test("computeResultsCapUsage — returns null when no results_cap clause", () => {
  assert.equal(computeResultsCapUsage({ bonus_clauses: [{ type: "stage_win", amount: 100 }] }), null);
  assert.equal(computeResultsCapUsage(null), null);
});

test("computeResultsCapUsage — reads limit from clause + used from results_bonus_paid", () => {
  assert.deepEqual(computeResultsCapUsage(contractWithClauses), { used: 250, limit: 1000 });
});

test("computeResultsCapUsage — missing results_bonus_paid defaults used to 0", () => {
  assert.deepEqual(
    computeResultsCapUsage({ bonus_clauses: [{ type: "results_cap", amount: 1000 }] }),
    { used: 0, limit: 1000 },
  );
});
