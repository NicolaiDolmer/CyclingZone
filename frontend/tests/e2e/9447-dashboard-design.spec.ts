// #9447: the dashboard follows the design rules the owner already approved.
// Balance only in the menu, placings without a hash sign, and (owner 17/12) every
// warning is a row in "Next move": blocking rows red at the top, the contract
// deadline a neutral row at the bottom. No boxes above the cards.
import { readFileSync } from "node:fs";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, TEST_TEAM, TEST_USER, RIDERS, ACTIVE_SEASON } from "./fixtures.js";

const DA = JSON.parse(readFileSync(new URL("../../public/locales/da/dashboard.json", import.meta.url), "utf8"));
const CONTRACT_ROW = "2 rytteres kontrakter udløber ved sæsonskiftet";
const SENIOR_ROW = "Seniortrup: 5 af 6. Du mangler 1 rytter for at stille til start.";
const SQUAD_ROW = "Hold er for stort. Max 30 i Division 2. Sælg 1 rytter.";
const CONTRACT_HINT_2 = "Forlæng dem, ellers bliver de frie ryttere.";
const CONTRACT_HINT_1 = "Forlæng den, ellers bliver rytteren fri.";
const LET_EXPIRE_2 = "Forstået, lad dem udløbe";
const LET_EXPIRE_1 = "Forstået, lad den udløbe";

/** Owner 17/12 evening: the checks run at 390 x 844 on a phone and 1440 x 900 on a wide screen. */
async function ownerViewport(page: import("@playwright/test").Page) {
  const phone = page.viewportSize()!.width < 768;
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  return phone;
}

async function mockSquad(page: import("@playwright/test").Page, expiring: () => number, seniors: () => number = () => 6, u23: () => number = () => 0) {
  await page.route("**/rest/v1/teams?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("user_id") !== `eq.${TEST_TEAM.user_id}`) return route.fallback();
    return json(route, { ...TEST_TEAM, is_test_account: false, is_frozen: false, parked_at: null, retired_at: null });
  });
  await page.route("**/rest/v1/riders?*", (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("team_id") !== `eq.${TEST_TEAM.id}` ||
      !url.searchParams.get("select")?.includes("contract_end_season")) return route.fallback();
    return json(route, Array.from({ length: seniors() + u23() }, (_, i) => ({
      ...RIDERS[0], id: `rider-${i + 1}`, squad: i < seniors() ? "senior" : "u23", is_academy: false, is_retired: false,
      contract_end_season: i < expiring() ? ACTIVE_SEASON.season_number : ACTIVE_SEASON.season_number + 2,
    })));
  });
}

/** Space between the contract row and the row above it in Next move (kontrol 17/12: no hole). */
async function gapAboveContract(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const card = document.querySelector('[data-dashboard-card="nextActions"]');
    const rows = Array.from(card?.querySelectorAll("li") ?? []);
    const i = rows.findIndex((li) => li.getAttribute("data-dashboard-card") === "contractWarning");
    if (i < 1) return null;
    return rows[i].getBoundingClientRect().top - rows[i - 1].getBoundingClientRect().bottom;
  });
}

/** Top edge of a dashboard card, for comparing the order on the page. */
async function top(page: import("@playwright/test").Page, card: string) {
  const box = await page.locator(`[data-dashboard-card="${card}"]`).first().boundingBox();
  return box!.y;
}

