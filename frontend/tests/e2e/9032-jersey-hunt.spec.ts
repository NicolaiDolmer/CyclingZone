import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { stagePlanRouteFromRaw, validateStagePlanLegs, withJerseyHunt7855 } from "../../../backend/lib/stagePlan.ts";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";

const RACE = "00000000-0000-4000-8000-000000009032";
const NOW = new Date("2026-11-25T12:00:00Z");
const RIDERS = [
  { rider_id: "r1", name: "Rytter Et", race_role: "captain", abandoned: false },
  { rider_id: "r2", name: "Rytter To", race_role: "helper", abandoned: false },
];
const PROFILE = {
  profile_type: "medium_mountain",
  distance_km: 128,
  elevation_gain_m: 1400,
  climbs: [{ name: "Eksempelstigningen", crest_km: 97, length_km: 7, avg_gradient: 5, category: "2" }],
  sprints: [{ kind: "intermediate", km: 46 }, { kind: "finish", km: 128 }],
  sectors: [],
};
type Order = {
  riders: Array<{ rider_id: string; plan?: Array<{ task: string; hunt?: string; from?: { at: string; kom_index?: number } }> }>;
};
const SAMPLE = process.env.CZ_9032_ROUTE_FIXTURE;
const SHOTS = process.env.CZ_9032_SHOTS;
const BASELINE = process.env.CZ_9032_BASELINE === "1";
const shown = (locator: Locator) => locator.filter({ visible: true }).first();

async function open(page: Page, profile: typeof PROFILE) {
  await stabilizePage(page);
  await page.clock.setFixedTime(NOW);
  await installNetworkMocks(page);
  const race = {
    id: RACE, name: "Eksempel Rundt", race_type: "stage_race", race_class: "OtherWorldTourA",
    stages: 2, stages_completed: 0, edition_year: 2026, status: "scheduled",
    season: { id: "season-e2e", number: 1 }, engine_rules_revision: "s5_profiles_v3",
  };
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, tactics_ready_7864: true } }));
  await page.route("**/rest/v1/races**", (route) => json(route,
    route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2].map((stage_number) => ({
    ...profile, race_id: RACE, stage_number,
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route("**/api/races/" + RACE + "/stage-roles", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") return json(route, { ok: true });
    return json(route, {
      enabled: true, intention_enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"],
      stage_count: 2, stages_completed: 0, riders: RIDERS, overrides: [],
    });
  });
  const seed: Order = { riders: [{ rider_id: "r2", plan: [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "final_km" } }] }] };
  const backendRoute = withJerseyHunt7855(stagePlanRouteFromRaw(profile), true);
  let saved = seed;
  let writes = 0;
  await page.route("**/api/races/" + RACE + "/team-orders**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") {
      const submitted = request.postDataJSON() as Order;
      const helperPlan = submitted.riders.find((r) => r.rider_id === "r2")?.plan;
      expect(validateStagePlanLegs(helperPlan, "helper", backendRoute)).toBeNull();
      saved = submitted;
      writes++;
      return json(route, { ok: true });
    }
    return json(route, {
      stage_count: 2, stages_completed: 0, riders: RIDERS, stage_plan_enabled: true, jersey_hunt_7855: true,
      stages: [1, 2].map((stage_number) => ({ stage_number, locked: false, scheduled_at: null })),
      orders: [{ stage_number: 1, ...saved }],
    });
  });
  await login(page);
  await page.addInitScript(() => localStorage.setItem("cz_lang", "da"));
  await page.goto("/races/" + RACE + "?stage=1&tab=tactics");
  return { writes: () => writes, plan: () => saved.riders.find((r) => r.rider_id === "r2")?.plan };
}

async function orders(page: Page, mobile: boolean) {
  const panel = page.getByTestId("race-tactics-tab");
  await expect(panel).toBeVisible();
  const toggle = shown(panel.getByRole("button", { name: /Alle ordrer|Vis ordrer/ }));
  const riderOpen = panel.locator('[data-tactics-phone-rider="r2"] button[aria-haspopup="dialog"]');
  if (mobile) {
    await expect(riderOpen).toBeVisible();
    await riderOpen.click();
    const sheet = page.getByTestId("tactics-phone-rider-sheet");
    await expect(sheet).toBeVisible();
    return sheet;
  }
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(picker(panel).first()).toBeVisible();
  return panel;
}

const picker = (scope: Locator) => scope.getByRole("button", { name: /: Rytter To$/ }).filter({ visible: true });
const pick = (menu: Locator, key: string) => menu.locator('[data-task-choice="' + key + '"]');

test("v6c allows all lawful hunt choices and reloads a saved breakaway hunt", async ({ page }, testInfo) => {
  const mobile = testInfo.project.use.hasTouch === true;
  if (SHOTS) await page.setViewportSize({ width: mobile ? 390 : 1280, height: 900 });
  const profile = SAMPLE ? JSON.parse(readFileSync(SAMPLE, "utf8")) as typeof PROFILE : PROFILE;
  const state = await open(page, profile);
  const scope = await orders(page, mobile);
  const opening = picker(scope).first();
  await expect(opening).toBeVisible();
  await opening.click();
  const menu = shown(scope.getByRole("menu"));
  await expect(menu).toBeVisible();
  if (SHOTS && !SAMPLE) await menu.screenshot({ path: SHOTS + "/" + testInfo.project.name + "-menu.png", scale: "css" });
  if (BASELINE) {
    await expect(menu.getByText("Gå i udbrud + Hent bjergpoint", { exact: true })).toHaveCount(0);
    return;
  }
  const kom = pick(menu, "breakaway+hunt_kom");
  await expect(kom).toBeEnabled();
  await expect(pick(menu, "hunt_kom")).toHaveAttribute("aria-disabled", "true");
  if (!SAMPLE) {
    const sprint = pick(menu, "breakaway+hunt_points");
    await expect(sprint).toBeEnabled();
    await expect(pick(menu, "hunt_points")).toBeEnabled();
    await sprint.click();
    await expect(menu).toHaveCount(0);
    await expect(opening).toContainText("Gå i udbrud + Hent point");
    await opening.click();
  }
  await kom.click();
  await expect(opening).toContainText("Gå i udbrud + Hent bjergpoint");
  if (SHOTS && !SAMPLE) await opening.screenshot({ path: SHOTS + "/" + testInfo.project.name + "-selected.png", scale: "css" });

  if (mobile) await page.keyboard.press("Escape");
  const save = shown(page.getByTestId("race-tactics-tab").getByRole("button", { name: "Gem etape 1", exact: true }));
  await save.click();
  await expect.poll(state.writes).toBeGreaterThan(0);
  expect(state.plan()?.[0]).toMatchObject({ task: "breakaway", hunt: "hunt_kom" });
  expect(state.plan()?.at(-1)).toMatchObject({ task: "ride_in", from: { at: "final_km" } });

  await page.reload();
  const reloaded = await orders(page, mobile);
  await expect(picker(reloaded).first()).toContainText("Gå i udbrud + Hent bjergpoint");
  await picker(reloaded).last().click();
  const finale = shown(reloaded.getByRole("menu"));
  await expect(pick(finale, "hunt_points")).toHaveAttribute("aria-disabled", "true");
  if (SHOTS && !SAMPLE) await finale.screenshot({ path: SHOTS + "/" + testInfo.project.name + "-disabled.png", scale: "css" });
});
