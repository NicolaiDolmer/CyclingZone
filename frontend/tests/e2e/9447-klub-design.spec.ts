import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { clubMockRoute } from "../../src/preview/clubMock.js";

// #9447: Klub efter de godkendte regler. Saldoen står kun i menuen, beløb står
// med CZ$, mærkerne bruger kittets Badge, og dialogtitlen er ikke i Bebas.
// Prøvedata fra src/preview/clubMock.js (fiktive, ingen rigtige spillere).
async function mockClub(page: import("@playwright/test").Page) {
  await page.route(/\/api\/(club|staff)\//, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const url = new URL(request.url());
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    const res = clubMockRoute(request.method(), url.pathname, url.search, body);
    if (!res) return route.fallback();
    return route.fulfill({
      status: res.status,
      headers: { ...corsHeaders(request), "content-type": "application/json" },
      body: JSON.stringify(res.body),
    });
  });
}

const TOTAL_950 = /^(Løn i alt for dit hold: 950 CZ\$\/sæson|Total salary for your team: 950 CZ\$\/season)$/;

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await mockClub(page);
  await login(page);
});

test("Klub shows no balance line, amounts carry CZ$ and badges use sentence case (#9447)", async ({ page }) => {
  await page.goto("/klub");
  const main = page.getByRole("main");
  const upgrade = main.getByRole("button", { name: /Opgradér|Upgrade/ }).first();
  await expect(upgrade).toBeVisible();
  await expect(upgrade).toContainText("CZ$");

  // Ingen saldo eller samlet sæsonopsummering på siden; saldoen står i menuen.
  await expect(main.getByText(/^(Saldo|Balance)$/)).toHaveCount(0);
  await expect(main.getByText(/^(Drift pr\. sæson|Upkeep per season)$/)).toHaveCount(0);
  await expect(main.getByText(/(Drift ved niveau|Upkeep at level) \d+: [\d.,]+ CZ\$/).first()).toBeVisible();

  const badge = main.getByText(/^(Aktiv|Active)$/).first();
  await expect(badge).toBeVisible();
  expect(await badge.evaluate((el) => getComputedStyle(el).textTransform)).not.toBe("uppercase");

  await upgrade.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("CZ$");
  const titleFont = await dialog.getByRole("heading").first().evaluate((el) => getComputedStyle(el).fontFamily);
  expect(titleFont).not.toMatch(/Bebas/i);
});

test("Klub staff dialog lists staff as hairline rows without gold borders (#9447)", async ({ page }) => {
  await page.goto("/klub?staff=training");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /^(Fyr|Fire)$/ }).first()).toBeVisible();
  await expect(dialog.locator(".border-cz-accent\\/60")).toHaveCount(0);
  const titleFont = await dialog.getByRole("heading").first().evaluate((el) => getComputedStyle(el).fontFamily);
  expect(titleFont).not.toMatch(/Bebas/i);
});

test("Klub staff tab has no intro count line above the table (#9447)", async ({ page }) => {
  await page.goto("/klub?tab=staff");
  const main = page.getByRole("main");
  await expect(main.getByRole("table").first()).toBeVisible();
  await expect(main.getByText(/(chefer på tværs af ligaen|chiefs across the league)/)).toHaveCount(0);
  // Ejer 17/12 (valg 1A): samlet løn for mit hold står én gang, under tabellen.
  // Prøvedata: mit hold har tre ansatte med løn 600 + 250 + 100 = 950.
  await expect(main.getByTestId("staff-total-salary")).toHaveText(TOTAL_950);
});

test("Klub staff total salary stays the whole team's when a filter is on (#9447)", async ({ page }) => {
  await page.goto("/klub?tab=staff");
  const main = page.getByRole("main");
  await expect(main.getByRole("table").first()).toBeVisible();
  // Søg på en chef fra et andet hold: tabellen viser kun hende, summen er stadig mit hele hold.
  await main.locator("#staff-search").fill("Ingrid");
  await expect(main.getByText("Ingrid Solheim").first()).toBeVisible();
  await expect(main.getByText("Bjarne Holmqvist")).toHaveCount(0);
  await expect(main.getByTestId("staff-total-salary")).toHaveText(TOTAL_950);
});

test("Klub staff tab shows no total salary line when my team has no staff (#9447)", async ({ page }) => {
  // Kun andre holds chefer i oversigten: der er ingen løn at summere for mit hold.
  await page.route(/\/api\/staff\/directory/, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const res = clubMockRoute("GET", "/api/staff/directory", "", null);
    if (!res) return route.fallback();
    const staff = (res.body as { staff: { teamName: string }[] }).staff.filter((row) => row.teamName !== "Dit hold");
    return route.fulfill({
      status: 200,
      headers: { ...corsHeaders(request), "content-type": "application/json" },
      body: JSON.stringify({ staff }),
    });
  });
  await page.goto("/klub?tab=staff");
  const main = page.getByRole("main");
  await expect(main.getByText("Ingrid Solheim").first()).toBeVisible();
  await expect(main.getByTestId("staff-total-salary")).toHaveCount(0);
});

test("Klub stair steps show only the number; CZ$ stays on button and upkeep line (#9447)", async ({ page }) => {
  await page.goto("/klub");
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: /Opgradér|Upgrade/ }).first()).toContainText("CZ$");
  await expect(main.getByRole("heading", { level: 3 }).first()).toBeVisible();
  // Et trin på trappen er et rent beløb uden for knapperne; det skal stå uden CZ$.
  const bareAmountsWithCz = await main.evaluate((root) => [...root.querySelectorAll("span")]
    .filter((el) => !el.closest("button") && /^[\d.,]+ CZ\$$/.test((el.textContent || "").trim())).length);
  expect(bareAmountsWithCz).toBe(0);
  await expect(main.getByText(/^(240\.000|240,000)$/).first()).toBeVisible();
});
