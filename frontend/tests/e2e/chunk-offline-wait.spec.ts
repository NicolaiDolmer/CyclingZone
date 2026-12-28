// CYCLINGZONE-56: telefonen mangler nettet et øjeblik, netop som spilleren trykker
// på en side. Siden skal vise sin normale indlæsning, vente og åbne af sig selv.
// Kommer nettet ikke tilbage, vises samme fejl som før.
//
// To slags udfald, fordi browseren kun melder "online" i det første:
//   - telefonen er offline (setOffline),
//   - telefonen har wifi, men intet kommer igennem (kaldene afbrydes).
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

const ERROR_TITLE = "Cycling Zone er opdateret";
const CHUNK = /\/assets\/HelpPage-[^/]+\.js$/;

type Outage = { down: () => Promise<void>; up: () => Promise<void> };

const OUTAGES: Record<string, (page: Page, context: BrowserContext) => Outage> = {
  "telefonen er offline": (_page, context) => ({
    down: () => context.setOffline(true),
    up: () => context.setOffline(false),
  }),
  "wifi uden forbindelse": (page) => {
    const own = (url: URL) => url.port !== "" && /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
    return {
      down: async () => { await page.route(own, (route) => route.abort("connectionfailed")); },
      up: () => page.unroute(own),
    };
  },
};

// Et klik på et internt link, som routeren selv tager: samme vej som menuen,
// uden at prøven afhænger af, hvor linket står på telefon og computer.
async function openHelp(page: Page) {
  await page.evaluate(() => {
    const link = document.querySelector<HTMLAnchorElement>('a[href="/help"]');
    if (!link) throw new Error("intet link til /help på siden");
    link.click();
  });
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
  await login(page);
  await expect(page.getByText("Division 2 · 1 rytter")).toBeVisible();
});

for (const [name, outage] of Object.entries(OUTAGES)) {
  test(`${name} i 4 sekunder: siden åbner uden fejl`, async ({ page, context }) => {
    const { down, up } = outage(page, context);
    let documents = 0;
    page.on("request", (request) => { if (request.isNavigationRequest()) documents += 1; });

    await down();
    const failed = page.waitForEvent("requestfailed", (request) => CHUNK.test(request.url()));
    await openHelp(page);
    await failed;
    await page.waitForTimeout(4000);
    await expect(page.getByText(ERROR_TITLE)).toHaveCount(0);

    await up();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Hjælp/);
    await expect(page).toHaveURL(/\/help$/);
    await expect(page.getByText(ERROR_TITLE)).toHaveCount(0);
    expect(documents, "siden blev ikke genindlæst").toBe(0);
  });

  test(`${name} hele tiden: samme fejl som før, efter ventetiden`, async ({ page, context }) => {
    const { down } = outage(page, context);
    await down();
    const failed = page.waitForEvent("requestfailed", (request) => CHUNK.test(request.url()));
    await openHelp(page);
    await failed;
    await page.waitForTimeout(4000);
    await expect(page.getByText(ERROR_TITLE), "der ventes først").toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText(ERROR_TITLE, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Genindlæs siden" })).toBeVisible();
  });
}
