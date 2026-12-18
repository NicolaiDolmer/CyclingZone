import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json, corsHeaders } from "./fixtures.js";
import { RIDERS, TEST_TEAM } from "../../src/preview/seedData.js";

// #9056 / #8389: rytterprofilen henter først træningshistorikken, når fanen Træning
// eller Udvikling åbnes. Udvikling-fanen ventede ikke på svaret og viste imens
// "ingen træning registreret" og en tom "Seneste"-kolonne: forkert information.
// Fanen skal vise sin egen indlæsning for de dele, og en fejl som en fejl.
const own = RIDERS.filter(rider => rider.team_id === TEST_TEAM.id);
const ada = own.find(rider => rider.id === "rider-1")!;

function trainingRun(date: string, gain: boolean) {
  return {
    id: `${date}-0`, tick_date: date, season_id: "season-e2e", squad: "senior", game_day: 0,
    executed_by: "cron", bonus_applied: false, created_at: `${date}T05:00:00Z`,
    report: { riders: own.map(rider => ({
      rider_id: rider.id, name: `${rider.firstname} ${rider.lastname}`, game_day: 0,
      focus: "sprint", intensity: "normal", race_day: false, status: "normal",
      gains: gain ? { sprint: 1 } : {}, gains_detail: gain ? { sprint: { from: 54, to: 55 } } : {},
      form: 52, fatigue: 11, fatigue_delta: 0, injured: false,
    })) },
  };
}
const RUNS = [trainingRun("2026-05-05", true), trainingRun("2026-05-04", true), trainingRun("2026-05-03", false)];

const NO_TRAINING = /ingen træning registreret|no training recorded/i;
const GAIN_NOTE = /fremgang på 2 af de seneste 30 dage|gains on 2 of the last 30 days/i;
const LOG_TITLE = /^(Udviklingslog|Development log)$/;

// Svaret på historikken styres af testen: `respond` vælger hvad næste kald får.
async function setup(page: import("@playwright/test").Page, respond: () => Promise<"ok" | "fail">) {
  await page.clock.install({ time: new Date("2026-05-06T10:00:00Z") });
  await installNetworkMocks(page);
  const handler = async (route: import("@playwright/test").Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if ((await respond()) === "fail") {
      return route.fulfill({ status: 500, headers: corsHeaders(request), contentType: "application/json", body: JSON.stringify({ message: "boom" }) });
    }
    return json(route, RUNS);
  };
  await page.route("**/rest/v1/training_day_runs**", handler);
  await page.route("**/rest/v1/rpc/training_history_runs**", handler);
  await stabilizePage(page);
  await login(page);
}

function logCard(page: import("@playwright/test").Page) {
  return page.locator("div.bg-cz-card").filter({ has: page.getByRole("heading", { name: LOG_TITLE }) });
}

test("#9056: the Development tab shows loading, not 'no training', while the history is fetched", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "one browser is enough for a state test");
  let release: (value: "ok") => void = () => {};
  const gate = new Promise<"ok">(resolve => { release = resolve; });
  await setup(page, () => gate);

  await page.goto(`/riders/${ada.id}?tab=development`);
  const card = logCard(page);
  await expect(card).toBeVisible();
  // Mens svaret er undervejs: indlæsning, og aldrig en påstand om ingen træning.
  await expect(card.getByRole("status")).toBeVisible();
  await expect(card.getByText(NO_TRAINING)).toHaveCount(0);

  release("ok");
  await expect(card.getByText(GAIN_NOTE)).toBeVisible();
  await expect(card.getByRole("status")).toHaveCount(0);
});

test("#9056: a failed history is an error with a retry, not 'no training'", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "one browser is enough for a state test");
  let mode: "ok" | "fail" = "fail";
  await setup(page, async () => mode);

  await page.goto(`/riders/${ada.id}?tab=development`);
  const card = logCard(page);
  await expect(card).toBeVisible();
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(card.getByText(NO_TRAINING)).toHaveCount(0);

  mode = "ok";
  await card.getByRole("button", { name: /Prøv igen|Try again/ }).click();
  await expect(card.getByText(GAIN_NOTE)).toBeVisible();
});
