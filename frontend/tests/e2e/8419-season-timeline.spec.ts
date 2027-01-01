import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #9798 (ejer 23/12): tidslinjen øverst i Sæson.
async function open(page: Page, seed: object = PLANNING_SEASON_SEED) {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => seed);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await login(page);
  await page.goto("/planning/workbench?mode=season");
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

const uncut = (page: Page) => page.getByTestId("season-timeline").getByRole("button").evaluateAll((els) => els.flatMap((el) => {
  const box = el.getBoundingClientRect();
  return [...el.children].filter((line) => {
    const range = document.createRange();
    range.selectNodeContents(line);
    const text = range.getBoundingClientRect();
    return text.left < box.left || text.right > box.right || text.top < box.top || text.bottom > box.bottom;
  }).map((line) => line.textContent);
}));

test("tidslinjen viser hvert løb med hele navnet og ruller kun i sin egen ramme", async ({ page }) => {
  await open(page);
  const line = page.getByTestId("season-timeline");
  await expect(line.getByRole("button")).toHaveCount(PLANNING_SEASON_SEED.races.length);
  expect(await uncut(page)).toEqual([]);
  for (const box of await line.getByRole("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expect(line.getByText("I dag", { exact: true })).toBeInViewport();
});

test("på computer fylder linjen rammen uden at rulle, og etaperne står under navnet", async ({ page, isMobile }) => {
  test.skip(isMobile, "på telefon ruller linjen med vilje");
  await open(page);
  const line = page.getByTestId("season-timeline");
  for (const width of [1240, 1536]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(line.getByRole("button").first()).toBeVisible();
    const frame = line.locator(".overflow-x-auto");
    await expect.poll(() => frame.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect.poll(() => uncut(page)).toEqual([]);
    const stageRace = line.getByRole("button", { name: /, \d+ etaper, / }).first();
    await expect(stageRace.locator("span")).toHaveCount(3);
    await expect(stageRace.locator(":scope > span").last()).toHaveText(/^\d+ etaper\d\/8$/);
  }
});

test("stregen ved i dag går aldrig hen over et løbsnavn", async ({ page }) => {
  await open(page);
  const bands = page.getByTestId("season-timeline").getByRole("button");
  await expect(bands.first()).toBeVisible();
  // Gennemsigtig bund = stregen kan ses gennem baandet.
  const alphas = await bands.evaluateAll((els) => els.map((el) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  }));
  expect(new Set(alphas)).toEqual(new Set([255]));
});

test("tidslinjen bliver stående i Udtagelser, Rutematch og Belastning, men ikke i Form, og et løb åbner i Uge", async ({ page }) => {
  await open(page);
  const line = page.getByTestId("season-timeline");
  const top = async () => Math.round((await line.boundingBox())!.y + await page.evaluate(() => window.scrollY));
  await expect(line).toBeVisible();
  const before = await top();
  for (const name of ["Rutematch", "Belastning", "Udtagelser"]) {
    await page.getByTestId("season-matrix-view").getByRole("button", { name, exact: true }).click();
    await expect(line).toBeVisible();
    expect(await top()).toBe(before);
  }
  const lens = (name: string) => page.getByTestId("season-matrix-view").getByRole("button", { name, exact: true });
  await lens("Form").click();
  await expect(line).toHaveCount(0);
  await lens("Udtagelser").click();
  await line.getByRole("button").first().click();
  await expect(page).toHaveURL(/race=/);
});

test("farve, antal og navn til skærmlæseren følger truppen som i løbslisten", async ({ page }) => {
  const picked: Record<string, number> = { "wb-preview": 8, "wb-navarra": 5, "wb-wallonie": 3, "wb-piceno": 6, "wb-dender": 4 };
  const riders = PLANNING_SEASON_SEED.riders as Array<{ id: string }>;
  await open(page, {
    ...PLANNING_SEASON_SEED,
    races: PLANNING_SEASON_SEED.races.map((race) => (race.id === "wb-dender" ? { ...race, lineupLocked: true } : race)),
    entries: Object.entries(picked).flatMap(([raceId, count]) => riders.slice(0, count).map((rider) => ({ raceId, riderId: rider.id, raceRole: null }))),
  });
  const line = page.getByTestId("season-timeline");
  for (const [name, state] of [
    ["Tour de Preview, 4 etaper, 8/8, Klar", "ready"],
    ["Vuelta a Navarra, 5 etaper, 5/8, 3 mangler", "missing"],
    ["Grand Prix de Wallonie, 3/6, 3 mangler", "missing"],
    ["Giro del Piceno, 6/6, Klar", "ready"],
    ["Omloop van de Denderstreek, 4/6, Låst", "locked"],
  ]) {
    const [race, ...rest] = name.split(", ");
    // Efter navnet står løbsdagen, som på den gamle side.
    await expect(line.getByRole("button", { name: new RegExp(`^${race}, Dag \\d+ af 38 · [^,]+, ${rest.join(", ")}$`) })).toHaveAttribute("data-state", state);
  }
  await expect(line.getByRole("button", { name: /Wallonie/ })).toContainText("3/6");
  await expect(line.getByRole("listitem")).toHaveText(["Klar", "Mangler ryttere", "Låst"]);
  const look = (name: RegExp) => line.getByRole("button", { name }).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await look(/Navarra/)).toBe(await look(/Wallonie/));
  expect(await look(/^Tour de Preview,/)).toBe(await look(/Piceno/));
  expect(new Set([await look(/Navarra/), await look(/Piceno/), await look(/Denderstreek/)]).size).toBe(3);
  expect(await uncut(page)).toEqual([]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/tidslinje-${test.info().project.name}.png` });
});
