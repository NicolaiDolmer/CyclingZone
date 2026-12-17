import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #9504: en ryddet trup kan gemmes på den nye planlægningsside, og gemmet fortæller serveren, at
// løbet er ryddet (så assistenten ikke fylder det igen). Kører på dansk (stabilizePage).
const RACE_NAME = "Tour de Preview";
type Body = { rider_ids?: string[]; cleared?: boolean; changes?: Array<{ raceId: string; rider_ids: string[]; cleared?: boolean }> };

async function openPage(page: Page): Promise<Body[]> {
  const saves: Body[] = [];
  const answer = (pattern: string, body: (route: Route) => unknown) => page.route(pattern, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") { saves.push(request.postDataJSON()); return json(route, { ok: true, saved: 1 }); }
    return json(route, body(route));
  });
  await answer("**/api/races/*/selection", (route) => planningSelectionSeed(new URL(route.request().url()).pathname.split("/").at(-2)!));
  await answer("**/api/races/selection/bulk", () => ({}));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true } }));
  await login(page);
  await page.goto("/planning/workbench");
  return saves;
}

// Billeder til PR'en (kun med SHOT_DIR): den røde ramme er tegnet på, ikke en del af siden.
async function shot(page: Page, name: string, marked: Locator) {
  if (!process.env.SHOT_DIR) return;
  await marked.scrollIntoViewIfNeeded();
  await marked.evaluate((el) => { el.style.outline = "3px solid #d32f2f"; el.style.outlineOffset = "4px"; });
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${test.info().project.name}.png` });
}

test.beforeEach(async ({ page }) => {
  if (process.env.SHOT_DIR) await page.setViewportSize(test.info().project.name.startsWith("mobile") ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("Ryd udtagelse: den tomme trup kan gemmes og huskes som ryddet (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click(); // på telefonen åbner løbet som et ark
  const bench = page.getByTestId("planning-workbench");
  await expect(bench).toContainText(RACE_NAME);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  const save = page.getByRole("button", { name: "Gem trup" }).first();
  await shot(page, "ryd", save);
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
});

test("Fjern udtagelser i Handlinger: de ryddede løb sendes som ryddet (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByTestId("planning-bulk-save").click();
  await expect.poll(() => saves.length).toBe(1);
  const changes = saves[0].changes ?? [];
  expect(changes.length).toBeGreaterThan(1);
  for (const change of changes) expect(change).toMatchObject({ rider_ids: [], cleared: true });
});
