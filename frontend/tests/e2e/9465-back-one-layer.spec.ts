// #9465: tilbage på telefonen lukker ét lag ad gangen, også når et vindue åbner
// af sig selv, mens menuen er åben (langsom forbindelse: vinduet hentes først nu).
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, corsHeaders } from "./fixtures.js";

const menu = (page: Page) => page.getByRole("dialog", { name: "Menu", exact: true });
const phoneMenu = (page: Page) => page.locator("[data-phone-menu]");
const menuButton = (page: Page) => page.locator("[data-mobile-quick-nav]").getByRole("button", { name: /^Menu/ });
const contact = (page: Page) => page.locator('[role="dialog"]').filter({ hasText: "Kontakt" }).filter({ hasNot: page.locator("[data-phone-menu]") });

/**
 * Androids tilbage er browserens "luk-anmodning". På computer sender Escape den samme,
 * når siden ikke selv svarer på tasten, så den skjules for sidens egne lyttere.
 */
async function platformBack(page: Page) {
  await page.evaluate(() => window.addEventListener("keydown", (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
  await page.keyboard.press("Escape");
}

async function tapContact(page: Page) {
  await menuButton(page).click();
  await menu(page).getByRole("button", { name: /^Konto og hjælp/ }).click();
  await menu(page).getByRole("button", { name: "Kontakt", exact: true }).click();
}

test.describe("Tilbage lukker ét lag (#9465)", () => {
  test.beforeEach(async ({ page, isMobile, browserName }) => {
    test.skip(!isMobile || browserName !== "chromium", "kun telefoner, hvor browseren har CloseWatcher");
    await stabilizePage(page);
    await installNetworkMocks(page);
    await page.route("**/api/feature-flags**", (route) => route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(route.request()),
      body: JSON.stringify({ flags: { sentence_case_8725: true, phone_nav_9465: true } }),
    }));
  });

  test("et vindue åbnet fra menuen lukkes, og siden bliver stående", async ({ page }) => {
    await login(page);
    const url = page.url();
    await tapContact(page);
    await expect(contact(page)).toBeVisible();
    await expect(menu(page)).toHaveCount(0);
    await platformBack(page);
    await expect(contact(page)).toHaveCount(0);
    expect(page.url()).toBe(url);
  });

  test("åbner et vindue af sig selv, mens menuen er åben, lukker første tilbage kun ét af dem", async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/FeedbackModal[^/]*\.(js|jsx)/, async (route) => { await gate; await route.continue(); });
    await login(page);
    const url = page.url();
    await tapContact(page);
    await expect(menu(page)).toHaveCount(0);
    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    release();
    await expect(contact(page)).toHaveCount(1);
    await expect(phoneMenu(page)).toHaveCount(1);
    // Vinduet ligger øverst; menuen under det er inaktiv.
    await expect.poll(() => contact(page).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + 24));
    })).toBe(true);
    expect(await phoneMenu(page).evaluate((el) => el.closest("[inert]") !== null)).toBe(true);
    expect(await contact(page).evaluate((el) => el.closest("[inert]") === null)).toBe(true);

    const layers = async () => await phoneMenu(page).count() + await contact(page).count();
    await platformBack(page);
    await expect.poll(layers).toBe(1);
    await page.waitForTimeout(300); // også det andet lag ville være nået at lukke
    expect(await layers()).toBe(1);
    await platformBack(page);
    await expect.poll(layers).toBe(0);
    expect(page.url()).toBe(url);
  });
});
