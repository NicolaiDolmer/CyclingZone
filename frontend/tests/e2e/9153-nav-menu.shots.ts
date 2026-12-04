// #9153 · FØR/EFTER-billeder af venstremenuen bag sentence_case_8725 (beta).
// Ad-hoc capture-script (ikke en del af CI-suiten; testMatch fanger kun *.spec.*).
// Kører mod dev-preview-mocken (npm run dev:preview), der tænder kontakten med
// ?sentenceCase=on. Computer 1440 og telefon 390, menuen lukket og åben.
// Røde rammer markerer det, der er ændret (eller det, der ændres, på FØR).
//
//   node tests/e2e/9153-nav-menu.shots.ts <baseURL> <outDir> <before|after>

import { chromium, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const BASE = process.argv[2] || "http://localhost:5174";
const OUT = resolve(process.argv[3] || "artifacts/9153");
type Phase = "before" | "after";
const PHASE: Phase = process.argv[4] === "before" ? "before" : "after";
mkdirSync(OUT, { recursive: true });

// Hvad rammes ind. FØR: det beta-testerne klagede over. EFTER: det nye.
const FRAMES: Record<Phase, { closed: string[]; open: string[] }> = {
  before: {
    closed: ["search", "aside-group-headers"],
    open: ["search", "aside-group-headers", "account-header"],
  },
  after: {
    closed: ["search-button", "aside-group-headers", "account-header"],
    open: ["search-button", "aside-group-headers", "account-header"],
  },
};

async function frame(page: Page, root: string, keys: string[]) {
  await page.evaluate(({ root, keys }) => {
    const scope = document.querySelector(root);
    if (!scope) return;
    const targets: Element[] = [];
    for (const key of keys) {
      if (key === "search") targets.push(...scope.querySelectorAll("search"));
      if (key === "search-button") targets.push(...[...scope.querySelectorAll("button[aria-label]")].filter((b) => /search|søg/i.test(b.getAttribute("aria-label") || "")));
      if (key === "aside-group-headers") targets.push(...scope.querySelectorAll("nav button[aria-expanded]"));
      if (key === "account-header") {
        const el = [...scope.querySelectorAll("nav span")].find((s) => /account and help|konto og hjælp/i.test(s.textContent || ""));
        const host = el?.closest("button") ?? el?.parentElement;
        if (host) targets.push(host);
      }
    }
    const nav = scope.querySelector("nav")?.getBoundingClientRect();
    for (const t of new Set(targets)) {
      const r = t.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      // Rammer kun det, der er synligt i menuens rullefelt.
      if (nav && t.closest("nav") && (r.top < nav.top - 1 || r.bottom > nav.bottom + 1)) continue;
      const box = document.createElement("div");
      box.setAttribute("data-shot-frame", "");
      Object.assign(box.style, {
        position: "fixed", left: `${r.left - 2}px`, top: `${r.top - 2}px`,
        width: `${r.width + 4}px`, height: `${r.height + 4}px`,
        border: "2px solid #e11d48", borderRadius: "3px", zIndex: "2147483647", pointerEvents: "none",
      });
      document.body.appendChild(box);
    }
  }, { root, keys });
}

async function clearFrames(page: Page) {
  await page.evaluate(() => document.querySelectorAll("[data-shot-frame]").forEach((n) => n.remove()));
}

async function openAllGroups(page: Page, root: string) {
  for (let i = 0; i < 12; i += 1) {
    const closed = page.locator(`${root} nav button[aria-expanded="false"]`);
    if ((await closed.count()) === 0) break;
    await closed.first().click();
  }
}

async function shoot({ width, height, label, mobile }: { width: number; height: number; label: string; mobile: boolean }) {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: mobile,
    hasTouch: mobile,
  });
  await context.addInitScript(() => {
    localStorage.setItem("cz_lang", "en");
    localStorage.setItem("cz_mock_sentence_case", "1");
  });
  const page = await context.newPage();
  await page.goto(`${BASE}/dashboard?sentenceCase=on`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  // Samtykke-banneret dækker menuen på telefonen; "Necessary only" lukker det.
  const consent = page.getByRole("button", { name: /necessary only/i });
  if (await consent.count()) await consent.first().click();
  await page.waitForTimeout(300);

  let root = "aside";
  if (mobile) {
    await page.getByRole("button", { name: /open menu/i }).first().click();
    await page.waitForTimeout(400);
    root = "div.fixed.inset-0 aside";
  }

  const keys = FRAMES[PHASE];
  await frame(page, root, keys.closed);
  await page.screenshot({ path: `${OUT}/${PHASE}-${label}-closed.png` });
  await clearFrames(page);

  if (PHASE === "after") {
    // Også gruppen man står i kan lukkes (#9153): alle grupper lukket.
    for (let i = 0; i < 12; i += 1) {
      const open = page.locator(`${root} nav button[aria-expanded="true"]`);
      if ((await open.count()) === 0) break;
      await open.first().click();
    }
    await page.mouse.move(width - 5, height - 5);
    await frame(page, root, ["aside-group-headers", "account-header"]);
    await page.screenshot({ path: `${OUT}/${PHASE}-${label}-all-closed.png` });
    await clearFrames(page);
    // Lupen åbner søgefeltet.
    await page.locator(`${root} button[aria-label="Open search"]`).click();
    await page.waitForTimeout(500);
    await frame(page, root, ["search"]);
    await page.screenshot({ path: `${OUT}/${PHASE}-${label}-search-open.png` });
    await clearFrames(page);
    await page.locator(`${root} button[aria-label="Open search"]`).click();
  }

  await openAllGroups(page, root);
  await page.mouse.move(width - 5, height - 5);
  await page.waitForTimeout(300);
  await frame(page, root, keys.open);
  await page.screenshot({ path: `${OUT}/${PHASE}-${label}-open.png` });
  {
    // Hele menuen udfoldet i ét billede (rullefeltet åbnet), computer og telefon.
    await clearFrames(page);
    const nav = page.locator(`${root} nav`);
    await nav.evaluate((el: HTMLElement) => {
      el.style.overflow = "visible"; el.style.flex = "none";
      const aside = el.closest("aside");
      if (aside) { aside.style.height = "auto"; aside.style.position = "relative"; }
    });
    await frame(page, root, keys.open);
    await page.locator(root).screenshot({ path: `${OUT}/${PHASE}-${label}-open-full.png` });
  }
  if (!mobile) {
    // Stat-labels (#9153): kittets stat-række på Mit hold.
    await page.goto(`${BASE}/team?sentenceCase=on`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    const label = page.getByText("Team value", { exact: true }).first();
    const row = label.locator("xpath=../..");
    await row.evaluate((el: HTMLElement) => { el.style.outline = "2px solid #e11d48"; el.style.outlineOffset = "4px"; });
    const box = await row.boundingBox();
    if (!box) throw new Error("stat-rækken blev ikke fundet");
    await page.screenshot({
      path: `${OUT}/${PHASE}-desktop1440-statlabels.png`,
      clip: { x: Math.max(0, box.x - 16), y: Math.max(0, box.y - 16), width: box.width + 32, height: box.height + 32 },
    });
  }
  await browser.close();
}

await shoot({ width: 1440, height: 900, label: "desktop1440", mobile: false });
await shoot({ width: 390, height: 844, label: "phone390", mobile: true });
console.log(`shots → ${OUT} (${PHASE})`);
