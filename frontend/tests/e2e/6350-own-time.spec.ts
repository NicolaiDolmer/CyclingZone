// #6350 · Meldingen kommer, når gruppen selv er fremme, og siger så hvorfor den tabte tid.
// Settimana Preview etape 2 er ejerens prøveløb. "Tour of Mistvale" er en fiktiv etape med to grupper,
// der deles samme sted med ti minutter imellem.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, raceResultsRoute, stabilizePage, TEST_TEAM, TEST_USER } from "./fixtures.js";
import { buildRaceStory } from "../../../backend/lib/raceStory.js";
import { FILM_7861_ELEVATION_PROFILE, FILM_7861_STAGE_ROWS, FILM_7861_TIMELINE } from "../../src/preview/raceFilm7861PreviewMock.ts";

const NOW = new Date("2026-12-01T12:00:00Z");

type Event = { type: string; km: number; params: object };
interface Stage { id: string; name: string; stage: number; rows: unknown[]; profile: Record<string, unknown>; log: { timeline_version: number; events: unknown; story: unknown } }

const settimana: Stage = {
  id: "race-live-1", name: "Settimana Preview", stage: 2, rows: FILM_7861_STAGE_ROWS as unknown[], log: FILM_7861_TIMELINE,
  profile: { profile_type: "hilly", distance_km: 168, elevation_gain_m: 1980, elevation_profile: FILM_7861_ELEVATION_PROFILE,
    climbs: [{ name: "Colle di Anteprima", category: "2", crest_km: 121, length_km: 6.4, avg_gradient: 6.1, summit_finish: false }],
    sprints: [{ name: "Intermediate Sprint", km: 70, kind: "intermediate" }, { name: "Finish", km: 168, kind: "finish" }], sectors: [] },
};

const names = ["Vale", "Orris", "Miro", "North", "Sorel", "Ashby", "Brook", "Calder", "Pike", "Dunmore", "Falk", "Tarrow"];
const OWN = ["r3", "r7"];
const mistvaleRows = names.map((lastname, i) => {
  const id = "r" + i;
  const team = { id: OWN.includes(id) ? TEST_TEAM.id : "alias-" + (i % 4), name: "Team " + "ABCD"[i % 4] };
  return { id: "result-" + id, rider_id: id, rider_name: lastname, rider: { id, lastname, team }, team_id: team.id, team_name: team.name,
    stage_number: 1, result_type: "stage", rank: i + 1, finish_time: i ? "+2:00" : "2:30:00" };
});
/** Udbruddet er foran, feltet to minutter efter, en gruppe ti minutter bag feltet. Feltet og gruppen deles begge på km 50. */
const twoPlaces = (extra: Event[] = []): Event[] => [
  { km: 0, type: "stage_start", params: { field_count: 12, distance_km: 100, profile_type: "mountain", exact_km: 0, exact_time: 0 } },
  { km: 10, type: "breakaway_formed", params: { group_id: "breakaway-0", rider_ids: ["r0", "r1"], exact_km: 10, exact_time: 900 } },
  { km: 30, type: "peloton_splits", params: { group_id: "chase-900", source_group_id: "peloton-0", rider_ids: ["r6", "r7", "r8"], cause: "mixed", gap_seconds: 300, exact_km: 20, exact_time: 1880 } },
  { km: 40, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 40, exact_time: 3600 } },
  { km: 40, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 40, exact_time: 3720 } },
  { km: 40, type: "gap_update", params: { group_id: "chase-900", gap_seconds: 720, exact_km: 40, exact_time: 4320 } },
  { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1000", source_group_id: "peloton-0", rider_ids: ["r3", "r4"], cause: "climb_deficit", gap_seconds: 40, exact_km: 50, exact_time: 4622 } },
  { km: 60, type: "peloton_splits", params: { group_id: "gruppetto-1001", source_group_id: "chase-900", rider_ids: ["r7"], cause: "wprime_depleted", gap_seconds: 60, exact_km: 50, exact_time: 5222 } },
  { km: 60, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 60, exact_time: 5400 } },
  { km: 60, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 60, exact_time: 5520 } },
  { km: 60, type: "gap_update", params: { group_id: "gruppetto-1000", gap_seconds: 160, exact_km: 60, exact_time: 5560 } },
  { km: 60, type: "gap_update", params: { group_id: "chase-900", gap_seconds: 720, exact_km: 60, exact_time: 6120 } },
  { km: 60, type: "gap_update", params: { group_id: "gruppetto-1001", gap_seconds: 780, exact_km: 60, exact_time: 6180 } },
  ...extra,
  { km: 100, type: "finish", params: { exact_km: 100, exact_time: 9000, win_type: "solo_win", top: names.map((_, i) => ({ rider_id: "r" + i, rank: i + 1, gap: i ? 120 : 0 })) } },
];
const mistvale = (events = twoPlaces(), timelineVersion = 2): Stage => ({
  id: "race-e2e-6350", name: "Tour of Mistvale", stage: 1, rows: mistvaleRows,
  log: { timeline_version: timelineVersion, events, story: buildRaceStory({ events: events as never, timelineVersion, results: mistvaleRows, startlist: names.map((_, i) => "r" + i) } as never) },
  profile: { profile_type: "mountain", distance_km: 100, elevation_gain_m: 1500, sprints: [], sectors: [],
    elevation_profile: { v: 1, step_km: 5, h: [180, 236, 320, 220, 280, 430, 496, 540, 402, 620, 875, 487, 274, 365, 233, 345, 320, 610, 840, 620, 480] },
    climbs: [{ name: "Windvale Rise", category: "2", crest_km: 52, length_km: 8, avg_gradient: 5.7 }] },
});

