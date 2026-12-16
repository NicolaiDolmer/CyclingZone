// #9329: samler shots.mjs' billeder til de ark, PR'en viser (før til venstre, efter til højre).
//
//   node frontend/pr-screens/9329-standings/sheets.mjs <mappe med billeder og maalinger-*.json> [ud-mappe]
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(HERE, "../../package.json"));
const { chromium } = require("playwright");
const IN = resolve(process.argv[2] || HERE);
const OUT = resolve(process.argv[3] || HERE);
const PREFIX = "stilling";
const m = { foer: JSON.parse(readFileSync(join(IN, "maalinger-foer.json"), "utf8")), efter: JSON.parse(readFileSync(join(IN, "maalinger-efter.json"), "utf8")) };
const img = (key, state) => pathToFileURL(join(IN, `${PREFIX}-${key}-${state}.png`)).href;
const da = (n) => String(n).replace(".", ",");
const facts = (key, state) => {
  const v = m[state][`${PREFIX}-${key}-${state}`];
  if (!v) return "";
  const bar = v.vandretOverloeb > 1
    ? `scrollbar ${v.scrollbarSynlig ? "på skærmen" : "under skærmen"} (bund ${da(v.scrollbarBund)} px af ${v.fold})`
    : "ingen vandret rul";
  return `${v.heleRaekkerOverFolden} hele rækker · række ${da(v.raekkehoejde)} px · overskrift ${v.overskriftSynlig ? "synlig" : "ude af skærmen"} · ${bar}`;
};
const cell = (key, state, width, marks = "") => `
  <figure style="width:${width}px">
    <figcaption><b>${state === "foer" ? "Før (kontakt slukket)" : "Efter (kontakt tændt)"}</b> ${facts(key, state)}</figcaption>
    <div class="shot"><img src="${img(key, state)}" width="${width}">${marks}</div>
  </figure>`;
const mark = (x, y, w, h, label) => `<div class="mark" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%"><span>${label}</span></div>`;
const pair = (title, key, width, marks = ["", ""]) => `<h2>${title}</h2><div class="row">${cell(key, "foer", width, marks[0])}${cell(key, "efter", width, marks[1])}</div>`;

const SHEETS = {
  "foer-efter-annoteret": {
    width: 2080,
    html: pair("Stillingen, computer 1440 × 900, lys, øverst. Kun mock-data.", "1440-light-top", 1000, [
      mark(16.5, 24.5, 82, 74, "10 hele rækker, 59,5 px. Tabellen ruller i sin egen boks"),
      mark(16.5, 24.5, 82, 74, "18 hele rækker, 35,5 px. Siden ruller, overskriften står fast"),
    ]),
  },
  computer: {
    width: 2080,
    html: ["light", "dark"].flatMap((theme) => [
      pair(`Computer 1440 × 900, ${theme === "light" ? "lys" : "mørk"}, øverst`, `1440-${theme}-top`, 1000),
      pair(`Computer 1440 × 900, ${theme === "light" ? "lys" : "mørk"}, rullet 520 px`, `1440-${theme}-rullet`, 1000),
    ]).join(""),
  },
  "smal-computer": {
    width: 2080,
    html: pair("Smal computer 1024 × 700, lys, øverst (tabellen er bredere end rammen)", "1024-light-top", 1000)
      + pair("Smal computer 1024 × 700, lys, rullet 520 px", "1024-light-rullet", 1000),
  },
  telefon: {
    width: 1720,
    html: ["light", "dark"].map((theme) => `<h2>Telefon 390 × 844, ${theme === "light" ? "lys" : "mørk"}: øverst og rullet 520 px</h2><div class="row">
      ${cell(`390-${theme}-top`, "foer", 390)}${cell(`390-${theme}-top`, "efter", 390)}${cell(`390-${theme}-rullet`, "foer", 390)}${cell(`390-${theme}-rullet`, "efter", 390)}</div>`).join("")
      + `<h2>Telefon 390 × 844, lys: «Fuld tabel», rullet 520 px</h2><div class="row">${cell("390-light-fuld-tabel-rullet", "foer", 390)}${cell("390-light-fuld-tabel-rullet", "efter", 390)}</div>`,
  },
};

const CSS = `
  body { margin: 0; padding: 24px; background: #fff; color: #111; font: 15px/1.4 system-ui, sans-serif; }
  h2 { font-size: 20px; margin: 28px 0 10px; }
  h2:first-child { margin-top: 0; }
  .row { display: flex; gap: 32px; align-items: flex-start; }
  figure { margin: 0; }
  figcaption { margin-bottom: 8px; min-height: 42px; }
  figcaption b { display: block; }
  .shot { position: relative; border: 1px solid #999; line-height: 0; }
  .shot img { display: block; height: auto; }
  .mark { position: absolute; border: 3px solid #d00; box-sizing: border-box; }
  .mark span { position: absolute; left: -3px; bottom: 100%; background: #d00; color: #fff; font: 600 14px/1.3 system-ui, sans-serif; padding: 3px 8px; white-space: nowrap; }
  .mark span:empty { display: none; }
`;
const browser = await chromium.launch({ executablePath: process.env.CZ_CHROMIUM || undefined });
try {
  for (const [name, sheet] of Object.entries(SHEETS)) {
    const page = await browser.newPage({ viewport: { width: sheet.width, height: 800 }, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(join(IN, "maalinger-foer.json")).href);
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${CSS}</style>${sheet.html}`, { waitUntil: "load" });
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
    await page.close();
    console.log(`ok ${name}`);
  }
} finally {
  await browser.close();
}
