import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419 (ejer 23/12): tidslinjen øverst i Sæson og boksen om sæsonskiftet nederst.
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

test("tidslinjen viser alle holdets løb i fuld længde og scroller kun i sin egen ramme", async ({ page }) => {
  await open(page);
  const line = page.getByTestId("season-timeline");
  await expect(line.getByRole("button")).toHaveCount(PLANNING_SEASON_SEED.races.length);
  const cut = await line.getByRole("button").evaluateAll((els) => els
    .map((el) => el.firstElementChild as HTMLElement)
    .filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
    .map((el) => el.textContent));
  expect(cut).toEqual([]);
  for (const box of await line.getByRole("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expect(line.getByText("I dag", { exact: true })).toBeInViewport();
});

test("tidslinjen bliver stående i alle fire visninger, og et løb åbner i Uge", async ({ page }) => {
  await open(page);
  const line = page.getByTestId("season-timeline");
  const top = async () => Math.round((await line.boundingBox())!.y + await page.evaluate(() => window.scrollY));
  await expect(line).toBeVisible();
  const before = await top();
  for (const name of ["Rutematch", "Form", "Belastning", "Udtagelser"]) {
    await page.getByTestId("season-matrix-view").getByRole("button", { name, exact: true }).click();
    await expect(line).toBeVisible();
    expect(await top()).toBe(before);
  }
  await line.getByRole("button").first().click();
  await expect(page).toHaveURL(/race=/);
});

test("boksen om sæsonskiftet er lukket, til man åbner den", async ({ page }) => {
  await open(page);
  const box = page.locator("details").filter({ hasText: "Hvad ændrer sig ved sæsonskiftet" });
  await expect(box).not.toHaveAttribute("open", "");
  await box.locator("summary").click();
  await expect(box.getByRole("link")).toBeVisible();
});
