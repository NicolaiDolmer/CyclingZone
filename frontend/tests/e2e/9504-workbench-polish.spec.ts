import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningBrowseSeed, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #9504: det der manglede på den nye planlægningsside. Kører på dansk (stabilizePage) med prøvedata.
// Prøvedataens løbsdag for i dag er 200 i databasen og skal vises som 201.
const RACE_NAME = "Tour de Preview";
const RACE_LINK = 'a[href="/races/wb-preview"]';
const TODAY_SHOWN = 201;
const LOCKED = "wb-r02";
const mobile = () => test.info().project.name.startsWith("mobile");
// Fast ur (Codex P1): samme dato som prøvedataens "i dag" (København), kl. 12, både i svaret og i browseren.
const FIXED_NOW = new Date(`${PLANNING_PREVIEW_TODAY}T11:00:00Z`);

async function setup(page: Page, flags: Record<string, boolean>, flagDelay: number | Promise<void> = 0) {
  const answer = (pattern: string, body: (url: URL) => unknown, delay: number | Promise<void> = 0) => page.route(pattern, async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (typeof delay === "number") { if (delay) await new Promise((resolve) => setTimeout(resolve, delay)); } else await delay;
    return json(route, body(new URL(request.url())));
  });
  await answer("**/api/races/*/selection", (url) => ({
    ...planningSelectionSeed(url.pathname.split("/").at(-2)!),
    trainNowLock: { riderIds: [LOCKED], pressedAt: FIXED_NOW.toISOString() },
  }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/distribution/browse**", () => planningBrowseSeed());
  await answer("**/api/feature-flags**", () => ({ flags }), flagDelay);
  await page.clock.setFixedTime(FIXED_NOW);
  await login(page);
}

/** På telefonen står løbslisten og Handlinger i visningen Liste (#8419); på computeren er begge altid i Uge. */
const LIST = "/planning/workbench?show=list";

async function openRace(page: Page, path = LIST) {
  await setup(page, { planning_workbench: true, tanstack_table_9074: true });
  await page.goto(path);
  await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click();
  const bench = page.getByTestId("planning-workbench");
  // Løbets egen overskrift: det forrige løb nævner også navnet ("Deler løbsdage med").
  await expect(bench.or(page.getByTestId("planning-sheet-title")).locator(RACE_LINK).locator("visible=true").first()).toBeVisible();
  return bench;
}

// Billeder til PR'en (kun med SHOT_DIR): de røde rammer er tegnet på, ikke en del af siden.
async function shot(page: Page, name: string, marked: Locator[]) {
  if (!process.env.SHOT_DIR) return;
  if (await marked[0].count()) await marked[0].first().evaluate((el) => el.scrollIntoView({ block: "center" }));
  for (const locator of marked) {
    for (const el of await locator.locator("visible=true").all()) {
      await el.evaluate((node) => {
        const r = node.getBoundingClientRect();
        const box = document.createElement("div");
        box.className = "shot-frame";
        box.style.cssText = `position:fixed;z-index:99999;pointer-events:none;border:3px solid #d32f2f;border-radius:6px;left:${r.left - 5}px;top:${r.top - 5}px;width:${r.width + 10}px;height:${r.height + 10}px`;
        document.body.append(box);
      });
    }
  }
  for (const scheme of ["dark", "light"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), scheme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${scheme}-${test.info().project.name}.png` });
  }
  await page.evaluate(() => document.querySelectorAll(".shot-frame").forEach((el) => el.remove()));
}

test.beforeEach(async ({ page }) => {
  if (process.env.SHOT_DIR) await page.setViewportSize(mobile() ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("ugeoversigten viser løbsdagen som resten af spillet og i ental (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true });
  await page.goto("/planning/workbench?show=week");
  const labels = page.locator('span[title^="Løbsdag"]');
  await shot(page, "uge", [labels]);
  await expect(page.locator(`span[title="Løbsdag ${TODAY_SHOWN}"]`)).toBeVisible();
  await expect(page.locator('span[title^="Løbsdage"]')).toHaveCount(0);
});

test("#9450 trupkolonnerne beholder deres rækkefølge og telefonens gemte valg", async ({ page }) => {
  await page.setViewportSize(mobile() ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  if (mobile()) {
    await page.addInitScript(() => {
      localStorage.setItem("cz-planning-mobileColumns", '["form","fatigue","rating"]');
    });
  }
  const bench = await openRace(page);
  const table = bench.getByTestId("planning-squad-table");
  await expect(table.getByTestId("planning-squad-row").first()).toBeVisible();
  const headers = table.locator("thead th:visible");
  const labels = () => headers.evaluateAll(cells => cells.map(c => c.querySelector("button")?.textContent?.trim()));
  if (mobile()) {
    await expect.poll(labels).toEqual(["Rytter", "Rating", "Form", "Træthed"]);
    const role = table.getByTestId("planning-squad-row").getByText("Sprinter", { exact: true }).locator("visible=true").first();
    await expect(role).toHaveClass("text-2xs text-cz-3");
    await expect(table.locator('[title^="Naturlig rolle:"]:visible')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("cz-planning-mobileColumns"))).toBe('["form","fatigue","rating"]');
    return;
  }
  await expect.poll(labels).toEqual(["Vælg", "Rytter", "Status", "Rolle", "Type", "Rating", "Form", "Match"]);
  await page.evaluate(() => document.fonts.ready);
  const roles = table.locator('td [title^="Naturlig rolle:"]');
  await expect(roles.first()).toBeVisible();
  expect(await roles.evaluateAll(items => items.filter(el =>
    el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) + 1
  ).map(el => el.textContent))).toEqual([]);
  expect(await table.locator("th:visible, td:visible").evaluateAll(cells =>
    cells.filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.textContent))).toEqual([]);
});

test("en låst rytter har en synlig grund, og Træn nu-beskeden vises (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await expect(bench.getByTestId("planning-squad-row").first()).toBeVisible();
  const banner = bench.getByTestId("train-now-lock-banner");
  const lockedRow = bench.getByTestId("planning-squad-row").filter({ hasText: "Wilson Maldonado" });
  const busyRow = bench.getByTestId("planning-squad-row").filter({ hasText: "Jonas Baumann" });
  await shot(page, "besked", [banner]);
  await shot(page, "laast", [lockedRow, busyRow]);
  await expect(banner).toContainText("Låst i dag.");
  await expect(lockedRow.getByText("Trænede i dag").locator("visible=true")).toBeVisible();
  if (mobile()) await expect(busyRow.getByText("I Omloop van de Denderstreek").locator("visible=true")).toBeVisible();
  else await expect(busyRow.getByTestId("planning-busy-race")).toHaveText("KørerOmloop van de Denderstreek"); // to linjer (#8419)
  // Hele ord, ingen forkortelser (ejerregel), og grunden gør ikke rækken højere: 33 px på computer.
  const injuredRow = bench.getByTestId("planning-squad-row").filter({ hasText: "Joaquin Ibarra" });
  await expect(injuredRow.getByText("Skadet", { exact: true }).locator("visible=true")).toBeVisible();
  await expect(bench.getByTestId("planning-squad-table")).not.toContainText("SKD");
  if (!mobile()) {
    const heights = await bench.getByTestId("planning-squad-row").evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
    expect(new Set(heights)).toEqual(new Set([33]));
    await expect(lockedRow.getByTestId("planning-lock-reason")).toBeVisible();
    await expect(injuredRow.getByText(/^Rask igen /).locator("visible=true")).toBeVisible();
    // Rollens tekst er ikke klippet af den lavere kontrol: 26 px uden luft over og under.
    expect(await bench.getByTestId("planning-squad-table").locator("tbody select:visible").first().evaluate((el) => [el.getBoundingClientRect().height, getComputedStyle(el).paddingTop])).toEqual([26, "0px"]);
    await expect(bench.getByTestId("planning-lock-reason").locator("visible=true")).toHaveCount(await bench.getByTestId("planning-lock-reason").count());
  }
  // Tabellen må stadig ikke rulle vandret, heller ikke på en mindre computerskærm.
  for (const width of mobile() ? [390] : [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => bench.getByTestId("planning-squad-table").evaluate((el) => el.scrollWidth - el.clientWidth), { message: `${width} px` }).toBeLessThanOrEqual(1);
  }
});

test("løbsnavnet linker til løbssiden (#9504)", async ({ page }) => {
  await openRace(page);
  await expect(page.locator(RACE_LINK).locator("visible=true").first()).toHaveText(RACE_NAME);
});

test("løbsnavnet i mobilarket har en trykflade på mindst 44 px (#9504)", async ({ page }) => {
  test.skip(!mobile(), "arket findes kun på telefon");
  await openRace(page);
  const link = page.getByTestId("planning-sheet-title").getByRole("link", { name: RACE_NAME });
  await shot(page, "ark", [link]);
  const box = await link.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
});

test("Startlister har et fast link til andre divisioner (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByText("Startlister", { exact: true }).click();
  await expect(bench.getByTestId("planning-startlists")).toBeVisible();
  const link = bench.getByTestId("planning-other-divisions");
  await shot(page, "startlister", [link]);
  await expect(link).toHaveText("Andre divisioner");
  await link.click();
  await expect(page).toHaveURL(/scope=others/);
  const board = page.getByTestId("planning-distribute");
  // Sidens egen overskrift ved siden af "Tilbage til ugen", ikke den inde i tavlen.
  const heading = board.locator(":scope > div > h2");
  await expect(heading).toBeVisible();
  await expect(heading).toHaveText("Startlister");
  await board.getByRole("button", { name: "Tilbage til ugen" }).click();
  await expect(page).not.toHaveURL(/scope=/);
});

test("ugemte ændringer: linket væk spørger først, og nej bliver på siden (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.locator(RACE_LINK).locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
  await expect(page).toHaveURL(/\/planning\/workbench/);
});

/** Tæller spørgsmålene og svarer nej. */
function refuseToLeave(page: Page) {
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  return asked;
}

test("ugemte ændringer: Andre divisioner spørger først, og nej bliver på fanen (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  await bench.getByText("Startlister", { exact: true }).click();
  // Listen hentes først nu; linket flytter sig, når den kommer.
  await expect(bench.getByTestId("planning-startlists")).toContainText("Equipo Ejemplo");
  const asked = refuseToLeave(page);
  await bench.getByTestId("planning-other-divisions").click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
  await expect(page).not.toHaveURL(/scope=others/);
  await expect(bench.getByTestId("planning-startlists")).toBeVisible();
});

test("ugemte ændringer: alle veje væk fra siden spørger først: Holdstrategi, menuen og browserens tilbage (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true });
  await page.goto("/dashboard");
  await page.evaluate(() => {
    history.pushState({ idx: ((history.state as { idx?: number } | null)?.idx ?? 0) + 1 }, "", "/planning/workbench?show=list");
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  });
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  await expect(page.getByTestId("planning-bulk-draft")).toBeVisible();
  const asked = refuseToLeave(page);
  const question = "Du har ugemte ændringer. Forlad uden at gemme?";
  await page.getByTestId("planning-strategy-link").click();
  await expect.poll(() => asked).toEqual([question]);
  await page.locator(`a[href="${mobile() ? "/dashboard" : "/help"}"]`).locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual([question, question]);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual([question, question, question]);
  await expect(page).toHaveURL(/\/planning\/workbench/);
  await expect(page.getByTestId("planning-bulk-draft")).toBeVisible();
});

test("telefon: fejler \"Gem og åbn\" fra Liste, vises løbet med grunden (#8419)", async ({ page }) => {
  test.skip(!mobile(), "på computeren står løbet ved siden af listen");
  await setup(page, { planning_workbench: true, tanstack_table_9074: true });
  await page.route("**/api/races/*/selection", (route) => route.request().method() === "PUT"
    ? route.fulfill({ status: 400, contentType: "application/json", headers: corsHeaders(route.request()), body: JSON.stringify({ error: "selection_race_started" }) })
    : route.fallback());
  await page.goto("/planning/workbench?race=wb-preview");
  const bench = page.getByTestId("planning-workbench");
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  const views = page.getByTestId("planning-head-controls");
  await views.getByRole("button", { name: "Liste", exact: true }).click();
  await expect(bench).toBeHidden();
  await page.getByTestId("planning-race-row").filter({ hasText: "Omloop van de Denderstreek" }).click();
  await page.getByRole("button", { name: "Gem og åbn" }).click();
  // Intet er gemt: løbet kommer frem igen med fejlen, og kladden er der stadig.
  await expect(bench).toBeVisible();
  // Grunden står i spørgsmålet, lige over knapperne, og kun ét sted (#8419).
  const reason = page.getByRole("alert").filter({ hasText: "Løbet er gået i gang, så truppen er låst." });
  await expect(reason).toHaveCount(1);
  await expect(reason).toBeInViewport();
  await expect(page.getByRole("button", { name: "Gem og åbn" })).toBeInViewport();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
});

test("en husket kladde gælder som ugemt, også mens løbet hentes igen (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  // Væk og tilbage uden genindlæsning: kladden huskes, og denne gang svarer serveren aldrig.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.locator(RACE_LINK).locator("visible=true").first().click();
  await expect(page).toHaveURL(/\/races\/wb-preview/);
  await expect(page.getByTestId("planning-race-row")).toHaveCount(0); // siden er helt væk, ikke kun adressen skiftet
  await page.route("**/api/races/*/selection", () => new Promise(() => {}));
  await page.goBack();
  if (mobile()) await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click(); // arket er lukket igen
  await expect(page.getByTestId("planning-workbench")).toContainText(RACE_NAME);
  const asked = refuseToLeave(page);
  await page.getByTestId("planning-workbench").or(page.getByTestId("planning-sheet-title")).locator(RACE_LINK).locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
});

test("en kladde fra Handlinger: linket væk spørger også først (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true });
  await page.goto(LIST);
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  await expect(page.getByTestId("planning-bulk-draft")).toBeVisible();
  await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click();
  const asked = refuseToLeave(page);
  await page.locator(RACE_LINK).locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
  await expect(page).toHaveURL(/\/planning\/workbench/);
});

test("ugemte ændringer: Log ud spørger, før der logges ud; nej bliver logget ind, ja spørger kun én gang (#9504)", async ({ page }) => {
  let loggedOut = 0;
  await page.route("**/auth/v1/logout**", (route) => {
    loggedOut += 1;
    return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
  });
  const bench = await openRace(page);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(page.getByTestId("planning-unsaved-marker")).toBeVisible();
  // På telefonen dækker arket menuen: kladden fra Handlinger er ugemt uden et åbent ark.
  if (mobile()) {
    await page.goto(LIST);
    await page.getByTestId("planning-bulk-menu").click();
    await page.getByTestId("planning-bulk-scope-season").click();
    await page.getByTestId("planning-bulk-clear").click();
    await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
    await page.getByRole("button", { name: "Åbn menu" }).click();
  }
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  const logOut = page.getByRole("button", { name: "Log ud" }).locator("visible=true");
  await logOut.click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
  await page.waitForTimeout(500);
  expect(loggedOut).toBe(0);
  await expect(page).toHaveURL(/\/planning\/workbench/);
  answer = true;
  await logOut.click();
  await expect(page).toHaveURL(/\/login/);
  expect(asked).toHaveLength(2);
  expect(loggedOut).toBe(1);
});

test("Taktik-fanen åbnet uden ændringer: en ugemt Sæson-plan tæller ikke som løbets taktik (#9504)", async ({ page }) => {
  test.skip(mobile(), "på telefon lukker arket, før Sæson åbnes");
  const bench = await openRace(page);
  await bench.getByText("Taktik", { exact: true }).click();
  await expect(bench.getByTestId("planning-tactics")).toBeVisible();
  await page.getByText("Sæson", { exact: true }).first().click();
  await page.getByTitle(/Rik Maes, Omloop van de Denderstreek: (?!ikke udtaget)/).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Fjern fra løbet" }).click();
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  // Spilleren svarer ja til at forlade Sæson-planen; løbet skal så åbne uden endnu et spørgsmål.
  await page.getByRole("button", { name: "Rutematch" }).click();
  await page.getByRole("button", { name: /Criterium Preview/ }).locator("visible=true").first().click();
  await expect.poll(() => asked).toHaveLength(1);
  await expect(page.getByTestId("planning-workbench")).toContainText("Criterium Preview");
});

test("en ugemt taktik-kladde: linket væk spørger først, og nej bliver på siden (#9504)", async ({ page }) => {
  test.skip(mobile(), "på telefonen ændres indsatsen i rytterens eget ark");
  const bench = await openRace(page);
  // Prøvedata har etape 1 og 2 som kørt, så endagsløbet er det løb, hvis taktik kan ændres.
  await page.getByTestId("planning-race-row").filter({ hasText: "Omloop van de Denderstreek" }).click();
  await expect(bench).toContainText("Omloop van de Denderstreek");
  await bench.getByText("Taktik", { exact: true }).click();
  await bench.locator("[data-tactics-rider]").locator("visible=true").getByRole("button", { name: /^Hård/ }).first().click();
  const asked = refuseToLeave(page);
  await page.locator('a[href="/races/wb-dender"]').locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual(["Du har ugemte ændringer. Forlad uden at gemme?"]);
  await expect(page).toHaveURL(/\/planning\/workbench/);
});

test("ventetiden viser sidens skelet i stedet for et tomt felt (#9504)", async ({ page }) => {
  // Svaret holdes tilbage, til skelettet er målt. En fast ventetid var for kort på en travl CI-maskine.
  let answerFlags = () => {};
  await setup(page, { planning_workbench: true, planning_v2_default_8419: true }, new Promise<void>((resolve) => { answerFlags = resolve; }));
  // Den nye side venter selv paa sin kontakt; /planning venter ikke (fund 6: aldrig langsommere end foer).
  await page.goto("/planning/workbench");
  // Suspense kan holde en skjult kopi af skelettet i DOM'en; vi maaler den synlige.
  const skeleton = page.getByTestId("planning-skeleton").locator("visible=true");
  await expect(skeleton).toBeVisible();
  await expect(skeleton.getByRole("heading", { name: "Planlægning" })).toBeVisible();
  await expect(skeleton).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("main .animate-spin")).toHaveCount(0);
  // Samme grund som `after` nedenfor: elementet kan skiftes ud midt i maalingen.
  let before = await skeleton.getByRole("heading", { level: 1 }).boundingBox();
  await expect.poll(async () => (before ??= await skeleton.getByRole("heading", { level: 1 }).boundingBox()) !== null).toBe(true);
  await shot(page, "vent", [skeleton]);
  answerFlags();
  await expect(page.getByTestId("planning-workbench-page")).toBeVisible();
  await expect(skeleton).toHaveCount(0);
  // Overskriften skifter element, naar siden afloeser skelettet. boundingBox() svarer null, hvis det gamle
  // element forsvinder midt i maalingen, saa vi proever igen, til den nye overskrift kan maales.
  const heading = page.getByTestId("planning-workbench-page").getByRole("heading", { name: "Planlægning", level: 1 });
  let after = await heading.boundingBox();
  await expect.poll(async () => (after = await heading.boundingBox()) !== null).toBe(true);
  expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1);
});

test("den gamle side blinker ikke før den nye, når appen allerede kender svaret (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true, planning_v2_default_8419: true }, 800);
  // Appen har laest kontakterne (menuen goer det ved opstart); derefter klikker spilleren paa Planlaegning.
  const flagsRead = page.waitForResponse("**/api/feature-flags**");
  await page.goto("/dashboard");
  await flagsRead;
  await page.evaluate(() => {
    new MutationObserver(() => {
      if ([...document.querySelectorAll('[role="tab"]')].some((el) => el.textContent?.includes("Holdudtagelse"))) (window as unknown as { sawOld?: boolean }).sawOld = true;
    }).observe(document, { childList: true, subtree: true });
  });
  if (mobile()) await page.getByRole("button", { name: "Åbn menu" }).click();
  const planningLink = page.locator('a[href="/planning"]').locator("visible=true").first();
  if (!(await planningLink.count())) await page.getByRole("button", { name: "Planlægning", exact: true }).locator("visible=true").first().click();
  await planningLink.click();
  await expect(page.getByTestId("planning-workbench-page")).toBeVisible();
  await expect(page).toHaveURL(/\/planning\/workbench/);
  expect(await page.evaluate(() => (window as unknown as { sawOld?: boolean }).sawOld ?? false)).toBe(false);
});

test("uden kontakten vises den gamle side som før (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true });
  await page.goto("/planning");
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible();
  await expect(page).toHaveURL(/\/planning$/);
});

test("svarer kontakterne for sent, vises den gamle side og bliver stående (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true, planning_v2_default_8419: true }, 5000);
  await page.goto("/planning");
  // Svaret er ukendt: den gamle side vises med det samme, som foer #9504 (ingen ventetid).
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible({ timeout: 1500 });
  // Knappen til den nye side kommer, når svaret er der; siden må ikke skifte af sig selv.
  await expect(page.getByRole("link", { name: "Prøv den nye planlægningsside" })).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/\/planning$/);
});

test("siden bruger hele bredden på en stor skærm (#9504)", async ({ page }) => {
  test.skip(mobile(), "kun computer");
  await page.setViewportSize({ width: 1920, height: 1000 });
  await setup(page, { planning_workbench: true });
  await page.goto("/planning/workbench");
  const box = await page.getByTestId("planning-workbench-page").boundingBox();
  expect(box!.width).toBeGreaterThan(1400);
});

const LEAVE = "Du har ugemte ændringer. Forlad uden at gemme?";

/** Startlister > Andre divisioner > Mine løb: dags-tavlen, åbnet som et nyt trin på samme side. */
async function openBoardViaLink(page: Page) {
  const riders = planningSelectionSeed("wb-dender")!.riders.slice(0, 12);
  const race = PLANNING_SEASON_SEED.races.find((r) => r.id === "wb-dender")!;
  const start = race.gameDayStart;
  const day = PLANNING_SEASON_SEED.dayDates.findIndex((d) => d.gameDay === start) + 1;
  const noon = Date.parse(`${PLANNING_SEASON_SEED.dayDates[day - 1].date}T12:00:00Z`);
  const board = {
    enabled: true, season: { id: "s", number: 1 }, currentDay: day - 1, focusDay: day, timeline: { totalDays: 60, currentDay: day - 1, days: [] }, bindingMap: {},
    columns: [{
      id: race.id, name: race.name, race_class: race.raceClass, race_type: "single", stages: 1, status: "scheduled",
      window: { start: noon, end: noon }, bindingWindow: { start, end: start }, game_day: start, game_day_end: start,
      size: { min: race.sizeMin, max: race.sizeMax }, withdrawn: false, counts: { selected: 1, target: race.sizeMax }, riders,
      selection: { rider_ids: [riders[0].id], captain_id: riders[0].id, sprint_captain_id: null, hunter_id: null, is_auto_filled: false },
    }],
  };
  await page.route("**/api/races/distribution**", (route) => {
    if (route.request().method() === "OPTIONS" || route.request().url().includes("/browse")) return route.fallback();
    return json(route, board);
  });
  const bench = page.getByTestId("planning-workbench");
  await bench.getByText("Startlister", { exact: true }).click();
  await bench.getByTestId("planning-other-divisions").click();
  await expect(page).toHaveURL(/scope=others/);
  await page.getByTestId("planning-distribute").getByRole("button", { name: "Mine løb", exact: true }).click();
  await expect(page).toHaveURL(/scope=mine/);
  return page.locator("#race-col-wb-dender");
}

test("ugemt dags-tavle fra Andre divisioner: tilbage og menuen spørger én gang hver, og nej beholder kladden (#9504)", async ({ page }) => {
  await openRace(page);
  const column = await openBoardViaLink(page);
  await column.getByRole("button", { name: "Ryd udtagelse" }).click();
  const save = page.getByRole("button", { name: /Gem ændringer/ });
  await expect(save).toBeEnabled();
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual([LEAVE]);
  await page.waitForTimeout(500); // et dobbelt spørgsmål ville komme her
  expect(asked).toHaveLength(1);
  await expect(page).toHaveURL(/scope=mine/);
  await expect(save).toBeEnabled();
  await page.locator(`a[href="${mobile() ? "/dashboard" : "/planning"}"]`).locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual([LEAVE, LEAVE]);
  await expect(page).toHaveURL(/scope=mine/);
  await expect(save).toBeEnabled();
  answer = true;
  await page.evaluate(() => history.back());
  await expect(page).not.toHaveURL(/scope=/);
  await expect(page.getByTestId("planning-distribute")).toHaveCount(0);
  expect(asked).toEqual([LEAVE, LEAVE, LEAVE]);
});

test("et ugemt løb overlever turen til Andre divisioner og tilbage med ét spørgsmål (#9504)", async ({ page }) => {
  const bench = await openRace(page);
  await bench.getByRole("button", { name: "Ryd udtagelse" }).click();
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await openBoardViaLink(page);
  expect(asked).toEqual([LEAVE]);
  await page.evaluate(() => history.back());
  await expect(page).not.toHaveURL(/scope=/);
  if (mobile() && !(await bench.count())) await page.getByTestId("planning-race-row").filter({ hasText: RACE_NAME }).click();
  await expect(bench).toContainText(RACE_NAME);
  await expect(bench.getByTestId("planning-unsaved-marker")).toBeVisible();
  expect(asked).toHaveLength(1);
});

for (const failure of ["500", "afbrudt"]) {
  test(`Log ud uden et svar fra serveren (${failure}): enheden logges ud, og der spørges kun én gang (#9504)`, async ({ page }) => {
    await page.route("**/auth/v1/logout**", (route) => failure === "500"
      ? route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" })
      : route.abort("connectionreset"));
    await setup(page, { planning_workbench: true });
    await page.goto(LIST);
    await page.getByTestId("planning-bulk-menu").click();
    await page.getByTestId("planning-bulk-scope-season").click();
    await page.getByTestId("planning-bulk-clear").click();
    await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
    if (mobile()) await page.getByRole("button", { name: "Åbn menu" }).click();
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Log ud" }).locator("visible=true").click();
    await expect(page).toHaveURL(/\/login/);
    // Sessionen er væk fra enheden, ikke kun siden skiftet.
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => /^sb-.*-auth-token$/.test(key)))).toEqual([]);
    expect(asked).toEqual([LEAVE]);
  });
}

