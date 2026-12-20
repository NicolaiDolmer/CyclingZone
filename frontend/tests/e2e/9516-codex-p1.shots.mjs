// #9516 · FØR/EFTER for Codex-fund 2: et klik i den gamle tabel må ikke slette den færdige
// tabels kolonnevalg. Kun testdata.
// Kører mod en e2e-build (npm run preview:e2e), én gang pr. bygning:
//   node tests/e2e/9516-codex-p1.shots.mjs <frontendDir> <before|after> <baseURL> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [FRONT, PHASE, BASE, OUT] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const { openRiders, STANDARD_ON } = await import(pathToFileURL(resolve(FRONT, "tests/e2e/lib/riders-standard-table.ts")).href);

const PC = { width: 1440, height: 900 };
// Spilleren har i den færdige tabel skjult Løn og Popularitet.
const START = { table_hidden_columns_rider_database: "salary,popularity" };
const OLD = { tanstack_table_9074: true };

const browser = await chromium.launch();
const ctx = async (size = PC) => {
  const phone = size !== PC;
  const context = await browser.newContext({ baseURL: BASE, viewport: size, colorScheme: "light", locale: "da-DK", hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date("2026-12-17T12:00:00Z"));
  return { context, page };
};

// 1) Kontakten slukket: den gamle tabel på telefonen. Spilleren skjuler evnen Sprint.
const PHONE = { width: 390, height: 844 };
let { context, page } = await ctx(PHONE);
const account = await openRiders(page, { flags: OLD, prefs: START });
await page.waitForTimeout(1200);
await page.getByRole("button", { name: /Vis stats/ }).click();
await page.getByRole("button", { name: "SPR", exact: true }).click();
await page.waitForTimeout(1200);
const after = account.prefs.table_hidden_columns_rider_database;
await context.close();

// 2) Kontakten tændt igen: viser den færdige tabel stadig spillerens valg?
({ context, page } = await ctx());
await openRiders(page, { flags: STANDARD_ON, prefs: { table_hidden_columns_rider_database: after } });
await page.waitForTimeout(1500);
await page.evaluate(() => {
  const hits = [...document.querySelectorAll("th[data-col-key='salary'], th[data-col-key='popularity']")];
  const frame = (el) => {
    const r = el.getBoundingClientRect();
    const m = document.createElement("div");
    m.style.cssText = `position:fixed;left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${Math.min(innerHeight - r.top, 420)}px;border:3px solid #e11d2a;box-sizing:border-box;z-index:99999;pointer-events:none`;
    document.body.appendChild(m);
  };
  hits.forEach(frame);
  if (!hits.length) {
    const head = document.querySelector("thead");
    if (head) frame(head);
  }
});
const shot = await page.screenshot();
writeFileSync(resolve(OUT, `${PHASE}.png`), shot);
writeFileSync(resolve(OUT, `${PHASE}.json`), JSON.stringify({ saved: after }));
await context.close();

if (existsSync(resolve(OUT, "before.png")) && existsSync(resolve(OUT, "after.png"))) {
  const b = JSON.parse(readFileSync(resolve(OUT, "before.json"), "utf8")).saved;
  const a = JSON.parse(readFileSync(resolve(OUT, "after.json"), "utf8")).saved;
  const img = (p) => readFileSync(resolve(OUT, p)).toString("base64");
  const sheet = await browser.newPage({ viewport: { width: PC.width * 2 + 60, height: PC.height + 120 } });
  await sheet.setContent(`<body style="margin:0;padding:10px 20px;background:#888;font:600 22px sans-serif;display:flex;gap:20px">
    <div><div>FØR: Sprint skjult i den gamle tabel (kontakten slukket). Gemt: "${b}". Løn og Popularitet er tilbage.</div><img src="data:image/png;base64,${img("before.png")}" width="${PC.width}"></div>
    <div><div>EFTER: samme klik. Gemt: "${a}". Spillerens valg står.</div><img src="data:image/png;base64,${img("after.png")}" width="${PC.width}"></div></body>`);
  await sheet.waitForTimeout(200);
  await sheet.screenshot({ path: resolve(OUT, "computer-gammel-tabel-klik-lys.png") });
  await sheet.close();
}
console.log(PHASE, after);
await browser.close();
