// #9329: samler shots.ts' billeder til de ark, PR'en viser (før til venstre, efter til højre).
//
//   pwsh -File scripts/verify-lock.ps1 -Max 2 -- node frontend/pr-screens/9329-global-rank/sheets.ts <mappe med billeder og maalinger-*.json> [ud-mappe] [--wave]
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const IN = resolve(process.argv[2] || HERE);
const OUT = resolve(process.argv[3] || HERE);
mkdirSync(OUT, { recursive: true });
const PREFIX = "verdensrangliste";
type State = "foer" | "efter";
const m = { foer: JSON.parse(readFileSync(join(IN, "maalinger-foer.json"), "utf8")), efter: JSON.parse(readFileSync(join(IN, "maalinger-efter.json"), "utf8")) };
const img = (key: string, state: State) => pathToFileURL(join(IN, `${PREFIX}-${key}-${state}.png`)).href;
const da = (n: number) => String(n).replace(".", ",");
const facts = (key: string, state: State) => {
  const v = m[state][`${PREFIX}-${key}-${state}`];
  if (!v) return "";
  const bar = v.vandretOverloeb > 1
    ? `scrollbar ${v.scrollbarSynlig ? "på skærmen" : "under skærmen"} (bund ${da(v.scrollbarBund)} px af ${v.fold})`
    : "ingen vandret rul";
  return `${v.heleRaekkerOverFolden} hele rækker · række ${da(v.raekkehoejde)} px · overskrift ${v.overskriftSynlig ? "synlig" : "ude af skærmen"} · ${bar}`;
};
const cell = (key: string, state: State, width: number, marks = "") => `
  <figure style="width:${width}px">
    <figcaption><b>${state === "foer" ? "Før (kontakt slukket)" : "Efter (kontakt tændt)"}</b> ${facts(key, state)}</figcaption>
    <div class="shot"><img src="${img(key, state)}" width="${width}">${marks}</div>
  </figure>`;
const mark = (x: number, y: number, w: number, h: number, label: string) => `<div class="mark" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%"><span>${label}</span></div>`;
const pair = (title: string, key: string, width: number, marks = ["", ""]) => `<h2>${title}</h2><div class="row">${cell(key, "foer", width, marks[0])}${cell(key, "efter", width, marks[1])}</div>`;

function waveSheet() {
  const desktop = "1440-light-top";
  const phone = "390-light-top";
  const boxes = (["foer", "efter"] as const).map((state) => {
    const data = m[state][`${PREFIX}-${desktop}-${state}`];
    assert.equal(data.motor, state === "foer" ? "datatable" : "tanstack");
    assert.deepEqual(data.headers, ["Manager & hold", "Division", "Point"]);
    assert.equal(data.raekker, 50);
    assert.equal(data.clipped, 0, `Afskårne celler (${state})`);
    assert.equal(data.vandretOverloeb, 0);
    const mobile = m[state][`${PREFIX}-${phone}-${state}`];
    assert.deepEqual(mobile.headers, ["Manager & hold", "Point"]);
    assert.equal(mobile.raekker, 50);
    assert.equal(mobile.vandretOverloeb, 0);
    const top = data.overskriftTop - 58;
    return mark((data.left - 4) / 14.4, top / 9, (data.rammeBredde + 8) / 14.4, (897 - top) / 9, "");
  });
  const phoneImage = (state: State) => readFileSync(join(IN, `${PREFIX}-${phone}-${state}.png`));
  assert.ok(phoneImage("foer").equals(phoneImage("efter")), "Telefonbillederne er forskellige");
  return {
    width: 2968,
    html: pair("Verdensranglisten · 1440 × 900 · 3 kolonner · 50 rækker kontrolleret · ingen afskårne celler · mock-data", desktop, 1440, boxes)
      + pair("Telefon · 390 × 844 · identiske billeder · division under holdnavnet", phone, 585),
  };
}

const SHEETS = process.argv.includes("--wave") ? { sheet: waveSheet() } : {
  "foer-efter-annoteret": {
    width: 2080,
    html: pair("Verdensranglisten, computer 1440 × 900, lys, øverst. Kun mock-data.", "1440-light-top", 1000, [
      mark(16.5, 32.5, 60, 66, "11 hele rækker, 49 px. Tabellen ruller i sin egen boks"),
      mark(16.5, 32.5, 60, 66, "16 hele rækker, 35 px. Siden ruller, overskriften står fast"),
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
    html: pair("Smal computer 1024 × 700, lys, øverst (efter: tabellen er bredere end rammen og ruller til siden)", "1024-light-top", 1000)
      + pair("Smal computer 1024 × 700, lys, rullet 520 px", "1024-light-rullet", 1000),
  },
  telefon: {
    width: 1720,
    html: ["light", "dark"].map((theme) => `<h2>Telefon 390 × 844, ${theme === "light" ? "lys" : "mørk"}: øverst og rullet 520 px</h2><div class="row">
      ${cell(`390-${theme}-top`, "foer", 390)}${cell(`390-${theme}-top`, "efter", 390)}${cell(`390-${theme}-rullet`, "foer", 390)}${cell(`390-${theme}-rullet`, "efter", 390)}</div>`).join("")
      ,
  },
};

const CSS = `
  body { margin: 0; padding: 24px; background: #fff; color: #111; font: 15px/1.4 system-ui, sans-serif; }
  h2 { font-size: 20px; margin: 28px 0 10px; }
  h2:first-child { margin-top: 0; }
  .row { display: flex; gap: 32px; align-items: flex-start; justify-content: center; }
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