async function openFilm(page: Page, stage: Stage, { own = true, attack = false, theme = "light", lang = "en", signedIn = false }: { own?: boolean; attack?: boolean; theme?: "light" | "dark"; lang?: string; signedIn?: boolean } = {}) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.clock.setFixedTime(NOW);
  const race = { id: stage.id, name: stage.name, race_type: "stage_race", race_class: "ProSeries", stages: 3, stages_completed: stage.stage, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 } };
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { race_page_v6: true, attack_story_8045: attack, film_own_time_6350: own } }));
  await page.route("**/rest/v1/races**", (route) => json(route, route.request().headers().accept?.includes("vnd.pgrst.object") ? race : [race]));
  await page.route("**/rest/v1/race_results**", raceResultsRoute(stage.rows));
  await page.route("**/rest/v1/race_stage_profiles**", (route) => json(route, [1, 2, 3].map((stage_number) => ({ stage_number, ...stage.profile }))));
  await page.route("**/rest/v1/race_stage_schedule**", (route) => json(route, []));
  await page.route("**/api/races/*/timeline**", (route) => json(route, { ...stage.log, created_at: "2026-11-30T16:00:00Z" }));
  await page.route("**/api/races/*/stage-roles**", (route) => json(route, { riders: [], overrides: [] }));
  await page.route("**/api/races/*/team-orders**", (route) => json(route, { orders: [] }));
  if (!signedIn) await login(page);
  await page.evaluate(({ mode, userId, lng }) => {
    sessionStorage.setItem("e2e_lang", lng);
    localStorage.setItem("cz-theme", mode);
    localStorage.setItem("cz_race_page_v6_last", JSON.stringify({ userId, on: true }));
  }, { mode: theme, userId: TEST_USER.id, lng: lang });
  await page.goto(`/races/${stage.id}?stage=${stage.stage}&tab=stage`);
  const slider = page.locator("[data-film-surface] input[type=range]");
  await expect(slider).toBeVisible();
  const film = page.locator("[data-film-surface]");
  return {
    slider,
    film,
    rows: page.locator('ol:has(> li > button[aria-current]) > li > button'),
    /** Grupperne på vejen under ruten. */
    groups: film.locator("..").locator("ul > li"),
    ring: film.locator("[data-film-marked]"),
    /** Svaret til skærmlæseren efter et tryk. */
    status: page.locator('[data-race-section="race_story"] [role="status"]'),
  };
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const lineAt = (rows: Locator, km: string, text: string | RegExp) => rows.filter({ hasText: km }).filter({ hasText: text });

async function shot(page: Page, project: string, name: string) {
  if (process.env.CZ_6350_SHOTS !== "1" || project === "mobile-webkit") return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: evidenceShotPath(`pr-screens/6350/${project}-${name}.png`), scale: "css", fullPage: true });
}

