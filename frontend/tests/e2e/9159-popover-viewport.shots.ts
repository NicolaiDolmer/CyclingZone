// #9159 — FØR/EFTER-billeder af pop-ups ved skærmkanten.
//
// Ad-hoc capture-script (ikke en del af CI-suiten; testMatch fanger kun *.spec.*).
// Kører mod en kørende preview-server med e2e-netværksmocks:
//
//   node tests/e2e/9159-popover-viewport.shots.ts <baseURL> <outDir> <foer|efter>
//
// Køres to gange: én gang på et build, hvor den fælles regel er slået fra
// (useViewportFit gør intet = koden før rettelsen), og én gang på rettelsen.
// Panelet får en rød ramme om den del, der er synlig på skærmen.

import { chromium, devices } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const { installNetworkMocks, login, stabilizePage } = await import(
  pathToFileURL(resolve(__dirname, "fixtures.js")).href
);

const BASE = process.argv[2] || "http://127.0.0.1:4916";
const OUT = resolve(process.argv[3] || resolve(__dirname, "../../../artifacts/9159"));
const LABEL = process.argv[4] || "efter";
mkdirSync(OUT, { recursive: true });

async function frame(page: Page, selector: string) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left), right = Math.min(window.innerWidth, r.right);
    const box = document.createElement("div");
    Object.assign(box.style, {
      position: "fixed", left: `${left - 3}px`, top: `${r.top - 3}px`, width: `${right - left + 6}px`,
      height: `${r.height + 6}px`, border: "3px solid #e10600", borderRadius: "6px",
      zIndex: "2147483647", pointerEvents: "none", boxSizing: "border-box",
    });
    document.body.appendChild(box);
  }, selector);
}

const browser = await chromium.launch();
try {
  for (const width of [360, 390]) {
    const context = await browser.newContext({
      ...devices["Pixel 7"], baseURL: BASE, viewport: { width, height: 800 },
    });
    const page = await context.newPage();
    await installNetworkMocks(page);
    await stabilizePage(page);
    await login(page);
    await page.goto("/riders");
    await page.getByRole("button", { name: /Vis stats/ }).click();
    await page.waitForTimeout(300);
    await frame(page, "[data-anchored-panel]");
    await page.screenshot({ path: resolve(OUT, `${LABEL}-telefon-${width}.png`) });
    await context.close();
  }
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await installNetworkMocks(page);
  await stabilizePage(page);
  await page.goto("/ui");
  const panel = page.locator("[data-anchored-panel]").filter({ hasText: "Show team value" });
  await panel.evaluate((el: Element) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  await frame(page, "[data-anchored-panel]");
  await page.screenshot({ path: resolve(OUT, `${LABEL}-computer-1280.png`) });
  await context.close();
} finally {
  await browser.close();
}
console.log("ok", LABEL);
