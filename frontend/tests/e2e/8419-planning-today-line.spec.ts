import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419 (ejer 25/12): dagens løb på én smal linje øverst i Uge.
const isPhone = () => test.info().project.name.startsWith("mobile");
const first = PLANNING_SEASON_SEED.races.find((r) => r.id === "wb-piceno")!;
const START: Record<string, string> = { "wb-piceno": "11", "wb-dender": "16", "wb-crit": "18" };

async function open(page: Page, today: string[], { full = false, lang = "da", fail = false, done = [] as string[], dns = [] as string[], gapTour = "" } = {}) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) =>
    route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, body(new URL(route.request().url()))));
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => ({
    ...PLANNING_SEASON_SEED,
    didNotStartRaceIds: dns,
    // gapTour: datoen har to løbsdage, og løbet har kun etape på den første.
    dayDates: PLANNING_SEASON_SEED.dayDates.map((d) => (gapTour && d.gameDay === first.gameDayStart + 1 ? { ...d, date: PLANNING_PREVIEW_TODAY } : d)),
    races: PLANNING_SEASON_SEED.races.map((r) => (START[r.id]
      ? { ...r, ...(today.includes(r.id) ? { gameDayStart: first.gameDayStart, gameDayEnd: first.gameDayStart } : { gameDayStart: first.gameDayStart + 9, gameDayEnd: first.gameDayStart + 9 }), ...(full ? { sizeMin: 1, sizeMax: 3 } : {}), ...(done.includes(r.id) ? { status: "completed", stagesCompleted: 1, lineupLocked: true } : {}), ...(r.id === gapTour ? { stages: 2, gameDayEnd: first.gameDayStart + 2, restGameDays: [first.gameDayStart + 1] } : {}) }
      : r)),
  }));
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await answer("**/rest/v1/race_stage_schedule?*in.*", () => today.map((race_id) => ({ race_id, stage_number: 1, scheduled_at: `${PLANNING_PREVIEW_TODAY}T${START[race_id]}:00:00Z` })));
  if (fail) await page.route("**/rest/v1/race_stage_schedule?*in.*", (route: Route) => route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: '{"message":"nede"}' }));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T08:30:00Z`));
  await login(page);
  await page.addInitScript((l) => localStorage.setItem("cz_lang", l), lang); // først efter login, som kender de danske felter
  await page.goto("/planning/workbench?race=wb-preview&show=week");
  await expect(page.getByTestId("planning-week-board")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("dagens løb står på linjen, og et tryk åbner løbet", async ({ page }) => {
  await open(page, ["wb-crit", "wb-dender", "wb-piceno"]);
  const line = page.getByTestId("planning-today-line");
  await expect(line).toContainText("I dag · 3 løb");
  if (isPhone()) {
    await expect(line).toContainText("2 løb mangler en trup");
    const pick = line.getByRole("button", { name: "Vælg ryttere" });
    expect((await pick.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await pick.click(); // dagens første løb, der mangler ryttere
  } else {
    const races = line.getByRole("button");
    await expect(races).toHaveText([/Giro del Piceno · Klar$/, /Omloop van de Denderstreek · 3 mangler$/, /Criterium Preview · 6 mangler$/]);
    await expect(races.first()).toContainText(/^\d{2}[.:]00 /);
    expect((await line.boundingBox())!.y).toBeLessThan((await page.getByTestId("planning-week-board").boundingBox())!.y);
    await races.nth(1).click();
  }
  await expect(page).toHaveURL(/race=wb-dender/);
  await expect(page.getByTestId("planning-workbench").locator("visible=true").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("ingen løb i dag: linjen vises ikke", async ({ page }) => {
  await open(page, []);
  await expect(page.getByTestId("planning-today-loading")).toHaveCount(0);
  await expect(page.getByTestId("planning-today-line")).toHaveCount(0);
});

test("Telefon: er alle trupper fulde, står det, og der er ingen knap", async ({ page }) => {
  test.skip(!isPhone(), "computeren viser status pr. løb");
  await open(page, ["wb-piceno", "wb-dender"], { full: true });
  const line = page.getByTestId("planning-today-line");
  await expect(line).toContainText("Alle trupper er klar");
  await expect(line.getByRole("button")).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/bygget-klar-da.png` });
});

test("et færdigt løb står ikke på linjen, når ugen skjuler det", async ({ page }) => {
  await open(page, ["wb-piceno", "wb-dender"], { done: ["wb-piceno"] });
  await expect(page.getByTestId("planning-today-line")).toContainText("I dag · 1 løb");
});

test("fejler tiderne, står dagens løb stadig på linjen", async ({ page }) => {
  await open(page, ["wb-piceno", "wb-dender"], { fail: true });
  const line = page.getByTestId("planning-today-line");
  await expect(line).toContainText("I dag · 2 løb");
  if (!isPhone()) await expect(line.getByRole("button")).toHaveText([/^Giro del Piceno · Klar$/, /^Omloop van de Denderstreek · 3 mangler$/]);
});

test("Telefon: stillede holdet ikke op i ét løb, er alle trupper ikke klar", async ({ page }) => {
  test.skip(!isPhone(), "computeren viser status pr. løb");
  await open(page, ["wb-piceno", "wb-dender"], { full: true, dns: ["wb-dender"] });
  const line = page.getByTestId("planning-today-line");
  await expect(line).toContainText("Klar · Stillede ikke op");
  await expect(line).not.toContainText("Alle trupper er klar");
});

test("et etapeløb med etape og en tom løbsdag i dag står på linjen, også når netop det mangler en trup", async ({ page }) => {
  await open(page, ["wb-piceno", "wb-dender"], { gapTour: "wb-dender" });
  const line = page.getByTestId("planning-today-line");
  await expect(line).toContainText("I dag · 2 løb");
  if (isPhone()) {
    await expect(line).toContainText("1 løb mangler en trup");
    await expect(line).not.toContainText("Alle trupper er klar");
  } else {
    await expect(line).toContainText(/Omloop van de Denderstreek · .*3 mangler/);
  }
});

test("engelsk: klokkeslættet står i 24 timer som resten af siden", async ({ page }) => {
  test.skip(isPhone(), "telefonen viser ikke tider på linjen");
  await open(page, ["wb-dender"], { lang: "en" });
  await expect(page.getByTestId("planning-today-line")).toContainText(/^Today · 1 race\d{2}:00 Omloop van de Denderstreek · 3 missing$/);
});
