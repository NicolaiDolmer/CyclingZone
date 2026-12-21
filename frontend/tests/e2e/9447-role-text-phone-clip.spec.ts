// #9447 (kontrol 17/12): den naturlige rolle som almindelig tekst maa aldrig goere en tabel
// bredere paa telefon. Maalt med sprogets LAENGSTE rollenavn paa hver raekke (alle fem sprog,
// 360 og 390 px) mod det korteste navn: rollen maa ikke koste en eneste pixel ekstra bredde.
// Teksten maa bryde ved mellemrum og orddeles; kolonnen er saa kun saa bred, som overskriften
// kraever. Det, overskrifter og andre kolonner selv kraever, hoerer til #9329 (faelles tabeller).
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders } from "./fixtures.js";
import { previewYouthSquadsPayload, previewYouthRiderRows } from "../../src/preview/youthSquadsMock.ts";
import { SEED_TRAINING } from "../../src/preview/seedData.js";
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
  await page.clock.setFixedTime(new Date("2026-12-16T11:00:00Z"));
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

test("#9450 U23 retains its columns and shows complete desktop values or the saved phone selection", async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await setup(page);
  await login(page);
  await page.goto("/squads/u23");
  const table = page.locator("main table").first();
  const headers = () => table.getByRole("columnheader").evaluateAll(cells =>
    cells.map(cell => cell.textContent!.replace(/\u2060/g, "").trim()));
  await expect(table.getByRole("row", { name: /Emil Vestergaard/ })).toBeVisible();
  if (isMobile) {
    await expect.poll(headers).toEqual(["Rytter", "Rating", "Værdi", "Løn"]);
    const role = page.getByRole("button", { name: "Naturlig rolle", exact: true });
    await role.click();
    const selected = ["Rytter", "Naturlig rolle", "Værdi", "Løn"];
    await expect.poll(headers).toEqual(selected);
    // The existing U23 storage key without a prognosis column. A different key would strand old choices.
    const saved = () => page.evaluate(() => localStorage.getItem("cz:table-cols:v2:19x8qcs"));
    const choice = JSON.stringify(["value", "salary", "type"]);
    expect(await saved()).toBe(choice);
    await page.reload();
    await expect.poll(headers).toEqual(selected);
    expect(await saved()).toBe(choice);
    return;
  }
  await expect.poll(headers).toEqual([
    "Nation", "Rytter", "Rating", "Naturlig rolle", "Alder", "Potentiale",
    "Værdi", "Løn", "Popularitet", "Status", "Kontrakt", "Handling",
  ]);
  await page.evaluate(() => document.fonts.ready);
  const clipped = await table.evaluate(el => {
    const problems: string[] = [];
    for (const cell of el.querySelectorAll<HTMLElement>("th, td")) {
      if (!cell.clientWidth) continue;
      for (const item of [cell, ...cell.querySelectorAll<HTMLElement>("*")]) {
        if (item.clientWidth > 1 && item.scrollWidth > item.clientWidth + 1 && item.innerText?.trim()) {
          problems.push(`${item.innerText} (${item.scrollWidth} > ${item.clientWidth})`);
        }
      }
    }
    return problems;
  });
  expect(clipped).toEqual([]);
});

test("#9450 training keeps the saved phone fold-out and remeasures the desktop role on language change", async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-08-19T12:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", route => {
    if (preflight(route)) return;
    return json(route, { flags: { development_xp_model: true } });
  });
  await page.route("**/api/training/me**", route => {
    if (preflight(route)) return;
    const run = SEED_TRAINING.todayRun;
    const riders = run.report.riders.map(r => ({ ...r, xp: { sprint: 1 } }));
    return json(route, { ...SEED_TRAINING, todayRun: { ...run, game_day: 0, report: { ...run.report, riders } } });
  });
  await login(page);
  if (isMobile) await page.evaluate(() => localStorage.setItem("cz-training-development-xp-columns", '["role","rating30"]'));
  await page.goto("/training?tab=development");
  const row = page.getByTestId("development-xp-row").first();
  await expect(row).toBeVisible();
  if (isMobile) {
    await row.getByRole("button", { expanded: false }).click();
    await expect(row.getByText("Rolle nu", { exact: true })).toBeVisible();
    await expect(row.getByTestId("development-xp-rating-30")).toBeVisible();
    await expect(row.getByTestId("development-xp-natural")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("cz-training-development-xp-columns"))).toBe('["role","rating30"]');
    return;
  }
  const table = page.getByTestId("development-xp-table");
  await expect(table.getByRole("columnheader")).toHaveCount(10);
  await expect(table.getByRole("columnheader").nth(2)).toHaveText("Naturlig type");
  for (const lang of ["fr", "es", "da"]) {
    const { keys, longest } = names(lang);
    await measure(page, lang, keys, longest);
    await page.evaluate(() => document.fonts.ready);
    const role = row.getByTestId("development-xp-natural");
    await expect(role).toContainText(longest);
    await expect.poll(() => role.evaluate(el => {
      const age = el.closest("td")!.nextElementSibling!;
      return el.getBoundingClientRect().right - age.getBoundingClientRect().left;
    })).toBeLessThanOrEqual(0);
    expect(await table.locator("tbody td").evaluateAll(cells =>
      cells.filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.textContent))).toEqual([]);
  }
});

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
