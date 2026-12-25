// #8737: panelerne nedefra på telefonen, bag phone_nav_9465. Tændt følger panelet fingeren,
// bjælker i bunden kan stadig bruges, og tilbage lukker panelet. Slukket er panelet som før.
import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningBrowseSeed, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

const RACE_NAME = "Tour de Preview";
const LIST = "/planning/workbench?show=list";
const PERIODIC = "05:05"; // det periodiske tjek for en ny udgave (#5159)

test.skip(({ isMobile }) => !isMobile, "panelerne findes kun på telefon");

const sheet = (page: Page) => page.getByTestId("planning-race-sheet");
const panel = (page: Page) => sheet(page).getByRole("dialog");
const banner = (page: Page) => page.getByTestId("release-update-banner");

async function open(page: Page, on: boolean) {
  const served = { release: "a", frontend: "a" };
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) =>
    route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, body(new URL(route.request().url()))));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/distribution/browse**", () => planningBrowseSeed());
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, tanstack_table_9074: true, phone_nav_9465: on, rider_hover_card: true } }));
  // Den rigtige opdateringsbjælke: siden er udgave a, og version.json kan skifte til b.
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    let html = await response.text();
    for (const name of ["cz-release", "cz-frontend"]) {
      const tag = new RegExp(`name="${name}"\\s+content="[^"]*"`);
      html = tag.test(html) ? html.replace(tag, `name="${name}" content="a"`) : html.replace("<head>", `<head><meta name="${name}" content="a">`);
    }
    return route.fulfill({ response, body: html });
  });
  await page.route("**/version.json", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(served) }));
  await page.clock.install({ time: new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`) });
  await login(page);
  await page.goto(LIST);
  await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click();
  await expect(panel(page)).toBeVisible();
  // Panelet står stille på sin plads.
  await expect.poll(async () => Math.round((await panel(page).boundingBox())!.y + (await panel(page).boundingBox())!.height)).toBe(page.viewportSize()!.height);
  return {
    async newRelease() {
      Object.assign(served, { release: "b", frontend: "b" });
      await page.clock.fastForward(PERIODIC);
      await expect(banner(page)).toBeVisible();
    },
  };
}

/** Ændr udtagelsen, så der er noget ugemt at miste. */
async function makeDirty(page: Page) {
  await sheet(page).getByRole("checkbox").and(page.locator(":enabled")).first().click();
}

const onTop = (locator: Locator) => locator.evaluate((el) => {
  const box = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
});

test("slukket: panelet er som før og flytter sig ikke med fingeren", async ({ page }) => {
  await open(page, false);
  await expect(panel(page)).toHaveAttribute("aria-modal", "true");
  await expect(page.locator("[data-sheet-scroll]")).toHaveCount(0);
  await expect(sheet(page).getByTestId("planning-race-nav")).toBeVisible();
});

// Fejlen fra kontrollen af #9713: trykket gik gennem bjælken og ramte panelet nedenunder.
test("tændt: opdateringsbjælken kan bruges oven på det åbne panel, og panelet bliver stående", async ({ page }) => {
  const { newRelease } = await open(page, true);
  await expect(page.locator("[data-sheet-scroll]")).toHaveCount(1);
  await makeDirty(page);
  await newRelease();
  const update = page.getByTestId("release-update-apply");
  expect(await onTop(update)).toBe(true);
  await update.click();
  await expect(page.getByTestId("release-update-save-first")).toBeVisible();
  await expect(panel(page)).toBeVisible();
  // Trykket bad heller ikke panelet om at lukke: så ville det spørge om de ugemte ændringer.
  await expect(sheet(page).getByRole("button", { name: "Bliv her" })).toHaveCount(0);
});

test("tændt: en bjælke, der stod der, før panelet åbnede, kan også bruges", async ({ page }) => {
  await open(page, true);
  // Installationstilbuddets egen rod (#6584) ligger direkte i body med bjælken indeni.
  await panel(page).getByRole("button", { name: "Luk" }).click();
  await expect(sheet(page)).toHaveCount(0);
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.setAttribute("data-cz-pwa-root", "");
    host.innerHTML = '<div class="fixed inset-x-0 bottom-0 z-toast"><button type="button" data-testid="probe">Tryk</button></div>';
    host.querySelector("button")!.addEventListener("click", () => host.setAttribute("data-pressed", ""));
    document.body.append(host);
  });
  await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click();
  await expect(panel(page)).toBeVisible();
  expect(await onTop(page.getByTestId("probe"))).toBe(true);
  await page.getByTestId("probe").click();
  await expect(page.locator("[data-cz-pwa-root][data-pressed]")).toHaveCount(1);
  await expect(panel(page)).toBeVisible();
});

test.describe("rigtige træk og tilbage", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "kun Chromium kan sende rigtige berøringer og har CloseWatcher");

  /** Træk med en rigtig finger fra hovedet; `hold` slipper ikke. */
  async function drag(page: Page, dy: number, { hold = false } = {}) {
    const cdp = await page.context().newCDPSession(page);
    const box = (await panel(page).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + 8];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 12; i += 1) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (dy * i) / 12 }] });
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    // Fingeren ligger stille før slippet, så det ikke er et svirp.
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + dy + (i % 2) }] });
    }
    const release = () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    if (!hold) await release();
    return release;
  }
  const top = async (page: Page) => Math.round((await panel(page).boundingBox())!.y);

  test("tændt: panelet følger fingeren, falder på plads efter et kort træk og lukker efter et langt", async ({ page }) => {
    await open(page, true);
    await page.clock.resume();
    const rest = await top(page);
    const release = await drag(page, 150, { hold: true });
    expect(await top(page)).toBeGreaterThan(rest + 80);
    await release();
    await expect.poll(() => top(page)).toBe(rest);
    await expect(panel(page)).toBeVisible();
    await drag(page, 420);
    await expect(sheet(page)).toHaveCount(0);
  });

  /** Androids tilbage er browserens luk-anmodning (samme greb som 9465-back-one-layer). */
  async function platformBack(page: Page) {
    await page.evaluate(() => window.addEventListener("keydown", (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
    await page.keyboard.press("Escape");
  }

  test("tændt: tilbage lukker panelet, og siden bliver stående", async ({ page }) => {
    await open(page, true);
    await platformBack(page);
    await expect(sheet(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/planning\/workbench/);
  });

  test("tændt: tilbage med ugemte ændringer spørger, også anden gang, og valget er i behold", async ({ page }) => {
    await open(page, true);
    await makeDirty(page);
    const stay = sheet(page).getByRole("button", { name: "Bliv her" });
    for (let round = 0; round < 2; round += 1) {
      await platformBack(page);
      await expect(stay).toBeVisible();
      await expect(panel(page)).toBeVisible();
      await page.clock.runFor(1000);
      await stay.click();
      await expect(stay).toHaveCount(0);
    }
    await expect(page).toHaveURL(/\/planning\/workbench/);
  });

  // Rytterkortet er et ældre lag uden egen vagt. Før lukkede ét tilbage både kortet og panelet.
  for (const dirty of [false, true]) {
    test(`tændt: tilbage lukker rytterkortet oven på panelet, og panelet bliver ${dirty ? "med ugemte ændringer" : "stående"}`, async ({ page }) => {
      await open(page, true);
      if (dirty) await makeDirty(page);
      const card = page.getByTestId("rider-hover-sheet");
      for (let round = 0; round < 2; round += 1) {
        await sheet(page).locator("[data-rider-card-icon]").filter({ visible: true }).first().click();
        await expect(card).toBeVisible();
        // Fokus står i kortet, ikke i panelet nedenunder.
        await expect.poll(() => card.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        await platformBack(page);
        await expect(card).toHaveCount(0);
        await expect(panel(page)).toBeVisible();
        await expect(sheet(page).getByRole("button", { name: "Bliv her" })).toHaveCount(0);
      }
      await platformBack(page);
      if (dirty) await expect(sheet(page).getByRole("button", { name: "Bliv her" })).toBeVisible();
      else await expect(sheet(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/planning\/workbench/);
    });
  }
});
