import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

// #8281: toppen af rytterprofilen er kortere på telefon. Fanerne skal kunne ses uden
// at rulle, og Ønskeliste og Sammenlign findes præcis ét synligt sted på hver skærm.
for (const view of [{ name: "telefon", width: 390, height: 844 }, { name: "computer", width: 1440, height: 900 }]) {
  test(`fanerne ses uden at rulle, og genvejene står ét sted (${view.name})`, async ({ page }) => {
    await page.setViewportSize({ width: view.width, height: view.height });
    await stabilizePage(page);
    await installNetworkMocks(page);
    // Fixturens rytter er på auktion; budpanelet er bevidst højere end almindelige handlinger.
    await page.route((url) => url.pathname === "/rest/v1/auctions" && url.searchParams.has("rider_id"), (route) =>
      route.request().method() === "GET" ? json(route, []) : route.fallback());
    await login(page);
    await page.goto("/riders/rider-1");
    await expect(page.getByRole("heading", { name: "Ada Pedersen" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sammenlign", exact: true })).toHaveCount(1);
    const tab = page.getByRole("tab").first();
    await expect(tab).toBeVisible();
    // Den faste menu nederst på telefon er 56 px høj.
    await expect.poll(async () => {
      const box = await tab.boundingBox();
      return box ? box.y + box.height : Infinity;
    }).toBeLessThanOrEqual(view.height - (view.width < 640 ? 56 : 0));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
  });
}

test("feltets navn forklarer tallet ved tryk og lukker med Escape", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
  await page.goto("/riders/rider-1");
  // "Spejderens skøn" står kun i forklaringen, og omdømmet kan rammes med en finger.
  await expect(page.getByTestId("potential-subtitle")).toHaveCount(0);
  const reputation = page.locator("button[aria-controls='rider-reputation-details']");
  if (await reputation.count()) expect((await reputation.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const label = page.getByRole("button", { name: "Bedste rolle nu", exact: true });
  await label.click();
  const bubble = page.getByRole("tooltip");
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText("Sprinter");
  const box = await bubble.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
  await page.getByRole("button", { name: "Naturlig", exact: true }).click();
  await expect(bubble).toHaveText("Den rolle, han er skabt til. Hans potentiale måles i den.");
});
