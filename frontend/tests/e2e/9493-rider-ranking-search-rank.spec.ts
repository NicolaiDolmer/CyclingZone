import { test, expect } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { RIDERS, SEED_RIDER_RANKINGS } from "../../src/preview/seedData.js";

// #9493: en rytter beholder sin placering, når man søger efter rytteren.
test("searching the rider ranking keeps the real rank (#9493)", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/rankings/riders?**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    const params = new URL(request.url()).searchParams;
    if (params.has("top") || params.has("rider_ids")) return route.fallback();
    const [first, second] = SEED_RIDER_RANKINGS;
    return json(route, { data: [first, second] });
  });

  await login(page);
  await page.goto("/standings?tab=riders");
  const rows = page.getByRole("table", { name: "Rytterrangliste" }).locator("tbody tr");
  await expect(rows).toHaveCount(2);
  const lastHref = await rows.nth(1).getByRole("link").first().getAttribute("href");
  const last = RIDERS.find((rider: { id: string }) => `/riders/${rider.id}` === lastHref);
  expect(last).toBeTruthy();

  const openSearch = page.getByRole("button", { name: /søg rytternavn/i });
  if (await openSearch.isVisible()) await openSearch.click();
  await page.getByRole("searchbox").fill(last!.lastname);
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole("cell").first()).toContainText(/^2/);
});