test("#9447 the contract deadline is a neutral row at the bottom of Next move", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let expiring = 2;
  await mockSquad(page, () => expiring);

  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  const row = card.getByRole("link", { name: CONTRACT_ROW });
  await expect(row).toBeVisible();
  // Owner 17/12 (choice 3A): the row opens the contracts tab on My Team.
  await expect(row).toHaveAttribute("href", "/team?tab=contracts");
  // The row is the last one, and neutral: no danger tint.
  await expect(card.locator("li").last()).toHaveAttribute("data-dashboard-card", "contractWarning");
  await expect(row).not.toHaveClass(/bg-cz-danger-bg/);
  // Owner 17/12 (choice 2A): the counter is the neutral, square badge, not a gold pill.
  const count = card.getByTestId("next-actions-count");
  await expect(count).toBeVisible();
  await expect(count).toHaveClass(/rounded-cz/);
  await expect(count).toHaveClass(/border-cz-border/);
  await expect(count).not.toHaveClass(/bg-cz-accent|text-cz-accent|rounded-full/);

  // The row is the only contract warning: no line under the team name, no box.
  await expect(page.locator("main header").getByText(CONTRACT_ROW)).toHaveCount(0);
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(1);
  await expect(page.getByText(DA.contractWarning.cta, { exact: true })).toHaveCount(0);
  // Owner 17/12 evening: the explanation under the first line, and the button outside the link.
  await expect(row).toContainText(CONTRACT_HINT_2);
  await expect(row.locator("button")).toHaveCount(0);
  await expect(card.getByRole("button", { name: LET_EXPIRE_2 })).toBeVisible();

  // A contract row alone never moves the card ahead of the result card: below it
  // on a phone, to its right on a wide screen.
  const order = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll("[data-dashboard-card]")).map((el) => el.getAttribute("data-dashboard-card"));
    return cards.indexOf("myLatestResult") < cards.indexOf("nextActions");
  });
  expect(order).toBe(true);

  // The row stays inside the viewport on every project, phone included.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await row.boundingBox();
  const viewport = page.viewportSize();
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);

  // No expiring contract: no row at all.
  expiring = 0;
  await page.reload();
  await expect(page.getByText("Division 2 · 6 ryttere")).toBeVisible();
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(0);
});

test("#9447 a blocking warning is a red row at the top, and Next move leads on a phone", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 2, () => 5);

  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  const senior = card.getByRole("link", { name: SENIOR_ROW });
  await expect(senior).toBeVisible();
  await expect(senior).toHaveAttribute("href", "/auctions");
  await expect(senior).toHaveClass(/bg-cz-danger-bg/);
  // Red first, the contract deadline last.
  await expect(card.locator("li").first()).toHaveAttribute("data-dashboard-card", "seniorStartsWarning");
  await expect(card.locator("li").last()).toHaveAttribute("data-dashboard-card", "contractWarning");

  // The old box above the cards is gone: the row is the only senior-start warning.
  await expect(page.locator('[data-dashboard-card="seniorStartsWarning"]')).toHaveCount(1);
  await expect(page.getByText(DA.seniorStartWarning.cta, { exact: true })).toHaveCount(0);

  // On a phone the card stands above the result card; on a wide screen they share a row.
  const viewport = page.viewportSize();
  const nextTop = await top(page, "nextActions");
  const resultTop = await top(page, "myLatestResult");
  if (viewport!.width < 1024) expect(nextTop).toBeLessThan(resultTop);
  else expect(Math.abs(nextTop - resultTop)).toBeLessThanOrEqual(1);
});

