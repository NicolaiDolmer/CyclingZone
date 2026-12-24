import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed, previewPeakBoard } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: det, den gamle planlægningsside kunne, som manglede eller var dårligere på den nye.
const RACE_ID = "wb-preview";
const DONE = 2; // etape 1 og 2 er kørt
const race = PLANNING_SEASON_SEED.races.find((r) => r.id === RACE_ID)!;
const isPhone = () => test.info().project.name.startsWith("mobile");

async function open(page: Page, path: string, opts: { boardFails?: boolean; seasonFails?: () => boolean } = {}) {
  const on = (pattern: string, handle: (route: Route, url: URL) => unknown) => page.route(pattern, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") await route.fulfill({ status: 204, headers: corsHeaders(request) });
    else await handle(route, new URL(request.url()));
  });
  const fail = (route: Route) => route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" });
  await on("**/api/feature-flags**", (route) => json(route, { flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await on("**/api/races/selection/season**", (route) => (opts.seasonFails?.() ? fail(route) : json(route, {
    ...PLANNING_SEASON_SEED,
    races: PLANNING_SEASON_SEED.races.map((r) => (r.id === RACE_ID ? { ...r, stagesCompleted: DONE, raceClass: "GiroVuelta" } : r)),
  })));
  await on("**/api/races/*/selection", (route, url) => json(route, planningSelectionSeed(url.pathname.split("/").at(-2)!)));
  await on("**/api/peak-plans/board**", (route) => (opts.boardFails ? fail(route) : json(route, previewPeakBoard())));
  await on(`**/api/races/${RACE_ID}/team-orders`, (route) => json(route, {
    stage_count: race.stages, stages_completed: DONE, riders: [], orders: [], saved_stage_numbers: [DONE + 1],
    stages: Array.from({ length: race.stages }, (_, i) => ({
      stage_number: i + 1,
      scheduled_at: new Date(Date.parse(`${PLANNING_PREVIEW_TODAY}T15:00:00Z`) + (i - DONE) * 86_400_000).toISOString(),
      locked: i < DONE,
    })),
  }));
  await on(`**/api/races/${RACE_ID}/stage-roles`, (route) => json(route, {
    stage_count: race.stages, stages_completed: DONE, overrides: [],
    riders: [{ rider_id: "wb-r01", name: "Nebiyu Berhane", race_role: "captain" }, { rider_id: "wb-r07", name: "Axel Andersson", race_role: "helper" }],
  }));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

const noSidewaysScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("Taktik åbner på den næste etape, der kan få taktik, med tid og plan pr. etape", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
  const strip = bench.getByTestId("planning-tactics-strip");
  await expect(strip).toBeVisible();
  const current = strip.locator('[aria-current], [aria-pressed="true"], [aria-selected="true"]').first();
  await expect(current).toContainText(String(DONE + 1));
  await expect(strip).toContainText("Gemt");
  await noSidewaysScroll(page);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/taktik-${test.info().project.name}.png` });
});

test("Trup: flere end pladserne er en kladde, og grunden står ved Gem", async ({ page }) => {
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const bench = page.getByTestId("planning-workbench");
  const free = bench.getByRole("checkbox", { name: /^Vælg / }).locator("visible=true").and(bench.locator("input:not(:checked):not(:disabled)"));
  await free.first().check();
  await expect(bench.getByText(/højst udtage 8/).locator("visible=true").first()).toBeVisible();
  await expect(bench.getByRole("button", { name: "Kassér ændringer" }).locator("visible=true").first()).toBeVisible();
  await bench.getByTestId("planning-squad-row").last().scrollIntoViewIfNeeded();
  if (!isPhone()) {
    const bar = bench.getByTestId("planning-sticky-save");
    await expect(bar).toBeInViewport();
    await expect(bar.getByRole("button")).toHaveCount(2);
  }
  await noSidewaysScroll(page);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/trup-${test.info().project.name}.png` });
});