for (const theme of ["light", "dark"] as const) {
  test(`#6350: the split is told when the group gets there, then why, then your riders (${theme})`, async ({ page }, info) => {
    const { slider, film, rows, groups, ring } = await openFilm(page, settimana, { theme });
    const split = lineAt(rows, "km 119.5", "A group splits off");
    await slider.fill("119");
    await expect(rows.first()).toBeVisible();
    await expect(split).toHaveCount(0);
    await expect(rows.filter({ hasText: /Halvorsen|Damgaard/ })).toHaveCount(0);
    await slider.fill("119.5");
    await expect(split).toHaveCount(1);
    await expect(split).toContainText("2:50:05");
    // Ejerens rækkefølge (2A): hændelsen, gruppens forklaring, dine ryttere. Mærket har ét fast sted: lige efter hændelsen.
    await expect(split).toHaveText(/A group splits off.*You.*The pace on the climb was too high\..*Halvorsen, Damgaard/i);
    await slider.fill("168");
    await split.click();
    await expect(slider).toHaveValue("119.5");
    await expect(film).toContainText("km 119.5 · 2:50:05");
    await expect(split).toHaveAttribute("aria-current", "step");
    await expect(rows.last()).toHaveAttribute("aria-current", "step");
    await expect(groups.and(page.locator('[aria-current="true"]'))).toHaveCount(1);
    await expect(groups.and(page.locator('[aria-current="true"]'))).toContainText("Halvorsen, Damgaard");
    await expect(ring).toHaveCount(1);
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, info.project.name, `split-${theme}`);
    // Tilbagespoling røber intet, og et nyt stop på samme sted viser det samme igen.
    await slider.fill("119");
    await expect(split).toHaveCount(0);
    await expect(ring).toHaveCount(0);
    await expect(groups.and(page.locator('[aria-current="true"]'))).toHaveCount(0);
    await expect(groups.filter({ hasText: /Halvorsen/ })).toHaveCount(0);
    await slider.fill("119.5");
    await expect(split).toHaveCount(1);
    // Med tastatur: Enter gør det samme som et tryk, og fokus bliver på meldingen.
    await slider.fill("168");
    await split.focus();
    await page.keyboard.press("Enter");
    await expect(slider).toHaveValue("119.5");
    await expect(film).toContainText("km 119.5 · 2:50:05");
    await expect(split).toHaveAttribute("aria-current", "step");
    await expect(split).toBeFocused();
    await expect(ring).toHaveCount(1);
  });
}

test("#6350: two groups split at the same place, and each is told at its own time", async ({ page }, info) => {
  const { slider, film, rows, groups, ring, status } = await openFilm(page, mistvale());
  // Linjen siger, hvor løbet er, når det sker, og hvor langt bagude det er. Begge grupper deler sig ved km 50.
  const first = lineAt(rows, "km 51.4", "North");
  const second = lineAt(rows, "km 58", "Calder");
  const marked = groups.and(page.locator('[aria-current="true"]'));
  await slider.fill("50"); // udbruddet er på km 50, feltet er to minutter efter
  await expect(rows.filter({ hasText: "North" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "Calder" })).toHaveCount(1); // kun da Calders gruppe delte sig ved km 20
  await slider.fill("52");
  await expect(first).toContainText("1:17:02");
  await expect(first.locator("[data-film-place]")).toHaveText("at km 50 · 1.4 km behind the front of the race");
  await expect(first).toContainText("The pace on the climb was too high.");
  await expect(second).toHaveCount(0);
  await slider.fill("58");
  await expect(second).toHaveCount(0);
  await slider.fill("58.5");
  await expect(second).toContainText("1:27:02");
  await expect(second.locator("[data-film-place]")).toHaveText("at km 50 · 8 km behind the front of the race");
  await expect(second).not.toContainText("The pace on the climb");
  // Den bageste gruppe: fronten er samtidig længere fremme, og filmen står ved den præcise tid.
  await expect(status).toBeEmpty();
  await second.press("Enter");
  await expect(film).toContainText("km 58 · 1:27:02");
  await expect(marked).toContainText("Calder");
  await expect(ring).toHaveCount(1);
  // Loggen har målt hans gruppe 12:00 efter fronten både før og efter stedet.
  await expect(status).toHaveText("km 58 · 1:27:02. Calder +12:00 behind Vale, Orris");
  // Rækken har en kant i tekstens farve, også når systemet bestemmer farverne. En baggrund alene ses næsten ikke.
  for (const forcedColors of ["none", "active"] as const) {
    await page.emulateMedia({ forcedColors });
    await expect(marked).toHaveCSS("outline-style", "solid");
    const [edge, ink] = await marked.evaluate((el) => [getComputedStyle(el).outlineColor, getComputedStyle(el.querySelector(".font-semibold") as Element).color]);
    expect(edge).toBe(ink);
  }
  await page.emulateMedia({ forcedColors: "none" });
  await expect(first).toHaveCount(1);
  await shot(page, info.project.name, "two-groups");
  await first.click();
  await expect(film).toContainText("km 51.4 · 1:17:02");
  await expect(second).toHaveCount(0);
  await expect(marked).toContainText("North");
  await expect(rows.last()).toHaveAttribute("aria-current", "step");
});

