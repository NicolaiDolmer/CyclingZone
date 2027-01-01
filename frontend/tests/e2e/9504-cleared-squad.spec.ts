import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed, previewAssistantProposals } from "../../src/preview/planningWorkbenchMock.ts";

// #9504: en ryddet trup kan gemmes på den nye planlægningsside, og gemmet fortæller serveren, at
// løbet er ryddet (så assistenten ikke fylder det igen). Kører på dansk (stabilizePage).
const RACE_NAME = "Tour de Preview";
const RACE_ID = "wb-preview";
const OTHER_RACE = "Giro del Piceno";
const EMPTY_RACE = "Gran Premio di Rovigo"; // i prøvedata: ingen ryttere, aldrig ryddet
const ONE = "Holdet stiller ikke op i løbet, og assistenten fylder det ikke.";
const HINT = "Ryd udtagelse: holdet stiller ikke op i løbet, og assistenten fylder det ikke.";
type Body = { rider_ids?: string[]; cleared?: boolean; changes?: Array<{ raceId: string; rider_ids: string[]; cleared?: boolean }> };

/**
 * `cleared`: løb, serveren allerede husker som ryddet. Et gem huskes, så en genindlæsning viser serverens svar.
 * `answers`: prøvens egne svar, sat op FØR siden åbnes. Åbn aldrig siden og genindlæs den straks for at få dem med:
 * WebKit husker de afbrudte filer som fejlede, og appens chunk-reparation genindlæser så siden midt i prøven.
 */
async function openPage(page: Page, { path = "/planning/workbench?show=list", cleared = [] as string[], unknown = false, answers = async () => {} } = {}): Promise<Body[]> {
  const saves: Body[] = [];
  const marks = new Set(cleared);
  const raceOf = (route: Route) => new URL(route.request().url()).pathname.split("/").at(-2)!;
  const answer = (pattern: string, body: (route: Route) => unknown) => page.route(pattern, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() === "PUT") {
      const sent = request.postDataJSON() as Body;
      saves.push(sent);
      if (sent.cleared) marks.add(raceOf(route));
      return json(route, { ok: true, saved: 1 });
    }
    return json(route, body(route));
  });
  await answer("**/api/races/*/selection", (route) => {
    const seed = planningSelectionSeed(raceOf(route));
    return marks.has(raceOf(route)) ? { ...seed, selection: null, cleared: true } : { ...seed, cleared: unknown ? null : false };
  });
  await answer("**/api/races/selection/bulk", () => ({}));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true } }));
  // Fast ur: samme dag som prøvedataens "i dag", så ugedagen ikke ændrer listen (#9504).
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`));
  await answers();
  await login(page);
  await page.goto(path);
  return saves;
}

// Knappen skifter mellem hovedet og den faste bjælke, når hovedet er rullet ud: vent, til den står stille.
async function saveSquad(page: Page) {
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "Gem trup" }).locator("visible=true").first().click();
}

// Billeder til PR'en (kun med SHOT_DIR): de røde rammer er tegnet på, ikke en del af siden.
async function shot(page: Page, name: string, marked: Locator[]) {
  if (!process.env.SHOT_DIR) return;
  for (const el of marked) {
    await el.first().evaluate((node: HTMLElement) => { node.style.outline = "3px solid #d32f2f"; node.style.outlineOffset = "3px"; });
  }
  await marked[0].first().evaluate((node) => node.scrollIntoView({ block: "center" }));
  for (const scheme of ["dark", "light"]) {
    await page.evaluate((s) => document.documentElement.setAttribute("data-theme", s), scheme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${scheme}-${test.info().project.name}.png` });
  }
}

