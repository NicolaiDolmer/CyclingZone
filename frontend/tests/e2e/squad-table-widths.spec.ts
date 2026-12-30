// #9329 · Mit holds trup på den fælles tabel i alle bredder fra 1330 til 1460 px. Resten af truppens
// prøver står i 9329-squad-table-standard.spec.ts. Her er 131 bredder pr. sprog, så optagelsen er
// slået fra: den tager et billede af hele siden ved hvert skridt. Fejler prøven, står bredderne i svaret.
import { expect, test } from "./e2e-base.js";
import type { Page } from "@playwright/test";
import { SQUAD, openSquad } from "./9329-squad-table.fixture.ts";

test.use({ trace: "off" });
test.describe.configure({ mode: "parallel" });
test.skip(({ isMobile }) => isMobile, "standardens form gælder computeren");

const FROM = 1330;
const TO = 1460;
const standard = (page: Page) => page.locator('[data-table-engine="standard"]');

/**
 * Om Omdømme kan ses helt, når layoutet er faldet til ro på den nye bredde: vinduet har bredden,
 * og kolonner, ramme og tekststørrelse er ens i tre billeder i træk (tilpasningen måler i en
 * ResizeObserver, altså efter det første). Falder det aldrig til ro, fejler prøven.
 */
const reputationSeenAt = (page: Page, width: number) => standard(page).locator("table").evaluate(async (el, wanted) => {
  const frame = el.parentElement!;
  const at = (key: string) => el.querySelector(`th[data-col-key="${key}"]`)!.getBoundingClientRect();
  let last = "";
  let same = 0;
  for (let tries = 0; tries < 120; tries += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const reputation = at("popularity").right;
    const action = at("action").left;
    const now = [window.innerWidth, frame.clientWidth, frame.scrollWidth, reputation, action, (el as HTMLElement).dataset.twoLines].join();
    same = now === last && window.innerWidth === wanted ? same + 1 : 0;
    last = now;
    if (same === 2) return reputation <= action + 1;
  }
  throw new Error(`${wanted} px: tabellen faldt ikke til ro (${last})`);
}, width);

for (const lang of ["da", "es"]) {
  test(`Omdømme forsvinder ikke i enkelte bredder imellem to, hvor den kan ses (${lang})`, async ({ page }) => {
    // Som de andre prøver med flere sprog. Målt lokalt: under 15 s.
    test.setTimeout(90_000);
    await page.setViewportSize({ width: TO, height: 900 });
    await openSquad(page, { tableSwitch: true, lang });
    await expect(page.locator("main table tbody tr")).toHaveCount(SQUAD.length);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await page.evaluate(() => document.fonts.ready);
    const seen: boolean[] = [];
    for (let width = FROM; width <= TO; width += 1) {
      await page.setViewportSize({ width, height: 900 });
      seen.push(await reputationSeenAt(page, width));
    }
    const from = seen.indexOf(true);
    expect.soft(seen).toHaveLength(131);
    expect.soft(from).toBeGreaterThanOrEqual(0);
    expect.soft(seen.flatMap((ok, i) => (i > from && !ok ? [FROM + i] : [])), "bredder, hvor Omdømme er væk").toEqual([]);
  });
}
