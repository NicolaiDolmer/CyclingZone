// #9447: saetter de markerede billeder (shots.mjs med CZ_MARK=1, foer og efter) sammen til
// eet samlet foer/efter-billede for computer (1440) og eet for telefon (390).
//
//   node pr-screens/9447-role-text/compose.mjs
//
// Uddata: samlet-computer-1440.png og samlet-telefon-390.png i denne mappe. De markerede
// enkeltbilleder er kun mellemtrin og slettes bagefter (--behold beholder dem).
import { createRequire } from "node:module";
import { readFileSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(HERE, "../../frontend/package.json"));
const { chromium } = require("playwright");

const TABLES = [
  ["1-scoutrapporter", "Scoutrapporter"],
  ["2-holdets-udvikling", "Holdets udvikling"],
  ["3-akademi-talenter", "Akademi: talenter"],
  ["4-ungdomstrup", "Ungdomstrup (U23)"],
  ["5-planlaegning-trup", "Planlægning: trup"],
  ["6-holdudtagelse", "Holdudtagelse"],
  ["7-traening-udvikling", "Træning: udvikling"],
];
const src = (slug, mode, vw) => join(HERE, `${slug}-${mode}-${vw}-markeret.png`);
const img = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;

const STYLE = `
  body { margin: 0; padding: 24px; background: #fff; font: 14px/1.4 system-ui, sans-serif; color: #111; }
  h1 { font-size: 18px; margin: 0 0 4px; } p { margin: 0 0 16px; color: #444; }
  .head { font-weight: 600; } img { display: block; width: 100%; border: 1px solid #ddd; }
  .note { color: #666; font-size: 12px; }`;

function desktop() {
  const rows = TABLES.map(([slug, label]) => `
    <div class="head">${label}</div>
    <div><img src="${img(src(slug, "foer", 1440))}"></div>
    <div><img src="${img(src(slug, "efter", 1440))}"></div>`).join("");
  return `<style>${STYLE} .grid { display: grid; grid-template-columns: 150px 1fr 1fr; gap: 12px 16px; align-items: start; }</style>
    <h1>#9447 Naturlig rolle i tabeller, computer 1440 px</h1>
    <p>Rød ramme = rollecellen. Venstre: før (guldboks). Højre: efter (almindelig tekst). Prøvedata fra preview-mocken.</p>
    <div class="grid"><div></div><div class="head">Før</div><div class="head">Efter</div>${rows}</div>`;
}

function phone() {
  const cell = (slug, mode) => `<div><img src="${img(src(slug, mode, 390))}">${
    slug === "5-planlaegning-trup" ? '<div class="note">Ingen rollekolonne på telefon, hverken før eller efter.</div>' : ""}</div>`;
  const heads = TABLES.map(([, label]) => `<div class="head">${label}</div>`).join("");
  return `<style>${STYLE} .grid { display: grid; grid-template-columns: 60px repeat(7, 230px); gap: 12px; align-items: start; }</style>
    <h1>#9447 Naturlig rolle i tabeller, telefon 390 px</h1>
    <p>Rød ramme = rollecellen. Øverste række: før (guldboks). Nederste: efter (almindelig tekst). Prøvedata fra preview-mocken.</p>
    <div class="grid"><div></div>${heads}
      <div class="head">Før</div>${TABLES.map(([slug]) => cell(slug, "foer")).join("")}
      <div class="head">Efter</div>${TABLES.map(([slug]) => cell(slug, "efter")).join("")}</div>`;
}

const browser = await chromium.launch({
  executablePath: process.env.CZ_CHROMIUM || undefined,
  args: process.env.CZ_CHROMIUM ? ["--no-sandbox"] : [],
});
try {
  for (const [name, html, width] of [["samlet-computer-1440.png", desktop(), 1500], ["samlet-telefon-390.png", phone(), 1830]]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, deviceScaleFactor: 2 });
    await page.setContent(`<!doctype html><meta charset="utf-8">${html}`, { waitUntil: "load" });
    await page.screenshot({ path: join(HERE, name), fullPage: true });
    console.log(name);
    await page.close();
  }
} finally {
  await browser.close();
}
if (!process.argv.includes("--behold")) {
  for (const [slug] of TABLES) for (const mode of ["foer", "efter"]) for (const vw of [1440, 390]) {
    const f = src(slug, mode, vw);
    if (existsSync(f)) unlinkSync(f);
  }
}
