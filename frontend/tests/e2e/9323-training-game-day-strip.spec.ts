
import { test, expect } from "./e2e-base.js";
import { corsHeaders, evidenceShotPath, installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_TEAM } from "./fixtures.js";

const gameDays = [31, 32, 33, 34, 35];
const date = "2026-12-05";
const squad = [
  ["ada", "Ada", "Pedersen"],
  ["kenji", "Kenji", "Mori"],
  ["senior", "Erik", "Lund"],
  ["settled", "Ingrid", "Berg"],
].map(([id, firstname, lastname]) => ({ ...RIDERS[0], id, firstname, lastname, team_id: TEST_TEAM.id }));
const plans = Object.fromEntries(squad.map(({ id }) => [id, {
  focus: id === "senior" ? "cobbled_sectors" : "tempo", intensity: id === "senior" ? "hard" : "normal",
}]));
const condition = Object.fromEntries(squad.map(({ id }) => [id, {
  form: 62, fatigue: 42, risk: 0, injured_until: id === "kenji" ? date : null,
  injury_race_days_left: id === "kenji" ? 2 : null,
}]));
const adaRace = { raceId: "race-up-1", name: "Forårsløbet", stageNumber: 1 };
const erikRace = { raceId: "race-live-1", name: "Byrunden", stageNumber: 3 };
const racingToday = { ada: { race: adaRace.name }, senior: { race: erikRace.name } };
const weekRaces = [adaRace, erikRace].map(({ raceId, name, stageNumber }) => ({
  raceId, name, kind: "stage", stages: [stageNumber], ownRiders: 1,
}));
const forecast = {
  available: true, settled: false, tickDate: date, gameDays,
  riders: {
    ada: { fatigue: 42, band: "ok", raceSlots: [0], raceStages: { 0: { raceId: adaRace.raceId, stageNumber: adaRace.stageNumber } },
      dateOverride: { session: "rest", outcome: "race", some: true } },
    kenji: { fatigue: 42, band: "ok", raceSlots: [], injuredSlots: [0, 1] },
    senior: { fatigue: 42, band: "ok", raceSlots: [2], raceStages: { 2: { raceId: erikRace.raceId, stageNumber: erikRace.stageNumber } } },
    settled: { fatigue: 42, band: "ok", raceSlots: [] },
  },
};
const todayRuns = [35, 31, 34, 32, 33].map((gameDay) => ({
  tick_date: date, game_day: gameDay, created_at: `${date}T10:00:00Z`,
  report: { date_game_days: gameDays, riders: [{ rider_id: "settled", focus: "sprint", intensity: "hard" }] },
}));

for (const r5 of [false, true]) {
  test(`#9323 displays the recorded passes, stages and injury fields in the ${r5 ? "R5" : "classic"} view`, async ({ page, isMobile }) => {
    await stabilizePage(page);
    await page.clock.setFixedTime(new Date(`${date}T12:00:00Z`));
    await installNetworkMocks(page);
    await page.route("**/api/feature-flags", (route) => json(route, { flags: {
      training_page_r5: r5, training_program_cells: true, training_day_override_8592: true, training_catalog_v3: true,
    } }));
    await page.route("**/rest/v1/riders**", (route) => route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, squad));
    await page.route("**/api/training/me**", (route) => json(route, {
      enabled: true, betaTester: true, mobileTable: true, teamId: TEST_TEAM.id, plans, condition, todayRuns,
      progress: {}, capped: {}, trainability: {}, riderWeekPlans: {}, racingToday,
    }));
    let allInjured = false;
    await page.route("**/api/training/programs**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/forecast")) return json(route, allInjured ? {
        ...forecast,
        riders: { ...forecast.riders, kenji: { ...forecast.riders.kenji, injuredSlots: [0, 1, 2, 3, 4] } },
      } : forecast);
      if (path.endsWith("/forecast/week")) return json(route, {
        available: true, tickDate: date, days: [
          { date, weekday: "sat", available: true, races: weekRaces, today: { riders: forecast.riders } },
          { date: "2026-12-06", weekday: "sun", available: true, races: [] },
        ],
      });
      return json(route, { enabled: true, cellsEnabled: true, catalog: [], assigned: {}, seeds: {} });
    });
    const width = isMobile ? 390 : 1440;
    await page.setViewportSize({ width, height: isMobile ? 1640 : 1040 });
    await login(page);
    await page.goto("/training");
    const strip = (name: string) => page.getByTestId("training-game-day-strip").filter({ visible: true }).and(page.getByRole("list", { name }));
    await expect(strip("Ingrid Berg")).toBeVisible();

    if (r5) {
      await expect(page.getByText("2 kører løb", { exact: true })).toBeVisible();
      await expect(page.getByTestId("r5-day-override-outcome").filter({ hasText: "Ada Pedersen" }))
        .toContainText("Løb i nogle felter");
    }
    const evidence = process.env.CZ_9323_EVIDENCE;
    if (r5 && (evidence === "before" || evidence === "after")) {
      await page.screenshot({ path: evidenceShotPath(`pr-screens/9248/${evidence}-${width}.png`), fullPage: true, animations: "disabled", scale: "css" });
    }
    await expect(strip("Ingrid Berg").getByText("Sprint", { exact: true })).toHaveCount(5);
    await expect(strip("Ingrid Berg").getByText("Tempo", { exact: true })).toHaveCount(0);
    await expect(strip("Kenji Mori").getByText("Skadet", { exact: true })).toHaveCount(2);
    await expect(strip("Kenji Mori").getByText("Tempo", { exact: true })).toHaveCount(3);
    await expect(strip("Erik Lund").getByText("Brostenssektorer", { exact: true })).toHaveCount(4);
    await expect(strip("Erik Lund").getByRole("link", { name: "Etape 3" })).toHaveText("Etape 3");
    await expect(strip("Ada Pedersen").getByRole("link", { name: "Etape 1" })).toHaveText("Etape 1");
    await expect(strip("Ada Pedersen").getByText("Hvile", { exact: true })).toHaveCount(4);

    if (r5 && !isMobile) {
      allInjured = true;
      await page.reload();
      await expect(strip("Kenji Mori").getByText("Skadet", { exact: true })).toHaveCount(5);
      const kenji = page.getByTestId("r5-row").filter({ hasText: "Kenji Mori" });
      await expect(kenji.getByText("Skadet", { exact: true })).toBeVisible();
      await expect(kenji.getByText("Løb", { exact: true })).toHaveCount(0);
      await expect(kenji.getByTestId("r5-row-training")).toHaveCount(0);
    }
  });
}
