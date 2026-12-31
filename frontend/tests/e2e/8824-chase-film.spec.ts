// Fiktiv etape. Ingen genafspilning af den historiske prøve i billederne.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage, TEST_TEAM } from "./fixtures.js";
import { buildRaceStory } from "../../../backend/lib/raceStory.js";

const race = {
  id: "race-e2e-8824", name: "Tour of Windmere", race_type: "stage_race", race_class: "Class2",
  stages: 2, stages_completed: 1, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 },
};
const results = ["Vale", "Orris", "Miro", "Sorel", "Ashby", "North", "Brook"].map((lastname, i) => {
  const id = "r" + i;
  const team = { id: i === 5 ? TEST_TEAM.id : "alias-" + i, name: "Team " + "ABCDEFG"[i] };
  return {
    id: "result-" + id, rider_id: id, rider_name: lastname, rider: { id, lastname, team },
    team_id: team.id, team_name: team.name, stage_number: 1, result_type: "stage", rank: i + 1,
    finish_time: i ? "+0:20" : "3:00:00",
  };
});
const riders = results.map((r) => r.rider_id);
const start = { type: "stage_start", km: 0, params: { exact_km: 0, exact_time: 0, distance_km: 100, field_count: riders.length, profile_type: "hilly" } };
const finish = { type: "finish", km: 100, params: { exact_km: 100, exact_time: 10800, win_type: "solo_win", top: riders.map((rider_id, i) => ({ rider_id, rank: i + 1, gap: i ? 20 : 0 })) } };
const update = (km: number, time: number, gap: number) => [
  { type: "gap_update", km, params: { exact_km: km, exact_time: time, group_id: "breakaway-0", gap_seconds: 0 } },
  { type: "gap_update", km, params: { exact_km: km, exact_time: time + 12, group_id: "target", gap_seconds: 12 } },
  { type: "gap_update", km, params: { exact_km: km, exact_time: time + 12 + gap, group_id: "chase-1", gap_seconds: 12 + gap } },
  { type: "gap_update", km, params: { exact_km: km, exact_time: time + 55, group_id: "peloton-0", gap_seconds: 55 } },
];
const turn = (km: number, from: number, to: number) => ({
  type: "valley_chase_8824", km, params: { exact_km: km, rider_ids: ["r5", "r3"], role: "chase", group_id: "chase-1",
    reference_group_id: "target", group_size: 3, from_gap_seconds: from, to_gap_seconds: to, front_gap_seconds: 12 + to },
});
const events = [
  start,
  { type: "breakaway_formed", km: 24, params: { exact_km: 24, exact_time: 2520, group_id: "breakaway-0", rider_ids: ["r0"] } },
  { type: "peloton_splits", km: 30, params: { exact_km: 30, exact_time: 3200, source_group_id: "peloton-0",
      group_id: "target", cause: "attack", gap_seconds: -20, rider_ids: ["r1", "r4"] } },
  { type: "peloton_splits", km: 34, params: { exact_km: 34, exact_time: 3600, source_group_id: "peloton-0",
      group_id: "chase-1", cause: "attack", gap_seconds: -10, rider_ids: ["r2", "r3", "r5"] } },
  ...update(40, 4400, 30),
  { type: "gc_reaction", km: 41, params: { exact_km: 41, status: "started", reason: "leader_at_risk", team_id: "alias-2",
    protected_rider_id: "r2", rider_ids: ["r0"], chase_report: true } },
  ...update(52, 5580, 18.5), turn(52,30,18.5),
  ...update(64, 6820, 29),
  { type: "valley_chase_8824", km: 64, params: { exact_km: 64, rider_ids: ["r1"], group_id: "target", role: "defend" } },
  turn(64,18.5,29),
  ...update(66, 7050, 29), turn(66,29,29),
  { type: "valley_chase_8824", km: 68, params: { exact_km: 68, rider_ids: ["r5"], group_id: "chase-1", role: "chase" } },
  finish,
];

