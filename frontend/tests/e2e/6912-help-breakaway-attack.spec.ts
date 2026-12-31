// #6912/#7884: Hjælp følger de to kontakter. Slukket er teksterne som i dag.
import { expect, test } from "./e2e-base.js";
import { evidenceShotPath, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const OLD = "Uden ordre jager et hold selv, når det har en rytter, der kan vinde dagens finale";
const NEW = "Uden ordre jager et hold kun, når det har en grund";
const QUESTION = "Hvordan angriber jeg fra et bestemt sted?";

test("Hjælp om Jag og om at angribe fra et sted følger kontakterne", async ({ page }, testInfo) => {
  const device = testInfo.project.use.hasTouch === true ? "telefon" : "computer";
  let on = false;
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags", (route) => json(route, { flags: { breakaway_hold_6912: on, long_attack_7884: on } }));
  await login(page);
  await page.addInitScript(() => localStorage.setItem("cz_lang", "da"));
  for (on of [false, true]) {
    await page.goto("/help?section=raceSelection");
    const chase = page.getByText(on ? NEW : OLD);
    await expect(chase).toBeVisible();
    await expect(page.getByText(on ? OLD : NEW)).toHaveCount(0);
    await chase.scrollIntoViewIfNeeded();
    if (process.env.CZ_6912_SHOTS) await page.screenshot({ path: evidenceShotPath(`pr-screens/6912/hjaelp-jag-${on ? "efter" : "foer"}-${device}.png`) });
    await page.goto("/help?faq=attackPlaceFaq");
    const question = page.getByRole("button", { name: QUESTION });
    if (!on) { await expect(page.getByRole("button", { name: /\?$/ }).first()).toBeVisible(); await expect(question).toHaveCount(0); continue; }
    await expect(page.getByText("Han har ét forsøg.")).toBeVisible();
    await question.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (process.env.CZ_6912_SHOTS) await page.screenshot({ path: evidenceShotPath(`pr-screens/6912/hjaelp-angreb-efter-${device}.png`) });
  }
});