test.beforeEach(async ({ page }) => {
  if (process.env.SHOT_DIR) await page.setViewportSize(test.info().project.name.startsWith("mobile") ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

async function openRace(page: Page, name: string) {
  await page.getByTestId("planning-race-row").filter({ hasText: name }).click(); // på telefonen åbner løbet som et ark
  const bench = page.getByTestId("planning-workbench");
  // Fladens eget navn, ikke bare teksten: et andet løbs flade nævner også løbet ("Deler løbsdage med …").
  await expect(bench).toHaveAccessibleName(name);
  return bench;
}

test("Ryd udtagelse: konsekvensen står ved knappen, og den tomme trup kan gemmes og huskes (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  const bench = await openRace(page, RACE_NAME);
  const clear = bench.getByRole("button", { name: "Ryd udtagelse" });
  await expect(clear).toHaveAccessibleDescription(HINT);
  await expect(page.getByTestId("planning-clear-hint")).toHaveText(HINT);
  await shot(page, "ryd-foer-tryk", [page.getByTestId("planning-clear-hint"), clear]);
  await clear.click();
  const save = page.getByRole("button", { name: "Gem trup" }).locator("visible=true").first();
  await expect(bench).toContainText(ONE);
  await shot(page, "ryddet", [bench.getByText(ONE, { exact: true }), save]);
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
  // Efter gemmet er der intet ugemt, og konsekvensen står der stadig; også når siden hentes igen.
  await expect(save).toBeDisabled();
  await expect(bench).toContainText(ONE);
  await page.reload();
  const again = await openRace(page, RACE_NAME);
  await expect(again).toContainText(ONE);
  await expect(again.getByRole("button", { name: "Ryd udtagelse" })).toHaveCount(0);
});

test("et løb, der er tomt uden at være ryddet, kan ryddes og huskes (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  const row = page.getByTestId("planning-race-row").filter({ hasText: EMPTY_RACE });
  await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  // Løbet ligger i en senere uge, som kan være foldet sammen i listen.
  if (!(await row.count())) for (const week of await page.locator('button[aria-expanded="false"]').filter({ hasText: /^Uge \d+/ }).all()) await week.click();
  const bench = await openRace(page, EMPTY_RACE);
  const save = page.getByRole("button", { name: "Gem trup" }).locator("visible=true").first();
  await expect(bench.getByRole("button", { name: "Ryd udtagelse" })).toBeVisible();
  await expect(bench.getByText(ONE, { exact: true })).toHaveCount(0);
  await expect(save).toBeDisabled();
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench).toContainText(ONE);
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
});

test("Fjern udtagelser i Handlinger: antallet af løb står i sætningen, og løbene sendes som ryddet (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  const item = page.getByTestId("planning-bulk-clear");
  const outcome = /Holdet stiller ikke op i (\d+) løb, og assistenten fylder dem ikke\./;
  await expect(item).toContainText(outcome);
  const count = Number(outcome.exec(await item.innerText())![1]);
  expect(count).toBeGreaterThan(1);
  await shot(page, "fjern-menu", [item]);
  await item.click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  await expect(page.getByTestId("planning-bulk-clear-outcome")).toHaveText(`Holdet stiller ikke op i ${count} løb, og assistenten fylder dem ikke.`);
  await shot(page, "fjern-kladde", [page.getByTestId("planning-bulk-draft")]);
  await page.getByTestId("planning-bulk-save").click();
  await expect.poll(() => saves.length).toBe(1);
  const changes = saves[0].changes ?? [];
  expect(changes.length).toBe(count);
  for (const change of changes) expect(change).toMatchObject({ rider_ids: [], cleared: true });
});

// En trup, der blot ender tom, er ikke ryddet: den sidste rytter er taget ud eller flyttet, og assistenten fylder som før.
const SMALL_RACE = "Omloop van de Denderstreek"; // tre ryttere i prøvedata
const SMALL_SQUAD = ["Yeison Ferreyra", "Jonas Baumann", "Rik Maes"];

test("rytterne taget ud én for én: assistenten udtager som før, og løbet sendes ikke som ryddet (#9504)", async ({ page }) => {
  const saves = await openPage(page);
  const bench = await openRace(page, SMALL_RACE);
  for (const name of SMALL_SQUAD) await bench.getByRole("checkbox", { name: `Vælg ${name}` }).locator("visible=true").uncheck();
  await expect(bench).toContainText("Ingen ryttere udtaget. Assistenten udtager en hel trup, når løbet køres.");
  await expect(bench.getByText(ONE, { exact: true })).toHaveCount(0);
  await saveSquad(page);
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].rider_ids).toEqual([]);
  expect(saves[0]).not.toHaveProperty("cleared");
});

test("Sæson: den sidste rytter taget ud af et løb sendes ikke som en rydning (#9504)", async ({ page }) => {
  const saves = await openPage(page, { path: "/planning/workbench?mode=season" });
  for (const name of SMALL_SQUAD) {
    await page.getByTitle(new RegExp(`${name}, ${SMALL_RACE}: (?!ikke udtaget)`)).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Fjern fra løbet" }).click();
  }
  await page.getByRole("button", { name: /^Gem plan/ }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].changes).toHaveLength(1);
  expect(saves[0].changes![0]).toMatchObject({ raceId: "wb-dender", rider_ids: [] });
  expect(saves[0].changes![0]).not.toHaveProperty("cleared");
});

