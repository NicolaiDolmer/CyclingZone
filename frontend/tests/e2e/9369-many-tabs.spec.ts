// #9369: mange åbne faner må ikke bruge spillerens plads på serveren på baggrundskald.
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, RIDERS, stabilizePage, TEST_USER } from "./fixtures.js";

// Faner deler kun svar, når login kan læses, så prøven bruger et login med et spiller-id.
const TOKEN = `x.${Buffer.from(JSON.stringify({ iss: "e2e", sub: "e2e-user", session_id: "e2e", role: "authenticated" })).toString("base64url")}.y`;
const PROFILE = { name: /Overblik|Overview/ };

async function prepare(page: Page) {
  await installNetworkMocks(page);
  await stabilizePage(page);
  // Samme svar som i fixtures.js; kun token er et andet.
  await page.route("**/auth/v1/token?**", (route: Route) => json(route, {
    access_token: TOKEN, token_type: "bearer", expires_in: 3600, refresh_token: "e2e-refresh-token", user: TEST_USER,
  }));
  // Et svar med alt slukket deles ikke, så prøven har én kontakt tændt som i spillet.
  await page.route("**/api/display-flags", (route: Route) => (
    route.request().method() === "GET" ? json(route, { youth_squad_pages: true }) : route.fallback()));
  await page.route("**/api/presence", (route: Route) => (
    route.request().method() === "POST" ? json(route, { ok: true, online_count: 3 }) : route.fallback()));
}

function countCalls(page: Page, calls: string[]) {
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && request.method() !== "OPTIONS") calls.push(`${request.method()} ${pathname}`);
  });
}