test("#6350: every gap says who it is measured to, and a tap shows the gap to the group just ahead", async ({ page }, info) => {
  const { slider, groups } = await openFilm(page, mistvale());
  await slider.fill("65");
  const row = (name: string) => groups.filter({ has: page.getByText(name, { exact: true }) });
  const leaders = row("Vale, Orris"), north = row("North, Sorel"), field = groups.filter({ hasText: "+2:00" });
  await expect(leaders).toContainText("Leads");
  await expect(leaders.getByRole("button")).toHaveCount(0);
  await expect(north).toContainText("+2:40");
  await expect(north.locator("[data-gap-reference]")).toHaveText("behind Vale, Orris");
  // Navne og tid bliver aldrig skåret af, og en række, der kan foldes ud, viser en pil.
  await expect(groups.locator(".truncate")).toHaveCount(0);
  await expect(north.locator("button svg")).toHaveCount(1);
  await expect(leaders.locator("svg")).toHaveCount(0);
  const right = async (group: Locator, name: string) => { const box = await group.getByText(name, { exact: true }).boundingBox(); return Math.round((box?.x ?? 0) + (box?.width ?? 0)); };
  if (info.project.name.startsWith("mobile")) expect(await right(leaders, "Leads")).toBe(await right(north, "+2:40"));
  await expect(field).toContainText("behind Vale, Orris");
  const ahead = page.locator("[data-gap-ahead]");
  await expect(ahead).toHaveCount(0);
  const button = north.getByRole("button");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(ahead).toHaveText(/^0:40 behind .+, the group just ahead$/);
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, info.project.name, "gap-ahead");
  // Et tryk på en anden gruppe flytter linjen dertil. Samme tast lukker igen, og fokus bliver på gruppen.
  const other = field.getByRole("button");
  await other.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(ahead).toHaveText("2:00 behind Vale, Orris, the group just ahead");
  await expect(other).toBeFocused();
  await page.keyboard.press("Space");
  await expect(ahead).toHaveCount(0);
  await expect(other).toBeFocused();
});

test("#6350: opening a group stops the film, and with the switch off the groups cannot be opened", async ({ page }) => {
  const { slider, groups } = await openFilm(page, mistvale());
  await slider.fill("65");
  await page.clock.pauseAt(NOW);
  await page.getByRole("button", { name: /^Play/ }).click();
  await groups.filter({ hasText: "+2:40" }).getByRole("button").click();
  await expect(page.getByRole("button", { name: /^Play/ })).toHaveCount(1);
  const place = await slider.inputValue();
  await page.clock.runFor(400);
  await expect(slider).toHaveValue(place);
  await page.clock.resume();
  const off = await openFilm(page, mistvale(), { own: false, signedIn: true });
  await off.slider.fill("65");
  await expect(off.groups.filter({ hasText: "Leads" })).toHaveCount(1);
  await expect(off.groups.getByRole("button")).toHaveCount(0);
  await expect(page.locator("[data-gap-reference]")).toHaveCount(0);
});

test("#6350: play goes on from a chosen message, and the film can start over", async ({ page }) => {
  const { slider, rows, ring } = await openFilm(page, mistvale());
  await slider.fill("100");
  const first = lineAt(rows, "km 51.4", "North");
  await first.click();
  await expect(lineAt(rows, "km 58", "Calder")).toHaveCount(0);
  await page.getByRole("button", { name: /^Play/ }).click();
  await expect(ring).toHaveCount(0);
  await expect(lineAt(rows, "km 58", "Calder")).toHaveCount(1);
  await expect(first).toHaveCount(1);
  await expect(rows.last()).toContainText("km 100");
  await page.getByRole("button", { name: /^Play/ }).click(); // forfra
  await expect(lineAt(rows, "km 51.4", "North")).toHaveCount(0);
});

for (const attack of [false, true]) {
test("#6350: a tapped split time keeps your own gap when you could already read it, attack story " + (attack ? "on" : "off"), async ({ page }) => {
  const top: Event = { km: 60, type: "kom_passage", params: { exact_km: 60, exact_time: 5400, top: [{ rider_id: "r0", points: 5 }] } };
  const { slider, film, rows, groups } = await openFilm(page, mistvale(twoPlaces([top])), { attack });
  await slider.fill("100");
  const split = rows.and(page.locator('[data-film-line="split-time"]')).filter({ hasText: "km 60" });
  const mine = split.locator("[data-split-mine]");
  await expect(mine).toContainText("North");
  await expect(mine).toContainText("2:40");
  await split.click();
  // Uret står, da fronten kom forbi. Det, man lige har læst på linjen, bliver stående, som i dag.
  await expect(film).toContainText("km 60 · 1:30:00");
  await expect(split).toHaveAttribute("aria-current", "step");
  await expect(mine).toContainText("2:40");
  // Listen viser hullet i netop det øjeblik, mens North endnu er lidt længere nede ad vejen.
  await expect(groups.filter({ hasText: "North" })).toContainText("+2:33");
  // Heller ikke, når filmen spiller videre derfra. Prøven styrer selv uret: ét trin til km 61, før North er fremme ved km 61,8, uanset hvor længe der går mellem de to tryk.
  await page.clock.pauseAt(NOW);
  await page.getByRole("button", { name: /^Play/ }).click();
  await expect(page.getByRole("button", { name: /^Pause/ })).toHaveCount(1);
  await page.clock.runFor(100);
  await expect(slider).toHaveValue("61");
  await expect(mine).toContainText("2:40");
  await page.getByRole("button", { name: /^Pause/ }).click();
  await page.clock.resume();
  await expect(slider).toHaveValue("61");
  await expect(mine).toContainText("2:40");
  // Kommer man dertil uden at have læst det, står det først, når North selv er fremme.
  await slider.fill("50");
  await slider.fill("60");
  await expect(split).toHaveCount(1);
  await expect(mine).toHaveCount(0);
  await split.click();
  await expect(split).toHaveAttribute("aria-current", "step");
  await expect(mine).toHaveCount(0);
  await slider.fill("63");
  await expect(mine).toContainText("2:40");
});
}