test("#9447 the balance is in the menu from md, one line on a phone, and placings carry no hash sign", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 2);
  const phone = await ownerViewport(page);

  await login(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: TEST_TEAM.name, exact: true })).toBeVisible();
  const balance = page.locator('[data-dashboard-card="balance"]');
  if (phone) {
    // Owner 17/12 evening: one link to Finance under the subtitle, 44 px tall, plain text colour.
    await expect(balance).toBeVisible();
    await expect(balance).toHaveAttribute("href", "/finance");
    await expect(balance).toContainText(/CZ\$/);
    const box = (await balance.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    const subtitle = (await page.getByText("Division 2 · 6 ryttere").boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(subtitle.y + subtitle.height - 1);
    const colours = await balance.evaluate((el) => {
      const value = el.querySelector("p")!;
      const probe = document.createElement("span");
      probe.className = "text-cz-accent";
      document.body.appendChild(probe);
      const gold = getComputedStyle(probe).color;
      probe.remove();
      return { value: getComputedStyle(value).color, gold };
    });
    expect(colours.value).not.toBe(colours.gold);
    // The gear stays by the team name.
    const heading = (await page.getByRole("heading", { name: TEST_TEAM.name, exact: true }).boundingBox())!;
    const gear = (await page.locator("main header button").first().boundingBox())!;
    expect(gear.y).toBeLessThan(heading.y + heading.height);
    // Next move is still seen without scrolling at 390 x 844.
    const next = (await page.locator('[data-dashboard-card="nextActions"]').boundingBox())!;
    expect(next.y).toBeLessThan(844);
    await balance.click();
    await page.waitForURL("**/finance");
  } else {
    await expect(balance).toBeHidden();
    await expect(page.locator('main header a[href="/finance"]')).toHaveCount(0);
  }
  if (phone) await page.goBack();

  for (const card of ["myLatestResult", "divStandings", "riderRanking"]) {
    const region = page.locator(`[data-dashboard-card="${card}"]`).first();
    await expect(region).toBeVisible();
    await expect(region).not.toContainText(/#\d/);
  }
});

// Owner 17/12 evening: the contract row and its button are two touch areas. The row opens
// the contracts; the button closes the row for the season (as on main, #4387), the counter
// drops, and a reload remembers the choice. One rider uses the singular forms.
test("#9447 let the contracts expire: the row goes, the counter drops, a reload remembers", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let expiring = 2;
  await mockSquad(page, () => expiring);
  await ownerViewport(page);

  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  const row = card.getByRole("link", { name: CONTRACT_ROW });
  await expect(row).toBeVisible();
  // The row's own touch area opens the contracts.
  await row.click();
  await page.waitForURL("**/team?tab=contracts");
  await page.goBack();
  await expect(row).toBeVisible();

  const count = card.getByTestId("next-actions-count");
  const before = Number(await count.textContent());
  const button = card.getByRole("button", { name: LET_EXPIRE_2 });
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(page.viewportSize()!.width < 768 ? 44 : 24);
  await button.click();
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboard$/);
  if (before > 1) await expect(count).toHaveText(String(before - 1));
  else await expect(count).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("Division 2 · 6 ryttere")).toBeVisible();
  await expect(card).toBeVisible();
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(0);

  // A rider who was not in the set brings the row back, in the singular.
  expiring = 3;
  await page.reload();
  await expect(card.getByRole("link", { name: "3 rytteres kontrakter udløber ved sæsonskiftet" })).toBeVisible();
  expiring = 1;
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("cz-dashboard-contract-expiry-dismissed-")).forEach((k) => localStorage.removeItem(k)));
  await page.reload();
  await expect(card.getByRole("link", { name: "1 rytters kontrakt udløber ved sæsonskiftet" })).toContainText(CONTRACT_HINT_1);
  await expect(card.getByRole("button", { name: LET_EXPIRE_1 })).toBeVisible();
});

// #9447 kontrol 17/12: rækkerne kendes, så snart truppen er hentet. Et hængende kald for
// bestyrelse, indbakke eller auktioner må aldrig skjule de røde rækker eller flytte dem
// bagefter. Kortets højde holdes; den ledige plads ligger under rækkerne, så
// kontraktrækken slutter op om rækken over sig (intet hul).
const SLOW_CALLS: Array<{ name: string; pattern: string; match?: (url: URL) => boolean }> = [
  { name: "board status", pattern: "**/api/board/status**" },
  { name: "inbox pending", pattern: "**/api/inbox/pending**" },
  { name: "auctions", pattern: "**/rest/v1/auctions?**", match: (url) => !!url.searchParams.get("select")?.includes("rider:rider_id") },
];
for (const call of SLOW_CALLS) {
  test(`#9447 the warning rows show while ${call.name} hangs, and stay put after it answers`, async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    await mockSquad(page, () => 2, () => 5);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(call.pattern, async (route) => {
      if (call.match && !call.match(new URL(route.request().url()))) return route.fallback();
      await gate;
      await route.fallback();
    });
    try {
      await login(page);
      await page.goto("/dashboard");
      const card = page.locator('[data-dashboard-card="nextActions"]');
      const senior = card.getByRole("link", { name: SENIOR_ROW });
      const contract = card.getByRole("link", { name: CONTRACT_ROW });
      await expect(senior).toBeVisible();
      await expect(contract).toBeVisible();
      await expect(card.locator('[data-loading-region="nextActions"]')).toHaveAttribute("aria-busy", "true");
      const before = { senior: await senior.boundingBox(), contract: await contract.boundingBox(), card: await card.boundingBox() };
      release();
      await expect(card.locator('[data-loading-region="nextActions"]')).toHaveAttribute("aria-busy", "false");
      const after = { senior: await senior.boundingBox(), contract: await contract.boundingBox(), card: await card.boundingBox() };
      expect(Math.abs(after.senior!.y - before.senior!.y)).toBeLessThanOrEqual(1);
      expect(after.contract!.y).toBeLessThanOrEqual(before.contract!.y + 1);
      expect(Math.abs(after.card!.height - before.card!.height)).toBeLessThanOrEqual(1);
      // space-y-1.5 = 6 px between rows; anything more is a hole above the contract row.
      expect(await gapAboveContract(page)).toBeLessThanOrEqual(7);
    } finally { release(); }
  });
}