async function openBoard(page: Page) {
  const riders = planningSelectionSeed("wb-dender")!.riders.slice(0, 12);
  // Navn, klasse, etaper og datoer er sidens egne prøvedata, så kolonnerne aldrig siger noget andet end resten af siden.
  const column = (id: string, rider_ids: string[]) => {
    const race = PLANNING_SEASON_SEED.races.find((r) => r.id === id)!;
    const { gameDayStart: start, gameDayEnd: end } = race;
    const noon = (gameDay: number) => Date.parse(`${PLANNING_SEASON_SEED.dayDates.find((d) => d.gameDay === gameDay)!.date}T12:00:00Z`);
    return {
      id, name: race.name, race_class: race.raceClass, race_type: race.stages > 1 ? "stage_race" : "single", stages: race.stages, status: "scheduled",
      window: { start: noon(start), end: noon(end) }, bindingWindow: { start, end }, game_day: start, game_day_end: end,
      size: { min: race.sizeMin, max: race.sizeMax }, withdrawn: false, counts: { selected: rider_ids.length, target: race.sizeMax }, riders,
      selection: rider_ids.length ? { rider_ids, captain_id: rider_ids[0], sprint_captain_id: null, hunter_id: null, is_auto_filled: false } : null,
    };
  };
  // Sæsonens dag 16 i prøvedata: i morgen, hvor begge løb starter.
  const startDay = PLANNING_SEASON_SEED.races.find((r) => r.id === "wb-dender")!.gameDayStart;
  const boardDay = PLANNING_SEASON_SEED.dayDates.findIndex((d) => d.gameDay === startDay) + 1;
  const board = { enabled: true, season: { id: "s", number: 1 }, currentDay: boardDay - 1, focusDay: boardDay, timeline: { totalDays: 60, currentDay: boardDay - 1, days: [] }, bindingMap: {},
    columns: [column("wb-dender", [riders[0].id]), column("wb-preview", [])] };
  await page.route("**/api/races/distribution**", (route) => route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, board));
  const saves = await openPage(page, { path: `/planning/workbench?day=${boardDay}` });
  return { saves, column: page.locator("#race-col-wb-dender"), board, emptyColumn: () => { board.columns[0] = column("wb-dender", []); } };
}

test("Fordel ryttere: et dobbeltklik på Gem sender ét gem (#9504)", async ({ page }) => {
  const { saves, column } = await openBoard(page);
  await column.getByRole("button", { name: "Ryd udtagelse" }).click();
  // To klik i samme opgave: det andet kommer, før siden har tegnet det første (login-opslaget venter).
  await page.getByRole("button", { name: /Gem ændringer/ }).evaluate((button: HTMLElement) => { button.click(); button.click(); });
  await expect.poll(() => saves.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(saves).toHaveLength(1);
});

test("Fordel ryttere: Ryd og gem fejler, men truppen er tømt: Gem bliver stående, så rydningen kan gemmes igen (#9504)", async ({ page }) => {
  const { saves, column, emptyColumn } = await openBoard(page);
  let fail = true;
  await page.route("**/api/races/wb-dender/selection", (route) => {
    if (route.request().method() !== "PUT" || !fail) return route.fallback();
    // Serveren naaede at fjerne rytterne, men ikke at huske loebet som ryddet.
    emptyColumn();
    return route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: JSON.stringify({ error: "generic" }) });
  });
  const save = page.getByRole("button", { name: /Gem ændringer/ });
  await column.getByRole("button", { name: "Ryd udtagelse" }).click();
  await save.click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(save).toBeVisible();
  fail = false;
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
});

test("Fordel ryttere: kun Ryd udtagelse er en rydning; den sidste rytter taget ud er ikke (#9504)", async ({ page }) => {
  const { saves, column } = await openBoard(page);
  const save = page.getByRole("button", { name: /Gem ændringer/ });
  await column.getByRole("button", { name: "Fjern rytter" }).locator("visible=true").first().click();
  await expect(column.getByTestId("column-cleared")).toHaveCount(0);
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].rider_ids).toEqual([]);
  expect(saves[0]).not.toHaveProperty("cleared");
  // Prøvens server svarer stadig med rytteren, så kolonnen kan ryddes bagefter.
  await column.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(column.getByTestId("column-cleared")).toHaveText(ONE);
  await save.click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1]).toMatchObject({ rider_ids: [], cleared: true });
});

