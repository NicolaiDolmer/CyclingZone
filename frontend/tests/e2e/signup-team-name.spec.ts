// Oprettelsen spørger serveren, om holdnavnet er optaget, og læser ingen tabel, før spilleren er logget ind.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, stabilizePage } from "./fixtures.js";

async function open(page: Page, check: { taken?: boolean; status?: number }) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  const seen = { names: [] as string[], tables: [] as string[], signups: 0 };
  await page.route("**/api/public/team-name?**", (route) => {
    seen.names.push(new URL(route.request().url()).searchParams.get("name")!);
    return json(route, check.status ? { error: "x" } : { taken: check.taken }, check.status ?? 200);
  });
  await page.route("**/auth/v1/signup**", (route) => {
    if (route.request().method() === "POST") seen.signups += 1;
    return json(route, { id: "00000000-0000-4000-8000-00000000e2e6", aud: "authenticated", role: "", email: "rytter@example.com", confirmation_sent_at: "2026-12-31T10:00:00.000Z" });
  });
  page.on("request", (request) => { if (request.url().includes("/rest/v1/")) seen.tables.push(request.url()); });
  await page.goto("/login?mode=signup");
  await page.locator("#auth-team-name").fill("  Polder & Co 100% ");
  await page.locator("#auth-manager-name").fill("Test Manager");
  await page.locator("#auth-email").fill("rytter@example.com");
  await page.locator("#auth-password").fill("hunter2test");
  await page.getByRole("button", { name: "Opret konto og hold" }).click();
  return seen;
}

test("a taken name is refused before the account is made", async ({ page }) => {
  const seen = await open(page, { taken: true });
  await expect(page.getByText("Dette holdnavn er allerede taget. Vælg et andet.")).toBeVisible();
  expect(seen).toEqual({ names: ["Polder & Co 100%"], tables: [], signups: 0 });
});

for (const [what, check] of [["a free name", { taken: false }], ["no answer", { status: 500 }], ["too many questions", { status: 429 }]] as const) {
  test(`${what} lets the player go on`, async ({ page }) => {
    const seen = await open(page, check);
    await expect(page.getByText("rytter@example.com")).toBeVisible();
    expect(seen).toEqual({ names: ["Polder & Co 100%"], tables: [], signups: 1 });
  });
}
