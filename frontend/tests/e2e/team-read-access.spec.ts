// Uden login svarer databasen kun på holdenes id og navn (database/2026-12-31-team-read-access.sql).
// Mocken afviser her resten, som databasen gør: opret ny bruger og en udløbet session skal virke alligevel.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const GUEST = "Bearer e2e-anon-key";
/** Tabeller med en læseregel, der slår op i teams. Uden login afvises de helt. */
const LOOKS_UP_TEAMS = ["swap_offers", "finance_transactions", "transfer_offers", "loans", "board_profiles"];
const PARAMS = ["select", "limit", "order", "offset"];

async function guestRules(page: Page, takenName = "") {
  const asked: string[] = [];
  const denied: string[] = [];
  await page.route("**/rest/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split("/").pop()!;
    if (request.method() === "OPTIONS" || request.headers().authorization !== GUEST) return route.fallback();
    asked.push(`${table}${url.search}`);
    const fields = [...(url.searchParams.get("select") ?? "*").split(","), ...[...url.searchParams.keys()].filter((key) => !PARAMS.includes(key))];
    if (LOOKS_UP_TEAMS.includes(table) || (table === "teams" && fields.some((field) => !["id", "name"].includes(field)))) {
      denied.push(`${table}${url.search}`);
      return json(route, { code: "42501", message: `permission denied for table ${table}` }, 401);
    }
    if (table !== "teams") return route.fallback();
    return json(route, url.searchParams.get("name") === `ilike.${takenName}` ? [{ id: "taken" }] : []);
  });
  return { asked, denied };
}

async function signUp(page: Page, teamName: string) {
  await page.goto("/login?mode=signup");
  await page.locator("#auth-team-name").fill(teamName);
  await page.locator("#auth-manager-name").fill("Test Manager");
  await page.locator("#auth-email").fill("rytter@example.com");
  await page.locator("#auth-password").fill("hunter2test");
  await page.getByRole("button", { name: "Opret konto og hold" }).click();
}

test("opret ny bruger: et ledigt navn går igennem, og et optaget navn bliver afvist", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const { asked, denied } = await guestRules(page, "Optaget Hold");
  let signups = 0;
  await page.route("**/auth/v1/signup**", (route) => {
    if (route.request().method() === "POST") signups += 1;
    return json(route, { id: "00000000-0000-4000-8000-00000000e2e6", aud: "authenticated", role: "", email: "rytter@example.com", confirmation_sent_at: "2026-12-31T10:00:00.000Z" });
  });
  await signUp(page, "Optaget Hold");
  await expect(page.getByText(/holdnavn.*(taget|brug|optaget)/i)).toBeVisible();
  expect(signups).toBe(0);
  await signUp(page, "Ledigt Hold");
  await expect(page.getByText("rytter@example.com")).toBeVisible();
  expect(signups).toBe(1);
  expect(asked.filter((what) => what.startsWith("teams")).length).toBeGreaterThanOrEqual(2);
  expect(denied).toEqual([]);
});

for (const path of ["/team", "/finance", "/riders"]) {
  test(`udløbet session på ${path} sender til login uden en fejlside`, async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    const { denied } = await guestRules(page);
    await login(page);
    await page.route("**/auth/v1/token?**", (route) => json(route, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" }, 400));
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => /^sb-.*-auth-token$/.test(name))!;
      const session = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...session, expires_at: 1, expires_in: 0 }));
    });
    await page.goto(path);
    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator("#auth-password")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(denied).toEqual([]);
  });
}
