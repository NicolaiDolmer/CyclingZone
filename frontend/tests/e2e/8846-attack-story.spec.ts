// Fiktiv etape. Ingen genafspilning af den historiske prøve i billederne.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage, TEST_TEAM, TEST_USER } from "./fixtures.js";
import { buildRaceStory } from "../../../backend/lib/raceStory.js";

const race = {
  id: "race-e2e-8846", name: "Tour of Mistvale", race_type: "stage_race", race_class: "Class2",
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
const attempt = { type: "finale_attack", km: 90, params: { rider_ids: riders.slice(0, 6), exact_km: 82, exact_time: 8610 } };
const start = { type: "stage_start", km: 0, params: { exact_km: 0, exact_time: 0, distance_km: 100, field_count: riders.length, profile_type: "high_mountain" } };
const plan = { type: "stage_plan_leg", km: 80, params: { rider_id: "r6", task: "attack", exact_km: 80 } };
const outcome = { type: "all_out_gain", km: 100, params: { rider_id: "r0", exact_km: 100, exact_time: 10800 } };
const finish = { type: "finish", km: 100, params: { exact_km: 100, exact_time: 10800, win_type: "solo_win", top: riders.map((rider_id, i) => ({ rider_id, rank: i + 1, gap: i ? 20 : 0 })) } };
const events = [
  start, plan,
  { type: "gap_update", km: 80, params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 80, exact_time: 8362.5 } },
  attempt,
  { type: "peloton_splits", km: 90, params: { rider_ids: ["r0"], source_group_id: "peloton-0", group_id: "solo-1", cause: "attack", gap_seconds: -12, exact_km: 84.5, exact_time: 8890 } },
  { type: "gap_update", km: 90, params: { group_id: "solo-1", gap_seconds: 0, exact_km: 90, exact_time: 9600 } },
  { type: "gap_update", km: 90, params: { group_id: "peloton-0", gap_seconds: 12, exact_km: 90, exact_time: 9612 } },
  outcome,
  { type: "gap_update", km: 100, params: { group_id: "peloton-0", gap_seconds: 20, exact_km: 100, exact_time: 10820 } },
  // Som i en rigtig log: målets fordeling siger, hvilken gruppe vinderen kom fra.
  { type: "group_merged", km: 100, params: { group_id: "solo-1", into_group_id: "finale-winner-0", rider_ids: ["r0"], exact_km: 100, exact_time: 10800 } },
  finish,
];

