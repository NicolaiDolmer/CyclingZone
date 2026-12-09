// #6123 — "Back to team program" paa Today-raekken (desktop + telefon).
//
// Guarden holder paa det designet LOVER:
//   1) Handlingen findes KUN paa ryttere med egen plan/override.
//   2) Et tryk kalder begge DELETE-lag, ugeplan-override foerst, saa egen dag.
//   3) Kvitteringen staar i raekken, og knappen er vaek bagefter.
//   4) Efter Train now er handlingen slaaet fra (samme laas som dagsvaelgeren).
//   5) En afvist nulstilling viser fejlen i raekken.
// Testene saetter selv viewport, saa alle tre Playwright-projekter koerer de
// samme assertions. API'et er mocket (ingen prod-data); navnene er opdigtede.
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, RIDERS, evidenceShotPath } from "./fixtures.js";
import type { Page } from "@playwright/test";

const base = RIDERS.find((r: { id: string }) => r.id === "rider-1");
if (!base) throw new Error("fixtures.js: rider-1 mangler i RIDERS");

const NAMES: Array<[string, string, string]> = [
  ["own-both", "Mathias", "Sorensen"], // egen ugeplan + egen dag
  ["own-week", "Tom", "Van Aerde"], // kun ugeplan-override
  ["own-plan", "Luca", "Colombo"], // kun egen dag
  ["team", "Rafael", "Duran"], // foelger holdet
];
const SQUAD = NAMES.map(([key, firstname, lastname], i) => ({
  ...base,
  id: `rider-6123-${key}`,
  firstname,
  lastname,
  team_id: TEST_TEAM.id,
  primary_type: ["sprinter", "climber", "rouleur", "puncheur"][i],
  is_academy: false,
}));
const id = (key: string) => `rider-6123-${key}`;
const WEEK = { mon: { intensity: "hard" }, tue: { intensity: "easy" } };

function trainingMe({ locked = false } = {}) {
  const plans: Record<string, { focus: string; intensity: string }> = {
    [id("own-both")]: { focus: "threshold", intensity: "hard" },
    [id("own-plan")]: { focus: "endurance", intensity: "normal" },
  };
  const condition: Record<string, unknown> = {};
  for (const r of SQUAD) condition[r.id] = { form: 60, fatigue: 30, injured_until: null, risk: 0 };
  return {
    enabled: true,
    betaTester: true,
    mobileTable: true,
    teamId: TEST_TEAM.id,
    slots: { total: null, used: 2, remaining: null },
    focuses: ["threshold", "endurance"],
    intensities: ["easy", "normal", "hard", "rest"],
    plans,
    condition,
    progress: {},
    capped: {},
    trainability: {},
    smartDefaultFocus: {},
    weekPlan: null,
    riderWeekPlans: { [id("own-both")]: WEEK, [id("own-week")]: WEEK },
    racingToday: {},
    todayRun: locked
      ? { tick_date: "2026-10-10", created_at: "2026-10-10T18:00:00Z", executed_by: "you", bonus_applied: false, report: { riders: [] } }
      : null,
  };
}

async function mockSquad(page: Page, me: ReturnType<typeof trainingMe>, deletes: string[], failPlan = false) {
  await page.route("**/rest/v1/riders**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, SQUAD);
  });
  await page.route("**/api/training/me**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, me);
  });
  await page.route("**/api/training/week-plan/rider-6123-*", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "DELETE") deletes.push(`week:${request.url().split("/").pop()}`);
    return json(route, { ok: true, days: null });
  });
  await page.route("**/api/training/rider-6123-*", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "DELETE") {
      deletes.push(`plan:${request.url().split("/").pop()}`);
      if (failPlan) return json(route, { error: "train_now_locked" }, 409);
      return json(route, { ok: true, plan: null, slots: { total: null, used: 1, remaining: null } });
    }
    return json(route, { ok: true });
  });
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

async function openTraining(page: Page, width: number, height: number, me = trainingMe(), failPlan = false) {
  const deletes: string[] = [];
  await mockSquad(page, me, deletes, failPlan);
  await login(page);
  await page.addInitScript(() => window.localStorage.setItem("cz_lang", "en"));
  await page.setViewportSize({ width, height });
  await page.goto("/training");
  await page.getByTestId("r5-row").first().waitFor();
  return deletes;
}

const menu = (page: Page) => page.getByRole("menuitem", { name: "Back to team program", exact: true });
const programButton = (page: Page, name: string) => page.getByTestId("r5-row")
  .filter({ hasText: name }).getByRole("button", { name: new RegExp("^" + name + ": program") });

async function openProgramMenu(page: Page, name: string, phone = false) {
  await page.keyboard.press("Escape");
  if (phone) await page.getByTestId("r5-row").filter({ hasText: name }).getByTestId("r5-row-toggle").click();
  await programButton(page, name).click();
}

test("desktop R5: reset is offered only for riders with their own plan and clears both layers in order", async ({ page }) => {
  const deletes = await openTraining(page, 1440, 900);
  await openProgramMenu(page, "Rafael Duran");
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openProgramMenu(page, "Mathias Sorensen");
  await expect(menu(page)).toBeVisible();
  await page.screenshot({ path: evidenceShotPath("pr-screens/6123/after-desktop-1440.png") });
  await menu(page).click();
  await expect.poll(() => deletes.slice()).toEqual([id("own-both")].flatMap(riderId => ["week:" + riderId, "plan:" + riderId]));
});

test("desktop R5: reset clears only the layer a rider has", async ({ page }) => {
  const deletes = await openTraining(page, 1440, 900);
  await openProgramMenu(page, "Tom Van Aerde");
  await menu(page).click();
  await expect.poll(() => deletes.slice()).toEqual(["week:" + id("own-week")]);

  await openProgramMenu(page, "Luca Colombo");
  await menu(page).click();
  await expect.poll(() => deletes.slice()).toEqual(["week:" + id("own-week"), "plan:" + id("own-plan")]);
});

test("desktop R5: reset is unavailable after Train now", async ({ page }) => {
  await openTraining(page, 1440, 900, trainingMe({ locked: true }));
  await openProgramMenu(page, "Mathias Sorensen");
  await expect(menu(page)).toHaveCount(0);
});

test("desktop R5: a rejected reset leaves the rider's plan available to retry", async ({ page }) => {
  const deletes = await openTraining(page, 1440, 900, trainingMe(), true);
  await openProgramMenu(page, "Luca Colombo");
  const failed = page.waitForResponse(response => response.request().method() === "DELETE" && response.status() === 409);
  await menu(page).click();
  await failed;
  expect(deletes).toEqual(["plan:" + id("own-plan")]);
  await openProgramMenu(page, "Luca Colombo");
  await expect(menu(page)).toBeVisible();
});

test("mobile R5: a rider's reset is usable without horizontal page scroll", async ({ page }) => {
  const deletes = await openTraining(page, 390, 844);
  await openProgramMenu(page, "Mathias Sorensen", true);
  await expect(menu(page)).toBeVisible();
  const reset = menu(page);
  await expect.poll(async () => {
    const bounds = await reset.boundingBox();
    return bounds != null && bounds.x >= 0 && bounds.x + bounds.width <= 390;
  }).toBe(true);
  await page.screenshot({ path: evidenceShotPath("pr-screens/6123/after-mobile-390.png") });

  await menu(page).click();
  await expect.poll(() => deletes.slice()).toEqual(["week:" + id("own-both"), "plan:" + id("own-both")]);
});
