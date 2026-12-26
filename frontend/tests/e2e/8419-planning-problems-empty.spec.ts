import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: "Kun problemer" i Sæson viste et tomt gitter uden forklaring, når ingen rytter var dobbeltbooket.
const raceOf = (id: string) => PLANNING_SEASON_SEED.races.find((r) => r.id === id)!;
const clash = (a: string, b: string) => raceOf(a).gameDayStart <= raceOf(b).gameDayEnd && raceOf(b).gameDayStart <= raceOf(a).gameDayEnd;
const cleanEntries = PLANNING_SEASON_SEED.entries.filter((e, i, all) => !all.slice(0, i).some((x) => x.riderId === e.riderId && clash(x.raceId, e.raceId)));

async function open(page: Page, lens: string, entries: unknown[] = cleanEntries) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const answer = (pattern: string, body: unknown) => page.route(pattern, async (route) => {
    if (route.request().method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    else await json(route, body);
  });
  await answer("**/api/feature-flags**", { flags: { planning_workbench: true, planning_v2_default_8419: true } });
  await answer("**/api/races/selection/season**", { ...PLANNING_SEASON_SEED, entries });
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(`/planning/workbench?mode=season&lens=${lens}`);
}
const filter = (page: Page) => page.getByRole("button", { name: "Kun problemer" });
const note = (page: Page) => page.getByTestId("season-matrix-no-problems");
const grid = (page: Page) => page.getByTestId("season-matrix-entries").locator("table").locator("visible=true");

for (const lens of ["entries", "routeMatch", "load"]) {
  test(`Kun problemer uden problemer forklarer sig og fører tilbage (${lens})`, async ({ page }) => {
    await open(page, lens);
    await expect(grid(page).first()).toBeVisible();
    await expect(note(page)).toHaveCount(0);
    // Det gitter, spilleren ser: rul til en anden plads end startpladsen, og find den igen bagefter.
    const scroller = page.getByTestId(lens === "routeMatch" ? "season-route-grid" : "season-matrix-desktop");
    const scrolls = await scroller.evaluate((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 40);
    if (scrolls) await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    await page.waitForTimeout(150);
    const at = await scroller.evaluate((el) => el.scrollLeft);
    if (lens === "routeMatch" && scrolls) expect(at).toBeGreaterThan(0);
    const menu = page.getByTestId("season-matrix-entries").locator("select").locator("visible=true");
    const picked = await menu.evaluateAll((all) => all.map((el) => (el as HTMLSelectElement).value));
    await filter(page).click();
    await expect(note(page)).toContainText("viser ryttere, der er udtaget til to løb på samme dage");
    await expect(grid(page)).toHaveCount(0);
    // Løb uden fuld trup står fortsat under matrixen, så forklaringen ikke lyder som "alt er klar".
    await expect(page.getByTestId("season-matrix-footer")).toContainText("mangler en trup");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await note(page).getByRole("button", { name: "Vis alle ryttere" }).click();
    await expect(note(page)).toHaveCount(0);
    await expect(grid(page).first()).toBeVisible();
    await expect(filter(page)).toHaveAttribute("aria-pressed", "false");
    await expect(filter(page)).toBeFocused();
    expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(at);
    expect(await menu.evaluateAll((all) => all.map((el) => (el as HTMLSelectElement).value))).toEqual(picked);
  });
}

test("Kun problemer med en dobbeltbooket rytter viser gitteret og ingen forklaring", async ({ page }) => {
  await open(page, "entries", PLANNING_SEASON_SEED.entries);
  await filter(page).click();
  await expect(filter(page)).toHaveAttribute("aria-pressed", "true");
  await expect(grid(page).first()).toBeVisible();
  await expect(note(page)).toHaveCount(0);
});

test("Rutematch åbner ved næste løb, også når den blev valgt med et tomt filter", async ({ page }) => {
  const route = page.getByTestId("season-route-grid");
  await open(page, "routeMatch");
  await expect(route).toBeVisible();
  const start = await route.evaluate((el) => el.scrollLeft);
  expect(start).toBeGreaterThan(0);
  await page.goto("/planning/workbench?mode=season&lens=entries");
  await filter(page).click();
  await expect(note(page)).toBeVisible();
  await page.getByRole("button", { name: "Rutematch" }).or(page.getByRole("tab", { name: "Rutematch" })).or(page.getByRole("radio", { name: "Rutematch" })).first().click();
  await expect(note(page)).toBeVisible();
  await note(page).getByRole("button", { name: "Vis alle ryttere" }).click();
  await expect(route).toBeVisible();
  await expect.poll(() => route.evaluate((el) => el.scrollLeft)).toBe(start);
});
