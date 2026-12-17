import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_SEASON_SEED, planningBrowseSeed, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #9504: det der manglede på den nye planlægningsside. Kører på dansk (stabilizePage) med prøvedata.
// Prøvedataens løbsdag for i dag er 200 i databasen og skal vises som 201.
const RACE_NAME = "Tour de Preview";
const RACE_LINK = 'a[href="/races/wb-preview"]';
const TODAY_SHOWN = 201;
const LOCKED = "wb-r02";
const mobile = () => test.info().project.name.startsWith("mobile");

async function setup(page: Page, flags: Record<string, boolean>, flagDelay = 0) {
  const answer = (pattern: string, body: (url: URL) => unknown, delay = 0) => page.route(pattern, async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/races/*/selection", (url) => ({
    ...planningSelectionSeed(url.pathname.split("/").at(-2)!),
    trainNowLock: { riderIds: [LOCKED], pressedAt: new Date().toISOString() },
  }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/distribution/browse**", () => planningBrowseSeed());
  await answer("**/api/feature-flags**", () => ({ flags }), flagDelay);
  await login(page);
}

async function openRace(page: Page) {
  await setup(page, { planning_workbench: true });
  await page.goto("/planning/workbench");
  await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click();
  const bench = page.getByTestId("planning-workbench");
  await expect(bench).toContainText(RACE_NAME);
  return bench;
}

// Billeder til PR'en (kun med SHOT_DIR): de røde rammer er tegnet på, ikke en del af siden.
async function shot(page: Page, name: string, marked: Locator[]) {
  if (!process.env.SHOT_DIR) return;
  if (await marked[0].count()) await marked[0].first().evaluate((el) => el.scrollIntoView({ block: "center" }));
  for (const locator of marked) {
    for (const el of await locator.locator("visible=true").all()) {
      await el.evaluate((node) => {
        const r = node.getBoundingClientRect();
        const box = document.createElement("div");
        box.className = "shot-frame";
        box.style.cssText = `position:fixed;z-index:99999;pointer-events:none;border:3px solid #d32f2f;border-radius:6px;left:${r.left - 5}px;top:${r.top - 5}px;width:${r.width + 10}px;height:${r.height + 10}px`;
        document.body.append(box);
      });
    }
  }
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${test.info().project.name}.png` });
  await page.evaluate(() => document.querySelectorAll(".shot-frame").forEach((el) => el.remove()));
}

test.beforeEach(async ({ page }) => {
  if (process.env.SHOT_DIR) await page.setViewportSize(mobile() ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("ugeoversigten viser løbsdagen som resten af spillet og i ental (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true });
  await page.goto("/planning/workbench");
  await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  const labels = page.locator('span[title^="Løbsdag"]');
  await shot(page, "uge", [labels]);
  await expect(page.locator(`span[title="Løbsdag ${TODAY_SHOWN}"]`)).toBeVisible();
  await expect(page.locator('span[title^="Løbsdage"]')).toHaveCount(0);
});

test("en låst rytter har en synlig grund, og Træn nu-beskeden vises (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await expect(bench.getByTestId("planning-squad-row").first()).toBeVisible();
  const banner = bench.getByTestId("train-now-lock-banner");
  const lockedRow = bench.getByTestId("planning-squad-row").filter({ hasText: "Wilson Maldonado" });
  const busyRow = bench.getByTestId("planning-squad-row").filter({ hasText: "Jonas Baumann" });
  await shot(page, "besked", [banner]);
  await shot(page, "laast", [lockedRow, busyRow]);
  await expect(banner).toContainText("Låst i dag.");
  await expect(lockedRow.getByText("Trænede i dag").locator("visible=true")).toBeVisible();
  await expect(busyRow.getByText("I Omloop van de Denderstreek").locator("visible=true")).toBeVisible();
  // Tabellen må stadig ikke rulle vandret.
  const extra = await bench.getByTestId("planning-squad-table").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
});

test("løbsnavnet linker til løbssiden (#9504)", async ({ page }) => {
  await openRace(page);
  await expect(page.locator(RACE_LINK).locator("visible=true").first()).toHaveText(RACE_NAME);
});

test("Startlister har et fast link til andre divisioner (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByText("Startlister", { exact: true }).click();
  await expect(bench.getByTestId("planning-startlists")).toBeVisible();
  const link = bench.getByTestId("planning-other-divisions");
  await shot(page, "startlister", [link]);
  await expect(link).toHaveText("Andre divisioner");
  await link.click();
  await expect(page).toHaveURL(/scope=others/);
  const board = page.getByTestId("planning-distribute");
  await expect(board.getByRole("heading", { name: "Startlister", exact: true }).first()).toBeVisible();
  await board.getByRole("button", { name: "Tilbage til ugen" }).click();
  await expect(page).not.toHaveURL(/scope=/);
});

test("ugemte ændringer: linket væk spørger først, og nej bliver på siden (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.locator(RACE_LINK).locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
  await expect(page).toHaveURL(/\/planning\/workbench/);
});

test("den gamle side blinker ikke før den nye, når den nye er standard (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true, planning_v2_default_8419: true }, 800);
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('[role="tab"]')) (window as unknown as { sawOld?: boolean }).sawOld = true;
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/planning");
  await expect(page.getByTestId("planning-workbench-page")).toBeVisible();
  await expect(page).toHaveURL(/\/planning\/workbench/);
  expect(await page.evaluate(() => (window as unknown as { sawOld?: boolean }).sawOld ?? false)).toBe(false);
});

test("uden kontakten vises den gamle side som før (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true });
  await page.goto("/planning");
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible();
  await expect(page).toHaveURL(/\/planning$/);
});

test("svarer kontakterne for sent, vises den gamle side og bliver stående (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true, planning_v2_default_8419: true }, 5000);
  await page.goto("/planning");
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible();
  // Knappen til den nye side kommer, når svaret er der; siden må ikke skifte af sig selv.
  await expect(page.getByRole("link", { name: "Prøv den nye planlægningsside" })).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/planning$/);
});

test("siden bruger hele bredden på en stor skærm (#9504)", async ({ page }) => {
  test.skip(mobile(), "kun computer");
  await page.setViewportSize({ width: 1920, height: 1000 });
  await setup(page, { planning_workbench: true });
  await page.goto("/planning/workbench");
  const box = await page.getByTestId("planning-workbench-page").boundingBox();
  expect(box!.width).toBeGreaterThan(1400);
});