async function openFilm(page: Page, enabled: boolean, theme: "light" | "dark",
  log: Array<{ type: string; km: number; params: object }> = events, route: "original" | "early" | "flat" = "original",
  // Holder svaret paa kontakterne tilbage, efter at siden er aabnet. Siden husker selv sin egen kontakt.
  flagsReady?: Promise<void>, moreFlags: Record<string, boolean> = {}, waitForFilm = true) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  const story = buildRaceStory({ events: log, timelineVersion: 2, results, startlist: riders });
  let loggedIn = false;
  await page.route("**/api/feature-flags", async (route) => {
    if (loggedIn) await flagsReady;
    await json(route, { flags: { race_page_v6: true, attack_story_8045: enabled, ...moreFlags } });
  });
  await page.route("**/rest/v1/races**", (route) => json(route,
    route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute(results));
  await page.route("**/rest/v1/race_stage_profiles**", (request) => json(request, [1, 2].map((stage_number) => ({
    stage_number, profile_type: route === "flat" ? "flat" : "high_mountain", distance_km: 100, elevation_gain_m: route === "flat" ? 75 : 1500,
    elevation_profile: { v: 1, step_km: 5, h: route === "flat"
      ? [40, 45, 50, 42, 38, 40, 42, 48, 46, 40, 42, 52, 48, 46, 42, 40, 45, 49, 50, 48, 44]
      : [180, 236, 320, 220, 280, 430, 496, 540, 402, 320, 375, 287, 274, 365, 233, 345, 320, 610, 840, 1220, 1480] },
    climbs: route === "flat" ? [] : [
      ...(route === "early" ? [{ name: "Windvale Rise", category: "3", crest_km: 35, length_km: 15, avg_gradient: 1.7 }] : []),
      { name: "Mistvale Pass", category: "1", crest_km: 100, length_km: 20, avg_gradient: 5.8, summit_finish: true },
    ],
    sprints: [], sectors: [],
  }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route("**/api/races/*/timeline**", (route) => json(route, { timeline_version: 2, events: log, story, created_at: "2026-11-30T16:00:00Z" }));
  await page.route("**/api/races/*/stage-roles**", (route) => json(route, { riders: [], overrides: [] }));
  await page.route("**/api/races/*/team-orders**", (route) => json(route, { orders: [] }));
  await login(page);
  await page.evaluate(({ mode, userId }) => {
    sessionStorage.setItem("e2e_lang", "en");
    localStorage.setItem("cz-theme", mode);
    localStorage.setItem("cz_race_page_v6_last", JSON.stringify({ userId, on: true }));
  }, { mode: theme, userId: TEST_USER.id });
  loggedIn = true;
  await page.goto("/races/" + race.id + "?stage=1&tab=stage");
  const slider = page.locator("[data-film-surface] input[type=range]");
  if (waitForFilm) await expect(slider).toBeVisible();
  return slider;
}

async function shot(page: Page, project: string, name: string) {
  if (process.env.CZ_8846_SHOTS !== "1" || project === "mobile-webkit") return;
  await page.evaluate(() => document.fonts.ready);
  const surface = project === "mobile-chromium"
    ? page.locator('[aria-label="What happened"]')
    : page.locator("[data-film-surface]").locator("xpath=../..");
  await surface.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await surface.screenshot({ path: evidenceShotPath("pr-screens/8846/" + project + "-" + name + ".png"), scale: "css" });
}

for (const theme of ["light", "dark"] as const) {
  test("#8846: attempts, names and rewind in " + theme, async ({ page }, info) => {
    const slider = await openFilm(page, true, theme);
    const started = page.locator('[data-film-line="attack-story-started"]');
    const away = page.locator('[data-film-line="attack-story-away"]');
    const checkpoint = page.locator('[data-film-line="attack-story-checkpoint"]');
    const held = page.locator('[data-film-line="attack-story-held"]');
    await slider.fill("81.5");
    await expect(started).toHaveCount(0);
    await slider.fill("82");
    await expect(started).toContainText("6 riders attack on Mistvale Pass");
    await expect(started).toContainText("2:23:30");
    await expect(started).toContainText("North");
    await expect(started).toContainText("Team F");
    await expect(started).not.toContainText(/Brook|Sorel|Ashby/);
    await expect(away).toHaveCount(0);
    const groups = page.locator("[data-film-surface]").locator("..").getByText("Leads", { exact: true });
    await expect(groups).toBeVisible();
    const row = started.locator("..");
    const more = row.locator("summary");
    await expect(more).toHaveText("and 2 others");
    await expect(row.getByText("Sorel", { exact: true })).toBeHidden();
    await shot(page, info.project.name, "attempt-" + theme);
    await more.press("Enter");
    await expect(row.getByText("Sorel", { exact: true })).toBeVisible();
    await expect(row.getByText("Ashby", { exact: true })).toBeVisible();
    await expect(slider).toHaveValue("82");
    await slider.fill("90");
    await expect(away).toContainText("Vale");
    await expect(checkpoint).toContainText("12 seconds");
    await expect(held).toHaveCount(0);
    await expect(page.locator('[data-film-line^="climb-attack"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await shot(page, info.project.name, theme);
    await slider.fill("100");
    await expect(held).toContainText("20 seconds");
    await started.click();
    await expect(slider).toHaveValue("82");
    await expect(away).toHaveCount(0);
    await expect(checkpoint).toHaveCount(0);
    await expect(held).toHaveCount(0);
    await slider.fill("80");
    await expect(started).toHaveCount(0);
    await slider.fill("82");
    await expect(groups).toBeVisible();
    await expect(row.getByText("Sorel", { exact: true })).toBeHidden();
  });
}

for (const route of ["early", "flat"] as const) {
  test("#8846: documented attempt, measured gap and reunion on " + route, async ({ page }, info) => {
    const km = route === "early" ? 22 : 92;
    const point = route === "early" ? 35 : 95;
    const slider = await openFilm(page, true, "light", [
      { ...start, params: { ...start.params, profile_type: route === "flat" ? "flat" : "high_mountain" } },
      { type: "attack_story", km: point, params: { phase: "started", rider_id: "r5", group_id: "solo-1",
        reference_group_id: "peloton-0", exact_km: km, exact_time: km * 108 } },
      { type: "gap_update", km: point, params: { group_id: "solo-1", exact_time: point * 108, gap_seconds: 0 } },
      { type: "gap_update", km: point, params: { group_id: "peloton-0", exact_time: point * 108 + 8, gap_seconds: 8 } },
      { type: "group_merged", km: point + 2, params: { group_id: "solo-1", into_group_id: "peloton-0",
        rider_ids: ["r5"], exact_km: point + 2, exact_time: (point + 2) * 108 } },
      finish,
    ], route);
    const started = page.locator('[data-film-line="attack-story-started"]');
    const measured = page.locator(route === "early" ? '[data-film-line="attack-story-held"]' : '[data-film-line="attack-story-checkpoint"]');
    const caught = page.locator('[data-film-line="attack-story-caught"]');
    const groups = page.locator("[data-film-surface]").locator("..").locator(":scope > ul");
    await slider.fill(String(km));
    await expect(started).toContainText(route === "early" ? "North attacks on Windvale Rise" : "North attacks");
    await expect(started).not.toContainText(/Mistvale Pass|final climb/);
    await expect(started).toContainText("Team F");
    await expect(measured).toHaveCount(0);
    await expect(groups).toHaveCount(0);
    await slider.fill(String(point));
    await expect(measured).toContainText("8 seconds");
    await expect(groups).toContainText("North");
    await expect(groups).toContainText("6 riders");
    await expect(caught).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await shot(page, info.project.name, route);
    await slider.fill("100");
    await expect(caught).toHaveCount(1);
    await expect(started).toHaveCount(1);
    await started.click();
    await expect(measured).toHaveCount(0);
    await expect(caught).toHaveCount(0);
    await expect(groups).toHaveCount(0);
    await slider.fill(String(point));
    await expect(measured).toHaveCount(1);
    await expect(groups).toContainText("North");
  });
}

test("#8846: the full report keeps one untimed attempt on rewind and no attack for a retained gap", async ({ page }) => {
  const untimed = { ...attempt, params: { rider_id: "r0", exact_km: 82, exact_time: null } };
  const held = { type: "finale_attack", km: 100, params: { kind: "carried_gap_held", group_id: "g", rider_ids: ["r0"] } };
  const slider = await openFilm(page, true, "light", [start, untimed, held, finish]);
  const rows = page.locator('[aria-label="What happened"] ol > li > button');
  await slider.fill("100");
  await expect(rows.first()).toHaveAttribute("data-film-line", "attack-story-started");
  await expect(rows).toHaveCount(2);
  await slider.fill("82");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Vale");
  await expect(rows).not.toContainText(/\d+:\d+/);
});

test("#8846: jumping to a measured passage rewinds a later catch at that same point", async ({ page }) => {
  const slider = await openFilm(page, true, "light", [
    start,
    { type: "attack_story", km: 81, params: { phase: "started", rider_id: "r0", reference_group_id: "peloton-0",
      group_id: "solo-1", exact_km: 81, exact_time: 400 } },
    { type: "gap_update", km: 90, params: { group_id: "solo-1", exact_time: 500, gap_seconds: 0 } },
    { type: "gap_update", km: 90, params: { group_id: "peloton-0", exact_time: 504, gap_seconds: 4 } },
    { type: "group_merged", km: 90, params: { group_id: "solo-1", into_group_id: "peloton-0",
      rider_ids: ["r0"], exact_km: 90, exact_time: 520 } },
    finish,
  ]);
  const measurement = page.locator('[data-film-line="attack-story-checkpoint"]');
  const caught = page.locator('[data-film-line="attack-story-caught"]');
  await slider.fill("95");
  await expect(caught).toBeVisible();
  await measurement.click();
  await expect(slider).toHaveValue("90");
  await expect(measurement).toHaveAttribute("aria-current", "step");
  await expect(caught).toHaveCount(0);
  await slider.fill("91");
  await expect(caught).toBeVisible();
});

test("#8846: the summit comes before the measured lead and catch on the same kilometre", async ({ page }) => {
  const slider = await openFilm(page, true, "light", [
    start,
    { type: "peloton_splits", km: 22, params: { cause: "attack", source_group_id: "peloton-0", group_id: "solo-1",
      rider_ids: ["r5"], gap_seconds: -3, attack_id: "first" } },
    { type: "attack_story", km: 22, params: { phase: "started", rider_id: "r5", reference_group_id: "peloton-0",
      group_id: "solo-1", attack_id: "first", exact_time: 2200 } },
    { type: "kom_passage", km: 35, params: { exact_time: 3500, top: [{ rider_id: "r5", rank: 1 }] } },
    { type: "gap_update", km: 35, params: { group_id: "solo-1", exact_time: 3500, gap_seconds: 0 } },
    { type: "gap_update", km: 35, params: { group_id: "peloton-0", exact_time: 3504, gap_seconds: 4 } },
    { type: "group_merged", km: 35, params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["r5"], exact_time: 3520 } },
    finish,
  ], "early");
  await slider.fill("36");
  const rows = page.locator('[aria-label="What happened"] ol > li > button');
  await expect(rows).toHaveCount(4);
  expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-film-line")))).toEqual([
    "attack-story-started", "split-time", "attack-story-held", "attack-story-caught",
  ]);
  await rows.nth(2).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toHaveAttribute("data-film-line", "split-time");
  // Et klik på mellemtiden viser hele stedet, som i dag.
  await rows.nth(1).click();
  await expect(slider).toHaveValue("35");
  await expect(rows).toHaveCount(4);
  await slider.fill("36");
  await expect(rows).toHaveCount(4);
});

test("#8846: a click on a split time keeps the group times and the manager's own split, as today", async ({ page }) => {
  const slider = await openFilm(page, true, "light", [
    start,
    { type: "peloton_splits", km: 22, params: { cause: "other", source_group_id: "peloton-0", group_id: "solo-1",
      rider_ids: ["r0"], gap_seconds: -3, exact_km: 22, exact_time: 2200 } },
    { type: "kom_passage", km: 35, params: { exact_km: 35, exact_time: 3500, top: [{ rider_id: "r0", rank: 1 }] } },
    { type: "gap_update", km: 35, params: { group_id: "solo-1", exact_km: 35, exact_time: 3500, gap_seconds: 0 } },
    { type: "gap_update", km: 35, params: { group_id: "peloton-0", exact_km: 35, exact_time: 3526, gap_seconds: 26 } },
    finish,
  ], "early");
  await slider.fill("35");
  const section = page.locator('[data-race-section="race_story"]');
  const split = section.locator('[data-film-line="split-time"]');
  const mine = split.locator('[data-split-mine]');
  await expect(mine).toContainText("North");
  await expect(section.getByText("+0:26", { exact: true })).toBeVisible();
  await split.click();
  await expect(split).toHaveAttribute("aria-current", "step");
  await expect(mine).toContainText("North");
  await expect(section.getByText("+0:26", { exact: true })).toBeVisible();
  await slider.fill("36");
  await expect(mine).toContainText("North");
  await slider.fill("35");
  await expect(section.getByText("+0:26", { exact: true })).toBeVisible();
});

test("#8846: the clicked split time stays marked when another message shares its kilometre", async ({ page }) => {
  // r0 kører alene over toppen. Angrebet, der holder til toppen, står på samme kilometer efter mellemtiden.
  const slider = await openFilm(page, true, "light", [
    start,
    { type: "attack_story", km: 35, params: { phase: "started", rider_id: "r0", reference_group_id: "peloton-0", group_id: "solo-1", exact_km: 22, exact_time: 2200 } },
    { type: "kom_passage", km: 35, params: { exact_km: 35, exact_time: 3500, top: [{ rider_id: "r0", rank: 1 }] } },
    { type: "gap_update", km: 35, params: { group_id: "solo-1", exact_km: 35, exact_time: 3500, gap_seconds: 0 } },
    { type: "gap_update", km: 35, params: { group_id: "peloton-0", exact_km: 35, exact_time: 3526, gap_seconds: 26 } },
    finish,
  ], "early");
  await slider.fill("36");
  const rows = page.locator("ol:has(> li > button[aria-current]) > li > button");
  const here = rows.filter({ hasText: "km 35" });
  await expect(here).toHaveCount(2);
  const split = here.and(page.locator('[data-film-line="split-time"]'));
  await split.click();
  await expect(slider).toHaveValue("35");
  await expect(split).toHaveAttribute("aria-current", "step");
  await expect(rows.and(page.locator('[aria-current="step"]'))).toHaveCount(1);
  // Klikket flytter kun markeringen: den anden melding på stedet står der stadig.
  await expect(here).toHaveCount(2);
  await slider.fill("36");
  await slider.fill("35");
  await expect(split).not.toHaveAttribute("aria-current", "step");
});

test("#8846: no fallback to a guessed start when evidence is missing", async ({ page }) => {
  const slider = await openFilm(page, true, "light", [start, plan, outcome, finish]);
  await slider.fill("100");
  await expect(page.locator('[data-film-line^="attack-story"], [data-film-line^="climb-attack"]')).toHaveCount(0);
});

test("#8846: with the flag off the existing film still shows its two lines", async ({ page }, info) => {
  const slider = await openFilm(page, false, "light");
  await slider.fill("90");
  await expect(page.locator('[data-film-line="climb-attack-attack"]')).toHaveCount(1);
  await shot(page, info.project.name, "off");
  await slider.fill("100");
  await expect(page.locator('[data-film-line="climb-attack-attack"]')).toHaveCount(1);
  await expect(page.locator('[data-film-line="climb-attack-outcome"]')).toHaveCount(1);
  await expect(page.locator('[data-film-line^="attack-story"]')).toHaveCount(0);
});

// Kun svaret "taendt" maa give den nye film. Mens svaret er paa vej, og naar det er nej, staar dagens.
for (const enabled of [false, true]) {
  test("#8045: today's film stands until the switch has answered " + (enabled ? "yes" : "no"), async ({ page }) => {
    let answer: () => void = () => {};
    const flagsReady = new Promise<void>((resolve) => { answer = resolve; });
    const slider = await openFilm(page, enabled, "light", events, "original", flagsReady);
    await slider.fill("100");
    const report = page.locator('[aria-label="What happened"] ol');
    const today = page.locator('[data-film-line^="climb-attack"]');
    const told = page.locator('[data-film-line^="attack-story"]');
    await expect(today).toHaveCount(2);
    await expect(told).toHaveCount(0);
    const before = await report.innerHTML();
    const answered = page.waitForResponse("**/api/feature-flags");
    answer();
    await answered;
    if (enabled) {
      await expect(told.first()).toBeVisible();
      await expect(today).toHaveCount(0);
    } else {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await report.innerHTML()).toBe(before);
    }
  });
}

test("#8045: with the switch off, a click on a split time moves the film as it does today", async ({ page }) => {
  const slider = await openFilm(page, false, "light", [
    start,
    { type: "peloton_splits", km: 22, params: { cause: "other", source_group_id: "peloton-0", group_id: "solo-1",
      rider_ids: ["r0"], gap_seconds: -3, exact_km: 22, exact_time: 2200 } },
    { type: "kom_passage", km: 35, params: { exact_km: 35, exact_time: 3500, top: [{ rider_id: "r0", rank: 1 }] } },
    { type: "gap_update", km: 35, params: { group_id: "solo-1", exact_km: 35, exact_time: 3500, gap_seconds: 0 } },
    { type: "gap_update", km: 35, params: { group_id: "peloton-0", exact_km: 35, exact_time: 3526, gap_seconds: 26 } },
    finish,
  ], "early");
  await slider.fill("36");
  const section = page.locator('[data-race-section="race_story"]');
  const split = section.locator('[data-film-line="split-time"]');
  await split.click();
  await expect(slider).toHaveValue("35");
  await expect(split.locator('[data-split-mine]')).toContainText("North");
  await expect(section.getByText("+0:26", { exact: true })).toBeVisible();
});

for (const enabled of [false, true]) {
  test("#8045: the mark on your own riders has one look in the whole report, switch " + (enabled ? "on" : "off"), async ({ page }) => {
    const slider = await openFilm(page, enabled, "light", [
      start,
      { type: "breakaway_formed", km: 12, params: { group_id: "breakaway-0", rider_ids: ["r4", "r5"], exact_km: 12, exact_time: 1200 } },
      { type: "group_merged", km: 40, params: { group_id: "breakaway-0", into_group_id: "peloton-0", rider_ids: ["r4", "r5"], exact_km: 40, exact_time: 4000 } },
      { type: "attack_story", km: 90, params: { phase: "started", rider_id: "r5", reference_group_id: "peloton-0", group_id: "solo-1", exact_km: 84, exact_time: 8800 } },
      finish,
    ]);
    await slider.fill("100");
    const report = page.locator('[aria-label="What happened"] ol');
    await expect(report.locator('[data-film-line="attack-story-started"]')).toHaveCount(enabled ? 1 : 0);
    const looks = await report.getByText("You", { exact: true }).evaluateAll((marks) => marks.map((mark) => {
      const { textTransform, fontSize, fontWeight, letterSpacing, padding } = getComputedStyle(mark);
      return [textTransform, fontSize, fontWeight, letterSpacing, padding].join(" ");
    }));
    expect(looks.length).toBeGreaterThan(enabled ? 1 : 0);
    expect(new Set(looks).size).toBe(1);
    expect(looks[0].startsWith(enabled ? "none" : "uppercase")).toBe(true);
  });
}

for (const on of [false, true]) test(`#8045: the catch says why, and never that the rider's race is over, switch ${on ? "on" : "off"}`, async ({ page }, info) => {
  const log = [
    { ...start, params: { ...start.params, field_count: 40 } },
    { type: "peloton_splits", km: 60, params: { cause: "attack", source_group_id: "peloton-0", group_id: "solo-1",
      rider_ids: ["r5"], gap_seconds: -6, exact_km: 60, exact_time: 6000 } },
    { type: "gap_update", km: 70, params: { group_id: "solo-1", exact_time: 7000, gap_seconds: 0 } },
    { type: "gap_update", km: 70, params: { group_id: "peloton-0", exact_time: 7024, gap_seconds: 24 } },
    { type: "group_merged", km: 80, params: { group_id: "solo-1", into_group_id: "peloton-0", rider_ids: ["r5"], exact_km: 78, exact_time: 7900 } },
    finish,
  ];
  const slider = await openFilm(page, on, "light", log, "flat");
  await slider.fill("79");
  if (on) {
    const caught = page.locator('[data-film-line="attack-story-caught"]');
    await expect(caught).toContainText("North has been caught by the peloton. He was alone against a big group.");
    await expect(caught).not.toContainText("over");
  } else await expect(page.locator('[data-film-line^="attack-story"]')).toHaveCount(0);
  await shot(page, info.project.name, on ? "caught-why" : "caught-off");
});

for (const missing of [false, true]) test(`#8045: Why? never shows a raw key while the film's texts are ${missing ? "missing for good" : "still on their way"}`, async ({ page }) => {
  // r5 er spillerens egen rytter: ordren viser et forsøg ved foden, men han kom aldrig fri.
  const own = [
    start, { type: "stage_plan_leg", km: 80, params: { rider_id: "r5", task: "attack", exact_km: 80 } },
    { type: "gap_update", km: 80, params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 80, exact_time: 8362.5 } },
    { type: "peloton_splits", km: 90, params: { rider_ids: ["r0"], source_group_id: "peloton-0", group_id: "solo-1", cause: "attack", gap_seconds: -12, exact_km: 84.5, exact_time: 8890 } },
    { type: "all_out_gain", km: 100, params: { rider_id: "r5", exact_km: 100, exact_time: 10820 } },
    ...events.slice(-4),
  ];
  const raw: string[] = [];
  let send = () => {}, asked = false;
  const held = new Promise<void>((resolve) => { send = resolve; });
  await page.route("**/locales/*/raceFilm.json*", async (route) => { asked = true; await held; await (missing ? route.fulfill({ status: 404, body: "" }) : route.continue()); });
  await openFilm(page, true, "light", own, "original", undefined, { rider_why_button: true }, false);
  await page.getByText("Results · placings").click();
  const why = page.getByRole("button", { name: /^Why/ }).first();
  await why.click();
  const watch = async () => { raw.push(...(await page.locator("body").innerText()).match(/(raceFilm:|why\.|tactics\.)\S+/g) ?? []); };
  await watch();
  expect(asked).toBe(true);
  const answered = page.waitForResponse((r) => r.url().includes("raceFilm.json"));
  send();
  if (missing) {
    // Uden filmens tekster bliver dagens svar stående.
    await answered;
    await page.waitForTimeout(500);
    await expect(page.getByText(/^He (went|rode|gave)/)).toBeVisible();
  } else await expect(page.getByText("He tried to attack on Mistvale Pass but could not get clear")).toBeVisible();
  await watch();
  expect(raw).toEqual([]);
});
