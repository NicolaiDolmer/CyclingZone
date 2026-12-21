import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders } from "./fixtures.js";
import { previewYouthSquadsPayload, previewYouthRiderRows } from "../../src/preview/youthSquadsMock.ts";
import { SEED_TRAINING } from "../../src/preview/seedData.js";
import { readFileSync } from "node:fs";
import type { Locator, Page, Route } from "@playwright/test";

function names(lang: string) {
  const types: Record<string, string> = JSON.parse(readFileSync(new URL(`../../public/locales/${lang}/riderTypes.json`, import.meta.url), "utf8")).types;
  const sorted = Object.values(types).sort((a, b) => b.length - a.length);
  return { keys: Object.keys(types), longest: sorted[0] };
}

function preflight(route: Route): boolean {
  const request = route.request();
  if (request.method() !== "OPTIONS") return false;
  void route.fulfill({ status: 204, headers: corsHeaders(request) });
  return true;
}

async function phoneBadge(scope: Locator, stacked: boolean, labels: string[]) {
  const role = scope.locator('[title^="Naturlig rolle:"]:visible').first();
  await expect(role).toBeVisible();
  await expect(role).toHaveClass(/bg-cz-accent\/10/);
  await expect(role).toHaveCSS("white-space", "nowrap");
  await expect(role).toHaveCSS("flex-direction", stacked ? "column" : "row");
  await expect(role.locator(":scope > span")).toHaveText(labels);
  await expect(role).toHaveAttribute("aria-label", "Naturlig rolle: " + labels.filter(label => label !== "/").join(" / "));
}

async function setup(page: Page, enabled = () => true) {
  await page.clock.setFixedTime(new Date("2026-12-16T11:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", route => json(route, { flags: { tanstack_table_9074: enabled(), scouting_v2_9119: true } }));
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

// Main's four other phone surfaces. Planning uses its compact name cell in 9504-workbench-polish.
for (const path of ["/scouting?tab=reports", "/team?tab=development", "/academy", "/races/race-free-1?tab=team"]) {
  test("#9450 main's role at 390 px in " + path, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page);
    if (path.startsWith("/scouting")) {
      await page.route("**/api/scouting/me", route => json(route, {
        teamId: "team-mine", scoutSystemEnabled: true, slots: { total: 1, used: 0, remaining: 1 }, maxLevel: 3, levels: { "r-a": 2 },
      }));
      await page.route("**/api/scouting/central", route => json(route, {
        scout: { overall: 40, roleSkills: { evaluation: 40, reach: 40 }, isDefault: true },
        active: [], completed: [], capacity: 1,
        teamHistory: [{ id: "t1", kind: "target", rider_id: "r-a", target_level: 2, completed_at: "2026-12-05T10:00:00Z" }],
      }));
      await page.route("**/rest/v1/riders?**", route => json(route, [{
        id: "r-a", firstname: "Lars", lastname: "Holm", nationality_code: "dk", primary_type: "climber",
        secondary_type: null, birthdate: "2007-03-02", team_id: null, is_retired: false, team: null,
      }]));
      await page.addInitScript(() => localStorage.setItem("cz:table-cols:v2:hiqpr0", '["level","type"]'));
    } else if (path.startsWith("/races")) {
      const race = { id: "race-free-1", name: "Classic", race_type: "single", race_class: "ProSeries", stages: 1,
        edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null };
      await page.route("**/rest/v1/races**", route => json(route,
        route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
      await page.route("**/rest/v1/race_results**", route => json(route, []));
    }
    await login(page);
    await page.goto(path);
    if (path === "/academy") await page.getByRole("tab", { name: /Dine talenter/ }).click();
    const main = page.locator("main");
    if (path.startsWith("/races")) {
      await phoneBadge(page.getByTestId("race-selection-panel").locator("li:visible"), false, ["Sprinter", "/", "Rouleur"]);
    } else {
      const table = main.locator("table:visible");
      if (path.startsWith("/scouting")) {
        await phoneBadge(table, true, ["Bjergrytter"]);
        expect(await page.evaluate(() => localStorage.getItem("cz:table-cols:v2:hiqpr0"))).toBe('["level","type"]');
      } else {
        await phoneBadge(table, true, path === "/academy" ? ["Bjergrytter", "Etapeløbsrytter"] : ["Sprinter", "Rouleur"]);
      }
    }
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
  let enabled = !isMobile;
  await setup(page, () => enabled);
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
    enabled = true;
    await page.reload();
    await expect.poll(headers).toEqual(selected);
    await phoneBadge(table, true, ["Bjergrytter", "Etapel\u00f8bsrytter"]);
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
    return json(route, { flags: { development_xp_model: true, tanstack_table_9074: true } });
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
    await expect(row.getByText("Rating, 30 d", { exact: true })).toBeVisible();
    await expect(row.getByTestId("development-xp-natural")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("cz-training-development-xp-columns"))).toBe('["role","rating30"]');
    await page.evaluate(() => localStorage.setItem("cz-training-development-xp-columns", '["natural","role"]'));
    await page.reload();
    await row.getByRole("button", { expanded: false }).click();
    await phoneBadge(row, false, ["Sprinter", "/", "Rouleur"]);
    expect(await page.evaluate(() => localStorage.getItem("cz-training-development-xp-columns"))).toBe('["natural","role"]');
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
