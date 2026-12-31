// #9181: menupunkterne må ikke rykke, mens saldo, division, låste salg, Pro og antal
// online hentes. Et klik kunne ramme punktet ved siden af.
import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, login, stabilizePage, TEST_TEAM } from "./fixtures.js";

type Setup = { balance?: number; flags?: Record<string, unknown>; division?: number | null; pro?: boolean; sales?: boolean };
type Answer = "team" | "sharedTeam" | "bids" | "sales" | "pro" | "online";

const json = (route: Route, body: unknown) => route.fulfill({
  status: 200, contentType: "application/json", headers: corsHeaders(route.request()), body: JSON.stringify(body),
});
const LIVE = { sentence_case_8725: true };
const PRO = { status: "active", current_period_end: "2099-01-01T00:00:00Z", is_founder: false, last_event_at: null };

/** Svarene til menuens top holdes tilbage, til prøven slipper dem løs ét ad gangen. */
async function holdAnswers(page: Page, { balance = TEST_TEAM.balance, division = 2, pro = false, sales = false }: Setup) {
  const gates = {} as Record<Answer, { open: Promise<void>; release: () => void }>;
  const close = () => {
    for (const name of ["team", "sharedTeam", "bids", "sales", "pro", "online"] as const) {
      let release = () => {};
      const open = new Promise<void>((resolve) => { release = resolve; });
      gates[name] = { open, release };
    }
  };
  close();
  const held = async (route: Route, name: Answer, body?: unknown) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    await gates[name].open;
    try { await (body === undefined ? route.fallback() : json(route, body)); } catch { /* siden er genindlæst */ }
  };
  const row = (route: Route, value: unknown) =>
    (route.request().headers().accept ?? "").includes("pgrst.object") ? value : value ? [value] : [];
  await page.route((url) => url.pathname.endsWith("/rest/v1/teams") && url.searchParams.has("user_id"), (route) => {
    // Rammens eget opslag beder om manager_name i en kort liste; resten er det delte hold.
    const own = new URL(route.request().url()).searchParams.get("select") === "id,name,balance,division,manager_name";
    return held(route, own ? "team" : "sharedTeam", row(route, { ...TEST_TEAM, balance, division }));
  });
  await page.route((url) => /\/rest\/v1\/(auctions|auction_proxy_bids)$/.test(url.pathname), (route) => held(route, "bids"));
  await page.route("**/api/me/locked-sales", (route) => held(route, "sales", {
    sales: sales ? [{ id: "s1", amount: 345678, rider_name: "Prøverytter" }] : [],
  }));
  await page.route((url) => url.pathname.endsWith("/rest/v1/subscriptions"), (route) => held(route, "pro", row(route, pro ? PRO : null)));
  await page.route("**/api/presence", (route) => held(route, "online", { ok: true, online_count: 12 }));
  return { hold: close, release: (name: Answer) => gates[name].release() };
}

async function open(page: Page, setup: Setup) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) =>
    route.request().method() === "OPTIONS" ? route.fallback() : json(route, { flags: setup.flags ?? LIVE }));
  await login(page);
}

/** Hvert menupunkts afstand til menuens top. */
const places = (menu: Locator) => menu.evaluate((element) => {
  const top = element.getBoundingClientRect().y;
  return [...element.querySelectorAll("nav a[href], nav button, [data-phone-menu-scroll] a[href], [data-phone-menu-scroll] button")]
    .map((item) => `${item.getAttribute("href")?.replace(/^\/managers\/.*/, "/managers") ?? item.textContent}: ${Math.round((item.getBoundingClientRect().y - top) * 10) / 10}`);
});

/** Menuen er tegnet, og kontakterne er hentet, men ingen tal er kommet. */
async function beforeNumbers(page: Page, menu: Locator) {
  await expect(menu.getByText(/CZ\$|online nu/)).toHaveCount(0);
  await page.waitForLoadState("load");
  let last = "";
  await expect.poll(async () => {
    const now = (await places(menu)).join();
    const same = now === last && now !== "";
    last = now;
    return same;
  }, { intervals: [400] }).toBe(true);
  return places(menu);
}

const proBadge = (menu: Locator) => menu.locator("span.border-cz-accent").filter({ hasText: /^Pro$/, visible: true });

const CASES: Array<{ name: string } & Setup> = [
  { name: "division", },
  { name: "division, Pro og låst salg", pro: true, sales: true },
  { name: "uden division", division: null },
  { name: "millioner", balance: 12_345_678 },
  { name: "den gamle menu", flags: {} },
];