async function openFilm(page: Page, theme: "light" | "dark", log: Array<{ type: string; km: number; params: object }> = events, attackStory = false, ownTime = false) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  const story = buildRaceStory({ events: log, timelineVersion: 2, results, startlist: riders });
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, attack_story_8045: attackStory, film_own_time_6350: ownTime } }));
  await page.route("**/rest/v1/races**", (route) => json(route,
    route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute(results));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2].map((stage_number) => ({
    stage_number, profile_type: "hilly", distance_km: 100, elevation_gain_m: 1500,
    elevation_profile: { v: 1, step_km: 5, h: [180, 236, 320, 220, 280, 430, 496, 540, 402, 320, 375, 287, 274, 365, 233, 345, 320, 610, 840, 1220, 1480] },
    climbs: [{ name: "Elder Pass", category: "3", crest_km: 25, length_km: 5, avg_gradient: 5.2, summit_finish: false }],
    sprints: [], sectors: [],
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route("**/api/races/*/timeline**", (route) => json(route, { timeline_version: 2, events: log, story, created_at: "2026-11-30T16:00:00Z" }));
  await page.route("**/api/races/*/stage-roles**", (route) => json(route, { riders: [], overrides: [] }));
  await page.route("**/api/races/*/team-orders**", (route) => json(route, { orders: [] }));
  await login(page);
  await page.evaluate((mode) => {
    sessionStorage.setItem("e2e_lang", "en");
    localStorage.setItem("cz-theme", mode);
  }, theme);
  await page.goto("/races/" + race.id + "?stage=1&tab=stage");
  const slider = page.locator("[data-film-surface] input[type=range]");
  await expect(slider).toBeVisible();
  return slider;
}

async function shot(page: Page, project: string, name: string) {
  if (process.env.CZ_8824_SHOTS !== "1" || project === "mobile-webkit") return;
  await page.evaluate(() => document.fonts.ready);
  const viewport = page.viewportSize();
  if (viewport) await page.setViewportSize({ width: viewport.width, height: 1900 });
  const surface = page.locator("[data-film-surface]").locator("xpath=../..");
  await surface.evaluate(el => el.scrollIntoView({ block: "center" }));
  await surface.screenshot({path: evidenceShotPath("pr-screens/8824/" + project + "-" + name + ".png"), scale: "css"});
  if (viewport) await page.setViewportSize(viewport);
}

for (const theme of ["light", "dark"] as const) {
  test("#8824 and #9252: follow the chase and rewind · " + theme, async ({page}, info) => {
    const slider = await openFilm(page, theme);
    const gc = page.locator('[data-film-line="turn-reaction"]');
    const chase = page.locator('[data-film-line="turn-chase"]');
    const defend = page.locator('[data-film-line="turn-defend"]');
    const summary = page.locator("[data-film-turns] summary");
    await slider.fill("40");
    await expect(gc).toHaveCount(0);
    await slider.fill("51.5");
    await expect(gc).toContainText("Miro");
    await expect(gc).toContainText("Vale");
    await expect(gc).not.toContainText("North");
    await expect(chase).toHaveCount(0);
    await slider.fill("52");
    await expect(chase).toContainText("North, Sorel");
    await expect(chase).toContainText("30″ to 18.5″");
    await expect(defend).toHaveCount(0);
    await expect(summary).toHaveCount(1);
    await expect(summary).toContainText("+0:30.5");
    await summary.press("Enter");
    await expect(page.locator("[data-film-turns]")).toContainText("30.5″ to the leading group");
    await page.mouse.move(0, 0);
    await shot(page, info.project.name, "closing-" + theme);
    await slider.fill("64");
    await expect(chase).toHaveCount(2);
    await expect(chase.last()).toContainText("18.5″ to 29″");
    await expect(defend).toContainText("Orris");
    await summary.click();
    await expect(page.locator("[data-film-turns]")).toContainText("41″ to the leading group");
    await shot(page, info.project.name, "opening-" + theme);
    await slider.fill("66");
    await expect(chase.last()).toContainText("The gap to the nearest group ahead holds steady at 29″.");
    await slider.fill("68");
    await expect(chase.last()).toContainText("North has taken");
    await expect(chase.last()).not.toContainText("gap");
    await expect(summary).toHaveCount(0);
    await chase.first().getByRole("button").click();
    await expect(slider).toHaveValue("52");
    await expect(chase).toHaveCount(1);
    await expect(defend).toHaveCount(0);
    await slider.fill("40");
    await expect(page.locator('[data-film-line^="turn-"],[data-film-turns]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const attackStory of [false, true]) {
  test("#8824: earlier turn hides later evidence at the same kilometre · attacks " + attackStory, async ({ page }) => {
    const timed = events.map(e => e.km === 64 && e.type === "valley_chase_8824"
      ? { ...e, params: { ...e.params, known_time: "role" in e.params && e.params.role === "defend" ? 6832 : 6861 } }
      : e);
    const lateAttack = { type: "attack_story", km: 64, params: { phase: "started", rider_id: "r6",
      group_id: "solo-6", reference_group_id: "peloton-0", exact_km: 64, exact_time: 6875 } };
    const slider = await openFilm(page, "light", [...timed.filter(e => e.km <= 64), lateAttack, ...timed.filter(e => e.km > 64)], attackStory);
    const attempt = page.locator('[data-film-line="attack-story-started"]').filter({ hasText: "Brook" });
    if (attackStory) {
      await slider.fill("64");
      await expect(attempt).toHaveCount(1);
    }
    const chase = page.locator('[data-film-line="turn-chase"]');
    const defend = page.locator('[data-film-line="turn-defend"]');
    await slider.fill("64");
    await expect(chase).toHaveCount(2);
    await expect(page.locator("[data-film-turns] summary")).toContainText("+0:41");
    await defend.getByRole("button").click();
    await expect(slider).toHaveValue("64");
    await expect(defend).toContainText("Orris");
    await expect(attempt).toHaveCount(0);
    await expect(chase).toHaveCount(1);
    await expect(page.locator("[data-film-turns]")).toHaveCount(0);
    await expect(page.locator("[data-film-surface]")).not.toContainText("+0:41");
    await slider.fill("63");
    await slider.fill("64");
    await expect(chase).toHaveCount(2);
    await expect(page.locator("[data-film-turns] summary")).toContainText("+0:41");
  });
}

test("#8824: no additions in old logs", async ({ page }, info) => {
  const prior = events.filter(e => e.type !== "valley_chase_8824").map(e =>
    e.type === "gc_reaction" ? { ...e, params: { ...e.params, chase_report: undefined } } : e);
  const slider = await openFilm(page, "light", prior);
  await slider.fill("64");
  await shot(page, info.project.name, "before-light");
  await slider.fill("100");
  await expect(page.locator('[data-film-line^="turn-"],[data-film-turns]')).toHaveCount(0);
});

test("#8824 and #6350: on the group's own time a turn waits until the helpers have passed", async ({ page }) => {
  const timed = events.map(e => e.km === 52 && e.type === "valley_chase_8824" ? { ...e, params: { ...e.params, known_time: 5610.5 } } : e);
  const slider = await openFilm(page, "light", timed, true, true);
  const chase = page.locator('[data-film-line="turn-chase"]');
  await slider.fill("52");
  await expect(slider).toHaveValue("52");
  await expect(chase).toHaveCount(0); // fronten er forbi, jagtgruppen er 30,5 sekunder bagefter
  await slider.fill("53");
  await expect(chase).toHaveCount(1);
  await expect(chase).toContainText("North, Sorel");
  await chase.getByRole("button").click();
  await expect(page.locator('li[aria-current="true"]'), "the group the turn is about is marked in the list").toHaveCount(1);
  await slider.fill("51");
  await expect(chase).toHaveCount(0);
});
