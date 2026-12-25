import type { Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #9090: første etape kl. 12 og sidste kl. 15 dansk tid. I Sydney er sidste etape dagen efter, i Danmark ikke.
const race = PLANNING_SEASON_SEED.races.find((r) => r.status === "scheduled" && r.gameDayEnd > r.gameDayStart)!;
const lastDay = PLANNING_SEASON_SEED.dayDates.find((d) => d.gameDay === race.gameDayEnd)!.date;
const label = (date: string, plus: number) => {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + plus);
  return new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short", timeZone: "UTC" }).format(at);
};

for (const [timezoneId, plus] of [["Australia/Sydney", 1], ["Europe/Copenhagen", 0]] as const) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });
    test("Planlægning: slutdatoen er sidste etapes dag på spillerens ur", async ({ page }) => {
      await installNetworkMocks(page);
      await stabilizePage(page);
      const answer = (pattern: string, body: unknown) => page.route(pattern, (route: Route) =>
        route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, body));
      await answer("**/api/feature-flags**", { flags: { planning_workbench: true, planning_v2_default_8419: true } });
      await answer("**/api/races/selection/season**", PLANNING_SEASON_SEED);
      await answer("**/api/races/*/selection", planningSelectionSeed(race.id));
      await answer("**/rest/v1/race_stage_schedule?*limit=1*", [{ scheduled_at: `${lastDay}T14:00:00Z` }]);
      await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
      await login(page);
      await page.goto(`/planning/workbench?race=${race.id}`);
      const line = page.getByText(/ · ProSeries · /).filter({ visible: true }).first();
      await expect(line).toContainText(/\d{2}[.:]00/); // starttiden står på samme linje
      await expect(line).toContainText(` - ${label(lastDay, plus)} · `);
    });
  });
}
