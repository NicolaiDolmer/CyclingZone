// #9723 · FØR/EFTER-billeder af Løbscenteret fra den byggede side, med opdigtede navne.
//   node tests/e2e/9723-race-centre.shots.ts <baseURL> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";
import { FROZEN_NOW, installRaceCentre, type SceneName } from "./9723-race-centre-data.ts";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const OUT = resolve(process.argv[3] || "../pr-screens/9723");
mkdirSync(OUT, { recursive: true });
const SCENES: Array<[SceneName, string]> = [
  ["live", "Et af holdets løb kører nu"],
  ["live-uden-historie", "Løbet er i gang, men løbshistorien er der ikke endnu"],
  ["intet-live", "Intet kører lige nu"],
  ["ingen-loeb-i-dag", "Holdet har ingen løb i dag"],
  ["valgte-divisioner", "Spilleren følger Division 3 B og U23 Division 2"],
];
const SCREENS = [
  { width: 1440, height: 900, label: "computer-1440", mobile: false },
  { width: 390, height: 844, label: "telefon-390", mobile: true },
];
// Hele den gamle flade udskiftes.
const FRAME_BEFORE = "main .max-w-\\[1600px\\]";
const THEMES = [["light", "lys"], ["dark", "moerk"]] as const;

const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
for (const screen of SCREENS) {
  await Promise.all(THEMES.map(async ([theme, themeName]) => {
    for (const [scene] of SCENES) {
      for (const phase of ["foer", "efter"] as const) {
        const context = await browser.newContext({
          baseURL: BASE, viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: 2, isMobile: screen.mobile, hasTouch: screen.mobile, colorScheme: theme,
        });
        const page = await context.newPage();
        const shoot = async (name: string, frames: string) => {
          const full = await page.evaluate(() => document.documentElement.scrollHeight);
          await page.setViewportSize({ width: screen.width, height: Math.max(screen.height, full) });
          await page.waitForTimeout(500);
          await page.evaluate((selector) => {
            for (const element of document.querySelectorAll(selector)) {
              const r = element.getBoundingClientRect();
              const box = document.createElement("div");
              box.dataset.shotFrame = "";
              box.style.cssText = `position:absolute;z-index:99999;pointer-events:none;border:3px solid #e11d1d;border-radius:8px;left:${r.left - 4 + scrollX}px;top:${r.top - 4 + scrollY}px;width:${r.width + 8}px;height:${r.height + 8}px`;
              document.body.appendChild(box);
            }
          }, frames);
          await page.screenshot({ path: resolve(OUT, `${name}-${screen.label}-${themeName}.png`) });
          await page.setViewportSize({ width: screen.width, height: screen.height });
        };
        await stabilizePage(page);
        await page.clock.setFixedTime(FROZEN_NOW);
        await installNetworkMocks(page);
        await installRaceCentre(page, scene, { on: phase === "efter" });
        await page.addInitScript((value) => window.localStorage.setItem("cz-theme", value), theme);
        await login(page);
        await page.goto("/race-centre");
        await page.locator(phase === "efter" ? "[data-race-centre=v2] h2" : "main h2, main h3").first().waitFor();
        await page.waitForLoadState("networkidle");
        await shoot(`${scene}-${phase}`, phase === "efter" ? "[data-race-centre=v2] > div:last-of-type > *" : FRAME_BEFORE);
        if (phase === "efter" && scene === "valgte-divisioner") {
          await page.evaluate(() => document.querySelectorAll("[data-shot-frame]").forEach((el) => el.remove()));
          await page.locator("main").getByRole("button", { name: "Vælg divisioner" }).click();
          await page.getByRole("dialog").waitFor();
          await page.waitForTimeout(500);
          await page.screenshot({ path: resolve(OUT, `vaelg-divisioner-efter-${screen.label}-${themeName}.png`) });
        }
        await context.close();
      }
    }
  }));
}
// Før og efter side om side, ét billede pr. situation, skærm og tema.
for (const screen of SCREENS) {
  for (const [, themeName] of THEMES) {
    for (const [scene, caption] of SCENES) {
      const page = await browser.newPage({ viewport: { width: screen.width * 2 + 120, height: 900 } });
      const image = (phase: string) => `data:image/png;base64,${readFileSync(resolve(OUT, `${scene}-${phase}-${screen.label}-${themeName}.png`)).toString("base64")}`;
      const size = screen.mobile ? 22 : 36;
      await page.setContent(`<body style="margin:0;padding:40px;background:#fff;font:600 ${size}px system-ui;color:#111"><div style="margin-bottom:24px">${caption}</div>
        <div style="display:flex;gap:40px;align-items:flex-start">${[["foer", "Før"], ["efter", "Efter"]].map(([phase, title]) => `<div><div style="margin-bottom:12px">${title}</div><img src="${image(phase)}" style="width:${screen.width}px;display:block;border:1px solid #ccc"></div>`).join("")}</div></body>`);
      await page.screenshot({ path: resolve(OUT, `sammen-${scene}-${screen.label}-${themeName}.png`), fullPage: true });
      await page.close();
    }
  }
}
await browser.close();
