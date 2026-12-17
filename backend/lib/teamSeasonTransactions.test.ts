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

test("#4025 en ny postering mellem to sidekald tælles ikke to gange", async () => {
  // Nyeste først: en ny post øverst skubber resten én plads ned mellem sidekaldene.
  const all = Array.from({ length: 1500 }, (_, i) => ({ id: `tx-${i}`, amount: -10, reason_code: "season_end_salary" }));
  let calls = 0;
  const selected: string[] = [];
  const query: any = {
    range: async (from: number, to: number) => {
      if (calls++ === 1) all.unshift({ id: "tx-new", amount: -10, reason_code: "season_end_salary" });
      return { data: all.slice(from, Math.min(to + 1, from + 1000)), error: null };
    },
  };
  for (const name of ["eq", "in", "order"]) query[name] = () => query;
  query.select = (columns: string) => { selected.push(columns); return query; };
  const rows = await loadTeamTransactions({ supabase: { from: () => query }, teamId: "t", seasonId: "s", columns: "amount, reason_code" });
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "ingen post to gange");
  assert.equal(sumBookedSalary(rows), -10 * rows.length);
  assert.match(selected[0], /\bid\b/, "id hentes altid, så posterne kan genkendes");
});

test("#4025 holdets stilling findes, også når det står efter første side", async () => {
  const { fetchAllRows } = await import("./supabasePagination.js");
  const { computeFinanceForecast } = await import("./financeForecast.ts");
  const standings = Array.from({ length: 1500 }, (_, i) => ({
    team_id: `team-${i}`, division: 2, rank_in_division: (i % 20) + 1, total_points: 100 + i,
  }));
  const paged = await fetchAllRows(() => ({
    range: async (from: number, to: number) => ({ data: standings.slice(from, Math.min(to + 1, from + 1000)), error: null }),
  }));
  const forTeam = (rows: typeof standings) => computeFinanceForecast({
    team: { id: "team-1200", division: 2, balance: 0 }, currentSeasonNumber: 6, lastSeasonStandings: rows,
  });
  assert.equal(paged.length, 1500);
  assert.deepEqual(forTeam(paged).inputs.sponsor_breakdown, forTeam(standings).inputs.sponsor_breakdown);
  // Kun første side ville give et andet tal: holdets egen række mangler.
  assert.notDeepEqual(forTeam(standings.slice(0, 1000)).inputs.sponsor_breakdown, forTeam(standings).inputs.sponsor_breakdown);
  const api = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  const route = api.slice(api.indexOf('router.get("/me/finance-forecast"'), api.indexOf("computeMultiSeasonForecast({", api.indexOf('router.get("/me/finance-forecast"')));
  assert.match(route, /fetchAllRows\(\(\) => supabase\s*\.from\("season_standings"\)/);
});
