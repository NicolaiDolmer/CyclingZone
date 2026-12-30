// Alarmen om afkortede læsninger (supabaseRowCapAlarm.ts) hentes i baggrunden, og
// siden har ikke brug for den. Fejler den, må siden ikke genindlæses. Mangler en
// fil, siden har brug for, skal den stadig.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

const ALARM_FILE = "**/assets/supabaseRowCapAlarm-*.js";
const NEEDED_FILE = "**/assets/TrafficBeacon-*.js";
// Godt over de 250 ms, chunkErrors.js venter, plus sidens eget tjek af nettet.
const AFTER_RECOVERY_MS = 1500;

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

for (const [name, answer] of [
  ["kan ikke hentes", (route: Route) => route.abort()],
  ["er væk efter et deploy", (route: Route) => route.fulfill({ status: 404, body: "" })],
] as const) {
  test(`alarmen ${name}: siden genindlæses ikke`, async ({ page }) => {
    let alarmRequests = 0;
    let errors = 0;
    page.on("console", (message) => { if (message.text() === "cz-preload-error") errors += 1; });
    await page.addInitScript(() => {
      window.addEventListener("vite:preloadError", () => console.log("cz-preload-error"));
    });
    await page.route(ALARM_FILE, (route) => { alarmRequests += 1; return answer(route); });

    await login(page);
    const documents = countDocuments(page);
    await expect.poll(() => errors, { message: "importen fejlede virkelig" }).toBeGreaterThan(0);
    await page.waitForTimeout(AFTER_RECOVERY_MS);

    expect(documents.value).toBe(0);
    expect(alarmRequests, "der spørges ikke i ring").toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => sessionStorage.getItem("cz:recovery-budget"))).toBeNull();
  });
}

test("mangler alarmen og en fil, siden har brug for, genindlæses siden stadig én gang", async ({ page }) => {
  const documents = countDocuments(page);
  const missing = (route: Route) => route.fulfill({ status: 404, body: "" });
  await page.route(ALARM_FILE, missing);
  await page.route(NEEDED_FILE, missing);

  await page.goto("/login");
  await expect.poll(() => documents.value).toBe(2);
  await page.waitForTimeout(AFTER_RECOVERY_MS);
  expect(documents.value).toBe(2);
});

// Fejlen ramte kun på en langsom maskine (GitHub, mobile-webkit). Lokalt består
// denne også uden rettelsen, så beviset er de to første prøver.
test("to åbninger lige efter hinanden: siden genindlæser ikke sig selv", async ({ page }) => {
  await login(page);
  const documents = countDocuments(page);
  await page.goto("/planning/workbench?race=wb-preview");
  await page.goto("/planning/workbench?race=wb-preview");
  await page.waitForTimeout(3000);
  expect(documents.value).toBe(2);
});