test("et løb ryddet i Handlinger-kladden: arbejdsfladen siger ikke samtidig, at assistenten fylder det (#9504)", async ({ page }) => {
  await openPage(page);
  const bench = await openRace(page, SMALL_RACE);
  await expect(bench).toContainText(/Assistenten fylder/);
  if (test.info().project.name.startsWith("mobile")) await page.keyboard.press("Escape");
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  await openRace(page, SMALL_RACE);
  await expect(page.getByTestId("planning-bulk-open-note")).toBeVisible();
  await expect(bench.getByText(/Assistenten fylder|assistenten fylder det ikke\.$/).filter({ hasNotText: "Ryd udtagelse:" })).toHaveCount(0);
});

const UNKNOWN = "Siden kan ikke se lige nu, om du har ryddet løbet. Genindlæs den for at tjekke det.";
test("kan serveren ikke se, om et tomt løb er ryddet, siger arbejdsfladen det, og løbet kan stadig ryddes (#9504)", async ({ page }) => {
  const saves = await openPage(page, { unknown: true });
  await expect(page.getByTestId("planning-race-row").first()).toBeVisible();
  if (!(await page.getByTestId("planning-race-row").filter({ hasText: EMPTY_RACE }).count())) for (const week of await page.locator('button[aria-expanded="false"]').filter({ hasText: /^Uge \d+/ }).all()) await week.click();
  const bench = await openRace(page, EMPTY_RACE);
  await expect(bench).toContainText(UNKNOWN);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench).toContainText(ONE);
  await saveSquad(page);
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ rider_ids: [], cleared: true });
});

// Løbssidens udtagelsespanel (den anden flade, der viser den samme trup).
const PANEL_RACE = { id: "wb-rovigo", name: EMPTY_RACE, race_type: "single", race_class: "Class1", stages: 1, edition_year: 2026, status: "scheduled", season: { id: "season-e2e", number: 1 }, pool_race: null };
async function openPanel(page: Page, cleared: string[], unknown = false) {
  await page.route("**/rest/v1/races**", (route) => json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? PANEL_RACE : [PANEL_RACE]));
  await page.route("**/rest/v1/race_results**", (route) => json(route, []));
  await openPage(page, { path: "/races/wb-rovigo?tab=team", cleared, unknown });
  return page.getByTestId("selection-partial-hint");
}

test("løbssidens udtagelse siger ikke, at assistenten udtager, når løbet er ryddet (#9504)", async ({ page }) => {
  const hint = await openPanel(page, ["wb-rovigo"]);
  await expect(hint).toHaveText(ONE);
  await shot(page, "panel", [hint]);
});

test("løbssidens udtagelse: et tomt løb, der ikke er ryddet, fyldes stadig af assistenten (#9504)", async ({ page }) => {
  await expect(await openPanel(page, [])).toHaveText("Ingen ryttere udtaget. Assistenten udtager en hel trup, når løbet køres.");
});

test("løbssidens udtagelse åbner stadig, når serveren ikke kan se, om løbet er ryddet, og lover intet om assistenten (#9504)", async ({ page }) => {
  await expect(await openPanel(page, [], true)).toHaveText(UNKNOWN);
});

// Et gem uden svar: serveren kan have tømt truppen, selvom spilleren ser en fejl. Siden må derefter kun vise det, serveren har.
/** PUT afbrydes. `committed`: serveren nåede at gemme; `reads`: kan løbet hentes bagefter? */
/** `held`: loebet hentes foerst, naar loeftet er indfriet. */
async function loseSaves(page: Page, state: { committed: boolean; reads: boolean; seasonReads?: boolean; held?: Promise<void> }) {
  let lost = false;
  const emptied = () => lost && state.committed;
  await page.route("**/api/races/*/selection", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    if (route.request().method() === "PUT") { lost = true; return route.abort("connectionreset"); }
    if (lost && state.held) await state.held;
    if (lost && !state.reads) return route.abort("connectionreset");
    const seed = planningSelectionSeed(new URL(route.request().url()).pathname.split("/").at(-2)!);
    return json(route, emptied() ? { ...seed, selection: null, cleared: true } : { ...seed, cleared: false });
  });
  await page.route("**/api/races/selection/bulk", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    lost = true;
    return route.abort("connectionreset");
  });
  await page.route("**/api/races/selection/season**", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    if (lost && state.seasonReads === false) return route.abort("connectionreset");
    return json(route, emptied() ? { ...PLANNING_SEASON_SEED, entries: [] } : PLANNING_SEASON_SEED);
  });
}
const isMobile = () => test.info().project.name.startsWith("mobile");
const FULL = /[1-9] af \d+ valgt/;
const EMPTY = /0 af \d+ valgt/;

