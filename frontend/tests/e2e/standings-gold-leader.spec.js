// #481 PR-3 forward-guard: "gold = the leader" (PF2, variant B).
// The default core-smoke fixture returns an empty season_standings, so the
// standings rows never render — this spec injects a populated division so the
// gold-leader chip + the neutral (non-gold) "you" marker are actually exercised.
// Guards against a regression back to "you = gold" (which made gold mean two things).
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, TEST_TEAM } from "./fixtures.js";

// Six human teams in division 2 (TEST_TEAM's division). RIVAL is the leader;
// TEST_TEAM sits mid-table so the leader chip and the "you" badge land on
// different rows and can be asserted independently.
const DIV = 2;
const TEAMS = [
  { id: "lead-1",       name: "Skybound Racing",    division: DIV, pts: 1240 },
  { id: "rival-2",      name: "Vortex Pro Cycling", division: DIV, pts: 1180 },
  { id: TEST_TEAM.id,   name: TEST_TEAM.name,       division: DIV, pts: 1020 },
  { id: "mid-4",        name: "Crest Continental",  division: DIV, pts: 940 },
  { id: "tail-5",       name: "Granite Riders",     division: DIV, pts: 760 },
  { id: "tail-6",       name: "Hollow Tactics",     division: DIV, pts: 690 },
];

const TEAM_ROWS = TEAMS.map(t => ({ id: t.id, name: t.name, division: t.division }));
const STANDING_ROWS = TEAMS.map(t => ({
  id: `ss-${t.id}`,
  team_id: t.id,
  season_id: "season-e2e",
  total_points: t.pts,
  penalty_points: 0,
  stage_wins: 0,
  podiums: 0,
  team: { id: t.id, name: t.name, division: t.division, is_ai: false },
}));

async function setup(page, theme) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.addInitScript(t => window.localStorage.setItem("cz-theme", t), theme);

  // teams: list query → all six; "mit hold"-opslag (user_id=eq.<uid>) → kun
  // TEST_TEAM.
  //
  // #4869: identificeres via user_id=eq.-filteret i URL'en, IKKE længere kun
  // via Accept-headeren — .maybeSingle() (StandingsPage/Layout skiftede fra
  // .single() i #4869) sender ikke application/vnd.pgrst.object+json, så et
  // rent Accept-baseret tjek ramte aldrig denne gren og lod alle 6 hold falde
  // igennem til postgrest-js's klient-side "1 række"-tjek → PGRST116.
  await page.route("**/rest/v1/teams*", route => {
    const request = route.request();
    const accept = request.headers().accept || "";
    const wantsObject = accept.includes("vnd.pgrst.object");
    if (/user_id=eq\.[^&]+/.test(request.url())) {
      const mine = { ...TEST_TEAM, division: DIV };
      return json(route, wantsObject ? mine : [mine]);
    }
    if (wantsObject) {
      return json(route, { ...TEST_TEAM, division: DIV });
    }
    return json(route, TEAM_ROWS);
  });
  await page.route("**/rest/v1/season_standings*", route => json(route, STANDING_ROWS));

  await login(page);
  await page.goto("/standings");
  await expect(page.getByRole("table")).toBeVisible();
}

test("gold = leader chip on rank 1; you = neutral badge, never gold (#481 PR-3)", async ({ page }) => {
  await setup(page, "dark");

  const rows = page.getByRole("row");
  // Rank 1 (leader) carries the maillot chip; mid-table rows do not.
  const leaderRow = rows.filter({ hasText: "Skybound Racing" });
  await expect(leaderRow.getByText(/^(Leader|Fører)$/)).toBeVisible();

  // TEST_TEAM gets the "you" badge and must NOT carry the leader chip.
  const youRow = rows.filter({ hasText: TEST_TEAM.name });
  await expect(youRow.getByText(/^(You|Dig)$/)).toBeVisible();
  await expect(youRow.getByText(/^(Leader|Fører)$/)).toHaveCount(0);

  // Exactly one leader chip in the whole division table.
  await expect(page.getByText(/^(Leader|Fører)$/)).toHaveCount(1);
});

// #9493: søgningen må ikke flytte et hold op på førstepladsen. Placering og
// fører hører til hele divisionen, ikke til søgeresultatet.
test("searching keeps the real rank and never hands out the leader chip (#9493)", async ({ page }) => {
  await setup(page, "light");

  // På telefon ligger feltet bag søge-ikonet i tabellens titellinje.
  const openSearch = page.getByTestId("standings-search-open");
  if (await openSearch.isVisible()) await openSearch.click();
  const search = page.getByPlaceholder(/search|søg/i).locator("visible=true").first();
  await search.fill("Granite");

  const row = page.getByRole("row").filter({ hasText: "Granite Riders" });
  await expect(row).toBeVisible();
  await expect(page.getByText("Skybound Racing")).toHaveCount(0);
  await expect(row.getByRole("button").first()).toHaveText("5");
  await expect(page.getByText(/^(Leader|Fører)$/)).toHaveCount(0);

  await search.fill("Skybound");
  const leader = page.getByRole("row").filter({ hasText: "Skybound Racing" });
  await expect(leader.getByRole("button").first()).toHaveText("1");
  await expect(leader.getByText(/^(Leader|Fører)$/)).toBeVisible();
});

// #9493: samme regel i Trupstyrke. Holdværdien er vendt om i forhold til point,
// så føreren i stillingen er nr. 6 i trupstyrke.
test("searching squad strength keeps the strength rank (#9493)", async ({ page }) => {
  await setup(page, "light");
  await page.route("**/rest/v1/riders*", route => json(route, TEAMS.map((team, i) => ({
    id: `strength-${i}`, team_id: team.id, firstname: "Rider", lastname: `No${i}`,
    market_value: (i + 1) * 1_000_000, is_u25: false, rider_derived_abilities: {},
  }))));
  await page.goto("/standings?view=strength");

  const row = page.getByRole("row").filter({ hasText: "Skybound Racing" });
  await expect(row.getByRole("button").first()).toHaveText("6");

  const openSearch = page.getByTestId("standings-search-open");
  if (await openSearch.isVisible()) await openSearch.click();
  await page.getByPlaceholder(/search|søg/i).locator("visible=true").first().fill("Skybound");
  await expect(page.getByText("Granite Riders")).toHaveCount(0);
  await expect(row.getByRole("button").first()).toHaveText("6");
});
