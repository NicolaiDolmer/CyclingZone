// #9447 (kontrol 17/12): den naturlige rolle som almindelig tekst maa aldrig goere en tabel
// bredere paa telefon. Maalt med sprogets LAENGSTE rollenavn paa hver raekke (alle fem sprog,
// 360 og 390 px) mod det korteste navn: rollen maa ikke koste en eneste pixel ekstra bredde.
// Teksten maa bryde ved mellemrum og orddeles; kolonnen er saa kun saa bred, som overskriften
// kraever. Det, overskrifter og andre kolonner selv kraever, hoerer til #9329 (faelles tabeller).
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders } from "./fixtures.js";
import { previewYouthSquadsPayload, previewYouthRiderRows } from "../../src/preview/youthSquadsMock.ts";
import { readFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";

const LANGS = ["en", "da", "fr", "es", "nl"] as const;
const WIDTHS = [360, 390] as const;
const NATURAL = /^(Natural role|Naturlig rolle|Rôle naturel|Rol natural|Natuurlijke rol)$/;

function names(lang: string) {
  const types: Record<string, string> = JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/riderTypes.json`, import.meta.url), "utf8")).types;
  const sorted = Object.values(types).sort((a, b) => b.length - a.length);
  return { keys: Object.keys(types), longest: sorted[0], shortest: sorted[sorted.length - 1] };
}

function preflight(route: Route): boolean {
  const request = route.request();
  if (request.method() !== "OPTIONS") return false;
  void route.fulfill({ status: 204, headers: corsHeaders(request) });
  return true;
}

async function setup(page: Page) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/display-flags", (route) => {
    if (preflight(route)) return;
    return json(route, { rider_best_role_display: false, youth_squad_pages: true });
  });
  await page.route("**/api/youth-squads", (route) => {
    if (preflight(route)) return;
    return json(route, previewYouthSquadsPayload());
  });
  await page.route("**/rest/v1/riders*", (route) => {
    if (preflight(route)) return;
    const rows = previewYouthRiderRows(route.request().url());
    return rows ? json(route, rows) : route.fallback();
  });
}

/** Every role name becomes `name` in `lang`; returns the role table's width and its room. */
async function measure(page: Page, lang: string, keys: string[], name: string) {
  await page.evaluate(async ([l, n, k]) => {
    const i18n = (window as unknown as { __i18n: { addResourceBundle: Function; changeLanguage: Function; loadNamespaces: Function } }).__i18n;
    await i18n.loadNamespaces("riderTypes");
    i18n.addResourceBundle(l, "riderTypes", { types: Object.fromEntries((k as string[]).map((key) => [key, n])) }, true, true);
    await i18n.changeLanguage(l === "en" ? "da" : "en");
    await i18n.changeLanguage(l);
  }, [lang, name, keys] as const);
  const role = page.locator("table").first().locator("td span[title]").filter({ hasText: name }).first();
  await expect(role).toBeVisible();
  return page.evaluate(() => {
    const table = document.querySelector("table")!;
    let box = table.parentElement;
    while (box && getComputedStyle(box).overflowX === "visible") box = box.parentElement;
    return {
      table: table.getBoundingClientRect().width,
      room: box ? box.clientWidth : document.documentElement.clientWidth,
      pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

test.describe("#9447 natural role never widens a phone table", () => {
  test.beforeEach(({ isMobile }) => { test.skip(!isMobile, "phone only"); });

  test("U23 squad: the longest role name in five languages costs no width at 360 and 390 px", async ({ page }) => {
    test.setTimeout(120000);
    await setup(page);
    await login(page);
    await page.goto("/squads/u23");
    await expect(page.locator("table").first()).toBeVisible();
    const chip = page.locator('[role="group"] button[aria-pressed]').filter({ hasText: NATURAL }).first();
    if (await chip.count() && (await chip.getAttribute("aria-pressed")) !== "true") await chip.click();

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      for (const lang of LANGS) {
        const { keys, longest, shortest } = names(lang);
        const short = await measure(page, lang, keys, shortest);
        const long = await measure(page, lang, keys, longest);
        expect(long.pageScroll, `${lang} ${width}: the page scrolls sideways`).toBeLessThanOrEqual(1);
        expect(long.table - short.table, `${lang} ${width}: "${longest}" makes the table ${Math.round(long.table - short.table)} px wider than "${shortest}"`).toBeLessThanOrEqual(1);
        // en og da passer helt ved 390 px; de andre sprogs overskrifter er #9329's sag.
        if (width === 390 && (lang === "en" || lang === "da")) {
          expect(long.table, `${lang} ${width}: wider than its room`).toBeLessThanOrEqual(long.room + 1);
        }
      }
    }
  });
});
