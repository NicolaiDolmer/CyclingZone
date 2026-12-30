import type { Page, Route, TestInfo } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, ACTIVE_SEASON, TEST_TEAM } from "./fixtures.js";

// #9957 · Efter sæsonskiftet: placeringen vises mod holdets egen gruppe i den
// afsluttede sæson, og de to felter, der kun kunne se eget hold, er fjernet.
// Alle hold og tal er opdigtede.

// Browserens ur står stille, og sæsonstarten regnes ud fra samme tidspunkt (AGENTS 16).
const NOW = new Date("2026-12-27T12:00:00Z");
const day = (offset: number) => new Date(NOW.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
const DONE = { ...ACTIVE_SEASON, id: "season-e2e-done", status: "completed", number: 1, season_number: 1 };
const NEXT = { ...ACTIVE_SEASON, id: "season-e2e-next", status: "active", number: 2, season_number: 2, start_date: day(-1) };

// 24 hold i egen gruppe (2 A) og 23 i nabogruppen (2 B).
const standing = (i: number, group: number) => ({
  id: `st-${group}-${i}`,
  season_id: DONE.id,
  team_id: i === 6 && group === 2 ? TEST_TEAM.id : `team-${group}-${i}`,
  division: 2,
  league_division_id: group,
  pool: { label: `Division 2 — ${group === 2 ? "A" : "B"}` },
  rank_in_division: i,
  total_points: 1000 - i,
  stage_wins: 1,
  gc_wins: 0,
  team: { id: `team-${group}-${i}`, name: `Demo ${group}-${i}`, is_ai: false },
});
const STANDINGS = [
  ...Array.from({ length: 24 }, (_, i) => standing(i + 1, 2)),
  ...Array.from({ length: 23 }, (_, i) => standing(i + 1, 3)),
];

type Row = Record<string, unknown>;

function serve(page: Page, table: string, rows: Row[]) {
  return page.route(`**/rest/v1/${table}?**`, (route: Route) => {
    const request = route.request();
    if (request.method() !== "GET" && request.method() !== "HEAD") return route.fallback();
    const params = new URL(request.url()).searchParams;
    const found = rows.filter((row) => [...params].every(([key, raw]) => {
      if (!(key in row)) return true;
      if (raw.startsWith("eq.")) return String(row[key]) === raw.slice(3);
      if (raw === "is.null") return row[key] == null;
      if (raw.startsWith("gt.")) return Number(row[key]) > Number(raw.slice(3));
      return true;
    }));
    const wantsOne = (request.headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsOne ? found[0] ?? null : found);
  });
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await installNetworkMocks(page);
  await stabilizePage(page);
  await serve(page, "seasons", [NEXT, DONE]);
  await serve(page, "season_standings", STANDINGS);
  await serve(page, "league_divisions", [
    { id: 2, tier: 2, pool_index: 0, label: "Division 2 — A" },
    { id: 3, tier: 2, pool_index: 1, label: "Division 2 — B" },
  ]);
  // Vinderfelterne: opdigtede tal, så billedet viser hele rækken.
  await serve(page, "finance_transactions", [
    { id: "tx-1", season_id: DONE.id, team_id: TEST_TEAM.id, amount: 120000, type: "transfer_in", description: "Solgt Demo Rytter", team: { id: TEST_TEAM.id, name: "Demo 2-6", is_ai: false } },
  ]);
  const rider = { rider_id: "rider-demo", firstname: "Demo", lastname: "Rytter" };
  await page.route("**/rest/v1/rpc/get_season_recap**", (route: Route) => json(route, {
    team_race_prize: { "race-demo": { "team-2-1": 500000 } },
    stage_kings: [{ ...rider, wins: 12 }],
    classic_kings: [{ ...rider, wins: 4 }],
  }));
});

async function shoot(page: Page, testInfo: TestInfo, name: string) {
  const dir = process.env.SHOTS_9957;
  if (dir) await page.screenshot({ path: `${dir}/${name}-${testInfo.project.name}.png`, fullPage: true });
}

test("#9957 opsummeringen: nr. 6 af 24 i egen gruppe, uden de to felter", async ({ page }, testInfo) => {
  await login(page);
  await page.goto(`/seasons/${DONE.id}`);
  await expect(page.getByRole("button", { name: /delekort|share card/i })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await shoot(page, testInfo, "opsummering");

  await expect(page.getByText("#6 af 24 i Division 2 A")).toBeVisible();
  await expect(page.getByText(/Mest aktive|Største transfer/)).toHaveCount(0);
});

test("#9957 manglende rækker i gruppen: placeringen står uden antal", async ({ page }, testInfo) => {
  // Som de ældste sæsoner: kun 9 af gruppens 24 rækker findes endnu.
  await serve(page, "season_standings", STANDINGS.filter((s) => s.league_division_id === 2 && (s.rank_in_division === 6 || s.rank_in_division > 16)));
  await login(page);
  await page.goto(`/seasons/${DONE.id}`);
  await expect(page.getByRole("button", { name: /delekort|share card/i })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await shoot(page, testInfo, "opsummering-uden-antal");

  await expect(page.getByText("#6 i Division 2 A", { exact: true })).toBeVisible();
  await expect(page.getByText(/#6 af/)).toHaveCount(0);
});

test("#9957 dashboardkortet viser samme gruppe", async ({ page }, testInfo) => {
  await login(page);
  await page.goto("/dashboard");
  const card = page.getByTestId("season-wrap-nudge");
  await expect(card).toBeVisible();
  if (process.env.SHOTS_9957) await card.screenshot({ path: `${process.env.SHOTS_9957}/dashboardkort-${testInfo.project.name}.png` });

  await expect(card.getByText("Du blev nr. 6 af 24 i Division 2 A")).toBeVisible();
});
