// #5115 / #3984: the "Team look" page behind team_identity_5115. The server is a small stand-in that
// keeps what was saved; its rules have their own tests in backend/lib/teamIdentity*.test.ts.
//
// Pictures for the owner (never on GitHub): TEAM_LOOK_SHOTS=<folder> npx playwright test 5115-team-look
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";

const SHOTS = process.env.TEAM_LOOK_SHOTS;
const LOOK = {
  main: "navy", name: "white", accent: "yellow", wordmark: "italic", mark: "split", letters: null,
  kit: "diagonal", kit_order: 0, glasses: "shield", lens: "gold",
};
const OTHERS = [["t1", "Polder Cycling", 7534], ["t2", "Falk", 7096], ["t3", "Mont Noir", 6712], ["t4", "Rivermen Racing", 6017], ["t5", "Østkyst", 5880]] as const;

type Options = { stage?: "off" | "on"; name?: string; identity?: Record<string, unknown>; putStatus?: number };

async function open(page: Page, { stage = "on", name = TEST_TEAM.name, identity = {}, putStatus = 200 }: Options = {}) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const saved: Record<string, unknown> = {
    team_id: TEST_TEAM.id, team_name: name, livery: LOOK, version: 1, team_country: null, team_country_next: null,
    team_country_next_season: null, manager_country: null, ...identity,
  };
  const puts: Record<string, unknown>[] = [];
  await page.route("**/api/teams/identities", (route) => json(route, { enabled: stage === "on", teams: [] }));
  await page.route("**/api/teams/my/identity", (route) => {
    if (stage === "off") return json(route, { error: "x", errorCode: "team_identity_unavailable" }, 403);
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      puts.push(body);
      if (putStatus !== 200) return json(route, { error: "x", errorCode: "team_identity_changed" }, putStatus);
      Object.assign(saved, body, { version: Number(saved.version) + 1 });
      return json(route, { identity: saved });
    }
    return json(route, { identity: saved, sponsors: { chest: "Meridian Bank", sleeve: "Meridian Bank" } });
  });
  await page.route("**/rest/v1/countries**", (route) => json(route, ["DK", "NO", "PT", "SI", "CH", "PL"].map((iso2) => ({ iso2 }))));
  // By name, as the database answers. "Aalst" and "Zenith" have no points yet: one without a row.
  await page.route("**/rest/v1/teams?**is_frozen**", (route) => json(route, [
    { id: "t6", name: "Aalst" }, ...OTHERS.map(([id, team]) => ({ id, name: team })), { id: TEST_TEAM.id, name }, { id: "t7", name: "Zenith" }]));
  await page.route("**/rest/v1/season_standings?**team_id=in**", (route) => json(route, [
    { team_id: "t7", total_points: 0, penalty_points: 0 }, { team_id: TEST_TEAM.id, total_points: 6842 },
    ...OTHERS.map(([team_id, , total_points]) => ({ team_id, total_points, penalty_points: team_id === "t1" ? 1000 : 0 }))]));
  await login(page);
  await page.goto("/team/look");
  return { puts };
}
const choose = (page: Page, group: string, label: string) =>
  page.getByRole("group", { name: group, exact: true }).getByRole("radio", { name: label, exact: true }).check();
/** Types a part of the name and picks the country in the one searchable list. */
async function chooseCountry(page: Page, field: string, typed: string, country: string) {
  const box = page.getByRole("combobox", { name: field });
  // The list closes when the page scrolls, and the page is still moving right after a change of tab.
  let last = NaN;
  await expect.poll(async () => {
    const now = await page.evaluate(() => window.scrollY);
    const still = now === last;
    last = now;
    return still;
  }).toBe(true);
  await box.click();
  await box.fill(typed);
  // Typing narrows the list, and it then moves to its new place. A click on a list in motion is tried again,
  // and that second try scrolls the page, which closes the list. So wait until it has lain still for a moment.
  await page.getByRole("listbox").evaluate((list) => new Promise<void>((resolve) => {
    const popover = list.parentElement!;
    let place = "";
    let since = 0;
    const look = (now: number) => {
      const { top, height } = popover.getBoundingClientRect();
      const next = [top, height, getComputedStyle(popover).opacity, popover.getAnimations().length].join();
      if (next !== place) [place, since] = [next, now];
      if (now - since >= 200 && next.endsWith(",1,0")) resolve();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }));
  await page.getByRole("option", { name: country, exact: true }).click();
  await expect(box).toHaveValue(country);
}
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("choose, see it at once, save only what changed", async ({ page }) => {
  const { puts } = await open(page);
  const saveButton = page.getByRole("button", { name: "Gem", exact: true });
  await expect(saveButton).toBeDisabled();
  const preview = page.getByTestId("look-preview");
  await expect(preview.getByText("RACING", { exact: true })).toBeVisible();
  await expect(preview.getByText("MERIDIAN", { exact: true })).toHaveCount(3);
  await expect(preview.locator("ol li")).toHaveCount(5);
  // Penalty points count, as on the standings page: Polder Cycling drops from first to fourth.
  await expect(preview.locator("ol li").nth(1)).toContainText(TEST_TEAM.name);
  await expect(preview.locator("ol li").nth(3)).toContainText(/^4.*Polder Cycling6\.534$/);

  await choose(page, "Hovedfarve", "Gul");
  // White cannot be read on yellow: the name moves by itself, and white is no longer offered.
  await expect(page.getByRole("group", { name: "Navnets farve" }).getByRole("radio", { name: "Sort" })).toBeChecked();
  await expect(page.getByRole("group", { name: "Navnets farve" }).getByRole("radio", { name: "Hvid" })).toHaveCount(0);

  await page.getByRole("tab", { name: "Trøje" }).click();
  await choose(page, "Mønster", "Brystbånd");
  await choose(page, "Briller", "Halvt stel");
  await choose(page, "Glas", "Blå");
  await page.getByRole("tab", { name: "Land" }).click();
  await chooseCountry(page, "Holdets land", "nor", "Norge");
  await chooseCountry(page, "Dit eget land", "port", "Portugal");
  await expect(preview.getByText(/Norge · Division 2/)).toBeVisible();

  await saveButton.click();
  await expect(page.getByRole("status").filter({ hasText: "Gemt" })).toHaveCount(1);
  await expect(saveButton).toBeDisabled();
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ version: 1, team_country: "NO", manager_country: "PT", livery: { main: "yellow", name: "black", kit: "chest_band", glasses: "half_frame", lens: "blue", letters: null } });
});

