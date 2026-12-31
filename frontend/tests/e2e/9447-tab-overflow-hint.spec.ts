// #9447: paa telefon blev fanerne skaaret midt i et ord uden tegn paa mere
// ("Al", "Statist", "Global Ran"), fordi tegnet var et tilvalg, som kun
// Indbakken brugte. Nu er det standard i den faelles TabList (MOBILE_TASTE:
// "Giv vandret rul et scroll-hint").
//
// Testen beviser adfaerden, ikke udseendet:
//   1. En fanerække, der er bredere end skaermen, viser tegnet.
//   2. Pilene skifter side ved rul, og fanerækkens ramme bliver stående.
//   3. Den sidste fane kan stadig vaelges og staar frit bagefter.
//   4. Paa computer vises tegnet aldrig.
//
// Bredden saettes eksplicit, saa testen maaler det samme i alle tre projekter.
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import type { Locator, Page } from "@playwright/test";

// Sider fra ejerens gennemgang, hvor mock-dataens faner er bredere end 390 px.
// `settledTab` er den fane, siden ender på: Transfers og Auktioner skifter selv fane én gang, når data er
// hentet (#1569), og rækken ruller i samme tegning. Først derefter er den i ro og kan rulles af prøven.
const PHONE_PAGES = [
  { path: "/team", settledTab: /^Trup/ },
  { path: "/transfers", settledTab: /^Marked/ },
  { path: "/standings", settledTab: /^Liga/ },
  { path: "/auctions", settledTab: /^Alle/ },
];

const firstTabList = (page: Page) => page.getByRole("tablist").first();
const hintFor = (list: Locator) => list.locator("xpath=..").getByTestId("tab-overflow-hint");
const leftHintFor = (list: Locator) => list.locator("xpath=..").getByTestId("tab-overflow-hint-left");
const overflow = (list: Locator) => list.evaluate((el) => el.scrollWidth - el.clientWidth);

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("telefon: en fanerække, der er skaaret af, viser tegn paa mere", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);

  for (const { path, settledTab } of PHONE_PAGES) {
    await test.step(path, async () => {
      await page.goto(path);
      // Markedet vælger selv en fane, når tilbuddene er hentet, og ruller den frem. Kom svaret lige efter
      // testens eget rul, blev den rød uden grund.
      await page.waitForLoadState("networkidle");
      const list = firstTabList(page);
      await expect(list).toBeVisible();
      await expect(list.getByRole("tab", { selected: true })).toHaveText(settledTab);
      await expect.poll(() => overflow(list), { message: `${path}: fanerne skal vaere bredere end skaermen` }).toBeGreaterThan(1);

      const hint = hintFor(list);
      const leftHint = leftHintFor(list);
      await list.evaluate((el) => { el.scrollLeft = 0; });
      await expect(hint).toBeVisible();
      await expect(hint).toHaveAttribute("aria-hidden", "true");
      await expect(leftHint).toHaveCount(0);
      const initialBox = (await list.boundingBox())!;
      const rightBox = (await hint.boundingBox())!;
      expect(rightBox.x).toBeGreaterThanOrEqual(initialBox.x + initialBox.width - 1);

      await list.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      await expect(hint).toHaveCount(0);
      await expect(leftHint).toBeVisible();
      const leftBox = (await leftHint.boundingBox())!;
      expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(initialBox.x + 1);
      expect(await list.boundingBox()).toEqual(initialBox);

      await list.evaluate((el) => { el.scrollLeft = 0; });
      await expect(hint).toBeVisible();
    });
  }
});

test("telefon: den sidste fane kan vaelges og staar frit bagefter", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto("/team");

  const list = firstTabList(page);
  await expect(hintFor(list)).toBeVisible();

  const last = list.getByRole("tab").last();
  await last.click();
  await expect(last).toHaveAttribute("aria-selected", "true");

  // Den valgte fane rulles ind i raekken, og dens hoejre kant ligger inden for raekken.
  await expect.poll(() => list.evaluate((el) => {
    const tab = el.querySelector('[role="tab"][aria-selected="true"]');
    if (!tab) return false;
    const { left, right } = tab.getBoundingClientRect();
    const viewportLeft = el.getBoundingClientRect().left + el.clientLeft;
    return left >= viewportLeft - 1 && right <= viewportLeft + el.clientWidth + 1;
  })).toBe(true);
  // Sidste fane er slutningen af raekken: intet tegn paa mere oven paa den.
  await expect(hintFor(list)).toHaveCount(0);
  await expect(leftHintFor(list)).toBeVisible();
});

test("computer: fanerækkerne har intet tegn paa mere", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);

  for (const { path } of PHONE_PAGES) {
    await page.goto(path);
    await expect(firstTabList(page)).toBeVisible();
    await expect(page.getByTestId("tab-overflow-hint")).toBeHidden();
    await expect(page.getByTestId("tab-overflow-hint-left")).toBeHidden();
  }
});
