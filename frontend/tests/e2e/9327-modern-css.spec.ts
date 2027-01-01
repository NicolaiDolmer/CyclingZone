// #9327 (TASTE P26): det ekstra lag af moderne CSS, målt i en rigtig browser.
// Kun Chromium: Safari og Firefox kender ikke stregerne og skal se det samme som før.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_TEAM } from "./fixtures.js";

const EVENTS = [{ event_kind: "stage_win", form_points: 0.6, race: { name: "Tour de Preview" } }];

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "egen bredde og musehjul: én browser er nok");
  await stabilizePage(page);
  await installNetworkMocks(page);
});

async function openRider(page: Page) {
  await page.route("**/api/display-flags", (route) => json(route, { rider_reputation_enabled: true }));
  await page.route("**/rest/v1/riders*", (route) => {
    const rider = { ...RIDERS[0], popularity: 3, reputation: 3, team: { id: "team-e2e", name: "E2E Racing" } };
    return json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? rider : [rider]);
  });
  await page.route("**/rest/v1/rider_reputation_events*", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, EVENTS));
  await login(page);
  await page.goto("/riders/rider-1");
  await expect(page.getByRole("heading", { name: "Ada Pedersen" })).toBeVisible();
}

const scrollable = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight - innerHeight);

test("nøgletal får streger på telefon og ingen på computer", async ({ page }) => {
  // Managersiden: rytterprofilens række er delt i store og stille felter uden gitterstreger (#8281).
  await login(page);
  await page.goto(`/managers/${TEST_TEAM.id}`);
  const row = page.locator(".cz-field-rules").first();
  const rules = () => row.evaluate((el) => {
    const style = getComputedStyle(el);
    return [style.getPropertyValue("column-rule-style"), style.getPropertyValue("row-rule-style")];
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row).toBeVisible();
  expect(await rules()).toEqual(["solid", "solid"]);
  await page.setViewportSize({ width: 640, height: 844 });
  expect(await rules()).toEqual(["none", "none"]);
});

test("siden står stille, når man ruller over et budvindue", async ({ page }) => {
  await login(page);
  await page.goto("/auctions");
  await page.setViewportSize({ width: 1440, height: 600 });
  // Testdata har kun få auktioner; siden skal være lang nok til at kunne rulle.
  await page.addStyleTag({ content: "body { min-height: 1600px; }" });
  await page.getByRole("button", { name: /^(byd|afgiv bud)/i }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await scrollable(page)).toBeGreaterThan(100);
  const box = (await dialog.boundingBox())!;
  const wheelMoves = async (x: number, y: number) => {
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(400);
    return page.evaluate(() => scrollY);
  };
  const beside = [20, 200] as const;
  const inside = [box.x + box.width / 2, Math.max(box.y, 0) + 20] as const;
  expect(await wheelMoves(...beside)).toBe(0);
  expect(await wheelMoves(...inside)).toBe(0);
  // Kontrol: uden laget ruller siden bagved, så målingen ovenfor er ikke tom.
  await page.addStyleTag({ content: '.fixed.inset-0, .fixed.inset-0 > * { overscroll-behavior: auto !important; overflow: visible !important; }' });
  expect(await wheelMoves(...beside)).toBeGreaterThan(0);
  expect(await wheelMoves(...inside)).toBeGreaterThan(0);
});

test("omdømme-opslaget lukker stadig, når man ruller med musen over det", async ({ page }) => {
  await openRider(page);
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.getByRole("button", { name: "Ukendt" }).click();
  const details = page.getByRole("dialog", { name: "Hvorfor omdømmet flyttede sig" });
  await expect(details).toBeVisible();
  expect(await scrollable(page)).toBeGreaterThan(100);
  const box = (await details.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect(details).toHaveCount(0);
});