test("a save that was overtaken keeps the choices and says what to do", async ({ page }) => {
  await open(page, { putStatus: 409 });
  await page.getByRole("tab", { name: "Bogstavmærke" }).click();
  await choose(page, "Stil", "Ring");
  await page.getByRole("button", { name: "Gem", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Dine valg er her stadig");
  await expect(page.getByRole("radio", { name: "Ring" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Gem", exact: true })).toBeEnabled();
});

test("leaving with unsaved choices asks first, and nothing is asked when all is saved", async ({ page }) => {
  await open(page);
  const asked: string[] = [];
  page.on("dialog", (dialog) => { asked.push(dialog.message()); void dialog.dismiss(); });
  await choose(page, "Hovedfarve", "Rød");
  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await expect.poll(() => asked).toHaveLength(1);
  expect(asked[0]).toContain("ikke gemt");
  await expect(page).toHaveURL(/\/team\/look$/);
  await page.getByRole("button", { name: "Gem", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Gemt" })).toHaveCount(1);
  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(asked).toHaveLength(1);
});

test("undo takes every choice back, and a look never stored can be kept as it is", async ({ page }) => {
  const { puts } = await open(page, { identity: { livery: null } });
  const saveButton = page.getByRole("button", { name: "Gem", exact: true });
  await expect(saveButton).toBeEnabled();
  await page.getByRole("tab", { name: "Bogstavmærke" }).click();
  const ring = page.getByRole("radio", { name: "Ring" });
  const wasRing = await ring.isChecked();
  await choose(page, "Stil", wasRing ? "Felt" : "Ring");
  await page.getByRole("button", { name: "Fortryd" }).click();
  await expect(ring).toBeChecked({ checked: wasRing });
  await expect(page.getByRole("button", { name: "Fortryd" })).toHaveCount(0);
  await saveButton.click();
  await expect(saveButton).toBeDisabled();
  expect(Object.keys(puts[0]).sort()).toEqual(["livery", "version"]);
});

test("only a country, before any look was stored: everything is saved in one go", async ({ page }) => {
  const { puts } = await open(page, { identity: { livery: null } });
  await page.getByRole("tab", { name: "Land" }).click();
  await chooseCountry(page, "Dit eget land", "nor", "Norge");
  await page.getByRole("button", { name: "Gem", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Gemt" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Gem", exact: true })).toBeDisabled();
  expect(Object.keys(puts[0]).sort()).toEqual(["livery", "manager_country", "version"]);
});

test("what cannot be loaded says so and can be tried again", async ({ page }) => {
  await open(page);
  let down = true;
  await page.route("**/rest/v1/countries**", (route) => (down ? json(route, { message: "x" }, 400) : json(route, [{ iso2: "NO" }])));
  await page.route("**/api/teams/identities", (route) => (down ? json(route, { error: "x" }, 400) : json(route, { enabled: true, teams: [] })));
  await page.reload();
  await expect(page.getByText("Holdets udseende kunne ikke hentes")).toBeVisible({ timeout: 20_000 });
  await page.unroute("**/api/teams/identities");
  await page.route("**/api/teams/identities", (route) => json(route, { enabled: true, teams: [] }));
  await page.getByRole("button", { name: "Prøv igen" }).click();
  await page.getByRole("tab", { name: "Land" }).click();
  await expect(page.getByText("Landene kunne ikke hentes")).toBeVisible({ timeout: 20_000 });
  down = false;
  await page.getByRole("button", { name: "Prøv igen" }).click();
  await expect(page.getByText("Landene kunne ikke hentes")).toHaveCount(0);
  await chooseCountry(page, "Holdets land", "nor", "Norge");
});

test("the button on My team leaves the squad where it was, also with a long name", async ({ page }) => {
  const top = async () => {
    await page.goto("/team");
    await expect(page.getByRole("tablist").first()).toBeVisible();
    // A long but common name: on one line today, and it must stay so.
    await page.getByRole("heading", { level: 1 }).getByRole("link").evaluate((el) => { el.textContent = "Team Nordic Racing Pro"; });
    await page.waitForTimeout(500);
    return (await page.getByRole("tablist").first().boundingBox())!.y;
  };
  await open(page);
  let enabled = false;
  await page.route("**/api/teams/identities", (route) => json(route, { enabled, teams: [] }));
  for (const width of [360, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    enabled = false;
    const before = await top();
    enabled = true;
    const after = await top();
    await expect(page.getByRole("link", { name: "Holdets udseende" })).toBeVisible();
    expect(Math.abs(after - before), String(width)).toBeLessThanOrEqual(1);
  }
});

test("switched off: no page and no way in", async ({ page }) => {
  await open(page, { stage: "off" });
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.locator("#profile-team-name")).toBeVisible();
  await expect(page.getByRole("link", { name: "Holdets udseende" })).toHaveCount(0);
  await page.goto("/team");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Holdets udseende" })).toHaveCount(0);
});

test("switched on: the way in is on My team and in Settings", async ({ page }) => {
  await open(page);
  for (const from of ["/team", "/profile"]) {
    await page.goto(from);
    await page.getByRole("link", { name: "Holdets udseende" }).click();
    await expect(page).toHaveURL(/\/team\/look$/);
  }
});

for (const [size, width, height] of [["a phone", 390, 844], ["a tablet", 768, 1024], ["a low laptop", 1280, 620]] as const) test(`on ${size} Save stays in view from top to bottom`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await open(page);
  await choose(page, "Hovedfarve", "Rød");
  const saveButton = page.getByRole("button", { name: "Gem", exact: true });
  for (const y of [0, 300, 100_000]) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await expect(saveButton).toBeInViewport({ ratio: 1 });
    await saveButton.click({ trial: true }); // nothing lies on top of it
  }
});

for (const [size, width, height] of [["1440", 1440, 900], ["1024", 1024, 768], ["768", 768, 1024], ["390", 390, 844]] as const) {
  test(`fits ${size}: no sideways scroll, targets of 44 px, the preview stays in view on every tab`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { name: "Sønderjyllands Allerlængste Racing" });
    await expect(page.getByTestId("look-preview").locator("svg text").first()).toBeVisible();
    for (const tab of ["Farver", "Navn", "Bogstavmærke", "Trøje", "Land"]) {
      await page.getByRole("tab", { name: tab }).click();
      await noSideways(page);
      expect(await page.getByRole("tablist").evaluate((list) => list.scrollWidth - list.clientWidth)).toBeLessThanOrEqual(0);
      const small = await page.getByRole("radio").evaluateAll((radios) => radios
        .map((radio) => radio.closest("label")!.getBoundingClientRect()).filter((box) => box.width < 43.5 || box.height < 43.5).length);
      expect(small, tab).toBe(0);
      if (tab === "Land") await page.getByRole("combobox").last().scrollIntoViewIfNeeded();
      else await page.getByRole("radio").last().scrollIntoViewIfNeeded();
      await expect(page.getByTestId("look-preview")).toBeInViewport({ ratio: 0.5 });
    }
  });
}

if (SHOTS) {
  for (const theme of ["light", "dark"] as const) for (const [size, width, height] of [["1440", 1440, 900], ["390", 390, 844]] as const) {
    test(`pictures ${theme} ${size}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((value) => window.localStorage.setItem("cz-theme", value), theme);
      await open(page, { identity: { team_country: "DK", manager_country: "DK" } });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      for (const [i, tab] of ["Farver", "Navn", "Bogstavmærke", "Trøje", "Land"].entries()) {
        await page.getByRole("tab", { name: tab }).click();
        await page.waitForTimeout(200);
        await page.screenshot({ path: `${SHOTS}/${theme}-${size}-${i + 1}.png`, fullPage: width > 700 });
      }
      // The way in, on My team and in Settings: marked in red, because the rest of both is unchanged.
      for (const [from, file] of [["/team", "6-my-team"], ["/profile", "7-settings"]]) {
        await page.goto(from);
        const link = page.getByRole("link", { name: "Holdets udseende" });
        await link.scrollIntoViewIfNeeded();
        await link.evaluate((node) => { node.style.outline = "3px solid red"; node.style.outlineOffset = "3px"; });
        await page.screenshot({ path: `${SHOTS}/${theme}-${size}-${file}.png` });
      }
    });
  }
  for (const [size, width, height] of [["1440", 1440, 900], ["390", 390, 844]] as const) test(`pictures today ${size}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { stage: "off" });
    for (const [from, file] of [["/team", "my-team"], ["/profile", "settings"]]) {
      await page.goto(from);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${SHOTS}/today-${size}-${file}.png`, fullPage: true });
    }
  });
}