// #9447 kontrol 17/12: med 300 ms svartid på kortets kald (ikke kun mocks uden ventetid)
// står kontraktrækken lige under rækken over sig, når kortet har sat sig.
test("#9447 with 300 ms answers, the contract row sits right under the row above it", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 2, () => 5);
  for (const call of SLOW_CALLS) {
    await page.route(call.pattern, async (route) => {
      if (call.match && !call.match(new URL(route.request().url()))) return route.fallback();
      await new Promise((r) => setTimeout(r, 300));
      await route.fallback();
    });
  }
  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  await expect(card.getByRole("link", { name: CONTRACT_ROW })).toBeVisible();
  await expect(card.locator('[data-loading-region="nextActions"]')).toHaveAttribute("aria-busy", "false");
  expect(await gapAboveContract(page)).toBeLessThanOrEqual(7);
});

/** A day with stages: the strip above the cards pushes everything down (kontrol 17/12). */
async function mockTodayStages(page: import("@playwright/test").Page) {
  await page.route("**/rest/v1/race_stage_schedule?**", (route) => {
    if (!new URL(route.request().url()).searchParams.has("scheduled_at")) return route.fallback();
    return json(route, [{ race_id: "race-live-1", stage_number: 4, scheduled_at: "2026-11-11T11:00:00Z" }]);
  });
  await page.route("**/rest/v1/race_results?**", (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.get("select")?.includes("finish_time")) return route.fallback();
    return json(route, Array.from({ length: 22 }, (_, i) => ({ race_id: "race-live-1", stage_number: 3, result_type: "team_day", rank: i + 1, team_id: i === 6 ? TEST_TEAM.id : `other-${i}`, finish_time: null })));
  });
}

/** The red warning is on screen: above the phone's bottom bar, and at most one copy. */
async function expectRedWarningOnScreen(page: import("@playwright/test").Page) {
  const red = page.locator('[data-dashboard-card="seniorStartsWarning"]');
  await expect(red).toHaveCount(1);
  await expect(red).toContainText(SENIOR_ROW);
  const box = (await red.boundingBox())!;
  const visibleBottom = await page.evaluate(() => {
    const vh = window.innerHeight;
    const bar = Array.from(document.querySelectorAll("nav")).map((n) => n.getBoundingClientRect())
      .find((b) => b.bottom >= vh - 1 && b.top > vh / 2 && b.width > 300);
    return bar ? bar.top : vh;
  });
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(visibleBottom);
  return red;
}

// #9447 kontrol 17/12: vises siden (efter 1,5 s), før truppen er hentet, flytter "Næste træk"
// sig ikke op over resultatet. Anden kontrol 17/12: den sene røde advarsel må aldrig ende
// bag bundmenuen, heller ikke på en dag med etaper; på telefon står den som den røde boks
// øverst, på en bred skærm som rækken øverst i kortet til højre.
test("#9447 a red warning that arrives after the page shows is on screen at the top", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 0, () => 5);
  await mockTodayStages(page);
  // Etapen kører i dag (11/11): dagens etaper står over kortene.
  await page.clock.install({ time: new Date("2026-11-11T12:00:00Z") });
  await page.route("**/rest/v1/riders?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("team_id") !== `eq.${TEST_TEAM.id}` ||
      !url.searchParams.get("select")?.includes("contract_end_season")) return route.fallback();
    await new Promise((r) => setTimeout(r, 2500));
    await route.fallback();
  });
  await login(page);
  await page.goto("/dashboard");
  await expect(page.locator('[data-dashboard-card="myLatestResult"]')).toBeVisible();
  await expect(page.locator('[data-dashboard-card="todayStages"] a[href="/race-centre"]')).toBeVisible();
  await expect(page.getByText(SENIOR_ROW)).toBeVisible({ timeout: 10_000 });
  const red = await expectRedWarningOnScreen(page);
  const order = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll("[data-dashboard-card]")).map((el) => el.getAttribute("data-dashboard-card"));
    return { red: cards.indexOf("seniorStartsWarning"), result: cards.indexOf("myLatestResult"), next: cards.indexOf("nextActions") };
  });
  // "Næste træk" flytter sig ikke op over resultatet.
  expect(order.result).toBeLessThan(order.next);
  if (page.viewportSize()!.width < 1024) {
    // Telefon: den røde boks står over kortene, med sit link til auktionerne.
    expect(order.red).toBeLessThan(order.result);
    await expect(red.getByRole("link", { name: DA.seniorStartWarning.cta })).toHaveAttribute("href", "/auctions");
    // Kontrol af 901a33c2: kortet siger ikke "intet kræver handling", mens boksen står.
    await expect(page.locator('[data-dashboard-card="nextActions"]')).not.toContainText(DA.nextActions.allClear);
  } else {
    // Bred skærm: rækken øverst i "Næste træk".
    await expect(page.locator('[data-dashboard-card="nextActions"] li').first()).toHaveAttribute("data-dashboard-card", "seniorStartsWarning");
  }
});