test("#6350: tapping a message while the film plays stops the film there", async ({ page }) => {
  const { slider, film, rows } = await openFilm(page, mistvale());
  await slider.fill("60");
  // Prøven styrer selv uret, så den måler det samme på en langsom maskine.
  await page.clock.pauseAt(NOW);
  await page.getByRole("button", { name: /^Play/ }).click();
  await expect(page.getByRole("button", { name: /^Pause/ })).toHaveCount(1);
  await page.clock.runFor(300);
  await expect(slider).toHaveValue("63");
  await lineAt(rows, "km 51.4", "North").click();
  await expect(film).toContainText("km 51.4 · 1:17:02");
  await page.clock.runFor(400); // fire trin, hvis den kørte videre
  await expect(film).toContainText("km 51.4 · 1:17:02");
  await expect(page.getByRole("button", { name: /^Play/ })).toHaveCount(1);
});

test("#6350: tapping the winner keeps the messages from behind the winner", async ({ page }) => {
  // Vinderen er i mål 2:30:00. Et halvt minut senere bliver North sat ved km 99.
  const late: Event = { km: 99, type: "peloton_splits", params: { group_id: "gruppetto-1002", source_group_id: "gruppetto-1000", rider_ids: ["r3"], cause: "wprime_depleted", gap_seconds: 20, exact_km: 99, exact_time: 9050 } };
  const { slider, film, rows, ring, groups } = await openFilm(page, mistvale(twoPlaces([late])));
  const behind = lineAt(rows, "km 100", "North");
  await slider.fill("99.5");
  await expect(behind).toHaveCount(0);
  await slider.fill("100");
  await expect(behind).toContainText("2:30:50");
  // Vinderen er filmens linje i mål. Det, der sker senere, står efter ham med sin egen tid og gentager ikke kilometeren på skærmen, kun for skærmlæseren.
  const winner = lineAt(rows, "km 100", "wins");
  await expect(winner).toHaveAttribute("aria-current", "step");
  await expect(rows.last()).toContainText("North");
  await expect(winner.getByText("km 100", { exact: true })).not.toHaveClass(/sr-only/);
  await expect(behind.getByText("km 100", { exact: true })).toHaveClass(/sr-only/);
  await expect(behind.getByText("2:30:50", { exact: true })).not.toHaveClass(/sr-only/);
  await winner.click();
  await expect(winner).toHaveAttribute("aria-current", "step");
  await expect(behind).toHaveCount(1);
  // Et tryk på den viser gruppen, hvor den var, også når vinderen er i mål.
  await expect(groups).toHaveCount(0);
  await behind.click();
  await expect(film).toContainText("km 100 · 2:30:50");
  await expect(groups.filter({ hasText: "North" })).toHaveCount(1);
  await expect(ring).toHaveCount(1);
});

