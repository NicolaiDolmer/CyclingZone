import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: ejerens to valg til computeren 23/12 (valg 11 og 12).
const LONGEST = "Kasseienklassieker van Geraardsbergen"; // det længste navn på et endagsløb i kataloget

async function open(page: Page, path: string) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  const races = PLANNING_SEASON_SEED.races.map((r) => (r.id === "wb-dender" ? { ...r, name: LONGEST } : r));
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => ({ ...PLANNING_SEASON_SEED, races }));
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

test.beforeEach(async ({ page }) => {
  test.skip(test.info().project.name.startsWith("mobile"), "kun computer");
  await page.setViewportSize({ width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("Sæson: et endagsløbs navn står lodret over kolonnen i sin fulde længde", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  const header = page.getByTestId("season-matrix-desktop").locator("th").filter({ hasText: LONGEST });
  const name = header.getByText(LONGEST, { exact: true });
  await expect(name).toBeVisible();
  const [th, text] = [(await header.boundingBox())!, (await name.boundingBox())!];
  expect(text.height).toBeGreaterThan(text.width * 4);
  // Intet af navnet er skåret af, og der er luft over det.
  expect(text.y - th.y).toBeGreaterThanOrEqual(6);
  expect(text.x).toBeGreaterThanOrEqual(th.x);
  expect(text.x + text.width).toBeLessThanOrEqual(th.x + th.width + 0.5);
});

test("Trup: rytterne står lige under profilen, og stigningernes tal er under Taktik", async ({ page }) => {
  await open(page, "/planning/workbench?race=wb-preview");
  const bench = page.getByTestId("planning-workbench");
  await expect(bench.getByTestId("planning-big-profile")).toBeVisible();
  await expect(bench.getByTestId("planning-squad-row").first()).toBeVisible();
  await expect(bench.getByTestId("stage-climb-list")).toHaveCount(0);
  await expect(bench.getByTestId("planning-finale-facts")).toHaveCount(0);
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  await expect(bench.getByTestId("stage-climb-list")).toBeVisible();
  await expect(bench.getByTestId("planning-finale-facts")).toBeVisible();
});
