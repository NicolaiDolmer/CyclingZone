// #9465 · Telefonens navigation, trin 1, bag phone_nav_9465: fem knapper i
// bunden, ingen topbjælke, og en menu nedefra med alle punkter fra computeren.
// Slukket er telefonen som før, og computeren ændrer sig aldrig.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, corsHeaders } from "./fixtures.js";

const REMINDER = {
  enabled: true, tone: "warning", count: 2, window_hours: 36, urgent_hours: 24,
  races: [
    { id: "wp-4", name: "Critérium Preview", race_class: "ProSeries", deadline_at: "2026-09-12T15:00:00.000Z", hours_until: 30, entry_count: 0, target_size: 7, min_size: 6, will_not_start: true, tone: "warning" },
    { id: "wp-2", name: "Giro di Preview", race_class: "GiroVuelta", deadline_at: "2026-09-12T17:00:00.000Z", hours_until: 32, entry_count: 5, target_size: 8, min_size: 6, will_not_start: true, tone: "warning" },
  ],
};

async function mockJson(page: Page, url: string, body: unknown, gate?: Promise<void>) {
  await page.route(url, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    await gate;
    return route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(request), body: JSON.stringify(body) }).catch(() => {});
  });
}

const flags = (on: boolean) => ({ flags: { sentence_case_8725: true, phone_nav_9465: on } });
const bar = (page: Page) => page.locator("[data-mobile-quick-nav]");
const menu = (page: Page) => page.getByRole("dialog", { name: "Menu", exact: true });
const menuButton = (page: Page) => bar(page).getByRole("button", { name: "Menu", exact: true });

