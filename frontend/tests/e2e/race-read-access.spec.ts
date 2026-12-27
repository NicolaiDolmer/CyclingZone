// Løbsfilmen med præcis det svar, serveren sender manageren, og rytterkortet fra startlisten.
// At siderne kun beder databasen om de åbne felter, vogter e2e-base.js i alle browserprøver.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, json, login, raceResultsRoute, stabilizePage, TEST_TEAM } from "./fixtures.js";
import { OWN_TEAM_ID, SPLIT_RIDERS, SPLIT_TIMELINE } from "./6080-split-stage.fixture.js";
import { ownDayFormEvents } from "../../../backend/lib/dayFormVisibility7725.js";
import { buildRaceStory } from "../../../backend/lib/raceStory.js";
import { withEventPlaces } from "../../../backend/lib/raceTimeline.js";

const RACE = {
  id: "race-access", name: "Access E2E Tour", race_type: "stage_race", race_class: "TourFrance", stages: 1, stages_completed: 1,
  edition_year: 2026, status: "completed", season: { id: "season-access", number: 1 }, pool_race: null,
};
const teamOf = (r: { teamId: string }) => (r.teamId === OWN_TEAM_ID ? { id: TEST_TEAM.id, name: "Hold A" } : { id: "team-b", name: "Hold B" });
const own = SPLIT_RIDERS.filter((r) => r.teamId === OWN_TEAM_ID);
const rival = SPLIT_RIDERS.find((r) => r.teamId !== OWN_TEAM_ID)!;
const riderOf = (r: (typeof SPLIT_RIDERS)[number]) => ({ id: r.id, firstname: r.firstname, lastname: r.lastname, nationality_code: r.nationality_code, team_id: teamOf(r).id });

const STORED = [...SPLIT_TIMELINE.events,
  { km: 60, type: "stage_plan_leg", params: { rider_id: own[0].id, leg: 1, task: "ride_in", reason: "dropped" } },
  { km: 60, type: "stage_plan_leg", params: { rider_id: rival.id, leg: 1, task: "attack", reason: "missed_break" } },
  { km: 70, type: "own_riders_ahead", params: { team_id: "team-b", group_id: "g", rider_ids: [rival.id], reason: "chase_order" } },
].sort((a, b) => a.km - b.km);

const PANEL = '[data-race-page-version="v6"] [role="tabpanel"]';

/** `stored` = det gemte, som siden viste det foer. Ellers praecis det, serveren sender manageren. */
async function open(page: Page, tab: string, stored = false, again = false) {
  const rows = { data: own.map((r) => ({ rider_id: r.id })), error: null };
  const chain: Record<string, unknown> = { then: (done: (v: unknown) => void) => done(rows) };
  for (const step of ["select", "eq", "limit"]) chain[step] = () => chain;
  const sent = await ownDayFormEvents({ from: () => chain }, { events: STORED, raceId: RACE.id, stageNumber: 1, teamId: TEST_TEAM.id });
  expect(JSON.stringify(sent)).not.toMatch(/missed_break|chase_order/);
  const events = withEventPlaces(stored ? STORED : sent);
  const story = buildRaceStory({ events, timelineVersion: 2, results: SPLIT_RIDERS.map((r) => ({ rider_id: r.id, rank: r.rank, finish_time: r.finishTime })), startlist: SPLIT_RIDERS.map((r) => r.id) });

  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, rider_hover_card: true } }));
  await page.route("**/rest/v1/races**", (route) => json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? RACE : [RACE]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute(SPLIT_RIDERS.map((r) => ({
    id: `res-${r.id}`, stage_number: 1, result_type: "stage", rank: r.rank, rider_id: r.id, rider_name: `${r.firstname} ${r.lastname}`,
    team_id: teamOf(r).id, team_name: teamOf(r).name, finish_time: r.finishTime, points_earned: 0, prize_money: 0,
    rider: { ...riderOf(r), team: teamOf(r) }, in_breakaway: false, breakaway_caught: false,
  })).sort((a, b) => a.rank - b.rank)));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [{ race_id: RACE.id, stage_number: 1, profile_type: "mountain", distance_km: 170, elevation_gain_m: 3000, elevation_profile: null, climbs: [], sprints: [], sectors: [] }]));
  await page.route("**/rest/v1/riders**", (route) => json(route, SPLIT_RIDERS.map((r) => ({ ...riderOf(r), team: teamOf(r) }))));
  await page.route("**/rest/v1/race_stage_passages**", (route) => json(route, []));
  await page.route("**/rest/v1/race_withdrawals**", (route) => json(route, []));
  await page.route("**/rest/v1/race_entries**", (route) => json(route, SPLIT_RIDERS.map((r) => ({
    race_id: RACE.id, rider_id: r.id, team_id: teamOf(r).id, is_auto_filled: false, rider: riderOf(r), team: teamOf(r), race: RACE,
  }))));
  await page.route("**/api/races/*/timeline**", (route) => json(route, { ...SPLIT_TIMELINE, timeline_version: 2, events, story }));
  await page.route("**/api/races/*/stage-roles**", (route) => json(route, { enabled: true, stages_completed: 1, stage_count: 1, riders: [], overrides: [] }));
  await page.route("**/api/races/*/team-orders**", (route) => json(route, {
    stages: [], stage_count: 1, stages_completed: 1, race_completed: true, default_order: null,
    riders: [{ rider_id: own[0].id, name: `${own[0].firstname} ${own[0].lastname}`, race_role: "helper" }],
    orders: [{ stage_number: 1, riders: [{ rider_id: own[0].id, plan: [{ task: "stay_sheltered" }, { task: "ride_in", from: { at: "dropped" } }] }] }],
  }));
  if (!again) await login(page);
  await page.goto(`/races/${RACE.id}?tab=${tab}&stage=1`);
  await expect(page.locator(PANEL)).toBeVisible();
}

async function filmTexts(page: Page) {
  const slider = page.locator("[data-film-surface] input[type=range]");
  await expect(slider).toBeVisible();
  const texts: string[] = [];
  for (const km of ["61", "71", "165"]) {
    await slider.fill(km);
    texts.push(await page.locator(PANEL).innerText());
  }
  return texts;
}

test("løbsfilmen viser manageren det samme som før", async ({ page }) => {
  await open(page, "stage", true);
  const before = await filmTexts(page);
  expect(new Set(before).size, "filmen skifter med afstanden").toBe(3);
  await open(page, "stage", false, true);
  expect(await filmTexts(page)).toEqual(before);
});

test("taktikken efter løbet viser den egne plan med sit skift, som før", async ({ page }) => {
  const plan = page.locator(PANEL).getByText(/km 60/).filter({ visible: true }).first();
  await open(page, "tactics", true);
  await expect(plan).toBeVisible();
  const before = await page.locator(PANEL).innerText();
  await open(page, "tactics", false, true);
  await expect(plan).toBeVisible();
  expect(await page.locator(PANEL).innerText()).toBe(before);
});

test("startlisten viser begge hold, og rytterkortet åbner", async ({ page, isMobile }) => {
  const asked: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/rest/v1/race_entries")) asked.push(decodeURIComponent(r.url())); });
  await open(page, "start");
  const panel = page.locator(PANEL);
  await expect(panel.getByText("Hold B").filter({ visible: true }).first()).toBeVisible();
  const icon = panel.locator("[data-rider-card-icon]").filter({ visible: true }).first();
  await icon.click();
  await expect(page.getByTestId(isMobile ? "rider-hover-sheet" : "rider-hover-card")).toBeVisible();
  await expect.poll(() => asked.some((url) => url.includes("rider_id=eq."))).toBe(true);
});
