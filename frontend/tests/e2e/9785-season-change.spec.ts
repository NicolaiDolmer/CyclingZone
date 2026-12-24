// #9785 · Siden "Sæsonskiftet" og linjen til den bag kontakten season_change_page_9785.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import {
  installSeasonChange, PAGE_AUCTIONS_ON, PAGE_NO_CALENDAR, PAGE_NO_TODO, PAGE_NOTHING_TO_DO, PAGE_PARTIAL, PAGE_TODAY, PAGE_TRAIN_ONLY,
} from "./9785-season-change-data.ts";

const SEASON_CHANGE_HINT_KEY = "cz_season_change_9785"; // src/lib/seasonChangeHint.ts
const PATH = "/planning/season-change";
const line = (page: Page) => page.getByTestId("season-change-line");
const todo = (page: Page) => page.getByTestId("season-change-todo");
const race = (page: Page) => page.locator("main").getByText("Grand Prix de Namur").first();
const steps = (page: Page) => page.getByTestId("season-change-steps");

async function open(page: Page, path: string, options: Parameters<typeof installSeasonChange>[1] = {}) {
  await installNetworkMocks(page);
  const mock = await installSeasonChange(page, options);
  await stabilizePage(page);
  await login(page);
  if (path !== "/dashboard") await page.goto(path);
  return mock;
}

/** Holder svaret tilbage, til den returnerede funktion kaldes. */
async function hold(page: Page, url: RegExp): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await page.route(url, async (route) => { await held; await route.fallback(); });
  return release;
}
const STATUS_URL = /\/api\/season-change\/status$/;
const topOf = async (target: Locator) => (await target.boundingBox())!.y;

test("linjen på forsiden fører til siden, som har holdets frister øverst og rækkefølgen under", async ({ page }) => {
  await open(page, "/dashboard");
  await expect(line(page)).toContainText("Sæsonskiftet er lørdag kl. 17:00");
  await line(page).click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));

  await expect(page.getByRole("heading", { level: 1, name: "Sæsonskiftet" })).toBeVisible();
  await expect(page.getByText("Lørdag 26. december kl. 17:00")).toBeVisible();
  await expect(todo(page).getByRole("heading")).toHaveText("Nå det inden lørdag kl. 17:00");
  await expect(todo(page).getByRole("link")).toHaveText([
    /^4 kontrakter udløber\s*Kontrakter$/, /^3 af 6 juniorer til løbene\s*Juniorhold$/, /^Du mangler cirka 300\.000 CZ\$ til løn og får et nødlån\s*Økonomi$/,
  ]);
  const targets = await todo(page).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(targets).toEqual(["/team?tab=contracts", "/squads/junior", "/finance"]);

  await expect(steps(page).locator("ol > li")).toHaveText([
    /^lør\. før 17:00Træner du nu/i, /^lør\. 17:00Sæson 6 slutter.*Hold rykker op og ned.*Kontrakter udløber.*Skader forsvinder.*Sponsorpenge ind, løn ud$/i,
    /^Lige efterSæson 7 åbner, og du kan starte nye auktioner igen$/, /^lør\. 24:00Har du ikke trænet, træner spillet for dig$/i,
    /^søndagIngen løb\. Ungdomsgrupperne er klar$/i, /^man\. 11:00Første løb i sæson 7$/i, /^man\. 15:20Første juniorløb$/i,
  ]);
});

test("er kontakten slukket, er der ingen linje, og serveren spørges ikke", async ({ page }) => {
  const { calls } = await open(page, "/dashboard", { on: false, answer: null });
  await expect(page.locator("[data-dashboard-card-root]")).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  expect(calls).toEqual({ status: 0, page: 0 });
  await page.goto(PATH);
  await expect(page.getByText("Intet sæsonskifte lige nu")).toBeVisible();
  await expect(page.getByRole("link", { name: "Åbn kalenderen" })).toHaveAttribute("href", "/planning?tab=calendar");
});

test("linjen står også øverst i Kalender og ikke på de andre faner", async ({ page }) => {
  await open(page, "/planning?tab=calendar");
  await expect(line(page)).toHaveAttribute("href", PATH);
  await page.goto("/planning?tab=strategy");
  await expect(page.getByRole("tab", { name: "Strategi" })).toHaveAttribute("aria-selected", "true");
  await expect(line(page)).toHaveCount(0);
});

