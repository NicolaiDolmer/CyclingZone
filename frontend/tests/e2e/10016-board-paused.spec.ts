// #10016 · Et hold på pause får en rolig besked på bestyrelsens side, ikke en fejl med "Try again".
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

async function openBoard(page: Page, body: Record<string, string>, lang = "en") {
  await installNetworkMocks(page);
  const calls: string[] = [];
  await page.route(/\/api\/board\/(room|status|meeting)(\?|$)/, (route) => {
    calls.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify(body) });
  });
  await stabilizePage(page);
  await login(page);
  await page.evaluate((value) => window.sessionStorage.setItem("e2e_lang", value), lang);
  calls.length = 0;
  await page.goto("/board");
  return calls;
}
const shot = (page: Page, name: string, project: string) =>
  process.env.CZ_10016_SHOTS ? page.screenshot({ path: `${process.env.CZ_10016_SHOTS}/${name}-${project}.png` }) : null;

test("hold på pause: besked i stedet for fejl, og ingen flere kald", async ({ page }, info) => {
  const calls = await openBoard(page, { error: "x", errorCode: "team_paused" });
  await expect(page.getByText("Your team is paused.")).toBeVisible();
  await expect(page.getByText("The board is closed while I review the team's transfers.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(calls.filter((path) => path.endsWith("/board/status"))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, "efter", info.project.name);
});

test("en almindelig fejl kan stadig prøves igen", async ({ page }, info) => {
  await openBoard(page, { error: "x" });
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByText("Your team is paused.")).toHaveCount(0);
  await shot(page, "foer", info.project.name);
});

test("beskeden står på dansk for en dansk spiller", async ({ page }) => {
  await openBoard(page, { error: "x", errorCode: "team_paused" }, "da");
  await expect(page.getByText("Dit hold er sat på pause.")).toBeVisible();
  await expect(page.getByText("Bestyrelsen er lukket, mens jeg gennemgår holdets handler.")).toBeVisible();
});
