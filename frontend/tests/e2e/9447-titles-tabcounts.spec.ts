// #9447 (ejer 22/12, fælles valg 6 og 8) · Kontakten titles_tabcounts_9447.
// Slukket: siderne står som før. Tændt: titlen er menuens ord, holdnavnet står
// under titlen, og faner tæller kun det, der venter (eller viser et loft).
//
// Med TITLES_SHOTS=<mappe> gemmes før/efter-billeder på 1440 og 390 px med rød
// ramme om titel, undertitel og faner.
import type { Page } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, installReceivedOfferMock, json, login, stabilizePage, TEST_TEAM } from "./fixtures.js";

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
  { id: "indbakke", path: "/notifications", off: null, on: "Indbakke" },
  { id: "aktivitet", path: "/notifications?tab=activity", off: null, on: "Indbakke" },
  { id: "forum", path: "/forum", off: null, on: "Forum" },
  { id: "u23", path: "/squads/u23", off: null, on: null },
  { id: "junior", path: "/squads/junior", off: null, on: null },
  { id: "traening", path: "/training", off: null, on: null },
  { id: "akademi", path: "/academy", off: null, on: null },
  { id: "sponsorer", path: "/sponsors", off: null, on: null },
  { id: "klub", path: "/klub", off: null, on: null },
  { id: "planlaegning", path: "/planning", off: null, on: null },
  { id: "scouting", path: "/scouting", off: null, on: null },
  { id: "rangliste", path: "/standings", off: null, on: null },
  { id: "saesoner", path: "/seasons", off: null, on: null },
  { id: "pro", path: "/pro", off: null, on: null },
  { id: "hjaelp", path: "/help", off: null, on: null },
  { id: "regler", path: "/rules", off: null, on: null },
  { id: "patchnoter", path: "/patch-notes", off: null, on: null },
  { id: "auktionshistorik", path: "/auctions/history", off: null, on: null },
  { id: "managerprofil", path: `/managers/${TEST_TEAM.id}`, off: null, on: null },
];

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const FRAME = "main h1, main header p, main [role=tablist] { outline: 2px solid #d11; outline-offset: 2px; }";

async function open(page: Page, on: boolean) {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.route("**/api/feature-flags**", (route) => json(route, { flags: { titles_tabcounts_9447: on, youth_squad_pages: true, scouting_v2_9119: true } }));
  await installReceivedOfferMock(page);
  // Uden svar herfra er spejdercentralen lukket og har ingen titel eller faner.
  await page.route("**/api/scouting/central", (route) => json(route, {
    scout: { overall: 40, roleSkills: { evaluation: 40, reach: 40 }, isDefault: true },
    active: [], completed: [], teamHistory: [], capacity: 1,
    jobConfig: { targetEtaMinutes: 30, targetCostPerLevel: 1000, missionDays: 1, missionCost: 6000 },
  }));
  await page.route("**/api/scouting/me", (route) => json(route, {
    teamId: TEST_TEAM.id, scoutSystemEnabled: true, slots: { total: 1, used: 0, remaining: 1 }, maxLevel: 3, levels: {},
  }));
  await login(page);
}

async function visit(page: Page, path: string) {
  await page.goto(path);
  await page.locator("main h1").first().waitFor({ state: "visible" });
  await page.waitForLoadState("networkidle");
}

async function shoot(page: Page, id: string, on: boolean, width: number) {
  if (!process.env.TITLES_SHOTS) return;
  const style = await page.addStyleTag({ content: FRAME });
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["lys", "moerk"]) {
    await page.evaluate((dark) => document.documentElement.toggleAttribute("data-theme", false) || (dark && document.documentElement.setAttribute("data-theme", "dark")), theme === "moerk");
    await page.screenshot({
      path: `${process.env.TITLES_SHOTS}/${id}-${width}-${theme}-${on ? "efter" : "foer"}.png`,
      scale: "css", animations: "disabled",
    });
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await style.evaluate((node) => (node as Element).remove());
}

for (const viewport of VIEWPORTS) {
  for (const on of [false, true]) {
    test(`${on ? "tændt" : "slukket"} kontakt på ${viewport.width} px (#9447)`, async ({ page, isMobile }) => {
      test.skip(isMobile, "Testen sætter selv begge bredder.");
      test.setTimeout(600_000);
      await page.setViewportSize(viewport);
      await open(page, on);
      for (const spec of PAGES) {
        await visit(page, spec.path);
        const heading = page.locator("main h1").first();
        const expected = on ? spec.on : spec.off;
        if (expected) await expect(heading).toHaveText(expected);
        else if (spec.id === "dashboard" || spec.id === "mit-hold") await expect(heading).toContainText(TEST_TEAM.name);
        if (on && (spec.id === "dashboard" || spec.id === "mit-hold")) {
          await expect(page.locator("main header p").first()).toContainText(TEST_TEAM.name);
        }
        if (spec.id === "auktioner") {
          const all = page.locator("main [role=tab]").nth(1);
          if (on) await expect(all).toHaveText("Alle");
          else await expect(all).toHaveText(/^Alle \(\d+\)$/);
        }
        // Samme tal må ikke stå på to faner: tilbud til besvarelse tælles kun på handlingsfanen.
        if (spec.id === "aktivitet") {
          await expect(page.getByRole("button", { name: /^Kræver handling/ })).toHaveText(/^Kræver handling\s*1$/);
          await expect(page.getByRole("button", { name: /^Transfers/ })).toHaveText(on ? "Transfers" : /^Transfers\s*1$/);
        }
        if (spec.id === "managerprofil" && on) {
          await expect(page.getByRole("tab", { name: /achievements/i })).toHaveText("Achievements", { useInnerText: false });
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
