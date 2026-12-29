// Fra en genindlæsning er i gang, til den nye side er der, må den gamle side ikke
// tage imod et valg, der så forsvinder. Men den må heller aldrig blive ved med at
// være død: kommer den nye side ikke, kan spilleren bruge den gamle igen.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, stabilizePage } from "./fixtures.js";

const LOCK_MS = 5000;

/** Åbner login, og lader siden genindlæse sig selv, når `loseFile` kaldes. */
async function openLogin(page: Page) {
  let documents = 0;
  let sendNewPage = () => {};
  const held = new Promise<void>((resolve) => { sendNewPage = resolve; });
  await page.route("**/login", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    documents += 1;
    if (documents === 2) await held;
    return route.fallback();
  });
  // Samme melding, som Vite giver, når en fil, siden har brug for, ikke kan hentes.
  // Den sendes herfra, fordi låsen kun kan prøves, mens den gamle side stadig er synlig.
  // Selve redningen med en rigtig fil prøves i 10001-retry-without-reload.spec.ts.
  const loseFile = () => page.evaluate(() => {
    const event = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(Object.assign(event, {
      payload: new TypeError("Failed to fetch dynamically imported module: /assets/gone.js"),
    }));
  });
  // Siden skriver selv ned, hvad den når at modtage: Playwrights egne opslag venter
  // på den nye side, så de kan ikke spørge den gamle imens.
  const received: string[] = [];
  await page.exposeFunction("czReceived", (value: string) => { received.push(value); });
  await page.addInitScript(() => {
    document.addEventListener("input", (event) => {
      (window as unknown as { czReceived: (value: string) => void }).czReceived((event.target as HTMLInputElement).value);
    }, true);
  });
  await page.goto("/login", { waitUntil: "commit" });
  const email = page.locator("input[type=email]");
  // Login-siden tegnes om, når dens tekster er hentet: vent på den færdige side.
  await expect(email).toBeEditable();
  await page.waitForTimeout(1000);
  const box = (await email.boundingBox())!;
  const click = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return { email, received, click, loseFile, sendNewPage, documents: () => documents };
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
  sendNewPage();
  await expect(email).toHaveValue("");
  expect(received).toEqual([]);
  await email.fill("manager@example.com");
  await expect(email).toHaveValue("manager@example.com");
});

test("kommer den nye side aldrig, kan den gamle bruges igen efter kort tid", async ({ page }) => {
  const { email, received, click, loseFile, sendNewPage, documents } = await openLogin(page);
  await email.focus();
  await loseFile();
  await expect.poll(documents).toBe(2);
  await page.keyboard.type("a");
  await page.waitForTimeout(LOCK_MS + 500);
  expect(received).toEqual([]);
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
