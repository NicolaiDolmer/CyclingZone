// #5981: beskeden om en manglende kaptajn skal nævne sprinteren, men kun i løb hvor
// sprinteren må være eneste leder. Andre løb beholder den gamle tekst.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, evidenceShotPath, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const RACE_ID = "00000000-0000-4000-8000-000000005981";
const RACE = {
  id: RACE_ID,
  name: "E2E One-day Race",
  race_type: "single",
  race_class: "ProSeries",
  stages: 1,
  edition_year: 2026,
  status: "scheduled",
  season: { id: "season-e2e", number: 1 },
  pool_race: null,
};
const RIDERS = Array.from({ length: 8 }, (_, i) => ({
  id: `sel-r${i}`,
  name: `Rider ${i + 1}`,
  primaryType: "sprinter",
  secondaryType: null,
  suitability: 72 - i * 3,
  aggression: 48,
  tactics: 40,
  form: 55,
  fatigue: 10,
  injured: false,
}));
const SELECTION = { rider_ids: RIDERS.slice(0, 6).map((r) => r.id), captain_id: null, sprint_captain_id: null, hunter_id: null };

const WITH_SPRINTER = "Vælg en kaptajn eller en sprinter blandt de udtagne ryttere.";
const CAPTAIN_ONLY = "Vælg en kaptajn blandt de udtagne ryttere.";

async function openTeamTab(page: Page, sprintLeaderAllowed: boolean) {
  await stabilizePage(page);
  await page.clock.install({ time: new Date("2026-10-26T12:00:00Z") });
  await installNetworkMocks(page);
  await page.route("**/rest/v1/races**", (route) =>
    json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? RACE : [RACE]));
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, []));
  await page.route(`**/api/races/${RACE_ID}/selection`, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, {
        enabled: true, race: RACE, size: { min: 6, max: 8 }, selection: SELECTION, riders: RIDERS,
        availableCount: RIDERS.length, sprint_leader_allowed: sprintLeaderAllowed,
      }));
  await login(page);
  await page.goto(`/races/${RACE_ID}?tab=team`);
}

for (const [allowed, shown, hidden] of [[true, WITH_SPRINTER, CAPTAIN_ONLY], [false, CAPTAIN_ONLY, WITH_SPRINTER]] as const) {
  test(`beskeden om manglende leder, sprinter alene ${allowed ? "tilladt" : "ikke tilladt"} (#5981)`, async ({ page }) => {
    await openTeamTab(page, allowed);
    const panel = page.getByTestId("race-selection-panel");
    await expect(panel).toBeVisible();
    // Beskeden vises først, når manageren har rørt udtagelsen.
    await panel.getByRole("checkbox", { name: "Rider 7", exact: true }).locator("visible=true").check();

    // Beskeden står to steder: som linje under udtagelsen og som grund ved den spærrede Gem-knap.
    const messages = panel.getByText(shown, { exact: true });
    await expect(messages).toHaveCount(2);
    await expect(messages.nth(0)).toBeVisible();
    await expect(messages.nth(1)).toBeVisible();
    await expect(panel.getByText(hidden, { exact: true })).toHaveCount(0);
    await messages.nth(0).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: evidenceShotPath(`docs/screenshots/5981/captain-text-${allowed ? "sprinter" : "captain"}-${test.info().project.name}.png`) });
  });
}
