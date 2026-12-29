// Statistik og data hentet på forhånd kan siden undvære, og spilleren ser dem aldrig.
// Kan de ikke hentes, må siden ikke genindlæses, heller ikke efter et sideskift.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

const STATISTICS = ["clarityIntegration", "webVitalsIntegration", "vercelAnalyticsIntegration", "gaIntegration", "posthogIntegration", "TrafficBeacon"];
// Godt over de 250 ms, chunkErrors.js venter, plus sidens eget tjek af nettet.
const AFTER_RECOVERY_MS = 1500;
const gone = (route: Route) => route.fulfill({ status: 404, body: "" });

function countDocuments(page: Page) {
  const count = { value: 0 };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) count.value += 1;
  });
  return count;
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("mangler al statistik efter et deploy, genindlæses siden ikke", async ({ page }) => {
  const documents = countDocuments(page);
  const asked: Record<string, number> = {};
  for (const name of STATISTICS) {
    await page.route(`**/assets/${name}-*.js`, (route) => { asked[name] = (asked[name] ?? 0) + 1; return gone(route); });
  }
  await page.goto("/login");
  await expect.poll(() => Object.keys(asked).sort()).toEqual([...STATISTICS].sort());
  await page.waitForTimeout(AFTER_RECOVERY_MS);

  expect(documents.value).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("cz:recovery-budget"))).toBeNull();
  await expect(page.locator("input[type=email]")).toBeEditable();
});

test("fejler statistikken, mens spilleren forlader siden, genindlæses den ikke, når spilleren går tilbage", async ({ page }) => {
  const documents = countDocuments(page);
  let asked = 0;
  let release = () => {};
  const left = new Promise<void>((resolve) => { release = resolve; });
  // Filen fejler, før siden forlades. Svaret på det nye forsøg kommer først bagefter.
  await page.route("**/assets/TrafficBeacon-*.js", async (route) => {
    asked += 1;
    if (asked > 1) await left;
    return gone(route);
  });
  await page.goto("/login", { waitUntil: "commit" });
  await expect(page.locator("input[type=email]")).toBeEditable();

  const transition = (type: string) => page.evaluate((name) => {
    window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
  }, type);
  await expect.poll(() => asked, { message: "det nye forsøg er i gang" }).toBe(2);
  await transition("pagehide");
  release();
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  await transition("pageshow");
  await page.waitForTimeout(AFTER_RECOVERY_MS);

  expect(documents.value).toBe(1);
  await expect(page.locator("input[type=email]")).toBeEditable();
});

test("mangler én del af statistikken, virker de andre stadig", async ({ page }) => {
  const visits: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/collect")) visits.push(request.url()); });
  await page.route("**/assets/webVitalsIntegration-*.js", gone);
  await page.goto("/login");
  await expect.poll(() => visits.length).toBeGreaterThan(0);
});

test("kan data ikke hentes på forhånd, genindlæses siden ikke, og siden kan stadig åbnes", async ({ page, isMobile }) => {
  test.skip(isMobile, "musen findes kun på computeren");
  await login(page);
  const documents = countDocuments(page);
  let asked = 0;
  await page.route("**/assets/prefetchPages-*.js", (route) => { asked += 1; return gone(route); });
  const link = page.locator('a[href="/training"]').filter({ visible: true }).first();
  await link.hover();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  expect(documents.value).toBe(0);
  await link.click();
  await expect(page).toHaveURL(/\/training/);
  expect(documents.value).toBe(0);
});
