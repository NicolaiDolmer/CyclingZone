// #9136 · før/efter af planfanen: uger før, måneder efter. Ad-hoc capture (ikke i CI).
// Samme build til begge sider: ugevisningen er uændret, kun punkternes horisont skifter.
// Alt er mocket; ingen kald mod prod.
//   node tests/e2e/9136-roadmap-months.shots.mjs <url> <ud-mappe>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { installNetworkMocks, login, stabilizePage } = await import(pathToFileURL(resolve(here, "fixtures.js")).href);
const BASE = process.argv[2] || "http://127.0.0.1:4736";
const OUT = resolve(process.argv[3] || resolve(here, "../../../pr-screens/9136"));
mkdirSync(OUT, { recursive: true });

// [issue, område, status, før, efter, en, da, ny en, ny da]
const ROWS = [
  [8531, "development", "planned", "2026-W50", "2026-12", "Riders age a little every day through the season, not all at once.", "Ryttere ældes lidt hver dag gennem sæsonen, ikke på én gang."],
  [8931, "academy", "in_progress", "2026-W50", "2026-12", "Full U23 and junior fields: players first, AI fills up to 24.", "Fulde U23- og juniorfelter: spillere først, AI fylder op til 24."],
  [8419, "selection", "in_progress", "2026-W50", "2026-12", "Planning page: compare several races' routes at once.", "Planlægningssiden: se flere løbs ruter på én gang."],
  [8045, "races", "in_progress", "unscheduled", "2026-12", "The race film tells an attack as it happens.", "Løbsfilmen fortæller et angreb, mens det sker."],
  [8939, "help", "planned", "2026-W50", "2026-12", "Your first day: sign six youth riders, start a junior team and race from day one.", "Din første dag: hent seks ungdomsryttere, start et juniorhold og kør løb fra dag ét."],
  [7866, "tactics", "planned", "2026-W50", "2027-01", "A warning before your tactics and selection lock.", "En advarsel, før din taktik og udtagelse låses."],
  [6917, "tech", "planned", "2026-W50", "2027-01", "A steadier, faster game: fewer stops, and heavy pages that no longer slow everything down.", "Et mere stabilt og hurtigere spil: færre stop, og tunge sider, der ikke længere bremser det hele.",
    "I make the slowest pages faster, with measured times before and after.", "Jeg gør de langsomste sider hurtigere, med målte tider før og efter."],
  [6522, "navigation", "planned", "2026-W51", "2027-01", "The dashboard marks a new result the moment a stage is done, with no reload.", "Dashboardet markerer et nyt resultat, så snart en etape er kørt, uden genindlæsning."],
  [8829, "academy", "planned", "q1_2027", "2027-02", "Prize money in youth races.", "Præmiepenge i ungdomsløb."],
];
const items = (after) => ROWS.map(([issue, category, status, w, m, en, da, en2, da2], i) => ({
  id: `item-${issue}`, engine: "club", category, secondary_categories: [], sort_order: i * 10, approved: true, status,
  horizon: after ? m : w, title_en: (after && en2) || en, title_da: (after && da2) || da, issue_ref: issue,
  beta_since: null, beta_soon: false, live_soon: false, created_at: "2026-11-01T08:00:00Z", shipped_at: null,
}));

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const browser = await chromium.launch();
for (const theme of ["light", "dark"]) {
  for (const width of [1440, 390]) {
    for (const when of ["before", "after"]) {
      for (const lang of width === 390 && theme === "light" && when === "after" ? ["da", "en"] : ["da"]) {
        const context = await browser.newContext({ baseURL: BASE, viewport: { width, height: 900 }, deviceScaleFactor: 1.5 });
        const page = await context.newPage();
        await installNetworkMocks(page);
        await page.route(/\/rest\/v1\/(roadmap_items|known_issues|known_issue_updates|roadmap_votes|known_issue_reports)(\?|$)/, (route) => {
          const req = route.request();
          if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
          const table = new URL(req.url()).pathname.split("/").pop();
          return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify(table === "roadmap_items" ? items(when === "after") : []) });
        });
        await stabilizePage(page);
        await page.addInitScript(([mode, language]) => {
          localStorage.setItem("cz-theme", mode);
          localStorage.setItem("cz_roadmap_only_unrated", "0");
          localStorage.setItem("cz_roadmap_last_seen", "2026-12-16T00:00:00.000Z");
          if (sessionStorage.getItem("cz_shot_lang") === "1") localStorage.setItem("cz_lang", language);
        }, [theme, lang]);
        await login(page);
        await page.evaluate(() => sessionStorage.setItem("cz_shot_lang", "1"));
        await page.goto("/roadmap?tab=plan");
        await page.locator("#roadmap-row-item-8531, [id$='item-8531']").first().waitFor({ timeout: 30000 });
        await page.waitForTimeout(700);
        const h = await page.evaluate(() => document.documentElement.scrollHeight);
        await page.setViewportSize({ width, height: Math.max(900, h) });
        await page.waitForTimeout(300);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        const name = `${when}-${width}-${theme}-${lang}`;
        await page.screenshot({ path: resolve(OUT, `${name}.png`) });
        // Rød ramme om det, der ændrer sig: tidsoverskrifterne og den nye titel på #6917.
        await page.evaluate(() => {
          const marked = [...document.querySelectorAll("main h3"), document.querySelector("[id$='item-6917']")];
          for (const el of marked) if (el) Object.assign(el.style, { outline: "2px solid #e11d48", outlineOffset: "3px" });
        });
        await page.screenshot({ path: resolve(OUT, `marked-${name}.png`) });
        console.log(name, await page.locator("main h3").allInnerTexts(), overflow ? "OVERFLOW" : "");
        await context.close();
      }
    }
  }
}
// Samlede billeder med rammer: før til venstre, efter til højre.
const page = await browser.newPage();
const { readFileSync } = await import("node:fs");
for (const theme of ["light", "dark"]) for (const width of [1440, 390]) {
  const src = (w) => `data:image/png;base64,${readFileSync(resolve(OUT, `marked-${w}-${width}-${theme}-da.png`)).toString("base64")}`;
  await page.setViewportSize({ width: width === 390 ? 840 : 1960, height: 600 });
  await page.setContent(`<body style="margin:16px;font:600 20px sans-serif;background:#fff;display:flex;gap:16px">${["before", "after"].map((w) =>
    `<div style="flex:1"><div style="margin-bottom:8px">${w === "before" ? "FØR (uger)" : "EFTER (måneder)"}</div><img style="width:100%;border:1px solid #999" src="${src(w)}"></div>`).join("")}</body>`);
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(OUT, `foer-efter-${width}-${theme}.png`), fullPage: true });
}
await browser.close();
