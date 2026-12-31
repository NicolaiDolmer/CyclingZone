// I Safari når den forladte sides fejl frem til den nye sides vindue. Den må ikke få den
// nye side til at genindlæse sig selv. Et iframe er et rigtigt andet vindue med sine egne
// klasser, så prøven gælder i alle tre browsere.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage } from "./fixtures.js";

// Godt over de 250 ms, chunkErrors.js venter, plus sidens eget tjek af nettet.
const AFTER_RECOVERY_MS = 1500;
type Sender = "own" | "other";

async function openLogin(page: Page) {
  const documents = { value: 0 };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.value += 1;
  });
  await page.goto("/login");
  await expect(page.locator("input[type=email]")).toBeEditable();
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.id = "other-page";
    document.body.append(frame);
  });
  return documents;
}

/** Sender samme slags fejl som Vites hjælper, i den givne rækkefølge og uden pause. */
function sendErrors(page: Page, senders: Sender[]) {
  return page.evaluate((order) => {
    const frame = document.getElementById("other-page") as HTMLIFrameElement;
    const other = frame.contentWindow as Window & typeof globalThis;
    for (const sender of order) {
      const { Event: EventType, TypeError: ErrorType } = sender === "other" ? other : window;
      const event = new EventType("vite:preloadError", { cancelable: true });
      window.dispatchEvent(Object.assign(event, { payload: new ErrorType("Importing a module script failed.") }));
    }
  }, senders);
}

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("en fejl fra en anden side genindlæser ikke siden", async ({ page }) => {
  const documents = await openLogin(page);
  await sendErrors(page, ["other"]);
  await page.waitForTimeout(AFTER_RECOVERY_MS);

  expect(documents.value).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("cz:recovery-budget"))).toBeNull();
});

for (const senders of [["own"], ["other", "own"], ["own", "other"]] as Sender[][]) {
  test(`sidens egen fejl genindlæser præcis én gang (${senders.join(", så ")})`, async ({ page }) => {
    const documents = await openLogin(page);
    await sendErrors(page, senders);
    await expect.poll(() => documents.value).toBe(2);
    await page.waitForTimeout(AFTER_RECOVERY_MS);

    expect(documents.value).toBe(2);
    await expect(page.locator("input[type=email]")).toBeEditable();
  });
}