test("er den nye planlægningsside standard, står linjen over kalenderen dér og ikke i Uge", async ({ page }) => {
  await open(page, "/planning?tab=calendar", { flags: { planning_workbench: true, planning_v2_default_8419: true } });
  const planning = page.getByTestId("planning-workbench-page");
  await expect(planning).toHaveAttribute("data-mode", "month");
  await expect(line(page)).toHaveAttribute("href", PATH);
  // Et klik og ikke en ny indlæsning: så er svaret allerede husket, og en linje i Uge ville stå der med det samme.
  await page.locator("[data-tour=\"planning-modes\"]").getByRole("button", { name: "Uge", exact: true }).click();
  await expect(planning).toHaveAttribute("data-mode", "week");
  await expect(line(page)).toHaveCount(0);
});

test("kalenderen kommer frem sammen med linjen og rykker derfor ikke", async ({ page }) => {
  await installNetworkMocks(page);
  await installSeasonChange(page);
  await stabilizePage(page);
  await login(page);
  await page.evaluate((key) => localStorage.removeItem(key), SEASON_CHANGE_HINT_KEY); // en enhed, der aldrig har set linjen
  const release = await hold(page, STATUS_URL);
  const asked = page.waitForRequest(STATUS_URL);
  await page.goto("/planning?tab=calendar");
  await asked;
  await expect(race(page)).toHaveCount(0);
  release();
  await expect(line(page)).toBeVisible();
  await expect(race(page)).toBeVisible();
});

test("kommer svaret for sent, vises kalenderen uden linjen og rykker ikke bagefter", async ({ page }) => {
  await installNetworkMocks(page);
  await installSeasonChange(page);
  await stabilizePage(page);
  await login(page);
  await page.evaluate((key) => localStorage.removeItem(key), SEASON_CHANGE_HINT_KEY);
  const release = await hold(page, STATUS_URL);
  await page.goto("/planning?tab=calendar");
  await expect(race(page)).toBeVisible();
  const before = await topOf(race(page)), answered = page.waitForResponse(STATUS_URL);
  release();
  await answered;
  await page.waitForTimeout(300); // tid til en linje, der ikke må komme
  await expect(line(page)).toHaveCount(0);
  expect(await topOf(race(page))).toBe(before);
});

for (const [where, path, target] of [
  ["forsiden", "/dashboard", (page: Page) => page.locator("[data-dashboard-card-root] h2").first()],
  ["kalenderen", "/planning?tab=calendar", (page: Page) => race(page)],
] as const) {
  test(`har enheden set linjen før, holdes pladsen på ${where}, mens svaret hentes`, async ({ page }) => {
    await open(page, path);
    await expect(line(page)).toBeVisible();
    const release = await hold(page, STATUS_URL);
    await page.reload();
    await expect(target(page)).toBeVisible();
    await expect(line(page)).toHaveCount(0);
    const before = await topOf(target(page));
    release();
    await expect(line(page)).toBeVisible();
    expect(await topOf(target(page))).toBe(before);
  });
}

test("kan kun lønnen ikke hentes, står resten der, og siden siger, at noget mangler", async ({ page }) => {
  await open(page, PATH, { answer: PAGE_PARTIAL });
  await expect(todo(page).getByRole("link")).toHaveCount(2);
  await expect(todo(page).getByRole("alert")).toContainText("Kunne ikke hente alle dit holds tal");
  await expect(todo(page).getByRole("button", { name: "Prøv igen" })).toBeVisible();
});

test("har holdet styr på det hele, vises kun rækkefølgen", async ({ page }) => {
  await open(page, PATH, { answer: PAGE_NOTHING_TO_DO });
  await expect(steps(page)).toBeVisible();
  await expect(todo(page)).toHaveCount(0);
});

test("med auktioner hen over skiftet loves der hverken et stop eller et nødlån", async ({ page }) => {
  await open(page, PATH, { answer: PAGE_AUCTIONS_ON });
  await expect(steps(page)).toContainText("Sæson 7 åbner. Auktionerne fortsætter");
  await expect(todo(page)).toContainText("Du mangler cirka 300.000 CZ$ til løn");
  await expect(page.getByText(/nødlån|nye auktioner igen/)).toHaveCount(0);
});

test("Kun træning og ental har deres egne ord", async ({ page }) => {
  await open(page, PATH, { answer: PAGE_TRAIN_ONLY });
  await expect(todo(page).getByRole("link")).toHaveText([
    /^1 kontrakt udløber/, /^Juniorholdet står på Kun træning og mister pladsen i løbene/, /^5 af 6 U23-ryttere til løbene/,
  ]);
});

