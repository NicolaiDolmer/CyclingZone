import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #9504: en ryddet trup kan gemmes på den nye planlægningsside, og gemmet fortæller serveren, at
// løbet er ryddet (så assistenten ikke fylder det igen). Kører på dansk (stabilizePage).
const RACE_NAME = "Tour de Preview";
const EMPTY_RACE = "Gran Premio di Rovigo"; // i prøvedata: ingen ryttere, aldrig ryddet
const ONE = "Holdet stiller ikke op i løbet, og assistenten fylder det ikke.";
const HINT = "Ryd udtagelse: holdet stiller ikke op i løbet, og assistenten fylder det ikke.";
type Body = { rider_ids?: string[]; cleared?: boolean; changes?: Array<{ raceId: string; rider_ids: string[]; cleared?: boolean }> };

/** `cleared`: løb, serveren allerede husker som ryddet. Et gem huskes, så en genindlæsning viser serverens svar. */
async function openPage(page: Page, { path = "/planning/workbench", cleared = [] as string[] } = {}): Promise<Body[]> {
  const saves: Body[] = [];
  const marks = new Set(cleared);
  const raceOf = (route: Route) => new URL(route.request().url()).pathname.split("/").at(-2)!;
  const answer = (pattern: string, body: (route: Route) => unknown) => page.route(pattern, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") {
      const sent = request.postDataJSON() as Body;
      saves.push(sent);
      if (sent.cleared) marks.add(raceOf(route));
      return json(route, { ok: true, saved: 1 });
    }
    return json(route, body(route));
  });
  await answer("**/api/races/*/selection", (route) => {
    const seed = planningSelectionSeed(raceOf(route));
    return marks.has(raceOf(route)) ? { ...seed, selection: null, cleared: true } : { ...seed, cleared: false };
  });
  await answer("**/api/races/selection/bulk", () => ({}));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true } }));
  await login(page);
  await page.goto(path);
  return saves;
}

// Billeder til PR'en (kun med SHOT_DIR): de røde rammer er tegnet på, ikke en del af siden.
async function shot(page: Page, name: string, marked: Locator[]) {
  if (!process.env.SHOT_DIR) return;
  for (const el of marked) {
    await el.first().evaluate((node: HTMLElement) => { node.style.outline = "3px solid #d32f2f"; node.style.outlineOffset = "3px"; });
  }
  await marked[0].first().evaluate((node) => node.scrollIntoView({ block: "center" }));
  for (const scheme of ["dark", "light"]) {
    await page.evaluate((s) => document.documentElement.setAttribute("data-theme", s), scheme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${scheme}-${test.info().project.name}.png` });
  }
}

test.beforeEach(async ({ page }) => {
  if (process.env.SHOT_DIR) await page.setViewportSize(test.info().project.name.startsWith("mobile") ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

async function openRace(page: Page, name: string) {
  await page.getByTestId("planning-race-row").filter({ hasText: name }).click(); // på telefonen åbner løbet som et ark
  const bench = page.getByTestId("planning-workbench");
  await expect(bench).toContainText(name);
  return bench;
}

test("Ryd udtagelse: konsekvensen står ved knappen, og den tomme trup kan gemmes og huskes (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  const bench = await openRace(page, RACE_NAME);
  const clear = bench.getByRole("button", { name: "Ryd udtagelse" });
  await expect(clear).toHaveAccessibleDescription(HINT);
  await expect(page.getByTestId("planning-clear-hint")).toHaveText(HINT);
  await shot(page, "ryd-foer-tryk", [page.getByTestId("planning-clear-hint"), clear]);
  await clear.click();
  const save = page.getByRole("button", { name: "Gem trup" }).first();
  await expect(bench).toContainText(ONE);
  await shot(page, "ryddet", [bench.getByText(ONE, { exact: true }), save]);
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
  // Efter gemmet er der intet ugemt, og konsekvensen står der stadig; også når siden hentes igen.
  await expect(save).toBeDisabled();
  await expect(bench).toContainText(ONE);
  await page.reload();
  const again = await openRace(page, RACE_NAME);
  await expect(again).toContainText(ONE);
  await expect(again.getByRole("button", { name: "Ryd udtagelse" })).toHaveCount(0);
});

test("et løb, der er tomt uden at være ryddet, kan ryddes og huskes (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  const row = page.getByTestId("planning-race-row").filter({ hasText: EMPTY_RACE });
  await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  // Løbet ligger i en senere uge, som kan være foldet sammen i listen.
  if (!(await row.count())) for (const week of await page.locator('button[aria-expanded="false"]').filter({ hasText: /^Uge \d+/ }).all()) await week.click();
  const bench = await openRace(page, EMPTY_RACE);
  const save = page.getByRole("button", { name: "Gem trup" }).first();
  await expect(bench.getByRole("button", { name: "Ryd udtagelse" })).toBeVisible();
  await expect(bench.getByText(ONE, { exact: true })).toHaveCount(0);
  await expect(save).toBeDisabled();
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench).toContainText(ONE);
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
});

test("Fjern udtagelser i Handlinger: antallet af løb står i sætningen, og løbene sendes som ryddet (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  const item = page.getByTestId("planning-bulk-clear");
  const outcome = /Holdet stiller ikke op i (\d+) løb, og assistenten fylder dem ikke\./;
  await expect(item).toContainText(outcome);
  const count = Number(outcome.exec(await item.innerText())![1]);
  expect(count).toBeGreaterThan(1);
  await shot(page, "fjern-menu", [item]);
  await item.click();
  await expect(page.getByTestId("planning-bulk-clear-outcome")).toHaveText(`Holdet stiller ikke op i ${count} løb, og assistenten fylder dem ikke.`);
  await shot(page, "fjern-kladde", [page.getByTestId("planning-bulk-draft")]);
  await page.getByTestId("planning-bulk-save").click();
  await expect.poll(() => saves.length).toBe(1);
  const changes = saves[0].changes ?? [];
  expect(changes.length).toBe(count);
  for (const change of changes) expect(change).toMatchObject({ rider_ids: [], cleared: true });
});

// Løbssidens udtagelsespanel (den anden flade, der viser den samme trup).
const PANEL_RACE = { id: "wb-rovigo", name: EMPTY_RACE, race_type: "single", race_class: "Class1", stages: 1, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null };
async function openPanel(page: Page, cleared: string[]) {
  await page.route("**/rest/v1/races**", (route) => json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? PANEL_RACE : [PANEL_RACE]));
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await openPage(page, { path: "/races/wb-rovigo?tab=team", cleared });
  return page.getByTestId("selection-partial-hint");
}

test("løbssidens udtagelse siger ikke, at assistenten udtager, når løbet er ryddet (#9504)", async ({ page }) => {
  const hint = await openPanel(page, ["wb-rovigo"]);
  await expect(hint).toHaveText(ONE);
  await shot(page, "panel", [hint]);
});

test("løbssidens udtagelse: et tomt løb, der ikke er ryddet, fyldes stadig af assistenten (#9504)", async ({ page }) => {
  await expect(await openPanel(page, [])).toHaveText("Ingen ryttere udtaget. Assistenten udtager en hel trup, når løbet køres.");
});