test.describe("Telefonens navigation (#9465)", () => {
  test.beforeEach(async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await mockJson(page, "**/api/me/selection-reminder**", REMINDER);
  });

  test("slukket: telefonen er som før", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(false));
    await login(page);
    await expect(page.getByRole("button", { name: /^Åbn menu/ })).toBeVisible();
    await expect(bar(page).getByRole("link")).toHaveCount(5);
    await expect(bar(page).getByRole("button")).toHaveCount(0);
    expect(await page.locator('meta[name="viewport"]').getAttribute("content")).not.toContain("viewport-fit");
    expect(await page.evaluate(() => localStorage.getItem("cz_phone_nav_9465"))).toBeNull();
  });

  test("tændt: computeren er uændret", async ({ page, isMobile }) => {
    test.skip(isMobile, "kun computer");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await expect(page.locator("aside").first().getByRole("button", { name: /^Klubhus/ })).toBeVisible();
    await expect(bar(page)).toBeHidden();
    expect(await page.locator('meta[name="viewport"]').getAttribute("content")).not.toContain("viewport-fit");
  });

  test("tændt: fem knapper på mindst 44 px, 11 px tekst, tal ved Planlægning, ingen topbjælke", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await expect(menuButton(page)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Åbn menu/ })).toHaveCount(0);
    const tabs = bar(page).locator("a, button");
    await expect(tabs).toHaveCount(5);
    const measured = await tabs.evaluateAll((els) => els.map((el) => {
      const label = el.lastElementChild as HTMLElement;
      const r = el.getBoundingClientRect();
      return { text: label.textContent, w: r.width, h: r.height, font: getComputedStyle(label).fontSize, fits: label.scrollWidth <= el.clientWidth };
    }));
    expect(measured.map((m) => m.text)).toEqual(["Dashboard", "Indbakke", "Mit Hold", "Planlægning", "Menu"]);
    for (const m of measured) {
      expect(m.w).toBeGreaterThanOrEqual(44);
      expect(m.h).toBeGreaterThanOrEqual(44);
      expect(m.font).toBe("11px");
      expect(m.fits).toBe(true);
    }
    await expect(bar(page).getByRole("link", { name: /Planlægning/ })).toContainText("2");
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  });

  test("et hold, der ikke stiller op, giver et rødt tal ved Planlægning", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/me/selection-reminder**", { ...REMINDER, tone: "urgent" });
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await expect(bar(page).getByRole("link", { name: /Planlægning/ }).locator(".bg-cz-danger")).toContainText("2");
  });

  test("menuen rummer alle punkter fra computeren, også bundmenuens, i to spalter", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    // Computerens menu findes i DOM'en, skjult på telefonen: den er facit.
    const sidebar = page.locator("aside").first();
    await sidebar.evaluate(async (aside) => {
      for (const b of aside.querySelectorAll<HTMLButtonElement>('nav button[aria-expanded="false"]')) b.click();
    });
    const expected = await sidebar.locator("nav a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect(expected.length).toBeGreaterThan(20);

    await menuButton(page).click();
    const sheet = menu(page);
    await expect(sheet).toBeVisible();
    const inMenu = await sheet.locator("[data-phone-menu] a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
    expect([...inMenu].sort()).toEqual([...expected].sort());
    for (const name of ["Dashboard", "Mit Hold"]) await expect(sheet.locator("[data-phone-menu]").getByRole("link", { name, exact: true })).toHaveCount(1);

    // To spalter: de to første punkter står side om side.
    const [a, b] = await sheet.locator("[data-phone-menu] a").evaluateAll((as) => as.slice(0, 2).map((x) => x.getBoundingClientRect().toJSON()));
    expect(a.top).toBe(b.top);
    expect(b.left).toBeGreaterThan(a.left);
    const small = await sheet.locator("[data-phone-menu] a, [data-phone-menu] button").evaluateAll((els) =>
      els.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent || el.getAttribute("aria-label")));
    expect(small).toEqual([]);

    // Grupper kan lukkes, og sproget står under Konto og hjælp.
    const klubhus = sheet.getByRole("button", { name: /^Klubhus/ });
    await klubhus.click();
    await expect(klubhus).toHaveAttribute("aria-expanded", "false");
    await sheet.getByRole("button", { name: /^Sprog/ }).click();
    await page.getByRole("menuitemradio", { name: /English/ }).click();
    await expect(sheet.getByRole("button", { name: /^Clubhouse/ })).toBeVisible();
  });

  test("Escape, luk, Menu-knappen og et valgt punkt lukker; Escape i søgning lukker kun søgningen", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    const sheet = menu(page);

    await menuButton(page).click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(menuButton(page)).toBeFocused();

    await menuButton(page).click();
    await sheet.getByRole("button", { name: "Åbn søgning" }).click();
    await expect(sheet.getByRole("searchbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet.getByRole("searchbox")).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Luk", exact: true }).click();
    await expect(sheet).toHaveCount(0);

    await menuButton(page).click();
    await sheet.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(sheet).toHaveCount(0);

    await menuButton(page).click();
    await sheet.locator("[data-phone-menu]").getByRole("link", { name: "Mit Hold", exact: true }).click();
    await expect(page).toHaveURL(/\/team$/);
    await expect(sheet).toHaveCount(0);
  });

  test("samtykkebjælken dækker ikke den åbne menu", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await page.addInitScript(() => localStorage.removeItem("cz_consent_v1"));
    await page.reload();
    const banner = page.getByRole("dialog", { name: "Jeg bruger data til at gøre spillet bedre" });
    await expect(banner).toBeVisible();
    const box = (await banner.boundingBox())!;
    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    expect(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest("[data-phone-menu]")), [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
  });

  test("bundstregen lægges til under knapperne, og siden publicerer den samlede højde", async ({ page, context, isMobile, browserName }) => {
    test.skip(!isMobile || browserName !== "chromium", "kun Chromium kan efterligne bundstregen");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await expect(menuButton(page)).toBeVisible();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: 47, bottom: 34 } } as never);
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--cz-mobile-nav-offset"))).toMatch(/^9[01]px$/);
    const button = await menuButton(page).boundingBox();
    const height = page.viewportSize()!.height;
    expect((await page.locator("[data-phone-status-strip]").boundingBox())!.height).toBe(47);
    expect(button!.y + button!.height).toBeLessThanOrEqual(height - 34);
  });

  test("med husket svar står den nye bundmenu, mens kontakternes svar venter (#9156)", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await expect(menuButton(page)).toBeVisible();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    await mockJson(page, "**/api/feature-flags**", flags(true), gate);
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await expect(menuButton(page)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Åbn menu/ })).toHaveCount(0);
    release();
    await expect(menuButton(page)).toBeVisible();
  });
});