// Anden kontrol 17/12: væk fra siden i over 30 s, truppen bliver for lille, tilbage med
// browserens tilbage-knap. Den gamle cache vises først; advarslen skal stadig ses øverst.
test("#9447 back on the dashboard after the squad shrank, the red warning is on screen", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  let seniors = 6;
  await mockSquad(page, () => 0, () => seniors);
  await page.clock.install();
  await login(page);
  await page.goto("/dashboard");
  await expect(page.locator('[data-dashboard-card="myLatestResult"]')).toBeVisible();
  await expect(page.getByText(SENIOR_ROW)).toHaveCount(0);
  await page.locator('a[href="/team"]:visible').first().click();
  await page.waitForURL("**/team");
  // Mit Hold læser selv truppen; lad den lande, før uret springer, så cachen er gammel ved tilbage.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1000);
  seniors = 5;
  await page.clock.fastForward("00:31");
  await page.goBack();
  await page.waitForURL("**/dashboard");
  await expect(page.getByText(SENIOR_ROW)).toBeVisible({ timeout: 10_000 });
  await expectRedWarningOnScreen(page);
});

test("#9447 a squad over the limit is a red row that opens My Team", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 0, () => 6, () => 25);

  await login(page);
  await page.goto("/dashboard");
  const card = page.locator('[data-dashboard-card="nextActions"]');
  const row = card.getByRole("link", { name: SQUAD_ROW });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("href", "/team");
  await expect(row).toHaveClass(/bg-cz-danger-bg/);
  await expect(card.locator("li").first()).toHaveAttribute("data-dashboard-card", "squadWarning");
  // The red status is also text for a screen reader.
  await expect(row).toContainText(DA.cards.transfers.needsAction);
  // The old box is gone: the row is the only squad warning.
  await expect(page.locator('[data-dashboard-card="squadWarning"]')).toHaveCount(1);
  // Every row is a 44 px touch target on a phone, short text included.
  const viewport = page.viewportSize();
  if (viewport!.width < 640) {
    for (const link of await card.getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});

test("#9447 with Next move hidden in Customize, the warnings fall back to boxes, the contract box keeps its hint and button", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockSquad(page, () => 2, () => 5);
  await page.addInitScript(() => localStorage.setItem("cz-dashboard-layout", JSON.stringify({ nextActions: false })));

  await login(page);
  await page.goto("/dashboard");
  await expect(page.locator('[data-dashboard-card="nextActions"]')).toHaveCount(0);
  const box = page.locator('[data-dashboard-card="seniorStartsWarning"]');
  await expect(box).toBeVisible();
  await expect(box).toContainText(SENIOR_ROW);
  await expect(box.getByRole("link", { name: DA.seniorStartWarning.cta })).toHaveAttribute("href", "/auctions");
  await expect(page.locator("main header").getByText(CONTRACT_ROW)).toHaveCount(0);
  const contract = page.locator('[data-dashboard-card="contractWarning"]');
  await expect(contract).toHaveCount(1);
  await expect(contract).toContainText(DA.contractWarning.message.replace(/\{count, plural.*?\}\} /, "2 rytteres kontrakter udløber "));
  await expect(contract).not.toContainText(CONTRACT_HINT_2);
  await expect(contract.getByRole("button", { name: DA.contractWarning.dismissAria })).toHaveCount(0);
  await expect(contract.getByRole("link", { name: DA.contractWarning.cta })).toHaveAttribute("href", "/team?tab=contracts");
  const letExpire = contract.getByRole("button", { name: LET_EXPIRE_2 });
  expect((await letExpire.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(page.viewportSize()!.width < 640 ? 44 : 0);
  await letExpire.click();
  await expect(contract).toHaveCount(0);
  await page.reload();
  await expect(box).toBeVisible();
  await expect(page.locator('[data-dashboard-card="contractWarning"]')).toHaveCount(0);
});

