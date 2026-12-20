// #6915 · Tastaturgenvejene i selve spillet, før de tændes for beta-testerne
// (ejer 18/12). Storybook-prøven (tests/storybook/shortcuts-6915.spec.ts) dækker
// oversigten og skrivefelterne i én komponent; her prøves de rigtige sider bag
// kontakten keyboard_shortcuts_6915: beta-stadiet tænder, slukket gør intet.
//
// Kun computer: genvejene er tastaturgenveje, telefonen har ingen.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, corsHeaders } from "./fixtures.js";

// Beta = kontakten er sand for spilleren (med login), falsk anonymt.
async function mockShortcutsFlag(page: Page, on: boolean) {
  await page.route("**/api/feature-flags**", (route) => {
    const request = route.request();
    const signedIn = Boolean(request.headers()["authorization"]);
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ flags: { keyboard_shortcuts_6915: on && signedIn } }),
    }).catch(() => {});
  });
}

async function openDashboard(page: Page, on: boolean) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockShortcutsFlag(page, on);
  await login(page);
  await page.goto("/dashboard");
  await page.locator("main h1").first().waitFor({ state: "visible" });
  await page.waitForLoadState("networkidle");
  // Fokus på siden, ikke i et felt.
  await page.locator("main h1").first().click();
}

// Genvejslaget hentes doven efter flag-svaret. Efter en ny side-indlæsning
// ventes, til laget svarer (? åbner listen), før selve tastetrykket prøves,
// ellers kan et tryk gå tabt (fejl) eller et "intet sker" bestå af sig selv.
async function waitForShortcuts(page: Page) {
  const dialog = page.getByRole("dialog");
  // Trykket gentages, til laget svarer (afgrænset: 10 s).
  await expect(async () => {
    await page.locator("main h1").first().click();
    await page.keyboard.press("Shift+Slash");
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test.describe("Tastaturgenveje i spillet (#6915)", () => {
  test.beforeEach(({ isMobile }) => {
    test.skip(isMobile, "Tastaturgenveje findes kun på computer.");
  });

  test("beta: ? åbner oversigten, og G + bogstav går til de rigtige sider", async ({ page }) => {
    await openDashboard(page, true);

    // ? åbner listen (afgrænset gentagelse, til laget er hentet).
    const dialog = page.getByRole("dialog");
    await expect(async () => {
      await page.keyboard.press("Shift+Slash");
      await expect(dialog.getByTestId("shortcuts-overview")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    for (const [key, path] of [["h", "/team"], ["m", "/riders"], ["d", "/dashboard"]] as const) {
      await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press("g");
      await page.keyboard.press(key);
      await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
      await page.locator("main h1").first().waitFor({ state: "visible" });
    }
  });

  test("beta: / sætter fokus i sidens søgefelt", async ({ page }) => {
    await openDashboard(page, true);
    await page.goto("/patch-notes");
    const search = page.locator('main input[type="search"], [data-shortcut-search]').first();
    await search.waitFor({ state: "visible" });
    await waitForShortcuts(page);
    await page.locator("main h1").first().click();
    await page.keyboard.press("Slash");
    await expect(search).toBeFocused();
  });

  test("beta: intet sker, mens man skriver i et felt", async ({ page }) => {
    await openDashboard(page, true);
    await page.goto("/patch-notes");
    const search = page.locator('main input[type="search"], [data-shortcut-search]').first();
    await search.waitFor({ state: "visible" });
    await waitForShortcuts(page);
    await search.click();
    await page.keyboard.type("gh?");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/patch-notes/);
    await expect(search).toHaveValue("gh?");
  });

  for (const on of [true, false]) {
    test(`Hjælp: afsnittet om genveje ${on ? "vises med" : "skjules uden"} kontakten`, async ({ page }) => {
      await openDashboard(page, on);
      await page.goto("/help");
      await page.locator("main h1").first().waitFor({ state: "visible" });
      await page.waitForLoadState("networkidle");
      const heading = page.getByText("Tastaturgenveje", { exact: true });
      if (on) {
        await expect(heading.first()).toBeVisible();
        if (process.env.SHOT_DIR) {
          await heading.first().scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${process.env.SHOT_DIR}/hjaelp-genveje.png` });
        }
      } else {
        await expect(heading).toHaveCount(0);
      }
    });
  }

  test("slukket: ingen genveje", async ({ page }) => {
    await openDashboard(page, false);
    await page.keyboard.press("Shift+Slash");
    await page.keyboard.press("g");
    await page.keyboard.press("h");
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