async function clearAndLose(page: Page, state: { committed: boolean; reads: boolean }) {
  await openPage(page);
  await loseSaves(page, state);
  const bench = await openRace(page, RACE_NAME);
  await expect(bench).toContainText(FULL);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await saveSquad(page);
  return bench;
}

test("Ryd og gem, svaret går tabt, men serveren har ryddet: løbet står som gemt og tomt (#9504)", async ({ page }) => {
  const bench = await clearAndLose(page, { committed: true, reads: true });
  await expect(bench.getByText("Truppen er gemt.")).toBeVisible();
  await expect(bench).toContainText(ONE);
  await expect(bench).toContainText(EMPTY);
  await expect(bench.getByTestId("planning-unsaved-marker")).toHaveCount(0);
});

test("Ryd og gem uden svar, derefter Kassér: siden viser den trup, serveren har nu (#9504)", async ({ page }) => {
  const state = { committed: true, reads: false };
  const bench = await clearAndLose(page, state);
  await expect(bench.getByRole("alert")).toBeVisible();
  state.reads = true; // forbindelsen er tilbage, når spilleren kasserer
  await bench.getByRole("button", { name: "Kassér ændringer" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toHaveCount(0);
  await expect(bench).toContainText(EMPTY);
  await expect(bench).toContainText(ONE);
  if (isMobile()) await page.keyboard.press("Escape");
  await expect(page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME })).toContainText("8 mangler");
});

test("Ryd og gem uden svar, derefter Kassér og åbn/luk: siden går først videre, når løbet er hentet igen (#9504)", async ({ page }) => {
  let release = () => {};
  const state = { committed: true, reads: true, held: new Promise<void>((r) => { release = r; }) };
  const bench = await clearAndLose(page, state);
  await expect(bench.getByRole("alert")).toBeVisible();
  // Telefon: arket lukkes (Kassér og luk). Computer: et andet løb åbnes (Kassér og åbn).
  if (isMobile()) await page.keyboard.press("Escape");
  else await page.getByTestId("planning-race-row").filter({ hasText: OTHER_RACE }).click();
  await page.getByTestId("planning-unsaved-bar").getByRole("button", { name: "Kassér", exact: true }).click();
  await page.waitForTimeout(400);
  await expect(bench).toContainText(RACE_NAME);
  await expect(bench).not.toContainText(OTHER_RACE);
  release();
  if (isMobile()) await expect(bench).toHaveCount(0);
  else await expect(bench).toContainText(OTHER_RACE);
  await expect(page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME })).toContainText("8 mangler");
});

test("et afmeldt løb, gemt uden svar, derefter Kassér: listen viser, at holdet er meldt til igen (#9504)", async ({ page }) => {
  let lost = false;
  await openPage(page, { answers: async () => {
    await page.route("**/api/races/selection/season**", (route) => route.request().method() === "OPTIONS" ? route.fallback()
      : json(route, { ...PLANNING_SEASON_SEED, withdrawnRaceIds: lost ? [] : [RACE_ID] }));
    await page.route("**/api/races/*/selection", (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      if (route.request().method() === "PUT") { lost = true; return route.abort("connectionreset"); }
      const seed = planningSelectionSeed(new URL(route.request().url()).pathname.split("/").at(-2)!)!;
      // Gemmet naaede serveren: holdet er meldt til igen og har sin trup.
      return json(route, lost ? { ...seed, cleared: false } : { ...seed, withdrawn: true, cleared: false });
    });
  } });
  const row = page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME });
  await expect(row).toContainText("Afmeldt");
  const bench = await openRace(page, RACE_NAME);
  await bench.getByRole("button", { name: "Foreslå trup" }).click();
  await saveSquad(page);
  await expect(bench.getByRole("alert")).toBeVisible();
  await bench.getByRole("button", { name: "Kassér ændringer" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toHaveCount(0);
  if (isMobile()) await page.keyboard.press("Escape");
  await expect(row).not.toContainText("Afmeldt");
});

test("Ryd og gem uden svar, løbet kan ikke hentes, og sæsonen svarer aldrig: Kassér slipper siden igen (#9504)", async ({ page }) => {
  test.setTimeout(45_000);
  const state = { committed: true, reads: false };
  const bench = await clearAndLose(page, state);
  await expect(bench.getByRole("alert")).toBeVisible();
  await page.route("**/api/races/selection/season**", (route) => route.request().method() === "OPTIONS" ? route.fallback() : new Promise(() => {}));
  await bench.getByRole("button", { name: "Kassér ændringer" }).click();
  // Sæsonen hentes med en tidsgrænse: siden viser en fejl med Prøv igen i stedet for at vente for evigt.
  await expect(page.getByRole("button", { name: "Prøv igen" }).first()).toBeVisible({ timeout: 20_000 });
});

