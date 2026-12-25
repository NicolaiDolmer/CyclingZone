import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

// #9504: Planlægning har to sider, og kontakterne afgør, hvilken spilleren får. Fejler læsningen af kontakterne mere
// end et minut efter den sidste gode, må det gamle svar ikke sende spilleren frem og tilbage mellem de to sider.
const START = new Date("2026-12-16T11:00:00Z");

async function openPlanning(page: Page) {
  if (test.info().project.name.startsWith("mobile")) await page.getByRole("button", { name: "Åbn menu" }).click();
  const link = page.locator('a[href="/planning"]').locator("visible=true").first();
  if (!(await link.count())) await page.getByRole("button", { name: "Planlægning", exact: true }).locator("visible=true").first().click();
  await link.click();
}

test("kan kontakterne ikke læses, bliver Planlægning stående på én side (#9504)", async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  let online = true;
  await page.route("**/api/feature-flags**", (route) => {
    const headers = corsHeaders(route.request());
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (!online) return route.fulfill({ status: 500, headers, contentType: "application/json", body: "{}" });
    return json(route, { flags: { planning_workbench: true, planning_v2_default_8419: true } });
  });
  await page.clock.setFixedTime(START);
  await login(page);
  const flagsRead = page.waitForResponse((response) => response.url().includes("/api/feature-flags") && response.ok()
    && Boolean(response.request().headers().authorization));
  await page.goto("/dashboard");
  await flagsRead;

  // Over et minut senere svarer serveren ikke. Det seneste svar gælder: den nye side åbnes én gang (#8419).
  online = false;
  await page.clock.setFixedTime(new Date(START.getTime() + 61_000));
  let visited: string[] = [];
  page.on("framenavigated", (frame) => {
    const path = new URL(frame.url()).pathname;
    // WebKit melder det samme sideskift to gange, så kun en ny adresse tæller.
    if (frame === page.mainFrame() && path.startsWith("/planning") && path !== visited.at(-1)) visited.push(path);
  });
  const staysOnOnePage = async (visit: string, path: string[]) => {
    // Sender de to sider spilleren videre til hinanden, når de det mange gange på et sekund.
    await page.waitForTimeout(1000);
    expect(visited.slice(0, 6), visit).toEqual(path);
    await expect(page.getByTestId("planning-workbench-page")).toBeVisible();
  };
  const failed = page.waitForResponse((response) => response.url().includes("/api/feature-flags") && response.status() === 500);
  await openPlanning(page);
  await failed;
  await staysOnOnePage("første besøg", ["/planning", "/planning/workbench"]);

  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard/);
  visited = [];
  await page.goForward();
  await staysOnOnePage("andet besøg", ["/planning/workbench"]);
});