test("uden den nye sæsons kalender er der ingen gæt på løb", async ({ page }) => {
  await open(page, PATH, { answer: PAGE_NO_CALENDAR });
  await expect(steps(page).locator("ol > li")).toHaveCount(4);
  await expect(steps(page)).not.toContainText(/Første|Ingen løb/);
});

test("fejler opslaget, er forsiden uden linje, og siden kan prøves igen", async ({ page }) => {
  const { answerWith } = await open(page, "/dashboard", { answer: 500 });
  await expect(page.locator("[data-dashboard-card-root]")).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await page.goto(PATH);
  await expect(page.getByText("Kunne ikke hente sæsonskiftet")).toBeVisible();
  answerWith(PAGE_TODAY);
  await page.getByRole("button", { name: "Prøv igen" }).click();
  await expect(todo(page)).toBeVisible();
});

test("kan holdets tal ikke hentes, siger siden det og viser stadig rækkefølgen", async ({ page }) => {
  const { answerWith } = await open(page, PATH, { answer: PAGE_NO_TODO });
  await expect(todo(page)).toContainText("Kunne ikke hente dit holds tal");
  await expect(steps(page).locator("ol > li")).toHaveCount(7);
  // Et nyt forsøg skal kunne ses, også når det fejler igen.
  const release = await hold(page, /\/api\/season-change$/);
  const retry = todo(page).getByRole("button", { name: "Prøv igen" });
  await retry.click();
  await expect(retry).toHaveAttribute("aria-busy", "true");
  answerWith(PAGE_TODAY);
  release();
  await expect(todo(page).getByRole("listitem").first()).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test("kl. 17 forsvinder fristerne af sig selv", async ({ page }) => {
  await open(page, PATH, { now: new Date("2026-12-26T15:59:30Z"), ticking: true });
  await expect(todo(page).getByRole("heading")).toHaveText("Nå det inden kl. 17:00");
  await page.clock.fastForward(61_000);
  await expect(todo(page)).toHaveCount(0);
  await expect(steps(page)).not.toContainText("Træner du nu");
});

test("er skiftet færdigt, forsvinder linjen af sig selv på en forside, der står åben", async ({ page }) => {
  const { answerWith } = await open(page, "/dashboard", { now: new Date("2026-12-26T16:20:00Z"), ticking: true });
  await expect(line(page)).toContainText("Sæsonskiftet er i gang");
  answerWith(null);
  await page.clock.fastForward(121_000);
  await expect(line(page)).toHaveCount(0);
});

test("kan serveren ikke svare, mens skiftet kører, bliver linjen stående", async ({ page }) => {
  const { failFlags, answerWith } = await open(page, "/dashboard", { now: new Date("2026-12-26T16:20:00Z"), ticking: true });
  await expect(line(page)).toContainText("Sæsonskiftet er i gang");
  const failsAt = async (path: string) => {
    const failed = page.waitForResponse((response) => response.url().includes(path) && response.status() >= 500);
    await page.clock.fastForward(121_000);
    await failed;
    await page.clock.runFor(1_000);
    await expect(line(page)).toContainText("Sæsonskiftet er i gang");
  };
  answerWith(500);
  await failsAt("/api/season-change/status");
  answerWith(null);
  failFlags();
  await failsAt("/api/feature-flags");
});

for (const lang of ["en", "da", "fr", "es", "nl"]) {
  test(`siden passer på en smal telefon på ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await open(page, "/dashboard", { answer: { ...PAGE_TODAY, todo: [...PAGE_TODAY.todo!, ...PAGE_TRAIN_ONLY.todo!.slice(1)] } });
    await page.evaluate((value) => window.sessionStorage.setItem("e2e_lang", value), lang);
    for (const path of ["/dashboard", PATH]) {
      await page.goto(path);
      const own = path === PATH ? steps(page) : line(page);
      await expect(own).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      const box = (await own.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(320);
      const text = await page.locator("main").innerText();
      expect(text).not.toMatch(/seasonChange|[{}]|\btodo\.|\bsteps\.|\bwhen\./);
    }
    // Hele bredden måles kun på siden selv: på forsiden har andre kort deres egne lange ord.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    for (const link of await todo(page).getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });
}
