import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { loadForecastStandings, loadTeamTransactions } from "./teamSeasonTransactions.ts";
import { sumBookedSalary } from "./seasonSwitchPreview.js";

test("#4025 løn og rækkefølge over flere sider ved samtidig indsættelse og genlæsning", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE finance_transactions (
      id integer PRIMARY KEY, team_id text, season_id text, type text, amount integer,
      reason_code text, created_at timestamptz
    );
    INSERT INTO finance_transactions
      SELECT i, 't', 's', 'salary', -10, 'season_end_salary',
             '2026-01-01T00:00:00Z'::timestamptz + (i % 3) * interval '1 day'
      FROM generate_series(1, 2300) i;
    INSERT INTO finance_transactions VALUES
      (2301, 'other', 's', 'salary', -20, 'season_end_salary', '2026-01-04T00:00:00Z'),
      (2302, 't', 'other', 'salary', -30, 'season_end_salary', '2026-01-04T00:00:00Z'),
      (2303, 't', 's', 'prize', 50, null, '2026-01-04T00:00:00Z');
  `);
  let pages = 0;
  const supabase = createPgFixtureClient({
    async query(sql: string, params: unknown[]) {
      const result = await db.query(sql, params);
      if (++pages === 1) {
        // Indsæt før markøren. Den nye post skal først med ved næste fulde læsning.
        await db.exec("INSERT INTO finance_transactions VALUES (0, 't', 's', 'salary', -10, 'season_end_salary', '2026-01-05T00:00:00Z')");
      }
      return result;
    },
  });
  const args = { supabase, teamId: "t", seasonId: "s", columns: "amount, reason_code, created_at", types: ["salary"] };
  const rows = await loadTeamTransactions(args);
  assert.equal(pages, 3);
  assert.equal(rows.length, 2300);
  assert.equal(new Set(rows.map((r) => r.id)).size, 2300);
  assert.equal(sumBookedSalary(rows), -23_000);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.id), [2, 5, 8]);
  const again = await loadTeamTransactions(args);
  assert.equal(again[0].id, 0);
  assert.equal(sumBookedSalary(again), -23_010);
  const all = await loadTeamTransactions({ ...args, seasonId: null, columns: "amount" });
  assert.equal(all.reduce((sum, row) => sum + row.amount, 0), -23_040);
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

test("#4025 holdets stilling findes, også når det står efter første side", async (t) => {
  const { computeFinanceForecast } = await import("./financeForecast.ts");
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE season_standings (
      id integer PRIMARY KEY, season_id text, team_id text, division integer,
      rank_in_division integer, total_points integer
    );
    INSERT INTO season_standings
      SELECT i, 's', 'team-' || i, 2, i % 20 + 1, 100 + i FROM generate_series(0, 1499) i;
  `);
  const paged = await loadForecastStandings(createPgFixtureClient(db), "s");
  const standings = Array.from({ length: 1500 }, (_, i) => ({
    team_id: `team-${i}`, division: 2, rank_in_division: (i % 20) + 1, total_points: 100 + i,
  }));
  const forTeam = (rows: typeof standings) => computeFinanceForecast({
    team: { id: "team-1200", division: 2, balance: 0 }, currentSeasonNumber: 6, lastSeasonStandings: rows,
  });
  assert.equal(paged.length, 1500);
  assert.deepEqual(forTeam(paged).inputs.sponsor_breakdown, forTeam(standings).inputs.sponsor_breakdown);
  // Kun første side ville give et andet tal: holdets egen række mangler.
  assert.notDeepEqual(forTeam(standings.slice(0, 1000)).inputs.sponsor_breakdown, forTeam(standings).inputs.sponsor_breakdown);
});
