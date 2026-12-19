// #6494 (#9537-kontrol 18/12) · Kontoskift A → B uden log-ud-side imellem.
//
// Fejlen: Indbakken blev stående med konto A's private notifikationer, efter at konto B
// loggede ind i en anden fane. Ruten genbrugte den monterede side, og listen hentes kun ved
// mount. Rettelsen nøgler manager-skallen på viewerens bruger-id (App.jsx), så et reelt
// kontoskift monterer alle private flader forfra.
//
// Skiftet sker, som en spiller ville gøre det: fane 2 logger ind som B. Supabase sender
// SIGNED_IN til fane 1 over sin BroadcastChannel, og fane 1 skifter konto uden at have set
// log-ud-siden.

import type { Page, Route } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, TEST_TEAM, TEST_USER } from "./fixtures.js";

const USER_B = { ...TEST_USER, id: "00000000-0000-4000-8000-00000000000b", email: "other@cyclingzone.test" };
const TOKEN_A = "e2e-access-token";
const TOKEN_B = "e2e-access-token-b";
const TITLE_A = "Private note for account A";
const TITLE_B = "Private note for account B";
const TEAM_B = { ...TEST_TEAM, id: "team-e2e-b", user_id: USER_B.id, name: "Other Account Racing", balance: 7_654_321, division: 3, league_division_id: 3 };
// Sidebaren viser "til rådighed" (saldo minus egne bud), så tallene matches på millionerne:
// A har 500.000 (vises under en million), B har 7.654.321 (vises som 7.6xx.xxx).
const AVAILABLE_A = /\b4\d\d[.,]\d{3} CZ\$/;
const AVAILABLE_B = /\b7[.,]6\d\d[.,]\d{3} CZ\$/;

function notification(userId: string, title: string) {
  return {
    id: `notif-${userId.slice(-1)}`,
    user_id: userId,
    type: "system",
    title,
    message: title,
    related_id: null,
    is_read: false,
    created_at: "2026-12-18T08:00:00.000Z",
  };
}

// Mocks pr. konto. Registreres EFTER installNetworkMocks, så de vinder (Playwright: LIFO).
async function installAccountMocks(page: Page) {
  await page.route("**/auth/v1/token?**", (route: Route) => {
    let email = "";
    try { email = JSON.parse(route.request().postData() || "{}").email || ""; } catch { /* refresh-kald har ingen e-mail */ }
    const isB = email === USER_B.email;
    return json(route, {
      access_token: isB ? TOKEN_B : TOKEN_A,
      token_type: "bearer",
      expires_in: 3600,
      refresh_token: isB ? "e2e-refresh-token-b" : "e2e-refresh-token",
      user: isB ? USER_B : TEST_USER,
    });
  });
  await page.route("**/auth/v1/user**", (route: Route) => {
    const auth = route.request().headers().authorization || "";
    return json(route, auth.includes(TOKEN_B) ? USER_B : TEST_USER);
  });
  // Sidebarens saldo hentes pr. konto (Layout: teams?user_id=eq.<id>).
  await page.route("**/rest/v1/teams?**", (route: Route) => {
    const request = route.request();
    const owner = new URL(request.url()).searchParams.get("user_id") || "";
    if (request.method() !== "GET" || owner !== `eq.${USER_B.id}`) return route.fallback();
    const accept = request.headers().accept || "";
    return json(route, accept.includes("vnd.pgrst.object") ? TEAM_B : [TEAM_B]);
  });
  await page.route("**/rest/v1/notifications?**", (route: Route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    const url = new URL(request.url());
    const owner = url.searchParams.get("user_id") || "";
    if (owner === `eq.${TEST_USER.id}`) return json(route, [notification(TEST_USER.id, TITLE_A)]);
    if (owner === `eq.${USER_B.id}`) return json(route, [notification(USER_B.id, TITLE_B)]);
    return json(route, []);
  });
}

/**
 * Fane 2 deler lager og BroadcastChannel med fane 1. Den glemmer A's gemte session én gang,
 * så login-formularen vises, og logger så ind som B: ingen log-ud-side i nogen af fanerne.
 */
async function signInAsBInAnotherTab(page: Page): Promise<Page> {
  const other = await page.context().newPage();
  await other.addInitScript(() => {
    if (sessionStorage.getItem("cz-e2e-cleared")) return;
    sessionStorage.setItem("cz-e2e-cleared", "1");
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("sb-") && key.endsWith("-auth-token")) localStorage.removeItem(key);
    }
  });
  await stabilizePage(other);
  await installNetworkMocks(other);
  await installAccountMocks(other);
  await other.goto("/login");
  await other.getByPlaceholder("din@email.dk").fill(USER_B.email);
  await other.locator("#auth-password").fill("playwright-password");
  await other.getByRole("button", { name: "Log ind" }).click();
  await expect(other).toHaveURL(/\/dashboard$/);
  return other;
}

test("an account switch in another tab replaces the inbox, never keeps the previous account's notifications", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await installAccountMocks(page);
  await login(page);

  await page.goto("/notifications");
  await expect(page.getByText(TITLE_A).first()).toBeVisible();

  const other = await signInAsBInAnotherTab(page);

  // Fane 1 står stadig på Indbakken, men viser nu B's liste og intet af A's.
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.getByText(TITLE_B).first()).toBeVisible();
  await expect(page.getByText(TITLE_A)).toHaveCount(0);

  await other.close();
});

test("on a public page (/roadmap) the sidebar switches to the new account's team and balance", async ({ page }, testInfo) => {
  // Sidebaren med saldoen findes kun på desktop (aside er skjult under md).
  test.skip(testInfo.project.name !== "desktop-chromium", "the sidebar balance is desktop only");
  await stabilizePage(page);
  await installNetworkMocks(page);
  await installAccountMocks(page);
  await login(page);

  await page.goto("/roadmap");
  const sidebar = page.locator("aside").first();
  await expect(sidebar).toContainText(AVAILABLE_A);
  const division = sidebar.getByText(/^Division \d+$/);
  await expect(division).toHaveText("Division 2");

  const other = await signInAsBInAnotherTab(page);

  await expect(page).toHaveURL(/\/roadmap$/);
  await expect(sidebar).toContainText(AVAILABLE_B);
  await expect(sidebar).not.toContainText(AVAILABLE_A);
  // Holdet (division, saldo til låste salg) hentes kun, når Layout monteres. Uden nøglen
  // på bruger-id blev A's hold stående her.
  await expect(division).toHaveText("Division 3");

  await other.close();
});
