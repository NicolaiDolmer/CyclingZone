import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { ACTIVE_SEASON, RIDERS, TEST_TEAM } from "../../src/preview/seedData.js";

// #9473: motoren gemmer endagsløb som 'gc'-rækker. Resultater → Seneste skal vise podiet.
const RACE = {
  id: "e2e-one-day", name: "La Classique Bretonne", season_id: ACTIVE_SEASON.id, race_type: "single", race_class: "Class1",
  stages: 1, stages_completed: 1, status: "completed", league_division_id: null, prize_pool: 0, edition_year: 2026,
};

test("a finished one-day race shows its podium on Results (#9473)", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const podium = RIDERS.slice(0, 3);
  const reply = (body: unknown[]) => (route: any) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body);
  };
  await page.route("**/rest/v1/races?**", reply([RACE]));
  await page.route("**/rest/v1/race_results?**", reply(podium.map((rider: any, i: number) => ({
    race_id: RACE.id, result_type: "gc", rank: i + 1, stage_number: 1, points_earned: 100 - i * 20,
    rider_id: rider.id, rider_name: `${rider.firstname} ${rider.lastname}`, rider,
    team_id: TEST_TEAM.id, team_name: TEST_TEAM.name, team: { id: TEST_TEAM.id, name: TEST_TEAM.name },
  }))));

  await login(page);
  await page.goto("/resultater");
  await expect(page.getByText(RACE.name).first()).toBeVisible();
  for (const rider of podium) await expect(page.getByText(rider.lastname).first()).toBeVisible();
  await expect(page.getByText(/Ingen klassement importeret|No classification imported/)).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${test.info().project.name}.png` });
});
