// #9785 · Billeder af "Sæsonskiftet" og linjen på forsiden og i Kalender, fra den byggede side.
// Ad-hoc capture-script (testMatch fanger kun *.spec.*). Opdigtede tal.
//
//   node tests/e2e/9785-season-change.shots.ts <baseURL> <outDir> [scene,scene]
import { chromium, type Browser } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import {
  installSeasonChange, PAGE_AUCTIONS_ON, PAGE_NO_CALENDAR, PAGE_NO_TODO, PAGE_NOTHING_TO_DO, PAGE_PARTIAL, PAGE_TODAY, PAGE_TRAIN_ONLY, PAGE_WITH_BIDS,
} from "./9785-season-change-data.ts";

const BASE = process.argv[2] || "http://127.0.0.1:5944";
const OUT = resolve(process.argv[3] || "../pr-screens/9785-season-change");
const ONLY = process.argv[4]?.split(",");
mkdirSync(OUT, { recursive: true });

const PAGE = "/planning/season-change";
const steps = '[data-testid="season-change-steps"]';
const line = '[data-testid="season-change-line"]';
type Scene = { path: string; wait: string; options: Parameters<typeof installSeasonChange>[1]; lang?: string; themes?: ("light" | "dark")[]; full?: boolean };
const SCENES: Record<string, Scene> = {
  "side-i-dag": { path: PAGE, wait: steps, options: { answer: PAGE_TODAY }, full: true },
  "side-auktioner-til": { path: PAGE, wait: steps, options: { answer: PAGE_AUCTIONS_ON }, full: true },
  "side-med-bud": { path: PAGE, wait: steps, options: { answer: PAGE_WITH_BIDS }, full: true, themes: ["light"] },
  "side-intet-at-naa": { path: PAGE, wait: steps, options: { answer: PAGE_NOTHING_TO_DO }, full: true },
  "side-kun-traening": { path: PAGE, wait: steps, options: { answer: PAGE_TRAIN_ONLY }, full: true },
  "side-uden-kalender": { path: PAGE, wait: steps, options: { answer: PAGE_NO_CALENDAR }, full: true, themes: ["light"] },
  "side-samme-dag": { path: PAGE, wait: steps, options: { answer: PAGE_TODAY, now: new Date("2026-12-26T09:00:00Z") }, full: true, themes: ["light"] },
  "side-i-gang": { path: PAGE, wait: steps, options: { answer: { ...PAGE_NOTHING_TO_DO, started: true }, now: new Date("2026-12-26T16:05:00Z") }, full: true, themes: ["light"] },
  "side-tom": { path: PAGE, wait: "main h1", options: { answer: null }, themes: ["light"] },
  "side-fejl": { path: PAGE, wait: '[role="alert"]', options: { answer: 500 }, themes: ["light"] },
  "side-holdets-tal-fejler": { path: PAGE, wait: steps, options: { answer: PAGE_NO_TODO }, full: true, themes: ["light"] },
  "side-uden-loen": { path: PAGE, wait: steps, options: { answer: PAGE_PARTIAL }, full: true, themes: ["light"] },
  "side-en": { path: PAGE, wait: steps, options: { answer: PAGE_TODAY }, lang: "en", full: true, themes: ["light"] },
  "side-fr": { path: PAGE, wait: steps, options: { answer: PAGE_TODAY }, lang: "fr", full: true, themes: ["light"] },
  "side-es": { path: PAGE, wait: steps, options: { answer: PAGE_TODAY }, lang: "es", full: true, themes: ["light"] },
  "side-nl": { path: PAGE, wait: steps, options: { answer: PAGE_TODAY }, lang: "nl", full: true, themes: ["light"] },
  forside: { path: "/dashboard", wait: line, options: { answer: PAGE_TODAY } },
  "forside-slukket": { path: "/dashboard", wait: "[data-dashboard-card-root]", options: { on: false } },
  kalender: { path: "/planning?tab=calendar", wait: line, options: { answer: PAGE_TODAY } },
  "kalender-ny-side": { path: "/planning?tab=calendar", wait: line, options: { answer: PAGE_TODAY, flags: { planning_workbench: true, planning_v2_default_8419: true } } },
  "kalender-slukket": { path: "/planning?tab=calendar", wait: "text=Grand Prix de Namur", options: { on: false }, themes: ["light"] },
};
const SCREENS = [
  { width: 1440, height: 900, label: "computer", mobile: false },
  { width: 390, height: 844, label: "telefon", mobile: true },
];

async function shoot(browser: Browser, name: string, scene: Scene, screen: (typeof SCREENS)[number], theme: "light" | "dark") {
  const context = await browser.newContext({
    baseURL: BASE, viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: 2,
    isMobile: screen.mobile, hasTouch: screen.mobile, colorScheme: theme,
  });
  const page = await context.newPage();
  await installNetworkMocks(page);
  await installSeasonChange(page, scene.options);
  await stabilizePage(page);
  await page.addInitScript((value) => window.localStorage.setItem("cz-theme", value), theme);
  await login(page);
  if (scene.lang) await page.evaluate((value) => window.sessionStorage.setItem("e2e_lang", value), scene.lang);
  await page.goto(scene.path);
  await page.locator(scene.wait).first().waitFor();
  await page.waitForTimeout(400);
  if (scene.full) {
    const full = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: screen.width, height: Math.max(screen.height, full) });
    await page.waitForTimeout(150);
  }
  const file = `${name}-${screen.label}-${theme === "dark" ? "moerk" : "lys"}.png`;
  await page.screenshot({ path: resolve(OUT, file) });
  await context.close();
  return file;
}

const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
const jobs = Object.entries(SCENES).filter(([name]) => !ONLY || ONLY.includes(name))
  .flatMap(([name, scene]) => SCREENS.flatMap((screen) => (scene.themes ?? ["light", "dark"] as const).map((theme) => () => shoot(browser, name, scene, screen, theme))));
// Tre ad gangen: hurtigt nok, uden at fylde maskinen for de andre spor.
await Promise.all(Array.from({ length: 3 }, async () => { for (let job = jobs.shift(); job; job = jobs.shift()) console.log(await job()); }));
await browser.close();
