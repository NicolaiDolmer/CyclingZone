import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, evidenceShotPath, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: Sæson på telefon viste løbsdagen én for lavt ("Dag 2"), mens løbet selv sagde "Løbsdag 3".
const oneDay = PLANNING_SEASON_SEED.races.find((r) => r.status !== "completed" && r.gameDayStart === r.gameDayEnd)!;
const stageRace = PLANNING_SEASON_SEED.races.find((r) => r.gameDayEnd - r.gameDayStart >= 2)!;

// Et etapeløb med trecifrede løbsdage: det bredeste, kolonnerne kan få.
const late = { ...stageRace, gameDayStart: 120, gameDayEnd: 122, restGameDays: [], status: "scheduled", stagesCompleted: 0 };
const lateSeason = {
  ...PLANNING_SEASON_SEED,
  races: PLANNING_SEASON_SEED.races.map((r) => (r.id === late.id ? late : r)),
  dayDates: [...PLANNING_SEASON_SEED.dayDates.filter((d) => d.gameDay < 120), ...[120, 121, 122].map((gameDay) => ({ gameDay, date: "2026-12-30" }))],
};

async function open(page: Page, path: string, season: unknown = PLANNING_SEASON_SEED, newPage = true) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  const answer = (pattern: string, body: unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body);
  });
  await answer("**/api/feature-flags**", { flags: { planning_workbench: newPage, planning_v2_default_8419: newPage, season_matrix_mobile: true } });
  await answer("**/api/races/selection/season**", season);
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto(path);
}

test("Sæson på telefon og løbet selv viser samme løbsdag", async ({ page, isMobile }) => {
  test.skip(!isMobile, "dagstallet findes kun i telefonens matrix");
  await open(page, "/planning/workbench?mode=season");
  const matrix = page.getByTestId("season-matrix-mobile");
  await matrix.locator("select").selectOption(oneDay.id);
  await matrix.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.scrollBy(0, -80));
  await page.screenshot({ path: evidenceShotPath("pr-screens/8419-season-phone-race-day/endagsloeb.png") });
  const label = `Løbsdag ${oneDay.gameDayStart + 1}`;
  await expect(matrix.locator("thead").getByText(label, { exact: true })).toBeVisible();
  await page.goto(`/planning/workbench?show=race&race=${oneDay.id}`);
  await expect(page.locator("main").getByText(new RegExp(`${label}(?!\\d)`)).first()).toBeVisible();
});

test("etapeløb på 360 px: alle løbsdage kan læses, også trecifrede", async ({ page, isMobile }) => {
  test.skip(!isMobile, "dagstallet findes kun i telefonens matrix");
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page, "/planning/workbench?mode=season", lateSeason);
  const matrix = page.getByTestId("season-matrix-mobile");
  await matrix.locator("select").selectOption(late.id);
  await matrix.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.scrollBy(0, -80));
  await page.screenshot({ path: evidenceShotPath("pr-screens/8419-season-phone-race-day/etapeloeb.png") });
  for (const n of [121, 122, 123]) await expect(matrix.locator("thead").getByText(`Løbsdag ${n}`, { exact: true })).toBeVisible();
  const cut = await matrix.locator("thead button, thead span").evaluateAll((els) => els.filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth).map((el) => el.textContent));
  expect(cut).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("dagens knap på den gamle side nævner sæsonens løbsdag, ikke etapens nummer", async ({ page, isMobile }) => {
  await open(page, "/planning?view=season", PLANNING_SEASON_SEED, false);
  const matrix = page.getByTestId(isMobile ? "season-matrix-mobile" : "season-matrix-desktop");
  if (isMobile) await matrix.locator("select").selectOption(oneDay.id);
  // På computer står alle løb side om side: det laveste tal skal være sæsonens første løbsdag.
  const first = isMobile ? oneDay.gameDayStart : Math.min(...PLANNING_SEASON_SEED.races.map((r) => r.gameDayStart));
  await expect.poll(() => matrix.locator('thead button[title^="Løbsdag "]').evaluateAll((els) =>
    Math.min(...els.map((el) => Number(el.getAttribute("title")!.match(/\d+/)![0]))))).toBe(first + 1);
});

for (const lang of ["en", "da", "es", "fr", "nl"]) {
  test(`den gamle side på 360 px: løbsdagen kan læses på ${lang}`, async ({ page, isMobile }) => {
    test.skip(!isMobile, "dagstallet findes kun i telefonens matrix");
    await page.setViewportSize({ width: 360, height: 780 });
    await open(page, "/planning?view=season", lateSeason, false);
    await page.evaluate((l) => sessionStorage.setItem("e2e_lang", l), lang);
    await page.reload();
    const matrix = page.getByTestId("season-matrix-mobile");
    await matrix.locator("select").selectOption(late.id);
    const days = matrix.locator("thead button span.tabular-nums");
    for (const n of [121, 122, 123]) await expect(days.filter({ hasText: String(n) })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await matrix.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.evaluate(() => window.scrollBy(0, -80));
    await page.screenshot({ path: evidenceShotPath(`pr-screens/8419-season-phone-race-day/gammel-${lang}.png`) });
    // Ingen dag må række ud over sin egen kolonne og ind i naboens.
    const out = await matrix.locator("thead th").evaluateAll((els) => els.filter((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5 || el.scrollWidth > el.clientWidth;
    }).map((el) => el.textContent));
    expect(out).toEqual([]);
  });
}
