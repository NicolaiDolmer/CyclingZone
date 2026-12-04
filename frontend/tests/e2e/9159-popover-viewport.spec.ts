import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, evidenceShotPath } from "./fixtures.js";

// #9159 (ejer 4/12, Android): "Vis stats"-panelet i Rytterdatabasen var
// højrestillet mod en knap i venstre side og lå ~130 px ude over venstre
// skærmkant. Rettelsen er én fælles regel (components/ui/overlayPlacement.ts +
// AnchoredPanel), som alle ankrede popovers og menuer bruger. Vagten her åbner
// panelerne på de smalleste telefoner og kræver, at hele panelet ligger inde på
// skærmen med mindst 8 px luft (EDGE).

const EDGE = 8;

async function expectInsideViewport(page: Page, selector: string) {
  const panel = page.locator(selector).first();
  await expect(panel).toBeVisible();
  // Vent én frame, så layout-effekten har skubbet panelet på plads.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  const box = await panel.boundingBox();
  const vw = await page.evaluate(() => window.innerWidth);
  expect(box, "panelet skal have en bounding box").not.toBeNull();
  expect(box!.x, "venstre kant inde på skærmen").toBeGreaterThanOrEqual(EDGE - 0.5);
  expect(box!.x + box!.width, "højre kant inde på skærmen").toBeLessThanOrEqual(vw - EDGE + 0.5);
  // Siden må heller ikke kunne swipes sidelæns.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "ingen vandret overflow").toBeLessThanOrEqual(0);
}

for (const width of [360, 390]) {
  test.describe(`#9159 pop-ups ved ${width} px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test.beforeEach(async ({ page }) => {
      await installNetworkMocks(page);
      await stabilizePage(page);
    });

    test(`'Vis stats'-panelet i Rytterdatabasen ligger inde på skærmen (${width} px)`, async ({ page }) => {
      await login(page);
      await page.goto("/riders");
      // Tekst-locator frem for getByRole: på mobile-webkit fandt rolle-opslaget
      // periodevis hverken overskrift eller knap lige efter navigationen, selvom
      // begge stod synligt i DOM'en (målt lokalt 4/12). Vagten handler om
      // placeringen, ikke om rollerne.
      await expect(page.locator("h1", { hasText: "Rytterdatabase" })).toBeVisible();
      const toggle = page.locator("button", { hasText: "Vis stats" });
      await expect(toggle).toBeVisible({ timeout: 15000 });
      await toggle.click();
      await expectInsideViewport(page, "[data-anchored-panel]");
      await page.screenshot({ path: evidenceShotPath(`artifacts/9159/after-riders-stats-${width}.png`) });
    });

    test(`Dropdown-menuen i komponent-kittet ligger inde på skærmen (${width} px)`, async ({ page }) => {
      await page.goto("/ui");
      await expect(page.getByRole("heading", { name: "Kitchen sink" })).toBeVisible();
      const menu = page.locator("[data-anchored-panel]").filter({ hasText: "Show team value" });
      await menu.scrollIntoViewIfNeeded();
      await expectInsideViewport(page, "[data-anchored-panel]:has-text('Show team value')");
    });
  });
}
