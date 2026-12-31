import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import type { Page } from "@playwright/test";

// #9824: ja og nej er lige lette at vælge, banneret er lavt, og intet fokus står gemt bag det.
const REJECT: Record<string, [string, string]> = {
  da: ["Kun nødvendige", "Accepter alle"],
  en: ["Necessary only", "Accept all"],
  es: ["Solo las necesarias", "Aceptar todo"],
  fr: ["Nécessaires uniquement", "Tout accepter"],
  nl: ["Alleen noodzakelijke", "Alles accepteren"],
};
const banner = (page: Page) => page.locator('[aria-labelledby="cookie-banner-title"]');

async function open(page: Page, lang: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.addInitScript((l) => {
    localStorage.removeItem("cz_consent_v1");
    localStorage.setItem("cz_lang", l);
  }, lang);
  await page.goto("/login");
  await expect(banner(page)).toBeVisible();
}

for (const [lang, names] of Object.entries(REJECT)) {
  test(`${lang}: to ens knapper side om side, uden afskåret tekst på 360 px`, async ({ page }) => {
    await open(page, lang, 360, 740);
    const buttons = await Promise.all(names.map((name) => banner(page).getByRole("button", { name, exact: true }).evaluate((el) => {
      const box = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return {
        top: box.top, width: box.width, height: box.height,
        look: [css.backgroundColor, css.color, css.borderTopColor, css.fontSize, css.fontWeight].join("|"),
        cut: el.scrollWidth > el.clientWidth,
      };
    })));
    const [no, yes] = buttons;
    expect(no.look).toBe(yes.look);
    expect(no.top).toBeCloseTo(yes.top, 0);
    expect(no.width).toBeCloseTo(yes.width, 0);
    expect(no.height).toBeCloseTo(yes.height, 0);
    for (const b of buttons) {
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.cut).toBe(false);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("de to knapper er lige brede på computer, også på fransk", async ({ page }) => {
  await open(page, "fr", 1440, 900);
  const [no, yes] = await banner(page).locator(".grid > button").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().width));
  expect(no).toBeGreaterThan(0);
  expect(Math.abs(no - yes)).toBeLessThan(1);
  // 194 px før #9824: linksene skal blive på linje med knapperne.
  expect((await banner(page).boundingBox())!.height).toBeLessThanOrEqual(194);
});

test("banneret fylder højst cirka en fjerdedel af en telefon", async ({ page }) => {
  await open(page, "da", 390, 844);
  expect((await banner(page).boundingBox())!.height).toBeLessThanOrEqual(844 * 0.26);
  const small = await banner(page).locator("p, a, button").evaluateAll((all) => all.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 14).map((el) => el.textContent));
  expect(small).toEqual([]);
});

// Før #9824: 174 px på dansk ved 1440x900, og linksene nederst på login-siden var fri.
test("på computer er banneret ikke højere end før, og login-sidens links er fri", async ({ page }) => {
  await open(page, "da", 1440, 900);
  const box = (await banner(page).boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(174);
  const footer = page.locator('a[href="/privatlivspolitik"]').first();
  const link = (await footer.boundingBox())!;
  expect(link.y + link.height).toBeLessThanOrEqual(box.y);
});

test("banneret giver ikke login-siden en rullebjælke på computer", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Kun med mus; en telefons rullebjælke tager ingen plads");
  await open(page, "da", 1440, 900);
  await expect.poll(() => page.evaluate(() => document.documentElement.style.scrollPaddingBottom)).not.toBe("");
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
});

test("et klik på en halvt dækket knap rammer, og siden hopper ikke", async ({ page }) => {
  await open(page, "da", 1440, 900);
  const top = (await banner(page).locator("> div").boundingBox())!.y;
  await page.evaluate((y) => {
    const button = document.createElement("button");
    button.style.cssText = `position:absolute;left:700px;top:${y - 20}px;width:80px;height:60px`;
    button.addEventListener("click", () => { button.dataset.hit = "ja"; });
    button.id = "halvt";
    document.body.append(button);
  }, top);
  await page.mouse.move(740, top - 10);
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect(page.locator("#halvt")).toHaveAttribute("data-hit", "ja");
  expect((await page.locator("#halvt").boundingBox())!.y).toBeCloseTo(top - 20, 0);
});

test("luften i bunden kommer, når siden vokser bagefter", async ({ page }) => {
  await open(page, "da", 1440, 900);
  await page.evaluate(() => { const more = document.createElement("div"); more.style.height = "2000px"; document.body.append(more); });
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom))).toBeGreaterThan(100);
});

