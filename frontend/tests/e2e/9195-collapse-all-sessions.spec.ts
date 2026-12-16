// #9195: i "Alle pas" skal pilen folde den enkelte rytter sammen og ud igen.
// Standard er stadig aaben, de andre ryttere roeres ikke, og Enkel beholder sin egen tilstand.
// API'et er mocket; navnene er opdigtede.
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, RIDERS, evidenceShotPath } from "./fixtures.js";
import type { Page } from "@playwright/test";

const base = RIDERS.find((r: { id: string }) => r.id === "rider-1");
if (!base) throw new Error("fixtures.js: rider-1 mangler i RIDERS");
const SQUAD = [["Mathias", "Sorensen"], ["Tom", "Van Aerde"], ["Luca", "Colombo"]].map(([firstname, lastname], i) => ({
  ...base, id: `rider-9195-${i}`, firstname, lastname, team_id: TEST_TEAM.id,
  primary_type: ["sprinter", "climber", "rouleur"][i], is_academy: false,
}));

async function openTraining(page: Page, width: number, height: number) {
  await stabilizePage(page);
  await page.clock.setFixedTime(new Date("2026-11-23T12:00:00Z"));
  await installNetworkMocks(page);
  await page.route("**/rest/v1/riders**", (route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, SQUAD));
  await page.route("**/api/training/me**", (route) => route.request().method() === "OPTIONS"
    ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
    : json(route, {
      enabled: true, betaTester: true, mobileTable: true, teamId: TEST_TEAM.id,
      slots: { total: null, used: 0, remaining: null }, focuses: ["threshold", "endurance"],
      intensities: ["easy", "normal", "hard", "rest"], plans: {},
      condition: Object.fromEntries(SQUAD.map((r) => [r.id, { form: 60, fatigue: 30, injured_until: null, risk: 0 }])),
      progress: {}, capped: {}, trainability: {}, smartDefaultFocus: {}, weekPlan: null, riderWeekPlans: {},
      racingToday: {}, todayRun: null,
    }));
  await login(page);
  await page.setViewportSize({ width, height });
  await page.goto("/training");
  await page.getByTestId("r5-row").first().waitFor();
}

const arrow = (page: Page, name: string) => page.getByRole("button", { name: `Pas og detaljer for ${name}`, exact: true });
const view = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

for (const [label, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]] as const) {
  test(`${label}: a rider collapses and reopens in All sessions, and Simple keeps its own state`, async ({ page }, testInfo) => {
    await openTraining(page, width, height);
    const first = arrow(page, "Mathias Sorensen");
    const second = arrow(page, "Tom Van Aerde");
    const third = arrow(page, "Luca Colombo");

    // Enkel: lukket som standard, og pilen aabner kun den ene.
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await second.click();
    await expect(second).toHaveAttribute("aria-expanded", "true");

    // Alle pas: alle er aabne som standard.
    await view(page, "Alle pas").click();
    for (const rider of [first, second, third]) await expect(rider).toHaveAttribute("aria-expanded", "true");

    await first.click();
    await page.screenshot({ path: evidenceShotPath(`pr-screens/9195/${label}-${testInfo.project.name}.png`) });
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await expect(third).toHaveAttribute("aria-expanded", "true");
    await first.click();
    await expect(first).toHaveAttribute("aria-expanded", "true");
    // To lukkede ryttere foer skiftet, saa "alle aabne igen" nedenfor ikke kun maales paa een.
    for (const rider of [first, third]) {
      await rider.click();
      await expect(rider).toHaveAttribute("aria-expanded", "false");
    }

    // Tilbage i Enkel er det kun den rytter, der blev aabnet dér; i Alle pas er alle aabne igen.
    await view(page, "Enkel").click();
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await expect(second).toHaveAttribute("aria-expanded", "true");
    await expect(third).toHaveAttribute("aria-expanded", "false");
    await view(page, "Alle pas").click();
    for (const rider of [first, second, third]) await expect(rider).toHaveAttribute("aria-expanded", "true");
  });
}