// Kontrol af 9864365f, P1: de låste salg er bundet til kontoen. En ny konto i samme
// fane ser aldrig forrige kontos beløb, heller ikke mens dens eget svar er undervejs.
test("#9447 a new account in the same tab never sees the previous account's locked sales", async ({ page }) => {
  const phone = await ownerViewport(page);
  test.skip(phone, "logud ligger i sidemenuen; cachen er den samme kode på telefon");
  await stabilizePage(page);
  await installNetworkMocks(page);
  const USER_B = { ...TEST_USER, id: "e2e-user-b", email: "b@example.test" };
  let who: "A" | "B" = "A";
  await page.route("**/auth/v1/token?**", (route) => json(route, {
    access_token: `e2e-access-token-${who}`, token_type: "bearer", expires_in: 3600,
    refresh_token: `e2e-refresh-token-${who}`, user: who === "A" ? TEST_USER : USER_B,
  }));
  await page.route("**/auth/v1/user**", (route) => json(route, who === "A" ? TEST_USER : USER_B));
  await page.route("**/auth/v1/logout**", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/me/locked-sales", (route) => {
    // Konto B's svar kommer aldrig, så kun en gammel cache kunne vise et beløb.
    if (who === "B") return;
    return json(route, { sales: [{ id: "sale-a", dealType: "transfer", riders: [], race: null, endsAt: null, daysLeft: null, amount: 75000 }] });
  });

  await login(page);
  const lineA = page.getByTestId("locked-sales-line").filter({ hasText: "+75.000 CZ$ låst" });
  await expect(lineA.first()).toBeVisible();

  await page.locator("aside").getByRole("button", { name: "Log ud" }).click();
  await expect(page).toHaveURL(/\/login$/);
  who = "B";
  // Samme fane, ingen genindlæsning: modulets cache lever videre.
  await page.getByPlaceholder("din@email.dk").fill(USER_B.email);
  await page.locator("#auth-password").fill("playwright-password");
  await page.getByRole("button", { name: "Log ind" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  // Konto B har (endnu) intet hold: netop dér må linjen ikke låne forrige kontos beløb.
  await expect(page.locator('[data-dashboard-card="nextActions"]')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByTestId("locked-sales-line")).toHaveCount(0);
});

// Kontrol af 9864365f, punkt 2 (svar A): saldoen venter ikke på resten af dashboardet.
// Mens siden venter (#2230/#8022), står sidehovedet og saldolinjen på telefon over
// ventepladsholderen. Linjen holder sin 44 px pladsholder, til saldo, bud og låste salg er
// kendt, og viser så alt på én gang; den står samme sted, når kortene kommer.
test("#9447 the phone balance shows while the dashboard waits, all at once, and stays put", async ({ page }) => {
  const phone = await ownerViewport(page);
  await stabilizePage(page);
  await installNetworkMocks(page);
  // Sidens ventetid (1,5 s) styres af prøven, så den kun udløber, når prøven siger det.
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
      ms === 1500 ? 0 : real(fn, ms, ...args)) as typeof window.setTimeout;
    new MutationObserver(() => {
      const link = document.querySelector('[data-dashboard-card="balance"]');
      if (!link || Reflect.get(window, "__balanceAlone")) return;
      if (/til rådighed|CZ\$/.test(link.textContent ?? "") && !link.querySelector('[data-testid="locked-sales-line"]')) Reflect.set(window, "__balanceAlone", true);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  let releaseResult!: () => void;
  const resultGate = new Promise<void>((resolve) => { releaseResult = resolve; });
  await page.route("**/api/dashboard/my-latest-result", async (route) => { await resultGate; await route.fallback(); });
  let releaseLocked!: () => void;
  const lockedGate = new Promise<void>((resolve) => { releaseLocked = resolve; });
  await page.route("**/api/me/locked-sales", async (route) => {
    await lockedGate;
    await json(route, { sales: [{ id: "sale-a", dealType: "transfer", riders: [], race: null, endsAt: null, daysLeft: null, amount: 75000 }] });
  });

  await login(page);
  const root = page.locator("[data-dashboard-card-root]");
  const link = page.locator('[data-dashboard-card="balance"]');
  try {
    if (!phone) {
      // Fra md står saldoen kun i menuen, og ventetiden ser ud som før.
      await expect(page.locator("[data-dashboard-loading-shell]")).toBeHidden();
      return;
    }
    await expect(page.getByRole("heading", { name: TEST_TEAM.name, exact: true })).toBeVisible();
    await expect(link).toBeVisible();
    await expect(root).toHaveCount(0);
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(link).not.toContainText("CZ$");
    const shellTop = (await link.boundingBox())!.y;
    releaseLocked();
    await expect(link.getByTestId("locked-sales-line")).toHaveText("+75.000 CZ$ låst");
    await expect(link).toContainText("CZ$ til rådighed");
    await expect(root).toHaveCount(0);
    releaseResult();
    await expect(root).toBeVisible();
    expect((await link.boundingBox())!.y).toBe(shellTop);
    expect(await page.evaluate(() => Reflect.get(window, "__balanceAlone"))).toBeFalsy();
  } finally { releaseResult(); releaseLocked(); }
});

// Kontrol af 2577c811, punkt 2: når siden bliver klar, bliver sidehovedet og saldolinket
// stående (samme elementer), så tastaturfokus på Tilpas eller saldolinket ikke mistes.
// Kun indholdet under dem skiftes.
for (const [target, via] of [["balance link", "data"], ["Customize", "data"], ["balance link", "wait"], ["Customize", "wait"]] as const) {
  test(`#9447 the phone header and balance link stay mounted when the page is ready (focus on ${target}, ready by ${via})`, async ({ page }) => {
    const phone = await ownerViewport(page);
    test.skip(!phone, "fra md står saldoen kun i menuen, og ventetiden ser ud som før");
    await stabilizePage(page);
    await installNetworkMocks(page);
    // "data": siden bliver klar, naar svaret kommer; "wait": naar ventetiden (1,5 s) udloeber.
    let releaseWait = () => {};
    if (via === "data") {
      await page.addInitScript(() => {
        const real = window.setTimeout.bind(window);
        window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
          ms === 1500 ? 0 : real(fn, ms, ...args)) as typeof window.setTimeout;
      });
    } else {
      await page.addInitScript(() => {
        const real = window.setTimeout.bind(window);
        const held: Array<() => void> = [];
        Reflect.set(window, "__releaseWait", () => { for (const run of held.splice(0)) run(); });
        window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
          if (ms !== 1500 || typeof fn !== "function") return real(fn, ms, ...args);
          held.push(() => { (fn as (...a: unknown[]) => void)(...args); });
          return 0;
        }) as typeof window.setTimeout;
      });
      releaseWait = () => { void page.evaluate(() => (Reflect.get(window, "__releaseWait") as () => void)()); };
    }
    let releaseResult!: () => void;
    const resultGate = new Promise<void>((resolve) => { releaseResult = resolve; });
    await page.route("**/api/dashboard/my-latest-result", async (route) => { await resultGate; await route.fallback(); });
    try {
      await login(page);
      const link = page.locator('[data-dashboard-card="balance"]');
      const customize = page.getByRole("button", { name: "Tilpas" });
      await expect(link).toBeVisible();
      await expect(customize).toBeVisible();
      await expect(page.locator("[data-dashboard-card-root]")).toHaveCount(0);
      await link.evaluate((el) => { Reflect.set(el, "__mark", "link"); });
      await customize.evaluate((el) => { Reflect.set(el, "__mark", "customize"); });
      const focused = target === "balance link" ? link : customize;
      await focused.focus();
      await expect(focused).toBeFocused();
      if (via === "data") releaseResult(); else releaseWait();
      await expect(page.locator("[data-dashboard-card-root]")).toBeVisible();
      expect(await link.evaluate((el) => Reflect.get(el, "__mark"))).toBe("link");
      expect(await customize.evaluate((el) => Reflect.get(el, "__mark"))).toBe("customize");
      await expect(focused).toBeFocused();
    } finally { releaseResult(); }
  });
}

