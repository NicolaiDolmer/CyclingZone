// Et holdopslag, der fejler, er ikke "intet hold": siden prøver igen. Er login væk, sender den til login.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, TEST_USER } from "./fixtures.js";

const SETUP = "Navngiv dit hold for at komme i gang";
const refused = (route: Route) => json(route, { code: "42501", message: "permission denied for table teams" }, 401);
const ownTeam = (route: Route) => route.request().method() === "GET" && /user_id=eq\./.test(route.request().url());

const loseSession = (page: Page) => page.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (/^sb-.*-auth-token$/.test(key)) localStorage.removeItem(key);
  for (const cookie of document.cookie.split(";")) document.cookie = `${cookie.split("=")[0].trim()}=; Path=/; Max-Age=0`;
});
const goTo = (page: Page, path: string) => page.evaluate((to) => {
  window.history.pushState({}, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}, path);

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

test("a team that cannot be read is tried again, and the player is never asked to make a new one", async ({ page }) => {
  await login(page);
  let refusals = 0;
  let down = true;
  await page.route("**/rest/v1/teams**", (route) => {
    if (!ownTeam(route) || !down) return route.fallback();
    refusals += 1;
    return refused(route);
  });
  await page.goto("/riders"); // en anden side end forsiden, så siden selv ikke viser fejlen
  await expect.poll(() => refusals).toBeGreaterThan(2);
  await expect(page.getByText(SETUP)).toHaveCount(0);
  await expect(page.getByRole("alert").getByRole("button", { name: "Prøv igen" })).toBeVisible();
  await expect(page.getByText("Kan ikke nå serveren lige nu")).toBeVisible();
  down = false;
  await expect(page.getByText("Kan ikke nå serveren lige nu")).toHaveCount(0, { timeout: 15_000 });
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByText("450.000 CZ$ til rådighed").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(SETUP)).toHaveCount(0);
});

test("a player without a team is still asked to make one", async ({ page }) => {
  await page.route("**/rest/v1/teams**", (route) => (ownTeam(route)
    ? json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? null : []) : route.fallback()));
  await login(page);
  await expect(page.getByText(SETUP)).toBeVisible();
});

test("a login that is gone sends the player to login at the next page", async ({ page }) => {
  await login(page);
  await loseSession(page);
  await goTo(page, "/finance");
  // Et kald fra forsiden kan opdage det først; så peger next på forsiden.
  await expect(page).toHaveURL(/\/login\?next=%2F(finance|dashboard)&mode=login$/);
  await expect(page.getByText("Din session er udløbet")).toBeVisible();
  // Spilleren har en konto: login, ikke "Opret din managerkonto".
  await expect(page.getByRole("button", { name: "Log ind", exact: true })).toBeVisible();
  await expect(page.locator("#auth-team-name")).toHaveCount(0);
  await expect(page.getByText("Opret en gratis manager for at fortsætte")).toHaveCount(0);
  // Også efter en genindlæsning, hvor beskeden er væk.
  await page.reload();
  await expect(page.getByRole("button", { name: "Log ind", exact: true })).toBeVisible();
  await expect(page.locator("#auth-team-name")).toHaveCount(0);
});

test("the message has room around it on a page without its own padding", async ({ page }) => {
  await login(page);
  await page.route("**/rest/v1/teams**", (route) => (ownTeam(route) ? refused(route) : route.fallback()));
  await page.goto("/teams/00000000-0000-4000-8000-000000000001");
  const card = page.getByRole("alert").filter({ hasText: "Kan ikke nå serveren lige nu" });
  await expect(card).toBeVisible({ timeout: 15_000 });
  const room = await card.evaluate((element) => {
    const main = element.closest("main")!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return Math.min(box.left - main.left, main.right - box.right, box.top - main.top);
  });
  expect(room).toBeGreaterThanOrEqual(14);
});

test("a visitor who has never played here still gets the sign-up form", async ({ page }) => {
  await page.goto("/login?next=%2Ffinance");
  await expect(page.locator("#auth-team-name")).toBeVisible();
  await expect(page.getByText("Opret en gratis manager for at fortsætte")).toBeVisible();
});

const PAGES = [
  { path: "/finance", message: "Kunne ikke hente dine finanser. Prøv igen." },
  { path: "/team", message: "Kan ikke nå serveren lige nu. Tjek din forbindelse og prøv igen." },
] as const;

