import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: tre smaa fejl fra kontrollen i drift 24/12, foer den nye planlaegningsside er for alle.
const shot = async (page: Page, name: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${test.info().project.name}.png`, fullPage: true });
};

// Fire loebsdage pr. dato fra loebsdag 101, saa overskriften bliver "Loebsdage 112-115" som i saeson 6.
const first = (gameDay: number) => 60 + gameDay * 4;
const CROWDED = {
  ...PLANNING_SEASON_SEED,
  races: PLANNING_SEASON_SEED.races.map((race) => ({ ...race, gameDayStart: first(race.gameDayStart), gameDayEnd: first(race.gameDayEnd) + 3 })),
  dayDates: PLANNING_SEASON_SEED.dayDates.flatMap(({ gameDay, date }) => [0, 1, 2, 3].map((i) => ({ gameDay: first(gameDay) + i, date }))),
};
const DNS = "wb-past-2";
const ENDED = {
  ...PLANNING_SEASON_SEED, readOnly: true, season: { id: "s0", number: 1 },
  races: PLANNING_SEASON_SEED.races.filter((race) => race.status === "completed"),
  entries: PLANNING_SEASON_SEED.entries.filter((entry) => entry.raceId !== DNS || ["wb-r01", "wb-r02", "wb-r03"].includes(entry.riderId)),
  withdrawnRaceIds: [DNS], didNotStartRaceIds: [DNS],
};

async function open(page: Page, path: string, season: unknown) {
  const answer = (pattern: string, body: unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body);
  });
  await answer("**/api/feature-flags**", { flags: { planning_workbench: true, planning_v2_default_8419: true, season_matrix_mobile: true } });
  await answer("**/api/races/selection/season**", season);
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("Ugeoversigt: hele løbsdagen kan læses på alle computerbredder", async ({ page, isMobile }) => {
  test.skip(isMobile, "på telefon står kun tallene");
  await page.setViewportSize({ width: 660, height: 900 });
  await open(page, "/planning/workbench?show=week", CROWDED); // under 1024 px ligger ugen bag knappen Uge
  const board = page.getByTestId("planning-week-board");
  await expect(board.getByText(/Løbsdage \d{3}-\d{3}/).first()).toBeVisible();
  for (const width of [660, 768, 1009, 1024, 1100, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(board.getByText(/Løbsdage/).locator("visible=true"), `${width}px`).toHaveCount(7);
    // Tallet staar samlet paa én linje, ogsaa naar ordet foer det staar paa linjen over.
    expect(await board.locator("span.whitespace-nowrap").filter({ visible: true }).count(), `${width}px`).toBeGreaterThanOrEqual(7);
    const split = await board.locator("span.whitespace-nowrap").evaluateAll((els) => els.filter((el) => el.getClientRects().length > 1).map((el) => el.textContent));
    expect(split, `${width}px`).toEqual([]);
    const cut = await board.locator("[title]:not(button), [aria-current=date] span, button[data-testid=planning-distribute-day]").evaluateAll((els) => els
      .filter((el) => el.scrollWidth > el.clientWidth || (el.parentElement && el.getBoundingClientRect().right > el.parentElement.getBoundingClientRect().right + 1))
      .map((el) => el.textContent));
    expect(cut, `${width}px`).toEqual([]);
    if (width === 1009 || width === 1440) await shot(page, `uge-${width}`);
  }
});

test("en afsluttet sæson tilbyder ikke at tilføje ryttere", async ({ page, isMobile }) => {
  await open(page, "/planning/workbench?mode=season", ENDED);
  const matrix = page.getByTestId(isMobile ? "season-matrix-mobile" : "season-matrix-desktop");
  await expect(matrix).toBeVisible();
  await expect(matrix.locator('[title*="Klik for at"]')).toHaveCount(0);
  if (isMobile) {
    await expect(matrix.getByText("+", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Ikke udtaget. Tryk for at udtage")).toHaveCount(0);
    // Tomme raekker er lige saa hoeje som raekker med en rolle.
    const heights = await matrix.locator("tbody tr").evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  }
  await shot(page, "afsluttet");
});

test("et løb, holdet ikke kørte, hedder Stillede ikke op og ikke 3/6", async ({ page, isMobile }) => {
  await open(page, "/planning/workbench?mode=season", ENDED);
  const matrix = page.getByTestId(isMobile ? "season-matrix-mobile" : "season-matrix-desktop");
  if (isMobile) await matrix.locator("select").selectOption(DNS);
  await expect(matrix.getByText("Stillede ikke op").first()).toBeVisible();
  await expect(matrix.getByText("3/6", { exact: true })).toHaveCount(0);
  await shot(page, "stillede-ikke-op");
});

test("et kørt løb i den aktuelle sæson lover heller ikke, at man kan tilføje", async ({ page, isMobile }) => {
  test.skip(!isMobile, "plusset findes kun på telefon");
  await open(page, "/planning/workbench?mode=season", { ...PLANNING_SEASON_SEED, entries: PLANNING_SEASON_SEED.entries.filter((entry) => entry.riderId !== "wb-r01") });
  const matrix = page.getByTestId("season-matrix-mobile");
  await matrix.locator("select").selectOption("wb-past-1");
  await expect(matrix.getByRole("row").filter({ hasText: "Berhane" })).toBeVisible();
  await expect(matrix.getByText("+", { exact: true })).toHaveCount(0);
  await expect(matrix.locator('[title*="Klik for at"]')).toHaveCount(0);
});

test("i den aktuelle sæson kan man stadig tilføje fra matrixen", async ({ page, isMobile }) => {
  test.skip(!isMobile, "plusset findes kun på telefon");
  await open(page, "/planning/workbench?mode=season", PLANNING_SEASON_SEED);
  const matrix = page.getByTestId("season-matrix-mobile");
  await expect(matrix.getByText("+", { exact: true }).first()).toBeVisible();
  await expect(matrix.locator('[title*="Klik for at tilføje"]').first()).toBeEnabled();
});
