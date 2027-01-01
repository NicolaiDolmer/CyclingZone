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

// Tallet under "Potentiale" er selv en knap. Et tryk på navnet må aldrig ramme den, og navnet skal være stort nok til en finger.
test("feltets navn har 44 px at trykke på og deler dem ikke med tallet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/scouting/estimates", (route) => json(route, {
    estimates: { "rider-1": { level: 1, potentialView: { hidden: false, value: 83, certainty: "unsure" } } },
  }));
  await login(page);
  await page.goto("/riders/rider-1");
  const number = page.locator("[data-potential-value]").first();
  await expect(number).toBeVisible();
  // En mus rammer præcist, så feltet er kun udvidet på en trykskærm.
  const touch = await page.evaluate(() => !matchMedia("(pointer: fine)").matches);
  for (const name of ["Potentiale", "Bedste rolle nu", "Naturlig"]) {
    const field = await page.getByRole("button", { name, exact: true }).evaluate((button) => {
      const box = button.getBoundingClientRect(), before = getComputedStyle(button, "::before");
      const top = box.top + parseFloat(before.top), bottom = box.bottom - parseFloat(before.bottom);
      const x = box.left + box.width / 4;
      const own = (y: number) => button.contains(document.elementFromPoint(x, y));
      return { height: bottom - top, top: own(top + 1), bottom: own(bottom - 1) };
    });
    if (touch) expect(field.height, name).toBeGreaterThanOrEqual(44);
    expect([field.top, field.bottom], name).toEqual([true, true]);
  }
});
