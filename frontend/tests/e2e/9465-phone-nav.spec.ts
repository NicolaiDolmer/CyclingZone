// #9465 · Telefonens navigation, trin 1, bag phone_nav_9465: fem knapper i
// bunden, ingen topbjælke, og en menu nedefra med alle punkter fra computeren.
// Slukket er telefonen som før, og computeren ændrer sig aldrig.
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, corsHeaders } from "./fixtures.js";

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
const menuButton = (page: Page) => bar(page).getByRole("button", { name: /^Menu/ });
// Ulæst i forummet: noget nyt i menuen, som ingen af de andre knapper i bunden viser.
const NOTHING_NEW = { patch_notes: "2099-01-01", roadmap: "2099-01-01" };
const mockForumUnread = (page: Page, has_unread: boolean) => mockJson(page, "**/api/forum/unread-status**", { has_unread });

/**
 * Mangler menuens fil, genindlæser det første tryk siden én gang (main.jsx, #10001). Fejlbeskeden kan
 * nå at blinke frem lige før. Først efter genindlæsningen bliver den stående, og den er det, prøven ser på.
 */
async function openFailedMenu(page: Page, error: Locator) {
  const reloaded = page.waitForEvent("load");
  await menuButton(page).click();
  await reloaded;
  await menuButton(page).click();
  await expect(error).toBeVisible({ timeout: 15_000 }); // de nye forsøg på at hente filen går forud
}

/** Alt set, så prøven selv bestemmer, hvad der er nyt i menuen. */
async function nothingNew(page: Page) {
  await mockJson(page, "**/api/me/seen-markers**", { markers: NOTHING_NEW });
  await page.addInitScript((seen) => {
    localStorage.setItem("cz_patchnotes_last_seen", seen.patch_notes);
    localStorage.setItem("cz_roadmap_last_seen", seen.roadmap);
  }, NOTHING_NEW);
}

/** Fixturens hold har for få løbsdage til spørgsmålet i bunden (samme greb som 5561-prøven). */
async function makeNpsEligible(page: Page) {
  await page.route("**/rest/v1/users**", (route) => {
    const request = route.request();
    if (request.method() !== "GET" || new URL(request.url()).searchParams.get("select") !== "nps_last_prompted_at") return route.fallback();
    const row = { nps_last_prompted_at: null };
    return json(route, (request.headers().accept || "").includes("vnd.pgrst.object") ? row : [row]);
  });
  await page.route("**/rest/v1/nps_responses**", (route) => (route.request().method() === "GET" ? json(route, []) : route.fallback()));
  await page.route("**/api/rankings/race-count**", (route) => (route.request().method() === "GET" ? json(route, { count: 5 }) : route.fallback()));
}

