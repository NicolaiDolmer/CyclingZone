import assert from "node:assert/strict";
import test from "node:test";

import { buildPrizeBreakdown } from "./myTeamLatestResult.js";
import { loadSeasonPrizeBreakdowns } from "./seasonPrizeBreakdown.ts";

const ROWS = [
  { id: 1, race_id: "r1", result_type: "stage", stage_number: 1, rank: 1, points_earned: 10, prize_money: 1000, rider_id: "a", rider_name: "A One" },
  { id: 2, race_id: "r2", result_type: "gc", stage_number: 1, rank: 2, points_earned: 5, prize_money: 500, rider_id: "b", rider_name: "B Two" },
  { id: 3, race_id: "r1", result_type: "team", stage_number: 1, rank: 1, points_earned: 2, prize_money: 200, rider_id: null, rider_name: null },
];

function fakeSupabase(rows: object[]) {
  const calls: unknown[][] = [];
  const query: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "gt", "order"]) {
    query[name] = (...args: unknown[]) => { calls.push([name, ...args]); return query; };
  }
  query.limit = async (count: number) => ({ data: rows.slice(0, count), error: null });
  return { calls, client: { from: (table: string) => { calls.push(["from", table]); return query; } } };
}

test("#4025 hele sæsonens opdeling hentes i ét opslag og har dashboardets form", async () => {
  const { client, calls } = fakeSupabase(ROWS);
  const result = await loadSeasonPrizeBreakdowns({ supabase: client, teamId: "t1", raceIds: ["r1", "r2", "r1", "r3"] });

  assert.equal(calls.filter(([name]) => name === "from").length, 1);
  assert.deepEqual(calls.find(([name]) => name === "in"), ["in", "race_id", ["r1", "r2", "r3"]]);
  assert.deepEqual(calls.find(([name]) => name === "eq"), ["eq", "team_id", "t1"]);
  assert.deepEqual(result.get("r1"), buildPrizeBreakdown({ myRows: [ROWS[0], ROWS[2]] }));
  assert.equal(result.get("r1")?.prize_total, 1200);
  assert.equal(result.get("r2")?.prize_total, 500);
  assert.equal(result.has("r3"), false);
});

test("#4025 ingen udbetalte løb giver intet opslag", async () => {
  const { client, calls } = fakeSupabase([]);
  const result = await loadSeasonPrizeBreakdowns({ supabase: client, teamId: "t1", raceIds: [] });
  assert.equal(result.size, 0);
  assert.equal(calls.length, 0);
});
