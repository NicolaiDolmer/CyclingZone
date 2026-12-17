// #9329 · Før/efter-billeder af Rytterdatabasen side om side med røde rammer. Kun testdata.
// Kører mod en e2e-build (npm run preview:e2e):
//
//   node tests/e2e/9329-standard-table.shots.mjs <baseURL> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openRiders, STANDARD_ON } from "./lib/riders-standard-table.ts";

const BASE = process.argv[2];
const OUT = resolve(process.argv[3] ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../../pr-screens/9329-table-foundation"));
mkdirSync(OUT, { recursive: true });

const BEFORE = { tanstack_table_9074: true };
const both = (kind, value) => ({ [`table_${kind}_rider_database`]: value, [`table_phone_${kind}_rider_database`]: value });
const MOVED = both("column_order", "age,rating,potential,type,value,salary");
const HIDDEN = both("hidden_columns", "salary,best_role,popularity,team");
const abilities = async (page) => {
  const view = page.getByTestId("table-view");
  if (await view.count()) await view.getByRole("button", { name: "Evner", exact: true }).click();
};
const openSheet = async (page) => {
  await page.getByTestId("table-columns-open").click();
  await page.getByRole("dialog").waitFor();
};
const sheetEnd = async (page) => {
  await openSheet(page);
  await page.getByRole("dialog").evaluate((el) => {
    for (const box of el.querySelectorAll("div")) box.scrollTop = box.scrollHeight;
  });
};
const fullTable = async (page) => {
  await openSheet(page);
  await page.getByRole("dialog").getByRole("button", { name: "Fuld tabel" }).click();
  await page.keyboard.press("Escape");
};
const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const TABLE = "[data-tour='riders-list'] [data-table-engine], [data-tour='riders-list']";

const SCENES = [
  { name: "computer-tabel", size: PC, frames: [TABLE] },
  { name: "computer-kolonnevaelger", size: PC, act: openSheet, frames: ["[role='dialog']"] },
  { name: "computer-skjulte-kolonner", size: PC, act: sheetEnd, prefs: HIDDEN, frames: ["[role='dialog']"] },
  { name: "computer-flyttet-kolonne", size: PC, prefs: MOVED, frames: ["th[data-col-key='age']"] },
  { name: "computer-aktivt-filter", size: PC, path: "/riders?min_age=20&min_rating=30", frames: ["[data-testid='table-active-filters']"] },
  { name: "telefon-tabel", size: PHONE, frames: [TABLE] },
  { name: "telefon-skifter-evner", size: PHONE, act: abilities, frames: ["[data-testid='table-view']", TABLE] },
  { name: "tablet-820", size: { width: 820, height: 1180 }, frames: [TABLE] },
  { name: "telefon-kolonnevaelger", size: PHONE, act: openSheet, frames: ["[role='dialog']"] },
  { name: "telefon-skjulte-kolonner", size: PHONE, act: sheetEnd, prefs: HIDDEN, frames: ["[role='dialog']"] },
  { name: "telefon-flyttet-kolonne", size: PHONE, prefs: MOVED, frames: ["th[data-col-key='age']"] },
  { name: "telefon-fuld-tabel", size: PHONE, act: fullTable, frames: [TABLE] },
];

const browser = await chromium.launch();
for (const scene of SCENES.filter((s) => !process.argv[4] || s.name.includes(process.argv[4]))) {
  for (const theme of ["light", "dark"]) {
    const shots = [];
    for (const flags of [BEFORE, STANDARD_ON]) {
      const context = await browser.newContext({ baseURL: BASE, viewport: scene.size, colorScheme: theme, locale: "da-DK", hasTouch: scene.size === PHONE, isMobile: scene.size === PHONE });
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date("2026-12-17T12:00:00Z"));
      await page.addInitScript((mode) => {
        localStorage.setItem("cz-theme", mode);
        localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, decidedAt: "2026-01-01T00:00:00.000Z" }));
      }, theme);
      await openRiders(page, { flags, prefs: flags === STANDARD_ON ? scene.prefs : {} }, scene.path);
      await page.waitForTimeout(1200);
      await scene.act?.(page);
      await page.waitForTimeout(400);
      await page.evaluate((selectors) => {
        for (const selector of selectors) {
          // Den færdige tabel går på telefon ud over sidens luft: mål selve rammen.
          const el = document.querySelector(selector.split(", ")[0]) ?? document.querySelector(selector);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const mark = document.createElement("div");
          const right = Math.min(innerWidth - 2, r.right + 2);
          const bottom = Math.min(innerHeight - 2, r.bottom + 2);
          const left = Math.max(2, r.left - 2);
          const top = Math.max(2, r.top - 2);
          mark.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;border:3px solid #e11d2a;box-sizing:border-box;z-index:99999;pointer-events:none`;
          document.body.appendChild(mark);
        }
      }, scene.frames);
      shots.push((await page.screenshot()).toString("base64"));
      await context.close();
    }
    const sheet = await browser.newPage({ viewport: { width: scene.size.width * 2 + 60, height: scene.size.height + 70 } });
    await sheet.setContent(`<body style="margin:0;padding:10px 20px;background:#888;font:600 22px sans-serif;display:flex;gap:20px">
      ${shots.map((s, i) => `<div><div style="margin-bottom:8px">${i ? "EFTER" : "FØR"}</div><img src="data:image/png;base64,${s}" width="${scene.size.width}"></div>`).join("")}</body>`);
    await sheet.waitForTimeout(200);
    await sheet.screenshot({ path: resolve(OUT, `${scene.name}-${theme === "light" ? "lys" : "moerk"}.png`) });
    await sheet.close();
    console.log(scene.name, theme);
  }
}
await browser.close();
