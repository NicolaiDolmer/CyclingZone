// #9329: den nye tabel huskes pr. konto. Et langsomt svar om kontakterne må ikke give den gamle.
import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, login, stabilizePage } from "./fixtures.js";

/** Svaret om kontakterne; hold = det kommer først, når prøven slipper det. */
async function mockSwitch(page: Page) {
  const state = { on: true, hold: false, release: [] as (() => void)[] };
  await page.route("**/api/feature-flags**", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (state.hold) await new Promise<void>((resolve) => state.release.push(resolve));
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ flags: { table_auctions_9329: state.on } }),
    });
  });
  return state;
}

test("langsomt svar: kontoen beholder den nye tabel, og slukket gælder fra næste indlæsning", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Auktioner på telefon bruger dagens tabel i begge kontaktstillinger.");
  await stabilizePage(page);
  await installNetworkMocks(page);
  const answer = await mockSwitch(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const row = page.locator("[data-auction-row='auction-1']").filter({ visible: true });
  const newTable = page.locator("[data-table-engine='standard']");
  const accountKeys = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("cz-table-standard:auctions:")).length);

  await page.goto("/auctions?tab=all");
  await expect(newTable).toHaveCount(1);
  await expect.poll(accountKeys).toBe(1);

  // Svaret er langsommere end loftet på 800 ms: den nye tabel vises alligevel.
  answer.hold = true;
  answer.on = false;
  await page.reload();
  await expect(row).toBeVisible();
  await expect(newTable).toHaveCount(1);
  expect(answer.release.length).toBeGreaterThan(0);

  // Svaret "slukket" sletter mindet, men tabellen skifter ikke under spilleren.
  answer.hold = false;
  answer.release.forEach((go) => go());
  await expect.poll(accountKeys).toBe(0);
  await expect(newTable).toHaveCount(1);

  await page.reload();
  await expect(row).toBeVisible();
  await expect(newTable).toHaveCount(0);
});
