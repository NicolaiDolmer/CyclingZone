// Holdtabellens adgang følger det, siderne bruger (database/2027-01-01-team-read-access.sql).
// Mocken afviser her alle læsninger uden login, som databasen gør: en udløbet session skal virke alligevel.
// At oprettelsen ikke læser nogen tabel, prøves i signup-team-name.spec.ts.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const GUEST = "Bearer e2e-anon-key";

async function guestRules(page: Page) {
  const denied: string[] = [];
  await page.route("**/rest/v1/teams**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS" || request.headers().authorization !== GUEST) return route.fallback();
    denied.push(request.url());
    return json(route, { code: "42501", message: "permission denied for table teams" }, 401);
  });
  return denied;
}

for (const path of ["/", "/help", "/rules", "/roadmap", "/patch-notes"]) {
  test(`${path} virker uden login og læser ikke holdtabellen`, async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    const denied = await guestRules(page);
    await page.goto(path);
    await expect(page.getByRole("heading").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(denied).toEqual([]);
  });
}

for (const path of ["/team", "/finance", "/riders"]) {
  test(`udløbet session på ${path} sender til login uden en fejlside`, async ({ page }) => {
    await stabilizePage(page);
    await installNetworkMocks(page);
    const denied = await guestRules(page);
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
