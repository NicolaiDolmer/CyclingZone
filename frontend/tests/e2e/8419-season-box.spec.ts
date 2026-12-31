import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419 (ejer 23/12): boksen om sæsonskiftet står nederst i Sæson.
async function open(page: Page) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto("/planning/workbench?mode=season");
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("boksen om sæsonskiftet er lukket, til man åbner den", async ({ page }) => {
  await open(page);
  const box = page.locator("details").filter({ hasText: "Hvad ændrer sig ved sæsonskiftet" });
  await expect(box).not.toHaveAttribute("open", "");
  await box.locator("summary").click();
  await expect(box.getByRole("link")).toBeVisible();
});
