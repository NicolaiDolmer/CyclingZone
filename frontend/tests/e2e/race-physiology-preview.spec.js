import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json } from "./fixtures.js";

// #10081: Overblik viser evner og ryttertyper, også fra et gammelt fysiologilink.
const ABIL = {
  rider_id: "rider-1", formula_version: 1,
  climbing: 78, time_trial: 66, flat: 64, tempo: 60, sprint: 81, acceleration: 84,
  punch: 72, endurance: 70, recovery: 67, durability: 69, descending: 62,
  cobblestone: 58, positioning: 73, aggression: 55, tactics: 71,
};

function objectRoute(data) {
  return (route) => {
    const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
    return json(route, wantsObject ? data : [data]);
  };
}

test("the old physiology link opens the rider abilities overview", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);

  await page.route("**/rest/v1/rider_derived_abilities**", objectRoute(ABIL));

  await login(page);
  await page.goto("/riders/rider-1?tab=physiology");

  await expect(page.getByRole("tab", { name: "Overblik", selected: true })).toBeVisible();
  await expect(page.getByText("Klatring")).toBeVisible(); // climbing-evne-label (DA)
  await expect(page.getByRole("heading", { name: "Ryttertyper" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Fysiologi" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Fysiologi" })).toHaveCount(0);

  // "beta"-mærket + "Udledte evner"-underoverskrift må ikke genopstå (#1529).
  await expect(page.getByText("Beta", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Udledte evner")).toHaveCount(0);
});
