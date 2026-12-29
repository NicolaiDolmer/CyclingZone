// Fra en genindlæsning er i gang, til den nye side er der, må den gamle side ikke
// tage imod et valg, der så forsvinder. Men den må heller aldrig blive ved med at
// være død: kommer den nye side ikke, kan spilleren bruge den gamle igen.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";

const LOCK_MS = 5000;
// Browseren flytter først markøren, når siden tegnes næste gang.
const AFTER_BLUR_MS = 500;

const TRAINING = {
  enabled: true, betaTester: true, teamId: TEST_TEAM.id, slots: { total: null, used: 0, remaining: null },
  focuses: ["vo2max", "endurance"], intensities: ["easy", "normal", "hard", "rest"], plans: {}, condition: {}, progress: {},
  capped: {}, trainability: {}, smartDefaultFocus: {}, weekPlan: null, riderWeekPlans: {}, racingToday: {}, todayRun: null,
};

/**
 * Åbner siden, og lader den genindlæse sig selv, når `loseFile` kaldes. Den nye side
 * holdes tilbage til `sendNewPage`. Låsens frist følger ikke uret: den udløber, når
 * prøven kalder `endLock`, så en langsom maskine ikke kan nå at slippe den for tidligt.
 */
async function openPage(page: Page, path: string, query = "") {
  let documents = 0;
  let sendNewPage = () => {};
  const held = new Promise<void>((resolve) => { sendNewPage = resolve; });
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    documents += 1;
    if (documents === 2) await held;
    return route.fallback();
  });
  // Playwrights egne opslag venter på den nye side, og Safari afbryder ventende kald.
  // En funktionstast når derimod altid frem, også forbi låsen.
  const endLock = () => page.keyboard.press("F9");
  await page.addInitScript((lockMs) => {
    const real = window.setTimeout.bind(window);
    const waiting: Array<() => void> = [];
    window.addEventListener("keydown", (event) => { if (event.key === "F9") waiting.splice(0).forEach((fn) => fn()); }, true);
    window.setTimeout = ((fn: () => void, ms?: number, ...args: unknown[]) => (
      ms === lockMs ? waiting.push(fn) : real(fn, ms, ...args)
    )) as typeof window.setTimeout;
  }, LOCK_MS);
  // Samme melding, som Vite giver, når en fil, siden har brug for, ikke kan hentes.
  // Den sendes herfra, fordi låsen kun kan prøves, mens den gamle side stadig er synlig.
  // Selve redningen med en rigtig fil prøves i 10001-retry-without-reload.spec.ts.
  const loseFile = () => page.evaluate(() => {
    const event = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(Object.assign(event, {
      payload: new TypeError("Failed to fetch dynamically imported module: /assets/gone.js"),
    }));
  });
  await page.goto(path + query, { waitUntil: "commit" });
  return { loseFile, sendNewPage, endLock, documents: () => documents };
}