// Toppen af det første kort under saldoen (indpakninger med display: contents har ingen
// boks, så der ledes videre ind i dem).
function cardsTopBelow(link: import("@playwright/test").Locator) {
  return link.evaluate((el) => {
    const firstBox = (node: Element | null): Element | null => {
      for (let n = node; n; n = n.nextElementSibling) {
        if (getComputedStyle(n).display === "contents") {
          const inner = firstBox(n.firstElementChild);
          if (inner) return inner;
        } else if (n.getBoundingClientRect().height > 0) return n;
      }
      return null;
    };
    return firstBox(el.nextElementSibling)?.getBoundingClientRect().top ?? NaN;
  });
}

// Kontrol af dbb0aa3d, punkt 1: med sidens rigtige ventetid (1,5 s, ingen stub) kan
// saldoen vises, før svaret om låste salg er kommet. Så holdes pladsen til den tredje
// linje, og kortene under saldoen står samme sted, uanset om svaret har et beløb eller ej.
for (const answer of [{ name: "an amount", amount: 75000 }, { name: "nothing locked", amount: 0 }]) {
  test(`#9447 a late locked-sales answer (${answer.name}) never moves the phone cards`, async ({ page }) => {
    const phone = await ownerViewport(page);
    test.skip(!phone, "fra md står saldoen kun i menuen");
    await stabilizePage(page);
    await installNetworkMocks(page);
    let releaseLocked!: () => void;
    const lockedGate = new Promise<void>((resolve) => { releaseLocked = resolve; });
    await page.route("**/api/me/locked-sales", async (route) => {
      await lockedGate;
      await json(route, { sales: answer.amount > 0
        ? [{ id: "sale-a", dealType: "transfer", riders: [], race: null, endsAt: null, daysLeft: null, amount: answer.amount }]
        : [] });
    });
    const link = page.locator('[data-dashboard-card="balance"]');
    const cardsTop = () => cardsTopBelow(link);
    try {
      await login(page);
      await expect(page.locator("[data-dashboard-card-root]")).toBeVisible();
      // Ventetiden er udløbet: saldoen står, svaret om låste salg er stadig ukendt.
      await expect(link).toContainText("CZ$ til rådighed");
      await expect(link.getByTestId("locked-sales-reserved")).toHaveCount(1);
      await expect(link.getByTestId("locked-sales-line")).toHaveCount(0);
      // Resten af siden falder på plads; kun svaret om låste salg holdes tilbage.
      await page.waitForTimeout(500);
      const before = await cardsTop();
      expect(Number.isFinite(before)).toBe(true);
      const answered = page.waitForResponse("**/api/me/locked-sales");
      releaseLocked();
      await answered;
      if (answer.amount > 0) {
        await expect(link.getByTestId("locked-sales-line")).toHaveText("+75.000 CZ$ låst");
        await expect(link.getByTestId("locked-sales-reserved")).toHaveCount(0);
      } else {
        await page.waitForTimeout(300);
        await expect(link.getByTestId("locked-sales-line")).toHaveCount(0);
        await expect(link.getByTestId("locked-sales-reserved")).toHaveCount(1);
      }
      expect(await cardsTop()).toBe(before);
    } finally { releaseLocked(); }
  });
}