test("#6350: while the film plays, the group list never shrinks, so the report below does not jump up", async ({ page }) => {
  const { slider, groups } = await openFilm(page, mistvale([...twoPlaces(), { km: 80, type: "group_merged", params: { group_id: "gruppetto-1000", into_group_id: "peloton-0", rider_ids: ["r3", "r4"], exact_km: 70, exact_time: 6300 } },
    { km: 80, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 80, exact_time: 7200 } },
    { km: 80, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 120, exact_km: 80, exact_time: 7320 } }].sort((a, b) => a.km - b.km)));
  const list = groups.first().locator("..");
  const height = async () => Math.round((await list.boundingBox())?.height ?? 0);
  await slider.fill("66");
  await page.clock.pauseAt(NOW);
  await page.getByRole("button", { name: /^Play/ }).click();
  const seen = [{ rows: await groups.count(), height: await height() }];
  for (let i = 0; i < 40 && Number(await slider.inputValue()) < 78; i++) {
    await page.clock.runFor(100);
    seen.push({ rows: await groups.count(), height: await height() });
  }
  expect(Math.min(...seen.map((step) => step.rows)), "a group disappears on the way").toBeLessThan(Math.max(...seen.map((step) => step.rows)));
  for (let i = 1; i < seen.length; i++) expect(seen[i].height, JSON.stringify(seen.slice(0, i + 1))).toBeGreaterThanOrEqual(seen[i - 1].height);
  // Man stopper for at læse, så teksten bliver stående. Først når man selv flytter filmen, passer listen igen til sit indhold.
  const kept = seen.at(-1)?.height;
  await page.getByRole("button", { name: /^Pause/ }).click();
  await expect(page.getByRole("button", { name: /^Play/ })).toBeVisible();
  expect(await height()).toBe(kept);
  const held = () => list.evaluate((el) => (el as HTMLElement).style.minHeight);
  await slider.fill("66");
  await expect.poll(held).toBe("");
  // Også når man springer midt i afspilningen.
  await page.getByRole("button", { name: /^Play/ }).click();
  await page.clock.runFor(300);
  expect(await held()).not.toBe("");
  await slider.fill("79");
  await expect.poll(held).toBe("");
});

for (const own of [false, true]) test(`#6350: the groups stand in two equally wide columns when there is room · switch ${own ? "on" : "off"}`, async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "a phone has one column");
  const { slider, groups } = await openFilm(page, mistvale(twoPlaces()), { own });
  await slider.fill("66");
  await expect(groups.nth(1)).toBeVisible();
  const [left, right] = await Promise.all([groups.nth(0).boundingBox(), groups.nth(1).boundingBox()]);
  expect(Math.round(left?.y ?? 0), "side by side").toBe(Math.round(right?.y ?? 1));
  expect(Math.abs((left?.width ?? 0) - (right?.width ?? 99))).toBeLessThan(1.5);
});

test("#6350: behind the winner, Play goes on from message to message instead of starting over", async ({ page }) => {
  // Tre ting sker ved km 99, efter at vinderen er i mål: North bliver sat 2:30:50, Calder ti minutter senere, og så styrter Pike.
  const split = (group: string, source: string, rider: string, exact_time: number): Event => ({ km: 99, type: "peloton_splits", params: { group_id: group, source_group_id: source, rider_ids: [rider], cause: "wprime_depleted", gap_seconds: 20, exact_km: 99, exact_time } });
  const crash: Event = { km: 99, type: "incident", params: { rider_id: "r8", kind: "crash", outcome: "time_loss", exact_km: 99, exact_time: 9900 } };
  const together = twoPlaces([split("gruppetto-1002", "gruppetto-1000", "r3", 9050), split("gruppetto-1003", "chase-900", "r7", 9640), crash])
    .filter((e) => (e.params as { group_id?: string }).group_id !== "gruppetto-1001"); // Calder sidder i sin gruppe til km 99
  const { slider, film, rows, groups, status } = await openFilm(page, mistvale(together));
  const first = lineAt(rows, "km 100", "North");
  const later = lineAt(rows, "km 100", "Calder");
  const last = lineAt(rows, "km 100", "Pike");
  await slider.fill("100");
  await expect(first).toHaveCount(1);
  await expect(later).toHaveCount(1);
  await first.click();
  await expect(film).toContainText("km 100 · 2:30:50");
  await expect(later).toHaveCount(0);
  // Skyderen står allerede yderst til højre. Et tryk dér eller End viser resten alligevel.
  const box = await slider.boundingBox();
  await slider.click({ position: { x: (box?.width ?? 0) - 3, y: (box?.height ?? 0) / 2 } });
  await expect(later).toHaveCount(1);
  await first.click();
  await expect(later).toHaveCount(0);
  await slider.press("End");
  await expect(later).toHaveCount(1);
  await first.click();
  await expect(status).toContainText("2:30:50");
  await page.clock.pauseAt(NOW);
  await page.getByRole("button", { name: /^Play/ }).click();
  await expect(status, "the screen reader is not interrupted while the film plays").toHaveText("");
  // Trykket kan ses med det samme: uret går frem til den næste melding, og grupperne bliver stående.
  await expect(film).toContainText("km 100 · 2:40:40");
  await expect(later).toHaveAttribute("aria-current", "step");
  await expect(first).toHaveCount(1);
  await expect(last).toHaveCount(0);
  await expect(groups).not.toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Pause/ })).toHaveCount(1);
  await page.clock.runFor(1600);
  await expect(film).toContainText("km 100 · 2:45:00");
  await expect(last).toHaveCount(1);
  await expect(slider).toHaveValue("100");
  // Nu er alt fortalt, så filmen stopper, og Afspil begynder forfra som ellers. Uret går igen, for siden beder først om at stoppe, når den har tegnet.
  await page.clock.resume();
  await page.getByRole("button", { name: /^Play/ }).click();
  await expect(first).toHaveCount(0);
});