for (const withdraw of [true, false]) {
  test(`${withdraw ? "Afmeld" : "Deltag igen"} uden svar: løbet hentes igen, og listen viser, hvad serveren har (#9504)`, async ({ page }) => {
    let lost = false;
    const out = () => (lost ? withdraw : !withdraw);
    await openPage(page, { answers: async () => {
      await page.route("**/api/races/selection/season**", (route) => route.request().method() === "OPTIONS" ? route.fallback()
        : json(route, { ...PLANNING_SEASON_SEED, withdrawnRaceIds: out() ? [RACE_ID] : [] }));
      await page.route("**/api/races/*/selection", (route) => {
        if (route.request().method() === "OPTIONS") return route.fallback();
        const seed = planningSelectionSeed(new URL(route.request().url()).pathname.split("/").at(-2)!)!;
        return json(route, { ...seed, withdrawn: out(), cleared: false });
      });
      await page.route("**/api/races/*/withdrawal", (route) => {
        if (route.request().method() === "OPTIONS") return route.fallback();
        lost = true; // serveren naaede det, men svaret gik tabt
        return route.abort("connectionreset");
      });
    } });
    const row = page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME });
    if (withdraw) await expect(row).not.toContainText("Afmeldt");
    else await expect(row).toContainText("Afmeldt");
    const bench = await openRace(page, RACE_NAME);
    await bench.getByTestId("planning-withdraw").click();
    if (withdraw) await page.getByTestId("planning-withdraw-confirm").click();
    await expect(bench.getByRole("alert")).toBeVisible();
    if (isMobile()) await page.keyboard.press("Escape");
    if (withdraw) await expect(row).toContainText("Afmeldt");
    else await expect(row).not.toContainText("Afmeldt");
  });
}

test("Afmeld uden svar, og serveren har ikke afmeldt: løbet bliver i Handlinger-kladden (#9504)", async ({ page }) => {
  await openPage(page);
  await page.route("**/api/races/*/withdrawal", (route) => route.request().method() === "OPTIONS" ? route.fallback() : route.abort("connectionreset"));
  const row = page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME });
  await expect(row).toContainText("Klar");
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  const draft = page.getByTestId("planning-bulk-draft");
  const before = (await draft.textContent()) ?? "";
  expect(before).toContain("fjernet i");
  const bench = await openRace(page, RACE_NAME);
  await bench.getByTestId("planning-withdraw").click();
  // Kladden fra Handlinger gaar tabt, saa spoergsmaalet siger det. Escape lukker kun spoergsmaalet, ikke arket bagved.
  const ask = page.getByRole("dialog", { name: "Vil du afmelde holdet?" });
  await expect(ask).toContainText("De forsvinder");
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(bench.getByTestId("planning-withdraw")).toBeVisible();
  await bench.getByTestId("planning-withdraw").click();
  await page.getByTestId("planning-withdraw-confirm").click();
  await expect(bench.getByRole("alert")).toBeVisible();
  if (isMobile()) await page.keyboard.press("Escape");
  // Serverens status er uaendret (ikke afmeldt): kladden og Fortryd skal stadig have loebet.
  await expect(row).not.toContainText("Afmeldt");
  await expect(draft).toHaveText(before);
});

test("Massegem med trupper og afmeldinger, svaret på afmeldingerne går tabt: teksten siger ikke, at de ikke blev gemt (#9504)", async ({ page }) => {
  await openPage(page);
  await page.route("**/api/races/withdrawals/bulk", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const body = route.request().postDataJSON() as { dry_run?: boolean };
    return body.dry_run ? json(route, { ok: true }) : route.abort("connectionreset");
  });
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-next").click();
  await page.getByTestId("planning-bulk-withdraw").click();
  await page.getByTestId("planning-bulk-save").click();
  const draft = page.getByTestId("planning-bulk-draft");
  await expect(draft).toContainText("Trupperne blev gemt. Der kom intet svar om afmeldingerne, så listen viser nu, om de blev gemt.");
  await expect(draft).not.toContainText("Afmeldingerne blev ikke gemt");
  // Serveren har ikke afmeldt løbet: efter genlæsningen viser listen dens status, ikke kladdens "Afmeldt".
  const next = page.getByTestId("planning-race-row").filter({ hasText: "Giro del Piceno" });
  await expect(next).not.toContainText("Afmeldt");
  await expect(next).not.toContainText("Kladde", { ignoreCase: true });
  await shot(page, "massegem-afmeld-uden-svar", [draft, next]);
});

