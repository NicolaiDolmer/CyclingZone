// #5485: regression coverage for the overview and selection on the live R5 page.
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, RIDERS } from "./fixtures.js";
import type { Page } from "@playwright/test";

const riders = ["A", "B", "C"].map((lastname, index) => ({
  ...RIDERS[0], id: "rider-5485-" + index, firstname: "Rider", lastname, team_id: TEST_TEAM.id,
}));

async function openToday(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.clock.setFixedTime(new Date("2026-11-23T12:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/riders**", route => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, riders));
  await page.route("**/api/training/me**", route => json(route, {
    enabled: true, betaTester: true, teamId: TEST_TEAM.id,
    plans: {}, progress: {}, capped: {}, trainability: {}, racingToday: {}, riderWeekPlans: {},
    condition: {
      [riders[0].id]: { form: 55, fatigue: 80 },
      [riders[1].id]: { form: 55, fatigue: 30 },
      [riders[2].id]: { form: 55, fatigue: 30 },
    },
  }));
  await page.route("**/api/training/train-now**", route => json(route, {
    enabled: true, available: true, locked: false, settled: false, instant: true,
    tickDate: "2026-11-23", todayRaces: [], shortRaces: [],
  }));
  await login(page);
  await page.goto("/training");
  await expect(page.getByTestId("r5-row")).toHaveCount(riders.length);
}

for (const [width, height] of [[1440, 900], [390, 844], [844, 390]]) {
  test("#5485 R5 overview and main action are in view at " + width + " px", async ({ page }) => {
    await openToday(page, width, height);
    await expect(page.getByTestId("training-primary")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("r5-overview")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("tab")).toHaveText([/^I dag/, "Program", "Udvikling", "Rapport"]);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
}

test("#5485 R5 Select all marks only the filtered riders", async ({ page }) => {
  await openToday(page, 1440, 900);
  const rows = page.getByTestId("r5-row");
  const tired = page.getByTestId("r5-overview").getByRole("button", { name: /1 træt/ });
  await tired.click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Rider A");
  const selectAll = page.getByTestId("r5-table").getByRole("checkbox", { name: "Markér alle", exact: true });
  await selectAll.check();
  await tired.click();
  await expect(rows).toHaveCount(riders.length);
  await expect(rows.filter({ hasText: "Rider A" }).getByRole("checkbox")).toBeChecked();
  for (const name of ["Rider B", "Rider C"]) {
    await expect(rows.filter({ hasText: name }).getByRole("checkbox")).not.toBeChecked();
  }
});
