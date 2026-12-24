// #6912 (ejer 23/12, forslag B): under "Jagter vi udbruddet?" siger hvert valg på en bjergetape, hvad det
// gør og koster, men kun når serveren siger, at løbet kører med udbrudsreglerne. Ellers står dagens linjer.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, raceResultsRoute, stabilizePage } from "./fixtures.js";

const RACE = "00000000-0000-4000-8000-000000006912";
const RIDERS = [
  { rider_id: "r1", name: "Ada Pedersen", race_role: "captain", abandoned: false },
  { rider_id: "r2", name: "Rytter To", race_role: "helper", abandoned: false },
];
const TODAY = { Jag: "Ada Pedersen er kaptajn. Holdet kører for at hente udbruddet ind.", "Vurder undervejs": "Reagerer, hvis udbruddet truer Pedersens klassement.", "Overlad det til andre": "Ada Pedersen er kaptajn. Holdet lader det tidlige udbrud gå." };
const RULES = { Jag: "Dine hjælpere kører forrest og henter ind på udbruddet. Det koster dem kræfter, også i morgen.", "Vurder undervejs": "Holdet vurderer selv, hvornår det skal jage for Pedersens klassement og for etapen.", "Overlad det til andre": "Holdet jager aldrig. Dine hjælpere gemmer kræfterne til Pedersen." };

async function expectLines(page: Page, stage: number, mobile: boolean, lines: Record<string, string>) {
  await page.goto(`/races/${RACE}?stage=${stage}&tab=tactics`);
  const panel = page.getByTestId("race-tactics-tab");
  await expect(panel).toBeVisible();
  if (mobile) await panel.getByTestId("tactics-phone-chase-field").filter({ visible: true }).click();
  for (const [name, line] of Object.entries(lines)) {
    if (mobile) {
      await expect(page.getByTestId("tactics-phone-chase-sheet").getByRole("radio", { name: `${name} ${line}`, exact: true })).toBeVisible();
    } else {
      await panel.getByRole("button", { name, exact: true }).click();
      await expect(panel.getByText(line, { exact: true }).filter({ visible: true })).toHaveCount(1); // de andre valgs linjer holder pladsen usynligt
    }
  }
}

// På en mindre computerskærm fylder en af linjerne to rækker. Tabellen må ikke rykke, når valget skifter.
async function expectStill(page: Page) {
  const panel = page.getByTestId("race-tactics-tab");
  for (const width of [1280, 1366, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const tops: number[] = [];
    for (const name of Object.keys(RULES)) {
      await panel.getByRole("button", { name, exact: true }).click();
      await expect(panel.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
      tops.push(await panel.locator("table").first().evaluate((table) => Math.round(table.getBoundingClientRect().top + window.scrollY)));
    }
    expect(new Set(tops).size, `${width}: ${tops}`).toBe(1);
  }
}

test("holdets tre valg forklarer reglerne på bjerg, og kun i et løb der kører med dem", async ({ page }, testInfo) => {
  const mobile = testInfo.project.use.hasTouch === true;
  let rules = true;
  let riders = RIDERS;
  await stabilizePage(page);
  await page.clock.setFixedTime(new Date("2026-12-23T12:00:00Z"));
  await installNetworkMocks(page);
  const race = {
    id: RACE, name: "Eksempel Rundt", race_type: "stage_race", race_class: "OtherWorldTourA", stages: 2, stages_completed: 0,
    edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, engine_rules_revision: "s5_profiles_v3",
  };
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, tactics_ready_7864: true } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute([]));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, ["rolling", "mountain"].map((profile_type, i) => ({
    race_id: RACE, stage_number: i + 1, profile_type, distance_km: 160, elevation_gain_m: 1500, climbs: [], sprints: [], sectors: [],
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  for (const [path, body] of [
    ["stage-roles", () => ({ enabled: true, intention_enabled: true, valid_efforts: ["grupetto", "save", "normal", "protect", "all_out"], stage_count: 2, stages_completed: 0, riders, overrides: [] })],
    ["team-orders", () => ({ stage_count: 2, stages_completed: 0, riders, stage_plan_enabled: true, orders: [], breakaway_hold_6912: rules, stages: [1, 2].map((stage_number) => ({ stage_number, locked: false, scheduled_at: null })) })],
  ] as const) {
    await page.route(`**/api/races/${RACE}/${path}**`, (route) => route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, body()));
  }
  await login(page);
  await page.addInitScript(() => localStorage.setItem("cz_lang", "da"));

  await expectLines(page, 2, mobile, RULES);
  if (!mobile) await expectStill(page);
  await expectLines(page, 1, mobile, TODAY);
  rules = false;
  await expectLines(page, 2, mobile, TODAY);

  // Uden en kaptajn siger siden det stadig under Jag og Overlad.
  rules = true;
  riders = RIDERS.map((rider) => ({ ...rider, race_role: "helper" }));
  const missing = "Ingen kaptajn valgt endnu. Sæt din trup ovenfor.";
  await expectLines(page, 2, mobile, { Jag: missing, "Overlad det til andre": missing });
});