test("Massegem med trupper og afmeldinger uden svar, og sæsonen kan ikke hentes: teksten siger, at det er uvist (#9504)", async ({ page }) => {
  await openPage(page);
  let lost = false;
  await page.route("**/api/races/withdrawals/bulk", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const body = route.request().postDataJSON() as { dry_run?: boolean };
    if (body.dry_run) return json(route, { ok: true });
    lost = true;
    return route.abort("connectionreset");
  });
  await page.route("**/api/races/selection/season**", (route) => {
    if (route.request().method() === "OPTIONS" || !lost) return route.fallback();
    return route.abort("connectionreset");
  });
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-next").click();
  await page.getByTestId("planning-bulk-withdraw").click();
  await page.getByTestId("planning-bulk-save").click();
  const draft = page.getByTestId("planning-bulk-draft");
  await expect(draft).toContainText("Trupperne blev gemt. Der kom intet svar om afmeldingerne, så det er uvist, om de blev gemt. Genindlæs siden for at se det.");
  await expect(draft).not.toContainText("listen viser nu");
  // Listen viser stadig kladdens afmelding; teksten påstår ikke, at det er serverens status.
  await expect(page.getByTestId("planning-race-row").filter({ hasText: "Giro del Piceno" })).toContainText("Afmeldt");
  await shot(page, "massegem-afmeld-uden-svar-uden-liste", [draft]);
});

test("Ryd og gem nåede aldrig serveren, derefter Kassér: den gemte trup er der stadig (#9504)", async ({ page }) => {
  const bench = await clearAndLose(page, { committed: false, reads: true });
  await expect(bench.getByRole("alert")).toBeVisible();
  await bench.getByRole("button", { name: "Kassér ændringer" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toHaveCount(0);
  await expect(bench).toContainText(FULL);
});

test("Ryd og gem uden svar, og løbet kan ikke hentes: Kassér viser en fejl, ikke den gamle trup (#9504)", async ({ page }) => {
  const state = { committed: true, reads: false };
  const bench = await clearAndLose(page, state);
  await expect(bench.getByRole("alert")).toBeVisible();
  await bench.getByRole("button", { name: "Kassér ændringer" }).click();
  await expect(bench.getByRole("button", { name: "Prøv igen" })).toBeVisible();
  await expect(bench).not.toContainText(FULL);
  state.reads = true;
  await bench.getByRole("button", { name: "Prøv igen" }).click();
  await expect(bench).toContainText(EMPTY);
});

for (const seasonReads of [true, false]) {
  test(`Fjern udtagelser uden svar, derefter Fortryd: ${seasonReads ? "listen viser det, serveren har" : "kan sæsonen ikke hentes, vises en fejl, ikke de gamle trupper"} (#9504)`, async ({ page }) => {
    await openPage(page);
    await loseSaves(page, { committed: true, reads: true, seasonReads });
    const row = page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME });
    await expect(row).toContainText("Klar");
    await page.getByTestId("planning-bulk-menu").click();
    await page.getByTestId("planning-bulk-scope-season").click();
    await page.getByTestId("planning-bulk-clear").click();
    await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
    await page.getByTestId("planning-bulk-save").click();
    await expect(page.getByTestId("planning-bulk-draft")).not.toContainText("Intet blev gemt");
    await page.getByTestId("planning-bulk-undo").click();
    if (seasonReads) await expect(row).toContainText("8 mangler");
    else {
      await expect(page.getByRole("button", { name: "Prøv igen" }).first()).toBeVisible();
      await expect(row).toHaveCount(0);
    }
  });
}

test("telefon: arket åbner med det løb, spilleren trykkede på, og viser aldrig det forrige først (#9504)", async ({ page }) => {
  test.skip(!isMobile(), "arket findes kun på telefon");
  await openPage(page);
  // Et andet løb er valgt i forvejen (siden vælger selv det første, der mangler en trup).
  await expect(page).toHaveURL(/race=/);
  expect(new URL(page.url()).searchParams.get("race")).not.toBe(RACE_ID);
  // Hver eneste overskrift, arket når at vise, også i ét billede: et tryk på "Afmeld" imens ville ramme det forkerte løb.
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { sheetTitles: string[] }).sheetTitles = []);
    new MutationObserver(() => {
      const title = document.querySelector("[data-testid=planning-sheet-title]")?.textContent;
      if (title && title !== seen.at(-1)) seen.push(title);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await openRace(page, RACE_NAME);
  expect(await page.evaluate(() => (window as unknown as { sheetTitles: string[] }).sheetTitles)).toEqual([RACE_NAME]);
});

