// #6523 — Today-fanen: saet dagen for flere ryttere paa een gang. Linjen er
// altid synlig (kontakten training_bulk_day er fjernet, krav 5).
//
// Guarden holder paa det rettelsen LOVER:
//   1) Linjen "Set today's day for ..." er ALTID synlig. Intet markeret
//      = "All N riders"; markering = "N selected". Apply bruger samme bulk-sti
//      (POST /api/training/bulk) med de rigtige ryttere.
//   2) Group by type: "Set for group" paa hver gruppe-overskrift.
//   3) Today-overskriften har en kort forklaring; kolonnen BLIVER.
// Testene saetter selv viewport, saa alle tre Playwright-projekter koerer dem.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, RIDERS, evidenceShotPath } from "./fixtures.js";

const base = RIDERS.find((r: { id: string }) => r.id === "rider-1");
if (!base) throw new Error("fixtures.js: rider-1 mangler i RIDERS");
const FIRST = ["Mathias", "Tom", "Luca", "Rafael", "Viktor", "Antoine"];
const LAST = ["Sørensen", "Van Aerde", "Colombo", "Duran", "Lindqvist", "Fabre"];
const TYPES = ["sprinter", "sprinter", "climber", "climber", "climber", "sprinter"];
const SQUAD = FIRST.map((firstname, i) => ({
  ...base,
  id: `rider-6523-${i}`,
  firstname,
  lastname: LAST[i],
  primary_type: TYPES[i],
  team_id: TEST_TEAM.id,
  is_academy: false,
}));

function trainingMe() {
  const plans: Record<string, { focus: string; intensity: string }> = {};
  const condition: Record<string, { form: number; fatigue: number; injured_until: null; risk: number }> = {};
  for (const [i, rider] of SQUAD.entries()) {
    plans[rider.id] = { focus: "tempo", intensity: "normal" };
    condition[rider.id] = { form: 60, fatigue: 20 + i * 10, injured_until: null, risk: 0 };
  }
  return {
    enabled: true,
    betaTester: true,
    mobileTable: true,
    teamId: TEST_TEAM.id,
    slots: { total: null, used: SQUAD.length, remaining: null },
    focuses: ["tempo", "endurance"],
    intensities: ["easy", "normal", "hard", "rest"],
    plans,
    condition,
    progress: {},
    capped: {},
    trainability: {},
    smartDefaultFocus: {},
    weekPlan: null,
    riderWeekPlans: {},
    todayRun: null,
  };
}

function preflight(route: Route) {
  const request = route.request();
  if (request.method() === "OPTIONS") {
    route.fulfill({ status: 204, headers: corsHeaders(request) });
    return true;
  }
  return false;
}

type BulkBody = { riderIds: string[]; dayType: string; session: string | null };

async function openTraining(page: Page, { width = 1440, height = 900 }: { width?: number; height?: number } = {}) {
  const bulkPosts: BulkBody[] = [];
  const me = trainingMe();
  await page.setViewportSize({ width, height });
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/riders**", (route: Route) => (preflight(route) ? undefined : json(route, SQUAD)));
  await page.route("**/rest/v1/training_day_runs**", (route: Route) => (preflight(route) ? undefined : json(route, [])));
  await page.route("**/api/training/me**", (route: Route) => (preflight(route) ? undefined : json(route, me)));
  await page.route("**/api/training/programs/forecast**", (route: Route) =>
    preflight(route) ? undefined : json(route, { available: false }));
  await page.route("**/api/training/programs", (route: Route) =>
    preflight(route) ? undefined : json(route, { enabled: false, cellsEnabled: false, seeds: {}, catalog: [], assigned: {} }));
  await page.route("**/api/training/bulk", (route: Route) => {
    if (preflight(route)) return;
    const body = route.request().postDataJSON() as BulkBody;
    bulkPosts.push(body);
    const plans = { ...me.plans } as Record<string, unknown>;
    for (const id of body.riderIds) plans[id] = { focus: body.session ?? "rest", intensity: "easy" };
    return json(route, { applied: body.riderIds.length, plans, slots: me.slots, skipped: {} });
  });
  await login(page);
  await page.addInitScript(() => window.localStorage.setItem("cz_lang", "en"));
  await page.goto("/training");
  await page.getByTestId("r5-overview").waitFor();
  return bulkPosts;
}

const rows = (page: Page) => page.getByTestId("r5-row");
const rest = (page: Page) => page.getByTestId("r5-team-effort").getByRole("button", { name: "Rest", exact: true });

test("R5 bulk applies rest to the whole team when nobody is selected", async ({ page }) => {
  const posts = await openTraining(page);
  await expect(rows(page)).toHaveCount(SQUAD.length);
  await expect(page.getByTestId("r5-team-scope")).toHaveText("Whole team today");
  expect(posts).toHaveLength(0);

  await rest(page).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0].dayType).toBe("rest");
  expect([...posts[0].riderIds].sort()).toEqual(SQUAD.map((r) => r.id).sort());
  await expect(page.getByTestId("r5-team-line").getByRole("status")).toContainText(String(SQUAD.length));
});

test("R5 bulk applies rest to the selected riders only", async ({ page }) => {
  const posts = await openTraining(page);
  await rows(page).nth(0).getByRole("checkbox").check();
  await rows(page).nth(2).getByRole("checkbox").check();
  await expect(page.getByTestId("r5-team-scope")).toHaveText("2 selected today");
  await expect(page.getByTestId("r5-team-line").getByRole("button", { name: "Clear" })).toBeVisible();

  await rest(page).click();
  await expect.poll(() => posts.length).toBe(1);
  expect([...posts[0].riderIds].sort()).toEqual([SQUAD[0].id, SQUAD[2].id].sort());
});

test("R5 Group by type applies rest to one group", async ({ page }) => {
  const posts = await openTraining(page);
  await page.getByRole("button", { name: "Group by type" }).click();
  const groupEffort = page.getByTestId("r5-group-effort");
  await expect(groupEffort).toHaveCount(2);

  await groupEffort.first().getByRole("button", { name: "Rest", exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0].dayType).toBe("rest");
  expect(posts[0].riderIds).toHaveLength(3);
  const types = new Set(posts[0].riderIds.map(id => SQUAD.find(rider => rider.id === id)?.primary_type));
  expect(types.size).toBe(1);
  await page.screenshot({ path: evidenceShotPath("pr-screens/6523/after-1440-group.png") });
});

test("R5 bulk is available on a phone without a desktop table", async ({ page }) => {
  await openTraining(page, { width: 390, height: 844 });
  await expect(page.getByTestId("r5-table")).toHaveCount(0);
  await expect(page.getByTestId("r5-mobile-tools")).toBeVisible();
  await expect(rest(page)).toBeEnabled();
  await page.screenshot({ path: evidenceShotPath("pr-screens/6523/after-390-on.png") });
});