// Kontrol af cd4dfc74, punkt 1: pladsen til de låste salg står altid på telefon, også ved
// et kendt nulbeløb. Kommer et nyt låst salg bagefter (en ny besked), flytter kortene sig ikke.
test("#9447 a new locked sale after a known zero never moves the phone cards", async ({ page }) => {
  const phone = await ownerViewport(page);
  test.skip(!phone, "fra md står saldoen kun i menuen");
  await stabilizePage(page);
  await installNetworkMocks(page);
  let amount = 0;
  await page.route("**/api/me/locked-sales", (route) => json(route, { sales: amount > 0
    ? [{ id: "sale-new", dealType: "transfer", riders: [], race: null, endsAt: null, daysLeft: null, amount }]
    : [] }));
  const link = page.locator('[data-dashboard-card="balance"]');
  await login(page);
  await expect(page.locator("[data-dashboard-card-root]")).toBeVisible();
  await expect(link).toContainText("CZ$ til rådighed");
  await expect(link.getByTestId("locked-sales-line")).toHaveCount(0);
  await expect(link.getByTestId("locked-sales-reserved")).toHaveCount(1);
  await page.waitForTimeout(500);
  const before = await cardsTopBelow(link);
  expect(Number.isFinite(before)).toBe(true);
  amount = 60000;
  const answered = page.waitForResponse("**/api/me/locked-sales");
  await page.evaluate(() => window.dispatchEvent(new Event("cz:locked-sales-refresh")));
  await answered;
  await expect(link.getByTestId("locked-sales-line")).toHaveText("+60.000 CZ$ låst");
  await expect(link.getByTestId("locked-sales-reserved")).toHaveCount(0);
  expect(await cardsTopBelow(link)).toBe(before);
});
