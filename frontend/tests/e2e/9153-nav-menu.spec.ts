// #9153 · Venstremenuen bag sentence_case_8725: grupperne er lukket som
// standard, gruppen man står i foldes ud og kan lukkes, Konto og hjælp kan
// foldes, søgefeltet står bag en lup, og telefonens skuffe gentager ikke
// bundbjælken. #9156: med et husket svar tegnes den nye menu straks, uden at
// vente på /api/feature-flags (ingen hop fra gammel til ny menu).
//
// Kører i alle tre projekter: på computer er menuen den faste sidebar, på
// telefon åbnes skuffen fra topbjælken.
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, corsHeaders } from "./fixtures.js";

async function mockSentenceCase(page: Page, { delayMs = 0 }: { delayMs?: number } = {}) {
  await page.route("**/api/feature-flags**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ flags: { sentence_case_8725: true } }),
    }).catch(() => {});
  });
}

// Selve menuen for projektet: sidebaren på computer, skuffen på telefon.
async function openMenu(page: Page, isMobile: boolean): Promise<Locator> {
  if (!isMobile) return page.locator("aside").first();
  await page.getByRole("button", { name: /^Åbn menu/ }).click();
  return page.locator("div.fixed.inset-0 aside");
}

function groupButton(menu: Locator, name: string) {
  return menu.getByRole("button", { name: new RegExp(`^${name}`) });
}

test.describe("Venstremenuen klar til alle (#9153)", () => {
  test.beforeEach(async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await mockSentenceCase(page);
  });

  test("grupperne er lukket, den aktive foldes ud og kan lukkes, Konto og hjælp kan foldes", async ({ page, isMobile }) => {
    await login(page);
    await expect(page.locator("html")).toHaveAttribute("data-sentence-case", "");
    const menu = await openMenu(page, isMobile);

    const klubhus = groupButton(menu, "Klubhus");
    await expect(klubhus).toHaveAttribute("aria-expanded", "true");
    await expect(groupButton(menu, "Marked")).toHaveAttribute("aria-expanded", "false");
    await expect(groupButton(menu, "Resultater")).toHaveAttribute("aria-expanded", "false");
    const konto = groupButton(menu, "Konto og hjælp");
    await expect(konto).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("link", { name: "Hjælp", exact: true })).toHaveCount(0);

    await klubhus.click();
    await expect(klubhus).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("link", { name: /Daglig træning/ })).toHaveCount(0);

    await konto.click();
    await expect(konto).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("link", { name: "Hjælp", exact: true })).toBeVisible();
  });

  test("lupen åbner søgefeltet med fokus, og Escape lukker det igen", async ({ page, isMobile }) => {
    await login(page);
    const menu = await openMenu(page, isMobile);
    await expect(menu.getByRole("searchbox")).toHaveCount(0);

    const lupe = menu.getByRole("button", { name: "Åbn søgning" });
    await lupe.click();
    const field = menu.getByRole("searchbox");
    await expect(field).toBeVisible();
    await expect(field).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(menu.getByRole("searchbox")).toHaveCount(0);
    await expect(lupe).toBeFocused();
  });

  test("ny gruppe foldes ud ved navigation, en lukket gruppe forbliver lukket, søgning lukker", async ({ page, isMobile }) => {
    test.skip(isMobile, "skuffen lukker ved navigation; adfærden dækkes på computer");
    await login(page);
    const menu = await openMenu(page, isMobile);
    const klubhus = groupButton(menu, "Klubhus");
    await klubhus.click();
    await expect(klubhus).toHaveAttribute("aria-expanded", "false");

    await menu.getByRole("button", { name: "Åbn søgning" }).click();
    await expect(menu.getByRole("searchbox")).toBeVisible();

    const marked = groupButton(menu, "Marked");
    await marked.click();
    const controls = await marked.getAttribute("aria-controls");
    const link = page.locator(`[id="${controls}"] a`).first();
    const href = await link.getAttribute("href");
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));

    await expect(marked).toHaveAttribute("aria-expanded", "true");
    await expect(klubhus).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("searchbox")).toHaveCount(0);
  });

  test("telefonens skuffe gentager ikke bundbjælken; computeren viser alle punkter", async ({ page, isMobile }) => {
    await login(page);
    const menu = await openMenu(page, isMobile);
    await expect(groupButton(menu, "Klubhus")).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("link", { name: /Forum/ })).toBeVisible();
    // Dashboard og Indbakke står i bundbjælken på telefonen.
    await expect(menu.getByRole("link", { name: "Dashboard", exact: true })).toHaveCount(isMobile ? 0 : 1);
    await expect(menu.getByRole("link", { name: /^Indbakke/ })).toHaveCount(isMobile ? 0 : 1);
  });
});

test.describe("Ingen hop ved indlæsning (#9156)", () => {
  test("med husket svar står den nye menu, mens kontakternes svar stadig venter", async ({ page, isMobile }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await login(page);
    // Første besøg har husket svaret. Nu holdes kontakternes svar tilbage, til
    // testen har set menuen: den nye menu må ikke vente på det.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let answered = false;
    await page.route("**/api/feature-flags**", async (route) => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
      await gate;
      answered = true;
      return route.fulfill({
        status: 200, contentType: "application/json", headers: corsHeaders(request),
        body: JSON.stringify({ flags: { sentence_case_8725: true } }),
      }).catch(() => {});
    });
    await page.addInitScript(() => window.localStorage.setItem("cz_sentence_case_8725", "1"));
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    const menu = await openMenu(page, isMobile);
    await expect(menu.getByRole("button", { name: "Åbn søgning" })).toBeVisible();
    expect(await page.locator("html").getAttribute("data-sentence-case")).toBe("");
    expect(answered, "menuen stod, før kontakterne svarede").toBe(false);
    release();
  });
});