const ORDERS: Answer[][] = [
  ["team", "sharedTeam", "bids", "pro", "sales", "online"],
  ["online", "sharedTeam", "team", "sales", "pro", "bids"],
];

for (const { name, ...setup } of CASES) {
  test(`computer: punkterne står stille, mens tallene hentes (${name})`, async ({ page, isMobile }) => {
    test.skip(isMobile, "sidemenuen findes kun på computeren");
    await open(page, setup);
    const answers = await holdAnswers(page, setup);
    const menu = page.locator("aside").first();
    const all = async (order: Answer[], step?: (name: Answer) => Promise<void>) => {
      for (const answer of order) { answers.release(answer); await page.waitForTimeout(200); await step?.(answer); }
      await expect(menu.getByText("CZ$ til rådighed")).toBeVisible();
      await expect(menu.getByText("12 online nu")).toBeVisible();
      await expect(menu.getByText("Division 2")).toHaveCount(setup.division === null ? 0 : 1);
      await expect(proBadge(menu)).toHaveCount(setup.pro ? 1 : 0);
      await expect(menu.getByTestId("locked-sales-line")).toHaveCount(setup.sales ? 1 : 0);
    };
    // Første gang lærer menuen formen at kende.
    await page.reload();
    await all(ORDERS[0]);
    for (const order of ORDERS) {
      answers.hold();
      await page.reload();
      const start = await beforeNumbers(page, menu);
      await all(order, async (answer) => { expect(await places(menu), `efter ${answer}`).toEqual(start); });
      expect(await places(menu)).toEqual(start);
    }
  });
}

test("computer: på det første besøg rykker punkterne højst 3 px", async ({ page, isMobile }) => {
  test.skip(isMobile, "sidemenuen findes kun på computeren");
  await open(page, {});
  const answers = await holdAnswers(page, {});
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith("cz-menu-header:")) localStorage.removeItem(key); });
  await page.reload();
  const menu = page.locator("aside").first();
  await beforeNumbers(page, menu);
  const top = () => menu.locator("nav").evaluate((nav) => nav.getBoundingClientRect().y);
  const start = await top();
  for (const answer of ORDERS[0]) answers.release(answer);
  await expect(menu.getByText("CZ$ til rådighed")).toBeVisible();
  await expect(menu.getByText("12 online nu")).toBeVisible();
  expect(Math.abs(await top() - start)).toBeLessThanOrEqual(3);
});

test("computer: kommer tallene aldrig, er pladsen tom, og punkterne står stille", async ({ page, isMobile }) => {
  test.skip(isMobile, "sidemenuen findes kun på computeren");
  await open(page, {});
  await holdAnswers(page, {});
  await page.reload();
  const menu = page.locator("aside").first();
  const start = await beforeNumbers(page, menu);
  await page.waitForTimeout(5000); // længere end de 4 s, saldoen venter på bud
  await expect(menu.getByText(/CZ\$|Division|online/)).toHaveCount(0);
  await expect(menu.locator("[class*=animate-], [class*=skeleton]")).toHaveCount(0);
  expect(await places(menu)).toEqual(start);
});

for (const { name, ...setup } of CASES.slice(0, 4)) {
  test(`telefon: punkterne står stille, når menuen åbnes før tallene (${name})`, async ({ page, isMobile }) => {
    test.skip(!isMobile, "bundmenuen findes kun på telefonen");
    await open(page, { ...setup, flags: { ...LIVE, phone_nav_9465: true } });
    const answers = await holdAnswers(page, setup);
    const menu = page.locator("[data-phone-menu]");
    const openMenu = async () => {
      await page.reload();
      await page.getByRole("button", { name: /^Menu/ }).click();
      await expect(menu).toBeVisible();
    };
    const arrived = async () => {
      await expect(menu.getByText("CZ$ til rådighed")).toBeVisible();
      await expect(proBadge(menu)).toHaveCount(setup.pro ? 1 : 0);
      await expect(menu.getByTestId("locked-sales-line")).toHaveCount(setup.sales ? 1 : 0);
      await expect(menu.getByText("12 online nu")).toBeAttached();
    };
    await openMenu();
    for (const answer of ORDERS[0]) answers.release(answer);
    await arrived();
    for (const order of ORDERS) {
      answers.hold();
      await openMenu();
      const start = await beforeNumbers(page, menu);
      for (const answer of order) {
        answers.release(answer);
        await page.waitForTimeout(200);
        expect(await places(menu), `efter ${answer}`).toEqual(start);
      }
      await arrived();
      expect(await places(menu)).toEqual(start);
    }
  });
}