test("/finance says so when only its own read of the team fails, and works again on a new try", async ({ page }) => {
  await login(page);
  let down = true;
  // Kun sidens eget opslag fejler. Fejler rammens også, overtager rammens besked siden.
  const own = (route: Route) => ownTeam(route) && new URL(route.request().url()).searchParams.get("select") === "id,name,balance,division";
  await page.route("**/rest/v1/teams**", (route) => (down && own(route) ? refused(route) : route.fallback()));
  await goTo(page, "/finance");
  const alert = page.getByRole("alert").filter({ hasText: PAGES[0].message });
  await expect(alert).toBeVisible();
  down = false;
  await alert.getByRole("button", { name: "Prøv igen" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("tablist").first()).toBeVisible();
});

test("/team says so when the riders cannot be read, instead of an empty squad", async ({ page }) => {
  await login(page);
  let down = true;
  await page.route("**/rest/v1/riders**", (route) => (down && /team_id=eq\./.test(route.request().url()) ? json(route, { message: "nede" }, 500) : route.fallback()));
  await goTo(page, "/team");
  const alert = page.getByRole("alert").filter({ hasText: PAGES[1].message });
  await expect(alert).toBeVisible();
  await expect(page.getByText("Din trup er tom")).toHaveCount(0);
  down = false;
  await alert.getByRole("button", { name: "Prøv igen" }).click();
  await expect(page.getByRole("tablist").first()).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("/finance keeps the rest of the page when the loans cannot be read, and shows no debt of 0", async ({ page }) => {
  await login(page);
  await page.route("**/api/finance/loans**", (route) => json(route, { error: "nede" }, 500));
  await goTo(page, "/finance");
  const debt = page.locator('[data-tour="finance-debt-ceiling"]');
  await expect(debt).toContainText("–");
  await expect(debt).not.toContainText("CZ$");
  await expect(page.getByText(PAGES[0].message)).toBeVisible();
  await expect(page.getByText("Ingen aktive lån")).toHaveCount(0);
  await expect(page.getByRole("tablist").first()).toBeVisible();
});

for (const { path, message } of PAGES) test(`a login that cannot be renewed right now does not sign the player out, and ${path} shows no empty numbers`, async ({ page }) => {
  await login(page);
  let tries = 0;
  await page.route("**/auth/v1/token?**", (route) => { tries += 1; return json(route, { message: "upstream" }, 503); });
  await page.clock.install();
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => /^sb-.*-auth-token$/.test(name))!;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), expires_at: 1, expires_in: 0 }));
  });
  await goTo(page, path);
  // Klienten prøver i op til 30 sekunder, før den svarer, at login ikke kan fornyes.
  for (let seconds = 0; seconds < 40; seconds += 1) {
    await page.clock.runFor(1000);
    await page.evaluate(() => fetch("/favicon.ico").catch(() => {})); // giv svarene tid til at nå frem
  }
  expect(tries).toBeGreaterThan(5);
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage).some((name) => /^sb-.*-auth-token$/.test(name)))).toBe(true);
});

test.describe("while the team is being made", () => {
  const newcomer = { ...TEST_USER, created_at: "2026-11-30T15:10:17.000Z", user_metadata: { team_name: "Testhold", manager_name: "Test Manager" } };

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-30T15:11:20.000Z"));
    await page.route("**/auth/v1/token?**", (route) => json(route, { access_token: "e2e-access-token", token_type: "bearer", expires_in: 3600, refresh_token: "e2e-refresh-token", user: newcomer }));
    await page.route("**/auth/v1/user**", (route) => json(route, newcomer));
  });

  test("a login that disappears sends the player to login, not to a new form", async ({ page }) => {
    let lost = false;
    await page.route("**/rest/v1/teams**", (route) => {
      if (!ownTeam(route)) return route.fallback();
      return lost ? refused(route) : json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? null : []);
    });
    await page.route("**/api/teams/my", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      await loseSession(page);
      lost = true;
      return json(route, { error: "down" }, 503);
    });
    await login(page).catch(() => {}); // siden kan nå til login igen, før /dashboard ses
    await expect(page.getByText("Din session er udløbet")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(SETUP)).toHaveCount(0);
  });
});