test("Rutematch: rollen ses, og en rytter kan udtages og gemmes derfra", async ({ page }) => {
  await open(page, "/planning/workbench?mode=season");
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Rutematch", exact: true }).click();
  const grid = view.getByTestId("season-route-grid");
  await expect(grid.getByRole("button", { name: /Nebiyu Berhane.*Kaptajn/ }).first()).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/rutematch-${test.info().project.name}.png` });
  await grid.getByRole("button", { name: /Fei Fu.*Criterium Preview/ }).click();
  await page.getByRole("dialog").getByRole("option", { name: /Hjælper/ }).first().click();
  await expect(view.getByRole("button", { name: /^Gem plan/ })).toBeVisible();
  await noSidewaysScroll(page);
});

test("Rutematch kan prøve igen efter en fejl, og sæsonvælgeren overlever, at formplanen fejler", async ({ page }) => {
  let failing = true;
  await open(page, "/planning/workbench?mode=season", { boardFails: true, seasonFails: () => failing });
  const view = page.getByTestId("season-matrix-view");
  await view.getByRole("button", { name: "Rutematch", exact: true }).click();
  const retry = view.getByRole("button", { name: "Prøv igen" });
  await expect(retry).toBeVisible();
  failing = false;
  await retry.click();
  await expect(view.getByTestId("season-route-grid")).toBeVisible();
  await expect(view.getByText(/Sæson 1/).first()).toBeVisible();
});

test("piletaster skifter visning, og Holdstrategi bærer løbet med", async ({ page }) => {
  test.skip(isPhone(), "tastatur");
  await open(page, `/planning/workbench?race=${RACE_ID}`);
  const tabs = page.getByTestId("planning-view-switch");
  await tabs.getByRole("button", { name: "Trup" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("button", { name: "Taktik" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("planning-strategy-link")).toHaveAttribute("href", new RegExp(`race=${RACE_ID}`));
});

for (const width of [800, 1024]) {
  test(`ingen vandret rulning ved ${width} px i Trup, Taktik, Rutematch og Form`, async ({ page }) => {
    test.skip(test.info().project.name !== "desktop-chromium", "bredden sættes her");
    await page.setViewportSize({ width, height: 900 });
    await open(page, `/planning/workbench?race=${RACE_ID}`);
    const shoot = async (name: string) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${width}.png` }); };
    await expect(page.getByTestId("planning-squad-row").first()).toBeVisible();
    await noSidewaysScroll(page);
    await shoot("trup");
    await page.getByTestId("planning-view-switch").getByRole("button", { name: "Taktik" }).click();
    await expect(page.getByTestId("planning-tactics-strip")).toBeVisible();
    await noSidewaysScroll(page);
    await shoot("taktik");
    await page.goto("/planning/workbench?mode=season");
    for (const name of ["Rutematch", "Form"]) {
      await page.getByTestId("season-matrix-view").getByRole("button", { name, exact: true }).click();
      await noSidewaysScroll(page);
      await shoot(name.toLowerCase());
    }
  });
}

test("telefon: rollens forklaring ligger over arket og kan læses", async ({ page }) => {
  test.skip(!isPhone(), "arket findes kun på telefon");
  await open(page, "/planning/workbench");
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await page.getByTestId("planning-race-row").filter({ hasText: race.name }).click();
  const sheet = page.getByTestId("planning-race-sheet");
  await sheet.getByTestId("planning-role-help").first().click();
  const bubble = page.getByRole("tooltip");
  await expect(bubble).toBeVisible();
  // Det, der ligger øverst midt i boblen, er boblen selv.
  expect(await bubble.evaluate((el) => {
    const b = el.getBoundingClientRect();
    (el as HTMLElement).style.pointerEvents = "auto";
    return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
  })).toBe(true);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/boble-ark-${test.info().project.name}.png` });
});

test("telefon: et hurtigt tryk på et løb i Liste åbner arket, også før adressen kender visningen", async ({ page }) => {
  test.skip(!isPhone(), "Liste som egen visning findes kun på telefon");
  await open(page, "/planning/workbench");
  await page.getByRole("button", { name: "Liste", exact: true }).click(); // huskes til næste besøg
  await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  // Tryk på løbet i samme øjeblik, rækken kommer frem.
  await page.addInitScript(() => {
    const watch = new MutationObserver(() => {
      const row = [...document.querySelectorAll<HTMLElement>('[data-testid="planning-race-row"]')].find((el) => el.textContent?.includes("Tour de Preview"));
      if (row) { watch.disconnect(); row.click(); }
    });
    watch.observe(document, { childList: true, subtree: true });
  });
  await page.goto("/planning/workbench");
  await expect(page.getByTestId("planning-race-sheet")).toContainText("Tour de Preview");
  await expect(page.getByRole("button", { name: "Liste", exact: true, includeHidden: true })).toHaveAttribute("aria-pressed", "true");
});
