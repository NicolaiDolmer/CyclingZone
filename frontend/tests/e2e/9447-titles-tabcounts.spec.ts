// #9447 (ejer 22/12, fælles valg 6 og 8) · Kontakten titles_tabcounts_9447.
// Slukket: siderne står som før. Tændt: titlen er menuens ord, holdnavnet står
// under titlen, og faner tæller kun det, der venter (eller viser et loft).
//
// Med TITLES_SHOTS=<mappe> gemmes før/efter-billeder på 1440 og 390 px med rød
// ramme om titel, undertitel og faner.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";

const PAGES = [
  { id: "dashboard", path: "/dashboard", off: null, on: "Dashboard" },
  { id: "ryttere", path: "/riders", off: "Rytterdatabase", on: "Ryttere" },
  { id: "oenskeliste", path: "/watchlist", off: "Talentspejder", on: "Ønskeliste" },
  { id: "mit-hold", path: "/team", off: null, on: "Mit Hold" },
  { id: "auktioner", path: "/auctions", off: "Auktioner", on: "Auktioner" },
  { id: "overblik", path: "/resultater", off: "Resultater", on: "Overblik" },
  { id: "indstillinger", path: "/profile", off: "Min Profil", on: "Indstillinger" },
  { id: "roadmap", path: "/roadmap", off: "Roadmap", on: "Roadmap" },
  { id: "transfers", path: "/transfers?tab=sent", off: "Transfers", on: "Transfers" },
  { id: "transferliste", path: "/transfers?tab=market", off: "Transfers", on: "Transferliste" },
];

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const FRAME = "main h1, main header p, main [role=tablist] { outline: 2px solid #d11; outline-offset: 2px; }";

async function open(page: Page, on: boolean) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: { titles_tabcounts_9447: on } }));
  await login(page);
}

async function visit(page: Page, path: string) {
  await page.goto(path);
  await page.locator("main h1").first().waitFor({ state: "visible" });
  await page.waitForLoadState("networkidle");
}

async function shoot(page: Page, id: string, on: boolean, width: number) {
  if (!process.env.TITLES_SHOTS) return;
  await page.addStyleTag({ content: FRAME });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: `${process.env.TITLES_SHOTS}/${id}-${width}-${on ? "efter" : "foer"}.png`,
    scale: "css", animations: "disabled",
  });
}

for (const viewport of VIEWPORTS) {
  for (const on of [false, true]) {
    test(`${on ? "tændt" : "slukket"} kontakt på ${viewport.width} px (#9447)`, async ({ page, isMobile }) => {
      test.skip(isMobile, "Testen sætter selv begge bredder.");
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      await open(page, on);
      for (const spec of PAGES) {
        await visit(page, spec.path);
        const heading = page.locator("main h1").first();
        const expected = on ? spec.on : spec.off;
        if (expected) await expect(heading).toHaveText(expected);
        else await expect(heading).toContainText(TEST_TEAM.name);
        if (on && (spec.id === "dashboard" || spec.id === "mit-hold")) {
          await expect(page.locator("main header p").first()).toContainText(TEST_TEAM.name);
        }
        if (spec.id === "auktioner") {
          const all = page.locator("main [role=tab]").nth(1);
          if (on) await expect(all).toHaveText("Alle");
          else await expect(all).toHaveText(/^Alle \(\d+\)$/);
        }
        await shoot(page, spec.id, on, viewport.width);
      }
    });
  }
}

// Holdnavnet må ikke give pladsholderen en ekstra linje: saldolinket på telefon står
// samme sted før og efter, at dashboardets data er kommet.
test("tændt kontakt: saldolinket på telefon flytter sig ikke, når dashboardet bliver klar (#9447)", async ({ page, isMobile }) => {
  test.skip(isMobile, "Testen sætter selv bredden.");
  await page.setViewportSize({ width: 390, height: 844 });
  // Sidens ventetid (1,5 s) udløber aldrig; data styrer, hvornår siden bliver klar.
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
      ms === 1500 ? 0 : real(fn, ms, ...args)) as typeof window.setTimeout;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: { titles_tabcounts_9447: true } }));
  await page.route("**/api/dashboard/my-latest-result", async (route) => { await gate; await route.fallback(); });
  try {
    await login(page);
    const link = page.locator('[data-dashboard-card="balance"]');
    await expect(page.locator("main header p").first()).toContainText(TEST_TEAM.name);
    await expect(link).toBeVisible();
    await expect(page.locator("[data-dashboard-card-root]")).toHaveCount(0);
    const before = (await link.boundingBox())!.y;
    release();
    await expect(page.locator("[data-dashboard-card-root]")).toBeVisible();
    expect((await link.boundingBox())!.y).toBe(before);
  } finally { release(); }
});
