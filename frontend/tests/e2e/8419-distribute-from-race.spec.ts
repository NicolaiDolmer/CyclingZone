import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED } from "../../src/preview/planningWorkbenchMock.ts";

// #8419 (ejer 31/12, valg B): "Fordel ryttere" staar ved loebet, naar det deler loebsdag med et andet.
const RACE = "wb-preview";

async function open(page: Page, path = `/planning/workbench?race=${RACE}`) {
  const answer = (pattern: string, body: unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body);
  });
  await answer("**/api/feature-flags**", { flags: { planning_workbench: true, planning_v2_default_8419: true, season_matrix_mobile: true } });
  await answer("**/api/races/selection/season**", PLANNING_SEASON_SEED);
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}
const button = (page: Page) => page.getByTestId("planning-distribute-race").locator("visible=true");

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("knappen åbner den første fælles dag, og Tilbage fører til samme løb", async ({ page }) => {
  await open(page);
  await expect(button(page)).toHaveText("Fordel ryttere");
  const box = await button(page).boundingBox();
  if ((page.viewportSize()?.width ?? 0) < 640) expect(box!.height).toBeGreaterThanOrEqual(44);
  // Linjen er lige saa hoej som foer: 32 px paa computer, 44 px paa telefon.
  const phone = (page.viewportSize()?.width ?? 0) < 640;
  await expect(page.getByTestId("planning-overlap-row").locator("summary")).toHaveCSS("min-height", phone ? "44px" : "32px");
  await page.evaluate(() => window.scrollTo(0, 60));
  await button(page).click();
  const day = page.getByTestId("planning-distribute");
  await expect(day.locator(":scope > div > h2")).toHaveText(/^Fordel ryttere · /);
  await expect(page).toHaveURL(/day=16(&|$)/);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await day.getByRole("button", { name: "Tilbage til løbet" }).click();
  await expect(page).toHaveURL(new RegExp(`race=${RACE}`));
  await expect(page).not.toHaveURL(/day=|returnView=/);
  await expect(button(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(60);
});

test("et løb uden fælles løbsdag har ingen knap", async ({ page }) => {
  const alone = PLANNING_SEASON_SEED.races.find((race) => race.status === "scheduled" && !PLANNING_SEASON_SEED.races.some((other) =>
    other.id !== race.id && other.status === "scheduled" && other.gameDayStart <= race.gameDayEnd && race.gameDayStart <= other.gameDayEnd))!;
  await open(page, `/planning/workbench?race=${alone.id}`);
  await expect(page.getByTestId("planning-squad-row").first()).toBeVisible();
  await expect(page.getByTestId("planning-distribute-race")).toHaveCount(0);
});

test("en ugemt trup går ikke tabt: nej bliver på løbet, ja husker truppen", async ({ page }) => {
  await open(page);
  const bench = page.getByTestId("planning-workbench");
  await expect(bench.getByTestId("planning-squad-row").first()).toBeVisible();
  const picked = () => bench.getByRole("checkbox", { checked: true }).count();
  const before = await picked();
  await bench.getByTestId("planning-squad-row").first().getByRole("checkbox").click();
  await expect.poll(picked).toBe(before - 1);
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  await button(page).click();
  await expect.poll(() => asked.length).toBe(1);
  await expect(page.getByTestId("planning-distribute")).toHaveCount(0);
  expect(await picked()).toBe(before - 1);
  answer = true;
  await button(page).click();
  await page.getByTestId("planning-distribute").getByRole("button", { name: "Tilbage til løbet" }).click();
  await expect(button(page)).toBeVisible();
  expect(asked).toHaveLength(2);
  await expect.poll(picked).toBe(before - 1);
});
