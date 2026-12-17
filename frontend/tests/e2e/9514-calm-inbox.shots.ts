// #9514 · FØR/EFTER-billeder af Indbakkens samlede beskeder, fra den byggede side.
// Ad-hoc capture-script (testMatch fanger kun *.spec.*). Opdigtede navne og beløb.
//
//   node tests/e2e/9514-calm-inbox.shots.ts <baseURL> <outDir> academy|season
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { ACADEMY_ROWS, OTHER_ROWS, SEASON_ROWS, installInbox, type Row } from "./9514-inbox-data.ts";

const BASE = process.argv[2] || "http://127.0.0.1:5944";
const OUT = resolve(process.argv[3] || "../pr-screens/9514-calm-inbox");
const SCENE = process.argv[4] || "academy";
mkdirSync(OUT, { recursive: true });

type Scene = {
  rows: Row[]; flags: Record<string, boolean>; wait: string; expand: string[];
  /** Det, de røde rammer sættes om: rækker med en af disse tekster. */
  markBefore: string[]; markAfter: string[]; caption: string;
};
const SCENES: Record<string, Scene> = {
  academy: {
    rows: [...ACADEMY_ROWS, ...OTHER_ROWS],
    flags: { calm_inbox_9514: true },
    wait: "4 ryttere skrev under med akademiet",
    expand: ["4 ryttere skrev under med akademiet"],
    markBefore: ["Akademi-signing gennemført", "Kontrakt udløber"],
    markAfter: ["4 ryttere skrev under med akademiet"],
    caption: "Fire underskrifter med akademiet",
  },
  season: {
    rows: [...SEASON_ROWS, ...OTHER_ROWS],
    flags: { season_digest_9514: true },
    wait: "Sæson 6 er slut, sæson 7 er i gang",
    expand: ["Sæson 6 er slut, sæson 7 er i gang", "Bestyrelsen venter på dit svar", "Juniorholdet mangler 2 ryttere"],
    markBefore: ["Sæson ", "Ryttere frigivet", "Erik Påfund", "Kontrakter udløber", "Oprykket!", "Ny pulje", "årsmøde", "Juniorholdet"],
    markAfter: ["Sæson 6 er slut", "Bestyrelsen venter", "Juniorholdet mangler"],
    caption: "Sæsonskiftet",
  },
};
const scene = SCENES[SCENE];

const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
for (const { width, height, label, mobile } of [
  { width: 1440, height: 1000, label: "computer-1440", mobile: false },
  { width: 390, height: 844, label: "telefon-390", mobile: true },
]) {
  for (const theme of ["light", "dark"] as const) {
    for (const phase of ["foer", "efter", "detaljer"] as const) {
      const context = await browser.newContext({
        baseURL: BASE, viewport: { width, height }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, colorScheme: theme,
      });
      const page = await context.newPage();
      await installNetworkMocks(page);
      await installInbox(page, scene.rows, phase === "foer" ? {} : scene.flags);
      await stabilizePage(page);
      await page.addInitScript((value) => window.localStorage.setItem("cz-theme", value), theme);
      await login(page);
      await page.goto("/notifications");
      await page.getByText("Nyt transfertilbud").first().waitFor();
      if (phase !== "foer") await page.getByText(scene.wait).first().waitFor();
      if (phase === "detaljer") for (const title of scene.expand) await page.getByText(title).first().click();
      // Hele listen på ét billede.
      const full = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width, height: Math.max(height, full) });
      await page.waitForTimeout(500);
      const name = `${SCENE}-${phase}-${label}-${theme === "dark" ? "moerk" : "lys"}`;
      // Røde rammer om det, der er anderledes: rækkerne og tallet for ulæste.
      await page.evaluate((texts) => {
        const frame = (elements: Element[]) => {
          if (elements.length === 0) return;
          const rects = elements.map((element) => element.getBoundingClientRect());
          const left = Math.min(...rects.map((r) => r.left)) - 4;
          const top = Math.min(...rects.map((r) => r.top)) - 4;
          const right = Math.max(...rects.map((r) => r.right)) + 4;
          const bottom = Math.max(...rects.map((r) => r.bottom)) + 4;
          const box = document.createElement("div");
          box.style.cssText = `position:absolute;z-index:99999;pointer-events:none;border:3px solid #e11d1d;border-radius:8px;left:${left + window.scrollX}px;top:${top + window.scrollY}px;width:${right - left}px;height:${bottom - top}px`;
          document.body.appendChild(box);
        };
        let run: Element[] = [];
        for (const row of document.querySelectorAll("main div.rounded-cz.border.transition-colors")) {
          if (texts.some((text) => (row as HTMLElement).innerText.includes(text))) { run.push(row); continue; }
          frame(run);
          run = [];
        }
        frame(run);
        frame(Array.from(document.querySelectorAll('main [role="tab"]')).slice(0, 1));
      }, phase === "foer" ? scene.markBefore : scene.markAfter);
      await page.screenshot({ path: resolve(OUT, `${name}.png`) });
      await context.close();
      console.log(name);
    }
  }
}

// Før, efter og foldet ud side om side på ét billede pr. skærm og tema.
for (const [label, width] of [["computer-1440", 1440], ["telefon-390", 390]] as const) {
  for (const theme of ["lys", "moerk"]) {
    const page = await browser.newPage({ viewport: { width: width * 3 + 160, height: 900 } });
    const image = (phase: string) =>
      `data:image/png;base64,${readFileSync(resolve(OUT, `${SCENE}-${phase}-${label}-${theme}.png`)).toString("base64")}`;
    await page.setContent(`<body style="margin:0;padding:40px;background:#fff;font:600 ${label === "computer-1440" ? 40 : 24}px system-ui;color:#111">
      <div style="margin-bottom:24px">${scene.caption}</div>
      <div style="display:flex;gap:40px;align-items:flex-start">${[["foer", "Før"], ["efter", "Efter"], ["detaljer", "Efter, foldet ud"]]
        .map(([phase, title]) => `<div><div style="margin-bottom:12px">${title}</div><img src="${image(phase)}" style="width:${width}px;display:block;border:1px solid #ccc"></div>`).join("")}</div></body>`);
    await page.screenshot({ path: resolve(OUT, `${SCENE}-sammen-${label}-${theme}.png`), fullPage: true });
    await page.close();
  }
}
await browser.close();