/** Fanen er åbnet i baggrunden; `show` viser den. Playwright kan ikke selv skjule en fane. */
async function startHidden(page: Page) {
  await page.addInitScript(() => {
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    window.addEventListener("e2e:show", () => { hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  });
  return () => page.evaluate(() => { window.dispatchEvent(new Event("e2e:show")); });
}

async function settle(page: Page) {
  await expect(page.getByRole("tab", PROFILE)).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState("networkidle");
}

test("en ekstra rytterfane bruger de svar, de andre faner allerede har", async ({ page, context }) => {
  test.setTimeout(120_000);
  await prepare(page);
  await login(page);
  await page.goto("/riders/rider-2");
  await settle(page);

  const perTab: string[][] = [];
  const extra = 4;
  for (let i = 0; i < extra; i += 1) {
    const tab = await context.newPage();
    await prepare(tab);
    const calls: string[] = [];
    perTab.push(calls);
    countCalls(tab, calls);
    await tab.goto("/riders/rider-2");
    await settle(tab);
  }
  const calls = perTab.flat();
  const shared = ["POST /api/presence", "POST /api/achievements/check"];
  for (const call of shared) expect(calls.filter((c) => c === call), call).toHaveLength(0);
  // 15 sekunders svar: højst ét nyt på vejen, aldrig ét pr. fane.
  for (const call of ["GET /api/deadline-day/status", "GET /api/display-flags", "GET /api/academy/visibility", "GET /api/me/seen-markers"]) {
    expect(calls.filter((c) => c === call).length, call).toBeLessThanOrEqual(extra - 2);
  }
  // Layout og rytterprofil deler fanens igangværende indbakkehentning.
  for (const [i, calls] of perTab.entries()) {
    expect(calls.filter(c => c === "GET /api/inbox/pending"), `fane ${i + 1}`).toHaveLength(1);
  }
  // Tal, spillerens egne handlinger ændrer, hentes friskt i hver ny fane, men kun én gang.
  for (const call of ["GET /api/forum/unread-status", "GET /api/me/selection-reminder"]) {
    expect(calls.filter((c) => c === call), call).toHaveLength(extra);
  }
});

test("en rytterfane henter kun indbakken én gang, også når serveren svarer langsomt", async ({ page, context }) => {
  await prepare(page);
  await login(page);
  const tab = await context.newPage();
  await prepare(tab);
  // Længere end den tid, en synlig fane venter på en anden fane (LOCK_WAIT_ON_SCREEN_MS).
  await tab.route("**/api/inbox/pending", async (route: Route) => {
    await new Promise((resolve) => { setTimeout(resolve, 900); });
    await route.fallback();
  });
  const calls: string[] = [];
  countCalls(tab, calls);
  const answered = tab.waitForResponse((r) => r.url().endsWith("/api/inbox/pending") && r.request().method() === "GET");
  await tab.goto("/riders/rider-2");
  await answered;
  await settle(tab);
  expect(calls.filter((c) => c === "GET /api/inbox/pending")).toHaveLength(1);
});

test("serverens fejlsvar om visningskontakter deles ikke med en ny fane", async ({ page, context }) => {
  await prepare(page);
  await login(page);
  await page.goto("/riders/rider-2");
  await settle(page);

  // Ordret det svar, ruten i backend/routes/api.js giver, når kontakterne ikke kunne læses.
  const failSafe = { rider_best_role_display: true, youth_squad_pages: false, rider_reputation_enabled: false };
  const calls: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const tab = await context.newPage();
    await prepare(tab);
    await tab.route("**/api/display-flags", (route: Route) => (
      route.request().method() === "GET" ? json(route, failSafe) : route.fallback()));
    await tab.addInitScript(() => {
      const first = !sessionStorage.getItem("e2e:cleared");
      sessionStorage.setItem("e2e:cleared", "1");
      if (!first) return;
      for (const key of Object.keys(localStorage)) {
        // Kun den første fanes gode svar fjernes; fejlsvaret ville blive liggende.
        if (key.startsWith("cz:tab-share:") && key.endsWith(":display-flags") && !localStorage.getItem("e2e:fail-seen")) localStorage.removeItem(key);
      }
      localStorage.setItem("e2e:fail-seen", "1");
    });
    countCalls(tab, calls);
    await tab.goto("/riders/rider-2");
    await settle(tab);
  }
  expect(calls.filter((c) => c === "GET /api/display-flags")).toHaveLength(2);
});

test("en rytterfane i baggrunden tæller først som besøg, når den vises, og kun én gang", async ({ page }) => {
  await prepare(page);
  await login(page);
  const show = await startHidden(page);
  const calls: string[] = [];
  countCalls(page, calls);
  await page.goto("/riders/rider-2");
  await settle(page);
  const views = () => calls.filter((c) => c === "POST /api/riders/rider-2/view").length;
  expect(views()).toBe(0);
  await show();
  await expect.poll(views).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(300);
  expect(views()).toBe(1);
});

test("antal online hentes straks, når spilleren vender tilbage til en fane", async ({ page, context }) => {
  await prepare(page);
  await login(page);
  await page.goto("/riders/rider-2");
  await settle(page);

  const tab = await context.newPage();
  await prepare(tab);
  const show = await startHidden(tab);
  const calls: string[] = [];
  countCalls(tab, calls);
  await tab.goto("/riders/rider-2");
  await settle(tab);
  const presence = () => calls.filter((c) => c === "POST /api/presence").length;
  expect(presence()).toBe(0); // ved åbning bruges den anden fanes svar
  await show();
  await expect.poll(presence).toBe(1);
});

test("egen rytter i baggrunden henter først prisen, når fanen vises", async ({ page }) => {
  await prepare(page);
  await login(page);
  const show = await startHidden(page);
  const calls: string[] = [];
  countCalls(page, calls);
  await page.goto("/riders/rider-1");
  await settle(page);
  const quotes = () => calls.filter((c) => c.endsWith("/api/riders/rider-1/extend-quote")).length;
  expect(quotes()).toBe(0);
  await show();
  await expect.poll(quotes).toBe(1);
});

test("Flyt trup siger ikke, at flytning er slået fra, når pladserne ikke kunne hentes", async ({ page }) => {
  await prepare(page);
  const own = { ...RIDERS.find((r: { id: string }) => r.id === "rider-1"), birthdate: "2009-04-12", squad: "senior", is_academy: false };
  await page.route("**/rest/v1/riders**", (route: Route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET" || !url.includes("id=eq.rider-1")) return route.fallback();
    return json(route, (route.request().headers().accept || "").includes("vnd.pgrst.object") ? own : [own]);
  });
  await login(page);
  await page.goto("/riders/rider-1");
  await expect(page.getByTestId("move-squad-button")).toBeVisible({ timeout: 20_000 });
  await page.route("**/api/academy/me**", (route: Route) => (
    route.request().method() === "OPTIONS" ? route.fallback() : json(route, { error: "rate_limited", retry_after_seconds: 30 }, 429)));
  await page.getByTestId("move-squad-button").click();
  const dialog = page.getByTestId("move-squad-dialog");
  await expect(dialog.getByText("Serveren returnerede en fejl. Prøv igen om lidt")).toBeVisible();
  await expect(dialog.getByText("Det er ikke muligt at flytte ryttere mellem trupper lige nu.")).toHaveCount(0);
  await expect(dialog.getByTestId("move-squad-confirm")).toBeDisabled();
  // Ukendte pladser må ikke stå som 0, og intet må kunne vælges.
  await expect(dialog.getByTestId("move-squad-row-u23")).not.toContainText(/\d+ \/ \d+/);
  for (const radio of await dialog.getByRole("radio").all()) await expect(radio).toBeDisabled();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/flyt-${test.info().project.name}.png` });
});