async function openLogin(page: Page) {
  // Siden skriver selv ned, hvad den når at modtage.
  const received: string[] = [];
  await page.exposeFunction("czReceived", (value: string) => { received.push(value); });
  await page.addInitScript(() => {
    document.addEventListener("input", (event) => {
      (window as unknown as { czReceived: (value: string) => void }).czReceived((event.target as HTMLInputElement).value);
    }, true);
  });
  const opened = await openPage(page, "/login");
  const email = page.locator("input[type=email]");
  // Login-siden tegnes om, når dens tekster er hentet: vent på den færdige side.
  await expect(email).toBeEditable();
  await page.waitForTimeout(1000);
  const box = (await email.boundingBox())!;
  const click = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return { ...opened, email, received, click };
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("mens siden genindlæses, tager den hverken imod tryk eller taster", async ({ page }) => {
  const { email, received, click, loseFile, sendNewPage, documents } = await openLogin(page);
  await email.focus();
  await loseFile();
  await expect.poll(documents).toBe(2);
  await page.keyboard.type("a");
  await click();
  await page.keyboard.type("b");
  await page.keyboard.press("Tab");
  await page.keyboard.type("c");
  const loaded = page.waitForEvent("load");
  sendNewPage();
  await loaded;
  await expect(email).toHaveValue("");
  expect(received).toEqual([]);
  // Den nye side tegnes om, når dens tekster er hentet, og feltet er tomt igen.
  await expect(async () => {
    await email.fill("manager@example.com");
    await page.waitForTimeout(300);
    await expect(email).toHaveValue("manager@example.com", { timeout: 100 });
  }).toPass();
});

test("kommer den nye side aldrig, kan den gamle bruges igen efter kort tid", async ({ page }) => {
  const { email, received, click, loseFile, sendNewPage, endLock, documents } = await openLogin(page);
  await email.focus();
  await loseFile();
  await expect.poll(documents).toBe(2);
  await page.keyboard.type("a");
  await page.waitForTimeout(AFTER_BLUR_MS);
  expect(received).toEqual([]);
  await endLock();
  await page.waitForTimeout(AFTER_BLUR_MS);
  // Uden et nyt tryk: markøren er tilbage i feltet.
  await page.keyboard.type("b");
  await expect.poll(() => received).toEqual(["b"]);
  await click();
  await page.keyboard.type("c");
  await expect.poll(() => received.length).toBe(2);
  sendNewPage();
});

test("bliver spilleren på siden, når browseren spørger, kan den bruges med det samme", async ({ page }) => {
  const { email, received, click, loseFile, documents } = await openLogin(page);
  await page.evaluate(() => window.addEventListener("beforeunload", (event) => event.preventDefault()));
  const asked = new Promise<void>((resolve) => {
    page.once("dialog", async (dialog) => { await dialog.dismiss(); resolve(); });
  });
  // Browseren spørger kun, når spilleren har rørt siden.
  await email.click();
  await loseFile();
  await asked;
  await click();
  await page.keyboard.type("b");
  await expect.poll(() => received).toEqual(["b"]);
  expect(documents()).toBe(1);
});

// Træthedsgrænsen gemmer, når markøren forlader feltet. Låsen må ikke selv få den til
// at gemme et halvt tal.
test("låsen gemmer ikke et halvt tal, og tallet kan skrives færdigt, hvis den nye side aldrig kommer", async ({ page }) => {
  // Målt på det, siden selv sender: Safari afbryder kald, mens den nye side er på vej.
  const saved: unknown[] = [];
  await page.exposeFunction("czSaved", (body: string) => { saved.push(JSON.parse(body)); });
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method === "PUT" && String(input).includes("/api/training/fatigue-rules")) {
        (window as unknown as { czSaved: (body: string) => void }).czSaved(String(init.body));
      }
      return real(input, init);
    };
  });
  await page.route("**/api/training/me**", (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return json(route, TRAINING);
  });
  await page.route("**/api/feature-flags**", (route) => (route.request().method() === "OPTIONS" ? route.fallback()
    : json(route, { flags: { training_groups: true, training_programs: true, training_program_cells: true } })));
  await page.route("**/api/training/groups", (route) => (route.request().method() === "GET" ? json(route, { enabled: true, groups: [] }) : route.fallback()));
  await page.route("**/api/training/programs", (route) => (route.request().method() === "GET"
    ? json(route, { enabled: true, cellsEnabled: true, catalog: [], assigned: {}, seeds: {} }) : route.fallback()));
  await page.route("**/api/training/fatigue-rules**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    return json(route, { enabled: true, team: { threshold: 70, fallback: "rest", recoveryAfterStage: false }, riders: {}, roster: [], days: [], recent: [] });
  });
  await login(page);
  const { loseFile, sendNewPage, endLock, documents } = await openPage(page, "/training", "?tab=weekplan");
  await page.getByTestId("fatigue-rule-summary-edit").click();
  const limit = page.getByTestId("fatigue-rule-threshold");
  await expect(limit).toHaveValue("70");
  await limit.fill("");
  await page.keyboard.type("8");
  await expect(limit).toHaveValue("8");

  await loseFile();
  await expect.poll(documents).toBe(2);
  await page.waitForTimeout(AFTER_BLUR_MS);
  await page.keyboard.press("Tab");
  await page.waitForTimeout(AFTER_BLUR_MS);
  expect(saved, "låsen har ikke gemt noget").toEqual([]);

  await endLock();
  await page.waitForTimeout(AFTER_BLUR_MS);
  expect(saved, "heller ikke når den slippes").toEqual([]);
  await page.keyboard.type("5");
  await page.keyboard.press("Tab");
  await expect.poll(() => saved).toEqual([{ threshold: 85, fallback: "rest", recoveryAfterStage: false }]);
  sendNewPage();
});
