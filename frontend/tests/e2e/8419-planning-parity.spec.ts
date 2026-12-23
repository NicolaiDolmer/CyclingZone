import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";
import { previewPlannerBoard } from "../../src/preview/plannerMock.js";

// #8419: det, den gamle planlægningsside kunne, kan den nye også (ejer 23/12).
const RACE = { id: "wb-rovigo", name: "Gran Premio di Rovigo", race_type: "single", race_class: "Class1", stages: 1, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null };

async function open(page: Page, path: string) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  const seasons = [{ id: "s1", number: 1, status: "active" }, { id: "s2", number: 2, status: "upcoming" }];
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await answer("**/api/races/selection/season**", (url) => (url.searchParams.get("season_number") === "2"
    ? { ...PLANNING_SEASON_SEED, season: { id: "s2", number: 2 }, readOnly: true, entries: [] }
    : PLANNING_SEASON_SEED));
  await answer("**/api/peak-plans/board**", (url) => (url.searchParams.get("season_number") === "2"
    ? { ...previewPlannerBoard(), season: { id: "s2", number: 2 }, availableSeasons: seasons, divisionPending: true, expectedDivision: 3 }
    : { ...previewPlannerBoard(), availableSeasons: seasons }));
  await page.route("**/rest/v1/races**", (route) => json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? RACE : [RACE]));
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("Tilbage fra løbssiden fører til samme løb i planlægningen, også efter et skift af fane", async ({ page }) => {
  await open(page, "/planning/workbench?race=wb-rovigo");
  await page.locator('a[href="/races/wb-rovigo"]').locator("visible=true").first().click();
  await expect(page).toHaveURL(/\/races\/wb-rovigo/);
  await page.getByRole("tab", { name: "Hold", exact: true }).click();
  await expect(page).toHaveURL(/tab=/);
  await page.getByRole("link", { name: "Tilbage", exact: true }).click();
  await expect(page).toHaveURL(/\/planning\/workbench\?.*race=wb-rovigo/);
  await expect(page.getByTestId("planning-workbench")).toHaveAccessibleName("Gran Premio di Rovigo");
});

test("en kommende sæson siger, hvornår den starter, og at divisionen kun er forventet", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  await expect(page.getByTestId("season-starts-on")).toHaveCount(0);
  await page.getByRole("button", { name: "Sæson 2 (kommende)" }).click();
  await expect(page).toHaveURL(/season=2/);
  await expect(page.getByTestId("season-starts-on")).toHaveText(/^Starter \d+\. \S+/);
  await expect(page.getByTestId("season-expected-division")).toHaveText("Viser division 3, som du er i nu. Din division i sæson 2 afgøres ved sæsonskiftet.");
  await page.reload();
  await expect(page.getByTestId("season-expected-division")).toBeVisible();
  await page.getByRole("button", { name: "Sæson 1 (aktuel)" }).click();
  await expect(page).not.toHaveURL(/season=/);
  await expect(page.getByTestId("season-expected-division")).toHaveCount(0);
});
