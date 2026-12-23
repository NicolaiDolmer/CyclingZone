// #9447 · Skrivefelter uden zoom på iPhone og søgbart land på Rytterdatabasen, Auktioner,
// Transfers og Ønskelisten. Kun opdigtede prøvedata.
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { openRiders, STANDARD_ON } from "./lib/riders-standard-table.ts";
import { riderSearchInput } from "./lib/riders-title-bar.ts";
import { AUCTIONS, corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const CODES = ["at", "be", "dk", "es", "fo", "fr", "nl", "no"];

async function open(page: Page, path = "/riders", flags: Record<string, boolean> = {}) {
  await openRiders(page, { flags }, path);
  await page.route("**/rest/v1/rider_nationality_codes*", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
      : json(route, CODES.map((nationality_code) => ({ nationality_code }))));
  await page.reload();
}

const country = (page: Page) => page.getByRole("combobox", { name: "Land", exact: true });
const code = (page: Page) => new URL(page.url()).searchParams.get("nationality_code");
// React Aria holder listen skjult, til den er placeret; vent til den ses og staar
// stille, foer der trykkes.
async function listShown(page: Page) {
  await expect.poll(() => page.getByRole("listbox").evaluate((list) => {
    const popover = list.parentElement!;
    return getComputedStyle(popover).opacity === "1" && popover.getAnimations().length === 0;
  })).toBe(true);
}
const touch = (page: Page) => page.evaluate(() => matchMedia("(pointer: coarse)").matches);

test("land kan søges med æøå, 'alle' står først, og adressen er som før", async ({ page }) => {
  await open(page);
  await expect(country(page)).toHaveValue("Alle lande");
  await country(page).click();
  const options = page.getByRole("option");
  await expect(options).toHaveCount(CODES.length + 1);
  await expect(options.first()).toHaveText("Alle lande");

  await country(page).pressSequentially("øst");
  await expect(options).toHaveText(["Østrig"]);
  await listShown(page);
  await options.first().click();
  await expect(country(page)).toHaveValue("Østrig");
  await expect.poll(() => code(page)).toBe("at");

  // Listen er lukket (også ud-toningen), før feltet trykkes igen.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await country(page).click();
  await listShown(page);
  // Østrig staar nederst: listen maa rulle til det, uden at siden ruller og lukker den.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole("option", { name: "Alle lande", exact: true }).click();
  await expect(country(page)).toHaveValue("Alle lande");
  await expect.poll(() => code(page)).toBeNull();
});

test("tastaturet alene: skriv, pil ned, Enter; Escape fortryder", async ({ page }) => {
  await open(page);
  await country(page).focus();
  await expect.poll(() => country(page).evaluate((el: HTMLInputElement) => el.selectionEnd)).toBe("Alle lande".length);
  await page.keyboard.type("faer");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(country(page)).toHaveValue("Færøerne");
  await expect.poll(() => code(page)).toBe("fo");

  await country(page).fill("zzzz");
  await expect(page.getByText("Ingen resultater fundet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(country(page)).toHaveValue("Færøerne");
  await expect.poll(() => code(page)).toBe("fo");
});

test("et land fra adressen står i feltet", async ({ page }) => {
  await open(page, "/riders?nationality_code=dk");
  await expect(country(page)).toHaveValue("Danmark");
  await expect.poll(() => code(page)).toBe("dk");
});

test("en kode med store bogstaver i adressen giver ikke landet to gange", async ({ page }) => {
  await open(page, "/riders?nationality_code=DK");
  await expect(country(page)).toHaveValue("Danmark");
  await country(page).click();
  await expect(page.getByRole("option", { name: "Danmark", exact: true })).toHaveCount(1);
});

for (const [engine, flags] of [["nuværende tabel", {}], ["tabelstandarden", STANDARD_ON]] as const) {
  test(`mens man skriver, bliver rollevalget stående på sin plads (${engine})`, async ({ page }) => {
    await open(page, "/riders", flags);
    for (const width of [360, 390, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      const role = page.getByTestId("table-choices").locator("label:has(select)").filter({ visible: true }).first();
      await expect(country(page)).toBeVisible();
      await expect(role).toBeVisible();
      const boxes = async () => ({ field: await country(page).boundingBox(), role: await role.boundingBox() });
      // Tabellen skifter form med bredden; mål først, når begge felter står stille.
      let last = "";
      await expect.poll(async () => {
        const now = JSON.stringify(await boxes());
        const still = now === last && !now.includes("null");
        last = now;
        return still;
      }).toBe(true);
      const before = await boxes();
      // Den nuværende tabels landevalg er 54 px på 360 px, også før #9447.
      expect(before.field!.width).toBeGreaterThanOrEqual(width < 390 ? 50 : 60);
      expect(before.field!.x + before.field!.width).toBeLessThanOrEqual(before.role!.x + 0.5);
      await country(page).click();
      await listShown(page);
      expect(await boxes()).toEqual(before);
      await country(page).pressSequentially("øst");
      await expect(page.getByRole("option")).toHaveText(["Østrig"]);
      expect(await boxes()).toEqual(before);
      // Rollevalget er ikke dækket af listen eller af feltet.
      expect(await role.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("listbox")).toHaveCount(0);
      await country(page).blur();
    }
  });
}

test("andre stavemåder finder landet", async ({ page }) => {
  await open(page);
  for (const [typed, found] of [["osterrig", "Østrig"], ["østerrig", "Østrig"], ["oesterrig", "Østrig"], ["ostrig", "Østrig"], ["oestrig", "Østrig"], ["færø", "Færøerne"], ["faer", "Færøerne"]]) {
    await country(page).click();
    await country(page).fill(typed);
    await expect(page.getByRole("option")).toHaveText([found]);
    await page.keyboard.press("Escape");
  }
});

test("berøringsskærm: mindst 16 px skrift og 44 px trykflader; computeren er uændret", async ({ page }) => {
  await open(page);
  const isTouch = await touch(page);
  const fontSize = (el: HTMLElement) => parseFloat(getComputedStyle(el).fontSize);
  await country(page).click();
  await listShown(page);
  const inputSize = await country(page).evaluate(fontSize);
  if (isTouch) {
    expect(inputSize).toBeGreaterThanOrEqual(16);
    expect((await country(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await page.getByRole("option").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  } else {
    expect(inputSize).toBeLessThan(16);
  }
  await page.keyboard.press("Escape");
  const searchSize = await (await riderSearchInput(page)).evaluate(fontSize);
  if (isTouch) expect(searchSize).toBeGreaterThanOrEqual(16);
  else expect(searchSize).toBeLessThan(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("åben liste består axe", async ({ page }) => {
  await open(page);
  await country(page).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  // aria-hidden-focus: mens listen er åben, skjuler React Aria alt udenfor for skærmlæsere (WAI-ARIA combobox).
  const results = await new AxeBuilder({ page })
    .include("[data-testid='table-title-bar']").include("[role='listbox']")
    .disableRules(["aria-hidden-focus"]).analyze();
  expect(results.violations).toEqual([]);
});

const NATIONS = ["at", "dk", "fo", "fr"];
const preflight = (route: Route) => route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
const rider = (code: string, i: number) => ({
  ...AUCTIONS[0].rider, id: `rider-9447-${code}`, firstname: "Prøve", lastname: `Rytter ${code.toUpperCase()}`, nationality_code: code,
  team_id: "team-9447", team: { id: "team-9447", name: "Prøvehold" }, market_value: 900000 - i * 1000,
});
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 640;

async function start(page: Page, path: string) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/rest/v1/auctions?*", (route: Route) => {
    if (route.request().method() === "OPTIONS") return preflight(route);
    if (!route.request().url().includes("status=in.") || route.request().url().includes("current_bidder_id=eq.")) return route.fallback();
    return json(route, NATIONS.map((code, i) => ({ ...AUCTIONS[0], id: `auction-9447-${code}`, rider_id: `rider-9447-${code}`, rider: rider(code, i) })));
  });
  await page.route("**/api/transfers", (route: Route) => route.request().method() === "OPTIONS" ? preflight(route)
    : json(route, NATIONS.map((code, i) => ({
      id: `listing-9447-${code}`, rider: rider(code, i), asking_price: 800000, seller: { id: "team-9447", name: "Prøvehold" }, created_at: "2026-06-10T00:00:00.000Z",
    }))));
  await page.route("**/rest/v1/rider_watchlist**", (route: Route) => route.request().method() === "OPTIONS" ? preflight(route)
    : json(route, NATIONS.map((code, i) => ({ id: `wl-9447-${code}`, note: null, created_at: "2026-06-01T10:00:00.000Z", rider: rider(code, i) }))));
  await login(page);
  await page.goto(path);
  await expect(riderRow(page, "DK")).toBeVisible();
}
const riderRow = (page: Page, code: string): Locator => page.locator("tbody tr").filter({ hasText: `Rytter ${code}`, visible: true }).first();

const PAGES = [
  { name: "Auktioner", path: "/auctions?tab=all", sheet: () => true },
  { name: "Transfers", path: "/transfers?tab=market", sheet: isPhone },
  { name: "Ønskelisten", path: "/watchlist", sheet: () => false },
];
for (const { name, path, sheet } of PAGES) {
  test(`${name}: samme søgbare land som i Rytterdatabasen`, async ({ page }) => {
    await start(page, path);
    if (sheet(page)) {
      const chip = page.getByTestId("table-chip-filters");
      await (await chip.isVisible() ? chip : page.getByTestId("table-filters-open")).click();
    } else if (name === "Ønskelisten" && isPhone(page)) await page.getByTestId("filter-panel-toggle").click();
    const field = country(page).filter({ visible: true });
    await expect(field).toHaveCount(1);
    await expect(field).toHaveValue("Alle lande");
    const before = await field.boundingBox();
    await field.click();
    await listShown(page);
    await expect(page.getByRole("option").first()).toHaveText("Alle lande");
    await field.fill("osterrig");
    await expect(page.getByRole("option")).toHaveText(["Østrig"]);
    expect(await field.boundingBox()).toEqual(before);
    if (await touch(page)) {
      expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      expect(before!.height).toBeGreaterThanOrEqual(44);
    }
    // Listen ligger oven på arket og kan ses og trykkes.
    expect(await page.getByRole("option").first().evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    const axe = await new AxeBuilder({ page }).include("[role='listbox']").include("input[role='combobox']").disableRules(["aria-hidden-focus"]).analyze();
    expect(axe.violations).toEqual([]);

    // Escape lukker først listen, og arket bliver stående.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(field).toHaveValue("Alle lande");
    if (sheet(page)) await expect(page.getByRole("dialog")).toBeVisible();

    await field.fill("østr");
    await expect(page.getByRole("option")).toHaveText(["Østrig"]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(field).toHaveValue("Østrig");
    if (sheet(page)) {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    await expect(riderRow(page, "AT")).toBeVisible();
    await expect(riderRow(page, "DK")).toHaveCount(0);
  });
}

test("Auktioner: budfeltet i rækken har 16 px på berøringsskærm og fylder det samme som før", async ({ page }) => {
  await start(page, "/auctions?tab=all");
  await page.setViewportSize({ width: 1440, height: 900 });
  const input = riderRow(page, "DK").getByRole("textbox").filter({ visible: true }).first();
  await expect(input).toBeVisible();
  const box = (await input.boundingBox())!;
  const style = await input.evaluate((el) => ({ font: parseFloat(getComputedStyle(el).fontSize), layout: (el as HTMLElement).offsetWidth }));
  // Computerens mål: 80 × 26 px. Berøringsskærmen viser feltet lige så stort.
  expect(box.width).toBeGreaterThanOrEqual(79);
  expect(box.width).toBeLessThanOrEqual(81);
  expect(box.height).toBeLessThanOrEqual(26.5);
  if (await touch(page)) expect(style.font).toBeGreaterThanOrEqual(16);
  else expect(style.font).toBe(12);
  // Pladsen omkring feltet: knappen står lige efter det, og feltet gør ikke linjen højere.
  const around = await input.evaluate((el) => {
    // Feltets egen indpakning er display: contents, så linjen er den nærmeste, der også har knappen.
    let line = el.parentElement!;
    while (!line.querySelector("button")) line = line.parentElement!;
    const button = line.querySelector("button")!.getBoundingClientRect();
    const own = el.getBoundingClientRect();
    const css = getComputedStyle(el);
    return {
      gap: button.left - own.right,
      columnGap: parseFloat(getComputedStyle(line).columnGap),
      height: (el as HTMLElement).offsetHeight + parseFloat(css.marginTop) + parseFloat(css.marginBottom),
    };
  });
  expect(Math.abs(around.gap - around.columnGap)).toBeLessThanOrEqual(1);
  expect(around.height).toBeLessThanOrEqual(26.5);
});

for (const [path, name] of [["/calendar", "Division"], ["/youth-races", "Trup"]] as const) {
  test(`${path}: vælgeren står på linje med teksten på en telefon på 390 px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await stabilizePage(page);
    await installNetworkMocks(page);
    await login(page);
    await page.goto(path);
    const select = page.getByRole("combobox", { name, exact: true });
    const text = path === "/calendar" ? page.getByText(/løbsdage/).first() : page.getByRole("heading", { level: 1 });
    await expect(select).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const [a, b] = [(await text.boundingBox())!, (await select.boundingBox())!];
    expect(b.y).toBeLessThan(a.y + a.height);
    expect(b.x).toBeGreaterThan(a.x + a.width);
    if (await touch(page)) expect(await select.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  });
}

for (const how of ["Enter", "Udført"] as const) {
  test(`${how} vælger landet uden pil ned, når kun ét passer`, async ({ page }) => {
    await open(page);
    const field = country(page);
    await field.click();
    // Bogstav for bogstav: fundet må ikke vælges, mens man stadig skriver.
    await field.pressSequentially("danma");
    await expect(field).toHaveValue("danma");
    const option = page.getByRole("option");
    await expect(option).toHaveText(["Danmark"]);
    // Fundet er fremhævet, så man kan se og høre, hvad der bliver valgt.
    await expect(field).toHaveAttribute("aria-activedescendant", (await option.getAttribute("id"))!);
    if (how === "Enter") await page.keyboard.press("Enter");
    else await field.evaluate((el) => (el as HTMLElement).blur());
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(field).toHaveValue("Danmark");
    await expect.poll(() => code(page)?.toLowerCase()).toBe("dk");
  });
}

for (const how of ["tryk udenfor", "Tab"] as const) {
  test(`${how} vælger ikke landet`, async ({ page }) => {
    await open(page);
    const field = country(page);
    await field.click();
    await field.pressSequentially("danm");
    await expect(page.getByRole("option")).toHaveText(["Danmark"]);
    if (how === "Tab") await page.keyboard.press("Tab");
    else {
      // Uden rolle: resten af siden er skjult for skærmlæsere, mens listen er åben.
      const heading = page.locator("h1").first();
      const box = (await heading.boundingBox())!;
      const at = [box.x + 5, box.y + box.height / 2] as const;
      if (await touch(page)) await page.touchscreen.tap(...at);
      else await page.mouse.click(...at);
    }
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(field).toHaveValue("Alle lande");
    expect(code(page)).toBeNull();
  });
}

test("Enter gætter ikke, når flere lande passer, og Escape fortryder et fund", async ({ page }) => {
  await open(page);
  const field = country(page);
  await field.click();
  await field.fill("n");
  await expect(page.getByRole("option").nth(1)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("Alle lande");
  await field.click();
  await field.fill("danm");
  await expect(page.getByRole("option")).toHaveText(["Danmark"]);
  await page.keyboard.press("Escape");
  await field.evaluate((el) => (el as HTMLElement).blur());
  await expect(field).toHaveValue("Alle lande");
  expect(code(page)).toBeNull();
});
