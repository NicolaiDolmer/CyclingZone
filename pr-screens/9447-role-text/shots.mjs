// #9447 (ejer 17/12: "Ja, tekst overalt"): foer/efter-billeder af de syv tabeller, hvor
// rytterens naturlige rolle gik fra guldtonet boks til almindelig tekst.
//
//   node pr-screens/9447-role-text/shots.mjs efter   # nuvaerende kode
//   node pr-screens/9447-role-text/shots.mjs foer    # kode fra main (skift de syv filer foerst:
//                                                    #  git checkout origin/main -- <filerne>)
//
// Starter selv Vite med preview-mocken (VITE_PREVIEW_MOCK: ingen login, ingen backend, kun
// proevedata, aldrig rigtige spillerdata), tager billederne med Playwright fra
// frontend/node_modules og lukker serveren igen. Uddata: denne mappe
// (<nr>-<tabel>-<foer|efter>-<1440|390>.png + maalinger-<tilstand>.json).
// CZ_CHROMIUM peger paa en Chromium, hvis Playwrights egen ikke er installeret.
// CZ_MARK=1: tegner en roed ramme om hver rollecelle og beskaerer til tabellen
// (<nr>-<tabel>-<tilstand>-<bredde>-markeret.png); compose.mjs saetter dem sammen.
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, "../../frontend");
const require = createRequire(resolve(FRONTEND, "package.json"));
const mode = process.argv[2] === "foer" ? "foer" : "efter";
const mark = process.env.CZ_MARK === "1";
const port = Number(process.env.CZ_SHOT_PORT || 5294);
const base = `http://127.0.0.1:${port}`;

process.env.VITE_PREVIEW_MOCK = "1";
process.env.VITE_E2E = "1";
process.env.VITE_API_URL = base;
process.env.VITE_PUBLIC_APP_URL = base;
process.env.VITE_SUPABASE_URL = "https://cycling-zone-e2e.supabase.co";
process.env.VITE_SUPABASE_ANON_KEY = "e2e-anon-key";

const CONSENT = JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-19T00:00:00Z" });
const VIEW = { 390: { width: 390, height: 844 }, 1440: { width: 1440, height: 900 } };
const NATURAL = /^(Natural role|Type)$/;

// tab: fane der skal trykkes paa foerst. unfold: aabn foerste raekke paa telefon (rollen staar i udfoldningen).
const TABLES = [
  { slug: "1-scoutrapporter", url: "/scouting?tab=reports" },
  { slug: "2-holdets-udvikling", url: "/team?tab=development" },
  { slug: "3-akademi-talenter", url: "/academy", tab: /^Your talents/ },
  { slug: "4-ungdomstrup", url: "/squads/u23" },
  { slug: "5-planlaegning-trup", url: "/planning/workbench?race=wb-dender" },
  { slug: "6-holdudtagelse", url: "/races/race-free-1?tab=team" },
  { slug: "7-traening-udvikling", url: "/training?tab=development&xp=1", unfold: true },
];

const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const { chromium } = require("playwright");
const server = await createServer({
  root: FRONTEND,
  configFile: resolve(FRONTEND, "vite.config.js"),
  server: { port, strictPort: true, host: "127.0.0.1", hmr: false, fs: { strict: false } },
  logLevel: "error",
});
await server.listen();
const results = [];
let browser = null;
try {
  browser = await chromium.launch({
    executablePath: process.env.CZ_CHROMIUM || undefined,
    args: ["--font-render-hinting=none", ...(process.env.CZ_CHROMIUM ? ["--no-sandbox"] : [])],
  });
  for (const table of TABLES) {
    for (const vw of [1440, 390]) {
      const phone = vw === 390;
      const ctx = await browser.newContext({ viewport: VIEW[vw], deviceScaleFactor: 2, isMobile: phone, hasTouch: phone });
      await ctx.addInitScript((c) => {
        try {
          localStorage.setItem("cz_consent_v1", c);
          localStorage.setItem("cz_lang", "en");
          localStorage.setItem("cz-theme", "light");
        } catch { /* uden storage vises standarden */ }
      }, CONSENT);
      const page = await ctx.newPage();
      await page.goto(base + table.url, { waitUntil: "load" });
      await page.waitForSelector("main", { timeout: 60000 });
      await page.waitForTimeout(4000);
      if (table.tab) {
        await page.getByRole("tab", { name: table.tab }).first().click();
        await page.waitForTimeout(1500);
      }
      if (phone) {
        // Telefon: rollen er en valgfri kolonne bag kolonne-knapperne (TABLE_STANDARD); vaelg den.
        const chip = page.getByRole("group", { name: /^Choose columns$/ }).getByRole("button", { name: NATURAL }).first();
        if (await chip.count() && (await chip.getAttribute("aria-pressed")) !== "true") {
          await chip.click();
          await page.waitForTimeout(800);
        }
        if (table.unfold) {
          await page.locator('[data-testid="development-xp-row"] button[aria-expanded="false"]').first().click();
          await page.waitForTimeout(800);
        }
      }
      await page.evaluate(() => document.fonts.ready);
      const m = await page.evaluate(() => {
        const visible = (e) => e.getClientRects().length > 0;
        const roles = [...document.querySelectorAll('[title^="Natural role"]')].filter(visible);
        roles[0]?.scrollIntoView({ block: "center", inline: "nearest" });
        return {
          roles: roles.length,
          goldBoxes: roles.filter((e) => /bg-cz-accent/.test(e.className)).length,
          plainText: roles.filter((e) => !/bg-cz-accent/.test(e.className)).length,
          first: roles.slice(0, 3).map((e) => e.textContent.trim()),
          hScroll: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      await page.waitForTimeout(400);
      let clip;
      if (mark) {
        // Kun billedet: roed ramme om rollecellerne, beskaaret til omraadet omkring dem.
        clip = await page.evaluate(() => {
          const visible = (e) => e.getClientRects().length > 0;
          const roles = [...document.querySelectorAll('[title^="Natural role"]')].filter(visible);
          for (const e of roles) e.style.outline = "2px solid #dc2626", e.style.outlineOffset = "3px";
          const main = document.querySelector("main").getBoundingClientRect();
          const boxes = roles.map((e) => e.getBoundingClientRect()).filter((r) => r.bottom > 0 && r.top < window.innerHeight);
          if (!boxes.length) return undefined; // ingen rollekolonne (planlaegning paa telefon): hele skaermen
          const top = Math.max(0, Math.min(...boxes.map((r) => r.top)) - 140);
          const bottom = Math.min(window.innerHeight, Math.max(...boxes.map((r) => r.bottom)) + 90);
          const x = Math.max(0, main.left);
          return { x, y: top, width: Math.min(window.innerWidth, main.right) - x, height: bottom - top };
        });
      }
      const file = `${table.slug}-${mode}-${vw}${mark ? "-markeret" : ""}.png`;
      await page.screenshot({ path: join(HERE, file), ...(clip ? { clip } : {}) });
      results.push({ file, url: table.url, ...m });
      console.log(file, JSON.stringify(m));
      await ctx.close();
    }
  }
} finally {
  if (browser) await browser.close();
  await server.close();
}
if (!mark) writeFileSync(join(HERE, `maalinger-${mode}.json`), `${JSON.stringify(results, null, 2)}\n`);
