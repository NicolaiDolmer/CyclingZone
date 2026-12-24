import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage } from "./fixtures.js";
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

test("banneret fylder cirka en femtedel af en telefon", async ({ page }) => {
  await open(page, "da", 390, 844);
  expect((await banner(page).boundingBox())!.height).toBeLessThanOrEqual(844 * 0.23);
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