test("#6350: with the switch off, Play at the finish starts over as today, also after a tap on a message there", async ({ page }) => {
  // Sorel holder hjem foran feltet, og Brook gør det foran sin gruppe ti minutter senere. Et tryk på Sorels linje spoler Brooks væk.
  const attack: Event[] = [
    { km: 80, type: "attack_story", params: { phase: "started", rider_id: "r4", exact_km: 70, exact_time: 6480, reference_group_id: "peloton-0", group_id: "solo-1" } },
    { km: 100, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 100, exact_time: 9000 } },
    { km: 100, type: "gap_update", params: { group_id: "solo-1", gap_seconds: 100, exact_km: 100, exact_time: 9100 } },
    { km: 100, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 130, exact_km: 100, exact_time: 9130 } },
    { km: 80, type: "attack_story", params: { phase: "started", rider_id: "r6", exact_km: 75, exact_time: 7470, reference_group_id: "chase-900", group_id: "solo-2" } },
    { km: 100, type: "gap_update", params: { group_id: "solo-2", gap_seconds: 680, exact_km: 100, exact_time: 9680 } },
    { km: 100, type: "gap_update", params: { group_id: "chase-900", gap_seconds: 720, exact_km: 100, exact_time: 9720 } },
  ];
  const events = twoPlaces(attack).filter((e) => !["gruppetto-1000", "gruppetto-1001"].includes(String((e.params as { group_id?: string }).group_id)));
  const { slider, rows } = await openFilm(page, mistvale(events), { own: false, attack: true });
  const held = lineAt(rows, "km 100", "Sorel");
  const later = lineAt(rows, "km 100", "Brook");
  await slider.fill("100");
  await expect(held).toHaveCount(1);
  await expect(later).toHaveCount(1);
  await held.click();
  await expect(later).toHaveCount(0);
  await page.getByRole("button", { name: /^Play/ }).click();
  await expect(held).toHaveCount(0);
});

test("#6350: a message never carries an earlier time than the front has at that kilometre, and a tap shows the same time", async ({ page }) => {
  // Loggen skriver indhentningen kl. 1:44:57, men fronten passerer først km 70 kl. 1:45:00. Linjen siger 1:45:00, så tiden aldrig går tilbage.
  // Sorel bliver sat af North kl. 1:44:59 og er derfor ikke længere i gruppen.
  const caught: Event[] = [
    { km: 70, type: "breakaway_caught", params: { group_id: "breakaway-0", rider_ids: ["r0", "r1"], chase_group_id: "peloton-0", exact_km: 70, exact_time: 6297 } },
    { km: 70, type: "peloton_splits", params: { group_id: "gruppetto-1003", source_group_id: "gruppetto-1000", rider_ids: ["r4"], cause: "climb_deficit", gap_seconds: 5, exact_km: 69, exact_time: 6299 } },
    { km: 70, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 0, exact_km: 70, exact_time: 6300 } },
  ];
  const { slider, film, rows, groups } = await openFilm(page, mistvale(twoPlaces(caught)));
  const line = lineAt(rows, "km 70", "1:45:00");
  await slider.fill("70");
  await expect(film).toContainText("km 70 · 1:45:00");
  await expect(rows.filter({ hasText: "1:44:57" })).toHaveCount(0);
  await expect(line).toHaveCount(1);
  await line.click();
  await expect(film).toContainText("km 70 · 1:45:00");
  await expect(line).toHaveAttribute("aria-current", "step");
  await expect(groups.filter({ hasText: "North, Sorel" })).toHaveCount(0);
});

test("#6350: a message without a time of its own follows the kilometre and shows no time", async ({ page }) => {
  const events = twoPlaces().map((e) => (e.type === "peloton_splits" && e.km === 60 ? { ...e, params: { ...e.params, exact_time: undefined } } : e));
  const { slider, rows, ring, groups } = await openFilm(page, mistvale(events));
  const split = lineAt(rows, "km 50", "North");
  await slider.fill("49.5");
  await expect(split).toHaveCount(0);
  await slider.fill("50");
  await expect(split).toHaveCount(1);
  await expect(split).not.toContainText(/\d:\d\d/);
  await split.click();
  await expect(slider).toHaveValue("50");
  await expect(ring).toHaveCount(0);
  await expect(groups.and(page.locator('[aria-current="true"]'))).toHaveCount(0);
});

