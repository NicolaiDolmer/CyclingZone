import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTeamTransactions } from "./teamSeasonTransactions.ts";
import { sumBookedSalary } from "./seasonSwitchPreview.js";

test("#4025 flere end 1.000 posteringer giver stadig hele lønnen", async () => {
  const all = Array.from({ length: 2300 }, (_, i) => ({ id: i, amount: -10, reason_code: "season_end_salary" }));
  const calls: unknown[][] = [];
  const query: any = { range: async (from: number, to: number) => ({ data: all.slice(from, Math.min(to + 1, from + 1000)), error: null }) };
  for (const name of ["select", "eq", "in", "order"]) query[name] = (...args: unknown[]) => { calls.push([name, ...args]); return query; };
  const rows = await loadTeamTransactions({ supabase: { from: () => query }, teamId: "t", seasonId: "s", columns: "*" });
  assert.equal(rows.length, 2300);
  assert.equal(sumBookedSalary(rows), -23_000);
  assert.ok(calls.some(([name, column]) => name === "order" && column === "id"), "stabil rækkefølge");
});

test("#4025 Økonomis ruter henter posteringerne i sider", () => {
  const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  for (const [start, end] of [
    ['router.get("/me/finance-forecast"', "computeMultiSeasonForecast({"],
    ['router.get("/finance/season-switch-preview"', "computeFinanceForecast({"],
    ['router.get("/teams/:teamId/finance-report"', "buildSeasonFinanceReport({"],
  ]) {
    const from = api.indexOf(start);
    assert.ok(from > 0, start);
    const body = api.slice(from, api.indexOf(end, from));
    assert.match(body, /loadTeamTransactions\(/, start);
    assert.doesNotMatch(body, /from\("finance_transactions"\)/, start);
  }
});