/** Vælg den første rytter til sammenligning. På telefonen står knappen kun i "Fuld tabel". */
async function pickForCompare(page: Page, isMobile: boolean) {
  await page.goto("/riders", { waitUntil: "networkidle" });
  if (isMobile) {
    await page.getByRole("button", { name: /^Kolonner/ }).click();
    const sheet = page.getByRole("dialog", { name: "Kolonner" });
    await sheet.getByRole("button", { name: "Fuld tabel" }).click();
    await sheet.getByRole("button", { name: "Luk" }).click();
    await expect(sheet).toHaveCount(0);
  }
  await page.getByTitle("Vælg til sammenligning").and(page.getByRole("button")).filter({ visible: true }).first().click();
}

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
      const label = el.querySelector<HTMLElement>(":scope > span.leading-tight")!;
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
    // Grupper og links læses i samme øjeblik, så facit aldrig mangler en gruppe (set én gang i webkit).
    let expected: (string | null)[] = [];
    await expect(async () => {
      await sidebar.evaluate((aside) => {
        for (const b of aside.querySelectorAll<HTMLButtonElement>('nav button[aria-expanded="false"]')) b.click();
      });
      await expect(sidebar.locator('nav button[aria-expanded="false"]')).toHaveCount(0, { timeout: 500 });
      const open = await sidebar.evaluate((aside) => ({
        closed: aside.querySelectorAll('nav button[aria-expanded="false"]').length,
        links: [...aside.querySelectorAll("nav a")].map((a) => a.getAttribute("href")),
      }));
      expect(open.closed).toBe(0);
      expect(open.links).toContain("/help");
      expected = open.links;
    }).toPass();
    expect(expected.length).toBeGreaterThan(20);

    await menuButton(page).click();
    const sheet = menu(page);
    await expect(sheet).toBeVisible();
    // Grupper, der er lukket fra start, har ingen links i DOM'en, før de foldes ud.
    await expect(async () => {
      const closed = sheet.locator('[data-phone-menu] section > button[aria-expanded="false"]');
      if (await closed.count()) await closed.first().click();
      expect(await closed.count()).toBe(0);
    }).toPass();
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

  test("menuen åbner med Klubhus, Marked og den gruppe man er i, hver gang", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    const headings = () => menu(page).locator("[data-phone-menu] button[aria-expanded]").evaluateAll((els) =>
      els.map((el) => [el.textContent!.trim(), el.getAttribute("aria-expanded")] as const));
    const open = async () => (await headings()).filter(([, expanded]) => expanded === "true").map(([name]) => name);

    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    expect((await headings()).length).toBeGreaterThan(3);
    expect((await open()).map((name) => name.match(/^(Klubhus|Marked)/)?.[0])).toEqual(["Klubhus", "Marked"]);

    // Et valg gælder, til menuen lukkes; næste gang er den som første gang.
    await menu(page).getByRole("button", { name: /^Klubhus/ }).click();
    await menu(page).getByRole("button", { name: /^Konto/ }).click();
    expect((await open()).map((name) => name.match(/^(Marked|Konto)/)?.[0])).toEqual(["Marked", "Konto"]);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    expect((await open()).map((name) => name.match(/^(Klubhus|Marked)/)?.[0])).toEqual(["Klubhus", "Marked"]);

    // På en side under Konto og hjælp er den gruppe også foldet ud.
    await menu(page).getByRole("button", { name: /^Konto/ }).click();
    await menu(page).locator('a[href="/rules"]').click();
    await expect(page).toHaveURL(/\/rules$/);
    await expect(page.getByRole("heading", { name: "Regler", level: 1 })).toBeVisible();
    await menuButton(page).click();
    await expect(menu(page).getByRole("button", { name: /^Konto/ })).toHaveAttribute("aria-expanded", "true");
    expect(await open()).toHaveLength(3);
  });

  test("Menu-knappen har en prik, når menuen har nyt, som bunden ikke viser", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await nothingNew(page);
    await mockForumUnread(page, true);
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    const dot = bar(page).locator("[data-menu-news]");
    await expect(dot).toBeVisible();
    await expect(menuButton(page)).toHaveAccessibleName(/^Menu\s+Nyt i menuen$/);
    // Den åbne menu viser det nye ved punktet selv, så prikken er væk dér.
    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).locator("[data-menu-news]")).toHaveCount(0);
    await expect(menu(page).locator('a[href="/forum"]')).toContainText("Ny forum-aktivitet");
  });

  test("ingen prik, når kun de andre knapper i bunden har nyt", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await nothingNew(page);
    await mockForumUnread(page, false);
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    // Planlægning viser 2 i bunden, og det er det eneste nye.
    await expect(bar(page).getByRole("link", { name: /Planlægning/ })).toContainText("2");
    await expect(menuButton(page)).toHaveAccessibleName("Menu");
    await expect(bar(page).locator("[data-menu-news]")).toHaveCount(0);
  });

  for (const on of [true, false]) {
    test(on ? "tændt: sammenlign-bjælken står over bundmenuen" : "slukket: sammenlign-bjælken står 16 px over skærmens bund som før", async ({ page, isMobile }) => {
      test.skip(on && !isMobile, "kun telefon");
      await mockJson(page, "**/api/feature-flags**", flags(on));
      await login(page);
      await pickForCompare(page, isMobile);
      const compare = page.locator("[data-compare-bar]");
      await expect(compare).toBeVisible();
      const box = (await compare.boundingBox())!;
      const height = await page.evaluate(() => document.documentElement.clientHeight);
      if (!on) {
        expect(Math.round(height - box.y - box.height)).toBe(16);
        return;
      }
      const nav = (await bar(page).boundingBox())!;
      expect(Math.round(nav.y - box.y - box.height)).toBe(16);
      await bar(page).getByRole("link", { name: /Mit Hold/ }).click();
      await expect(page).toHaveURL(/\/team$/);
    });
  }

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

  test("kan menuen ikke hentes, bliver siden stående, og Prøv igen åbner menuen", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    let offline = true;
    await page.route(/PhoneMenuSheet[^/]*\.(js|tsx)/, (route) => (offline ? route.abort() : route.continue()));
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    const error = page.getByRole("alert").filter({ hasText: "Det blev ikke hentet" });
    await openFailedMenu(page, error);
    await expect(page.locator("main")).toBeVisible();
    expect((await error.boundingBox())!.y + (await error.boundingBox())!.height).toBeLessThanOrEqual((await bar(page).boundingBox())!.y);

    await error.getByRole("button", { name: "Luk" }).click();
    await expect(error).toHaveCount(0);
    await menuButton(page).click();
    await expect(error).toBeVisible();
    await bar(page).getByRole("link", { name: /Mit Hold/ }).click();
    await expect(page).toHaveURL(/\/team$/);
    await expect(error).toHaveCount(0);

    await menuButton(page).click();
    await expect(error).toBeVisible();
    offline = false;
    await error.getByRole("button", { name: "Prøv igen" }).click();
    await expect(menu(page)).toBeVisible();
    await expect(error).toHaveCount(0);
  });

  // Ejeren 23/12: banneret er helt væk, mens menuen er åben, og kommer igen bagefter.
  test("samtykkebjælken er væk under den åbne menu og kommer igen med valgene i behold", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await page.addInitScript(() => localStorage.removeItem("cz_consent_v1"));
    await page.reload();
    const banner = page.locator('[aria-labelledby="cookie-banner-title"]');
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Tilpas" }).click();
    const firstChoice = banner.getByRole("checkbox").nth(1);
    const before = await firstChoice.isChecked();
    await banner.locator("li label").nth(1).click();
    await expect(firstChoice).toBeChecked({ checked: !before });

    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    await expect(banner).toHaveCount(0);
    // Hele menuen kan bruges: det nederste punkt er det, man rammer.
    const scroller = page.locator("[data-phone-menu-scroll]");
    const lastItem = menu(page).getByRole("button", { name: /^Konto og hjælp/ });
    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await lastItem.click();
    await expect(lastItem).toHaveAttribute("aria-expanded", "true");
    expect(await page.evaluate(() => localStorage.getItem("cz_consent_v1")), "menuen svarer ikke for spilleren").toBeNull();

    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await expect(banner).toBeVisible();
    await expect(firstChoice).toBeChecked({ checked: !before });
    await banner.getByRole("button", { name: "Kun nødvendige" }).click();
    await expect(banner).toHaveCount(0);
  });

  test("kan menuen ikke hentes, ligger fejlbeskeden ikke bag samtykkebjælken", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await page.route(/PhoneMenuSheet[^/]*\.(js|tsx)/, (route) => route.abort());
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await login(page);
    await page.addInitScript(() => localStorage.removeItem("cz_consent_v1"));
    await page.reload();
    const banner = page.locator('[aria-labelledby="cookie-banner-title"]');
    await expect(banner).toBeVisible();
    const error = page.getByRole("alert").filter({ hasText: "Det blev ikke hentet" });
    await openFailedMenu(page, error);
    await expect(banner).toHaveCount(0);
    await error.getByRole("button", { name: "Luk" }).click();
    await expect(banner).toBeVisible();
    // Bliver vinduet bredere, mens beskeden står, slipper den bundkanten igen.
    await menuButton(page).click();
    await expect(error).toBeVisible();
    await expect(banner).toHaveCount(0);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(error).toHaveCount(0);
    await expect(banner).toBeVisible();
  });

  test("spørgsmålet i bunden er væk under den åbne menu, og det valgte tal huskes", async ({ page, isMobile }) => {
    test.skip(!isMobile, "kun telefon");
    await mockJson(page, "**/api/feature-flags**", flags(true));
    await makeNpsEligible(page);
    await login(page);
    const nps = page.getByRole("region", { name: "Feedback-prompt" });
    await expect(nps).toBeVisible({ timeout: 20_000 });
    await nps.getByRole("radio", { name: "8", exact: true }).click();
    await nps.getByRole("textbox").fill("Halvt svar");

    await menuButton(page).click();
    await expect(menu(page)).toBeVisible();
    await expect(page.locator('[aria-label="Feedback-prompt"]')).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(nps).toBeVisible();
    await expect(nps.getByRole("radio", { name: "8", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(nps.getByRole("textbox")).toHaveValue("Halvt svar");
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