test("kender appen ikke svaret endnu, vises den gamle side straks, ikke langsommere end før (#9504)", async ({ page }) => {
  await setup(page, { planning_workbench: true }, 3000);
  await page.goto("/planning");
  await expect(page.getByRole("tab", { name: "Holdudtagelse" })).toBeVisible({ timeout: 1500 });
  await expect(page.getByTestId("planning-skeleton")).toHaveCount(0);
});

test("en taktik-kladde overlever et skift fra computer til telefon (#9504)", async ({ page }) => {
  test.skip(mobile(), "skiftet starter paa computeren");
  const bench = await openRace(page, "/planning/workbench");
  await page.getByTestId("planning-race-row").filter({ hasText: "Omloop van de Denderstreek" }).click();
  await expect(bench).toContainText("Omloop van de Denderstreek");
  await bench.getByText("Taktik", { exact: true }).click();
  await bench.locator("[data-tactics-rider]").locator("visible=true").getByRole("button", { name: /^Hård/ }).first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const asked = refuseToLeave(page);
  await page.locator('a[href="/races/wb-dender"]').locator("visible=true").first().click();
  await expect.poll(() => asked).toEqual([LEAVE]);
  await expect(page).toHaveURL(/\/planning\/workbench/);
});

test("Log ud: overlever sessionen, ser spilleren en fejl, og næste Log ud spørger igen (#9504)", async ({ page }) => {
  await page.route("**/auth/v1/logout**", (route) => route.fulfill({ status: 500, headers: corsHeaders(route.request()), contentType: "application/json", body: "{}" }));
  // Enheden kan ikke slette sessionen (laast lagring kaster ved sletning): den er der stadig efter Log ud.
  await page.addInitScript(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key: string) {
      if (/^sb-.*-auth-token$/.test(key)) throw new DOMException("blocked", "SecurityError");
      return remove.call(this, key);
    };
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      get() {
        return cookie.get!.call(this);
      },
      set(value: string) {
        if (/^sb-[^=]*-auth-token[^=]*=[^;]*;.*Max-Age=0/.test(value)) return;
        cookie.set!.call(this, value);
      },
    });
  });
  await setup(page, { planning_workbench: true });
  await page.goto(LIST);
  await page.getByTestId("planning-bulk-menu").click();
  await page.getByTestId("planning-bulk-scope-season").click();
  await page.getByTestId("planning-bulk-clear").click();
  await page.getByRole("button", { name: "Ryd alligevel" }).click(); // løbene står på listen først
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  const logOut = async () => {
    const button = page.getByRole("button", { name: "Log ud" }).locator("visible=true");
    if (mobile() && !(await button.count())) await page.getByRole("button", { name: "Åbn menu" }).click();
    await button.click();
  };
  await logOut();
  await expect(page.getByText("Kan ikke nå serveren lige nu. Tjek din forbindelse og prøv igen.")).toBeVisible();
  await expect(page).toHaveURL(/\/planning\/workbench/);
  await logOut();
  await expect.poll(() => asked).toEqual([LEAVE, LEAVE]);
});