test("et felt med tastaturfokus er aldrig helt skjult bag banneret", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Safari flytter ikke fokus til links med Tab som standard");
  await open(page, "da", 390, 600);
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press("Tab");
    const hidden = await page.evaluate(() => {
      const el = document.activeElement;
      const bar = document.querySelector('[aria-labelledby="cookie-banner-title"]')!;
      if (!el || el === document.body || bar.contains(el)) return null;
      const box = el.getBoundingClientRect();
      return box.top >= bar.getBoundingClientRect().top && box.top < window.innerHeight ? el.outerHTML.slice(0, 120) : null;
    });
    expect(hidden).toBeNull();
  }
});

test("rulleluften følger med, når bundmenuen løfter banneret", async ({ page }) => {
  await open(page, "da", 390, 600);
  await page.evaluate(() => document.documentElement.style.setProperty("--cz-mobile-nav-offset", "57px"));
  const measure = () => page.evaluate(() => {
    const covered = window.innerHeight - document.querySelector('[aria-labelledby="cookie-banner-title"]')!.getBoundingClientRect().top;
    return { covered, room: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0 };
  });
  expect((await measure()).covered).toBeGreaterThan(57);
  // Luften sættes af en ResizeObserver, altså først efter næste tegning.
  await expect.poll(async () => { const m = await measure(); return m.room - m.covered; }).toBeGreaterThanOrEqual(-1);
});

test("Tilpas beholder tastaturfokus", async ({ page }) => {
  await open(page, "da", 390, 844);
  const customize = banner(page).getByRole("button", { name: "Tilpas", exact: true });
  await customize.focus();
  await page.keyboard.press("Enter");
  await expect(customize).toBeFocused();
  await expect(customize).toHaveAttribute("aria-expanded", "true");
  await expect(banner(page).getByRole("checkbox", { name: "Analyse" })).toBeVisible();
});

for (const width of [390, 1440]) {
  test(`et dobbeltklik på Tilpas vælger intet og bliver på siden (${width} px)`, async ({ page }) => {
    await open(page, "da", width, 900);
    const customize = banner(page).getByRole("button", { name: "Tilpas", exact: true });
    const box = (await customize.boundingBox())!;
    await customize.click();
    // Linket må ikke flytte sig: ellers rammer næste klik en knap, der giver samtykke.
    await expect(banner(page).getByRole("checkbox", { name: "Analyse" })).toBeVisible();
    const after = (await customize.boundingBox())!;
    expect(Math.abs(after.x - box.x) + Math.abs(after.y - box.y)).toBeLessThanOrEqual(1);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(banner(page)).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    expect(await page.evaluate(() => localStorage.getItem("cz_consent_v1"))).toBeNull();
  });
}

for (const [name, lang, width, height] of [["lille telefon", "da", 375, 667], ["liggende telefon", "da", 844, 390], ["fransk i spillet", "fr", 360, 640], ["stærkt zoom", "da", 640, 300]] as const) {
  test(`Tilpas på en lav skærm (${name}): alt kan nås, og intet ryger ud over toppen`, async ({ page }) => {
    await open(page, lang, width, height);
    if (name === "fransk i spillet") await page.evaluate(() => document.documentElement.style.setProperty("--cz-mobile-nav-offset", "57px"));
    await banner(page).locator("button[aria-expanded]").click();
    expect((await banner(page).boundingBox())!.y).toBeGreaterThanOrEqual(0);
    const parts = banner(page).locator("li, button, a");
    for (let i = 0; i < (await parts.count()); i += 1) {
      await parts.nth(i).scrollIntoViewIfNeeded();
      await expect(parts.nth(i)).toBeInViewport();
    }
    expect((await banner(page).locator("ul").boundingBox())!.height).toBeGreaterThanOrEqual(90);
  });
}

test("et dobbelttryk, der lukker telefonens menu, giver ikke samtykke", async ({ page, isMobile }) => {
  test.skip(!isMobile, "kun telefon");
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => (route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : route.fulfill({ status: 200, contentType: "application/json", headers: corsHeaders(route.request()), body: JSON.stringify({ flags: { phone_nav_9465: true } }) })));
  await login(page);
  await page.addInitScript(() => localStorage.removeItem("cz_consent_v1"));
  await page.reload();
  await expect(banner(page)).toBeVisible();
  await page.locator("[data-mobile-quick-nav]").getByRole("button", { name: /^Menu/ }).click();
  await expect(banner(page)).toHaveCount(0);
  // Andet tryk lander, i samme øjeblik banneret er tilbage.
  await page.evaluate(() => new MutationObserver((_, watch) => {
    const yes = document.querySelector<HTMLElement>('[aria-labelledby="cookie-banner-title"] .grid > button:last-child');
    if (!yes) return;
    watch.disconnect();
    requestAnimationFrame(() => { yes.click(); document.body.dataset.tapped = "ja"; });
  }).observe(document.body, { childList: true, subtree: true }));
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).toHaveAttribute("data-tapped", "ja");
  await expect(banner(page)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("cz_consent_v1"))).toBeNull();
  await page.waitForTimeout(450);
  await banner(page).locator(".grid > button").last().click();
  await expect(banner(page)).toHaveCount(0);
});