test("telefon: fortryder spilleren et løb med det samme, ender arket på det sidste tryk (#9504)", async ({ page }) => {
  test.skip(!isMobile(), "arket findes kun på telefon");
  await openPage(page);
  await expect(page).toHaveURL(/race=/);
  const chosenId = new URL(page.url()).searchParams.get("race");
  await expect(page.locator("[data-testid=planning-race-row][aria-pressed=true]")).toHaveCount(1);
  // Begge tryk i samme omgang: det første skift er stadig undervejs, når det andet kommer.
  await page.evaluate((other) => {
    const rows = [...document.querySelectorAll<HTMLElement>("[data-testid=planning-race-row]")];
    const chosen = rows.find((row) => row.getAttribute("aria-pressed") === "true");
    rows.find((row) => row.textContent?.includes(other))?.click();
    chosen?.click();
  }, RACE_NAME);
  const title = page.getByTestId("planning-sheet-title");
  await expect(title).toBeVisible();
  // Giv det første skift tid til at lande, hvis det stadig kunne: arket må ikke skifte væk igen.
  await page.waitForTimeout(500);
  await expect(title).not.toHaveText(RACE_NAME);
  expect(new URL(page.url()).searchParams.get("race")).toBe(chosenId);
});

// ── #8419: gennemgangen før beta ────────────────────────────────────────────
test("Kopiér og Foreslå trup står kun på fanen Trup, og forslagslinjen forsvinder ved gem (#8419)", async ({ page }) => {
  const saves = await openPage(page, { answers: async () => {
    await page.route("**/api/races/selection/auto/propose", (route) => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
      const body = request.postDataJSON();
      return json(route, previewAssistantProposals(body.race_ids, body.overrides));
    });
  } });
  const bench = await openRace(page, RACE_NAME);
  const suggest = bench.getByRole("button", { name: "Foreslå trup" });
  await expect(suggest).toBeVisible();
  for (const tab of ["Taktik", "Formtop", "Startlister"]) {
    await bench.getByTestId("planning-view-switch").getByRole("button", { name: tab }).click();
    await expect(suggest).toHaveCount(0);
  }
  await bench.getByTestId("planning-view-switch").getByRole("button", { name: "Trup" }).click();
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await suggest.click();
  await expect(bench).toContainText("Forslag til trup.");
  await saveSquad(page);
  await expect.poll(() => saves.length).toBe(1);
  await expect(bench).toContainText("Truppen er gemt.");
  await expect(bench).not.toContainText("Forslag til trup.");
});

test("en kladde tæller ikke som gemt i sidehovedet, og gemmet kvitterer (#8419)", async ({ page }) => {
  await openPage(page);
  const head = page.getByText(/løb mangler en trup de næste 8 dage/).first();
  const before = await head.innerText();
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  const draft = page.getByTestId("planning-bulk-draft");
  await expect(draft).toContainText("Kladde.");
  await expect(head).toHaveText(before);
  await page.getByTestId("planning-bulk-save").click();
  await expect(draft).toHaveText(/^Ændringerne i \d+ løb er gemt\.$/);
  await expect(head).not.toHaveText(before);
});

test("Sæson: en skadet rytters celle siger det og tilbyder ingen roller (#8419)", async ({ page }) => {
  const riders = PLANNING_SEASON_SEED.riders.map((r) => ({ ...r, injured: true }));
  await openPage(page, { path: "/planning/workbench?mode=season", answers: async () => {
    await page.route("**/api/races/selection/season**", (route) => route.request().method() === "OPTIONS" ? route.fallback() : json(route, { ...PLANNING_SEASON_SEED, riders }));
  } });
  const matrix = page.getByTestId("season-matrix-entries");
  // Et løb, der ikke er startet: det første i gitteret er i gang og låst.
  await matrix.locator("tbody button:not([disabled]):visible").and(page.getByTitle(/Grand Prix de Wallonie/)).first().click();
  await expect(page.getByTestId("season-cell-injured")).toContainText("Skadede ryttere kan ikke udtages.");
  await expect(page.getByRole("option")).toHaveCount(0);
});
