import { test, expect } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const RACE_NAME = "Zandvoort Classic";
const OTHER_POOL = Array.from({ length: 1_000 }, (_, index) => ({
  id: "other-" + index,
  name: "Archive race " + index,
  league_division_id: 3,
  status: "completed",
  season: { number: 5 },
}));
const OWN_RACE = {
  id: "own-race",
  name: RACE_NAME,
  league_division_id: 2,
  status: "completed",
  race_type: "single",
  date_text: "30/11",
  results: [{ id: "result-1" }],
  season: { number: 6 },
};

test("completed results include a race past the PostgREST row cap", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-01T10:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/**", (route) => {
    const url = new URL(route.request().url());
    const select = url.searchParams.get("select");
    if (route.request().method() !== "GET") return route.fallback();
    if (url.pathname.endsWith("/teams") && select === "league_division_id") {
      return json(route, { league_division_id: 2 });
    }
    if (!url.pathname.endsWith("/races") || !select?.includes("results:race_results(id)") || !select.startsWith("*,")) {
      return route.fallback();
    }
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 1_000), 1_000);
    return json(route, [...OTHER_POOL, OWN_RACE].slice(offset, offset + limit));
  });
  await login(page);
  const completedResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/races") &&
      url.searchParams.get("select")?.startsWith("*,") === true &&
      url.searchParams.get("select")?.includes("results:race_results(id)") === true;
  });
  await page.goto("/resultater?tab=latest");
  await completedResponse;

  const race = page.getByText(RACE_NAME, { exact: true });
  const evidence = process.env.CZ_8926_EVIDENCE;
  const more = page.getByRole("heading", { name: "Mere under Resultater", exact: true });
  if (evidence === "before") {
    await expect(race).toHaveCount(0, { timeout: 1_000 });
    await expect(more).toBeVisible();
  } else {
    await expect(race).toBeVisible();
  }
  if (evidence) {
    await more.scrollIntoViewIfNeeded();
    if (evidence === "after") await race.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: evidenceShotPath("pr-screens/8926/" + evidence + "-" + testInfo.project.name + ".png"),
    });
  }
});