test("#6350: an older log without precise times gives the same film with the switch on and off", async ({ page }) => {
  const old = twoPlaces().map((e) => ({ ...e, params: Object.fromEntries(Object.entries(e.params).filter(([key]) => !key.startsWith("exact_"))) }));
  const seen: string[] = [];
  for (const own of [false, true]) {
    const { slider, rows } = await openFilm(page, mistvale(old as Event[], 1), { own, signedIn: seen.length > 0 });
    await slider.fill("100");
    await expect(rows.first()).toBeVisible();
    seen.push(await page.locator('[data-race-section="race_story"]').innerHTML());
  }
  expect(seen[1]).toBe(seen[0]);
});

test("#6350: with the switch off the film is today's: the message comes with the front's kilometre", async ({ page }, info) => {
  const { slider, rows, ring } = await openFilm(page, mistvale(), { own: false });
  await slider.fill("50");
  const both = lineAt(rows, "km 50", "North, Calder");
  await expect(both).toHaveCount(1);
  await expect(both).not.toContainText("The pace on the climb");
  await shot(page, info.project.name, "off");
  await both.click();
  await expect(ring).toHaveCount(0);
});

test("#6350: together with the attack film, an attacker leaves his group at his own time", async ({ page }) => {
  const attack: Event[] = [
    { km: 80, type: "attack_story", params: { phase: "started", rider_id: "r4", exact_km: 70, exact_time: 6480, reference_group_id: "peloton-0", group_id: "solo-1" } },
    { km: 80, type: "gap_update", params: { group_id: "breakaway-0", gap_seconds: 0, exact_km: 80, exact_time: 7200 } },
    { km: 80, type: "gap_update", params: { group_id: "solo-1", gap_seconds: 100, exact_km: 80, exact_time: 7300 } },
    { km: 80, type: "gap_update", params: { group_id: "peloton-0", gap_seconds: 130, exact_km: 80, exact_time: 7330 } },
  ];
  const events = twoPlaces(attack).filter((e) => !(e.type === "peloton_splits" && e.km === 60));
  const { slider, film, rows } = await openFilm(page, mistvale(events.filter((e) => !["gruppetto-1000", "gruppetto-1001"].includes(String((e.params as { group_id?: string }).group_id)))), { attack: true });
  const started = page.locator('[data-film-line="attack-story-started"]');
  await slider.fill("71"); // fronten er på km 71, men feltet, han kører fra, er der ikke endnu
  await expect(rows.first()).toBeVisible();
  await expect(started).toHaveCount(0);
  await slider.fill("72.5");
  await expect(started).toContainText("Sorel");
  await expect(started).toContainText("1:48:00");
  await started.click();
  await expect(film).toContainText("km 72 · 1:48:00");
});

test("#6350: long Danish text at 320 px and double text size stays inside the screen", async ({ page }, info) => {
  test.skip(info.project.name === "desktop-chromium", "telefon");
  await page.setViewportSize({ width: 320, height: 720 });
  const { slider, rows } = await openFilm(page, mistvale(), { lang: "da" });
  await slider.fill("100");
  const second = lineAt(rows, "km 58", "Calder");
  await expect(second).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, info.project.name, "320");
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await second.scrollIntoViewIfNeeded();
  await expect(second).toBeVisible();
  const box = await second.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 321 && box.height >= 44).toBe(true);
  const inside = await second.evaluate((el) => [...el.querySelectorAll("span")].every((s) => s.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1));
  expect(inside).toBe(true);
  // Den markerede række på listen må heller ikke stikke ud over skærmen.
  await second.press("Enter");
  const marked = await page.locator('[data-race-section="race_story"] li[aria-current="true"]').boundingBox();
  expect(marked && marked.x >= 0 && marked.x + marked.width <= 321).toBe(true);
  // Heller ikke tiden, hvem den er målt til, eller linjen om gruppen lige foran.
  // Calder kører lige op med en anden gruppe og har ingen afstand frem til den. North har fem ryttere foran sig.
  const group = page.locator('[data-race-section="race_story"] li').filter({ has: page.locator("button[aria-expanded]"), hasText: "North, Sorel" });
  // Sidens topbjælke er selv bredere end skærmen ved dobbelt tekststørrelse. Trykket må ikke gøre siden bredere endnu.
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  const before = await width();
  await group.getByRole("button").click();
  await expect(group.locator("[data-gap-ahead]")).toHaveText(/ efter .+, gruppen lige foran$/);
  const fits = await group.evaluate((el) => [...el.querySelectorAll("span, p")].every((s) => {
    const { left, right } = s.getBoundingClientRect(), edge = el.getBoundingClientRect();
    return left >= edge.left - 1 && right <= edge.right + 1;
  }));
  expect(fits).toBe(true);
  expect(await width()).toBeLessThanOrEqual(before);
});
