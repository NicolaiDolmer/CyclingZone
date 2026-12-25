import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders, evidenceShotPath } from "./fixtures.js";

// Race Hub S4 — kommende-løb-detalje (#1834/#1747): etape-stribe + valgt-etape-panel
// (silhuet + finale-markør + terrain-DNA) + race-DNA-gestalt + opstilling med per-etape
// rute-match. Mocker et scheduleret 2-etapers stage race (flad → høj bjerg) med
// demand_vector + schedule + /selection-ryttere med stageSuitability.

const RACE_ID = "race-e2e-up";

const UPCOMING_RACE = {
  id: RACE_ID,
  name: "E2E Vuelta",
  race_type: "stage_race",
  race_class: "OtherWorldTourA",
  stages: 2,
  stages_completed: 0,
  edition_year: 2026,
  status: "scheduled",
  season: { id: "season-e2e", number: 1 },
  pool_race: null,
};

const UP_PROFILES = [
  { stage_number: 1, profile_type: "flat", finale_type: "bunch_sprint",
    demand_vector: { sprint: 0.6, acceleration: 0.15, positioning: 0.08, endurance: 0.05, randomness: 0.12 } },
  { stage_number: 2, profile_type: "high_mountain", finale_type: "long_climb",
    demand_vector: { climbing: 0.52, endurance: 0.18, tempo: 0.08, recovery: 0.06, randomness: 0.16 } },
];

const UP_SCHEDULE = [
  { stage_number: 1, scheduled_at: "2099-07-01T13:00:00Z" },
  { stage_number: 2, scheduled_at: "2099-07-02T13:00:00Z" },
];

// Sprinter er stærk på etape 1 (flad), klatrer på etape 2 (bjerg) — rute-match skifter med etapen.
const UP_RIDERS = [
  { id: "u1", name: "Sven Sprint", primaryType: "sprinter", secondaryType: null, suitability: 55, stageSuitability: [88, 22], form: 60, fatigue: 10, injured: false },
  { id: "u2", name: "Karl Klatrer", primaryType: "climber", secondaryType: null, suitability: 58, stageSuitability: [26, 86], form: 62, fatigue: 8, injured: false },
  { id: "u3", name: "Anders Alround", primaryType: "all_rounder", secondaryType: null, suitability: 60, stageSuitability: [58, 61], form: 64, fatigue: 14, injured: false },
  { id: "u4", name: "Dan Domestik", primaryType: "domestique", secondaryType: null, suitability: 50, stageSuitability: [49, 52], form: 55, fatigue: 30, injured: false },
  { id: "u5", name: "Per Puncher", primaryType: "puncheur", secondaryType: null, suitability: 57, stageSuitability: [44, 70], form: 58, fatigue: 12, injured: false },
  { id: "u6", name: "Tom Tempo", primaryType: "time_trialist", secondaryType: null, suitability: 53, stageSuitability: [51, 48], form: 59, fatigue: 9, injured: false },
];

test("upcoming race detail: stage selector + per-stage route match", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/races**", (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? UPCOMING_RACE : [UPCOMING_RACE]);
  });
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, UP_PROFILES));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, UP_SCHEDULE));

  await page.route(`**/api/races/${RACE_ID}/selection`, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return route.fulfill({
      status: 200, contentType: "application/json", headers: corsHeaders(request),
      body: JSON.stringify({ enabled: true, race: UPCOMING_RACE, size: { min: 7, max: 7 }, selection: null, riders: UP_RIDERS, availableCount: 6 }),
    });
  });

  await login(page);
  await page.goto(`/races/${RACE_ID}`);

  // Header (hero'en, som staar over fane-striben).
  await expect(page.getByRole("heading", { name: "E2E Vuelta" })).toBeVisible();

  // #4613: loebssiden er T3 (hero + faner). Etape-striben og holdudtagelsen
  // ligger ikke laengere paa samme scroll-flade — striben bor i Etaper-fanen,
  // udtagelsen i Hold-fanen. Testen foelger derfor fanerne.
  await page.getByRole("tab", { name: "Etape", exact: true }).click();

  // Etape-vaelgeren (2 etaper) i etapeside 2.0.
  await expect(page.getByRole("button", { name: "Etape 1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Etape 2", exact: true })).toBeVisible();

  // Skift til etape 2 (hoej bjerg).
  await page.getByRole("button", { name: "Etape 2", exact: true }).click();

  // Opstilling med per-etape rute-match: label skifter fra "Egnethed" til
  // "Rute-match". Den valgte etape foelger med over i Hold-fanen (?stage=
  // bevares af fane-skiftet), saa rute-matchet er etape 2's.
  // Responsivt panel viser etiketten i tabel-headeren (sm+) ELLER som
  // per-rytter-label i mobil-kortlisten (<sm) — assertér den synlige variant
  // uanset layout (#1834 mobil-kort).
  await page.getByRole("tab", { name: "Hold" }).click();
  const panel = page.getByTestId("race-selection-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Rute-match").filter({ visible: true }).first()).toBeVisible();
});

// #9090: Dashboard og fanen Taktik viste spillerens egen tid, men toppen og etape-striben dansk tid.
test.describe("#9090 tider i spillerens egen tidszone", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  for (const v6 of [true, false]) test(`løbssiden viser lokal tid i toppen og på etaperne (${v6 ? "nuværende" : "gammel"} side)`, async ({ page }, testInfo) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await page.clock.setFixedTime(new Date("2099-07-01T09:00:00Z")); // 02.00 i Los Angeles på dagen for etape 1
    await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: v6 } }));
    await page.route("**/rest/v1/races**", (route) => {
      const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
      return json(route, wantsObject ? UPCOMING_RACE : [UPCOMING_RACE]);
    });
    await page.route("**/rest/v1/race_results**", (route) => json(route, []));
    await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, UP_PROFILES));
    await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, UP_SCHEDULE));
    await login(page);
    await page.goto(`/races/${RACE_ID}`);
    await expect(page.getByRole("heading", { name: "E2E Vuelta" })).toBeVisible();
    const main = page.locator("main");
    // 13:00Z er 06.00 i Los Angeles og 15.00 i Danmark.
    await expect(main).toContainText(/0?6[.:]00/);
    await expect(main).not.toContainText(/15[.:]00/);
    await page.screenshot({ path: evidenceShotPath(`pr-screens/9090-race-${v6 ? "v6" : "old"}-${testInfo.project.name}.png`) });
  });
});
