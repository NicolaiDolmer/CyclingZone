// Run from the repository root through verify-lock. The expected columns and saved phone
// choices were recorded on main (459c3c18f), independently of the PR's rendered output.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../frontend/", import.meta.url));
const require = createRequire(root + "package.json");
const { chromium, expect } = require("@playwright/test");
const base = "http://127.0.0.1:59452";
Object.assign(process.env, {
  VITE_PREVIEW_MOCK: "1", VITE_E2E: "1", VITE_API_URL: base, VITE_PUBLIC_APP_URL: base,
  VITE_SUPABASE_URL: "https://cycling-zone-e2e.supabase.co", VITE_SUPABASE_ANON_KEY: "e2e-anon-key",
  PLANNING_PREVIEW_TODAY: "2026-12-16",
});

const tables = [
  {
    path: "/scouting?tab=reports",
    desktop: "Rider|Type|Age|Team|Potential|Scouted|Source|Date",
    saved: ["cz:table-cols:v2:hiqpr0", '["level","type"]'],
    phone: "Rider|Type|Scouted",
  },
  { path: "/team?tab=development", desktop: "Rider|Age|Natural role|Rating|Potential|Prognosis", phone: "Rider|Natural role|Rating|Potential" },
  {
    path: "/academy",
    open: page => page.getByRole("tab", { name: /^Your talents/ }).click(),
    desktop: "Nationality|Rider|Natural role|Squad|Age|Potential|Prognosis",
    phone: "Rider|Natural role|Age|Potential",
  },
  {
    path: "/squads/u23",
    desktop: "Nation|Rider|Rating|Natural role|Age|Potential|Prognosis|Value|Salary|Popularity|Status|Contract|Action",
    saved: ["cz:table-cols:v2:5snt3s", '["potential","prognosis","type"]'],
    phone: "Rider|Natural role|Potential|Prognosis",
  },
  {
    path: "/planning/workbench",
    open: page => page.getByTestId("planning-race-row").filter({ hasText: "Omloop van de Denderstreek" }).first().click(),
    desktop: "Pick|Rider|Status|Role|Type|Rating|Form|Match",
    phone: "Rider|Form|Fatigue|Match",
  },
  // Race selection and training render cards on phones. Their role text is tested separately.
  { path: "/races/race-free-1?tab=team", desktop: "Rider|Type|Route match|Form|Fatigue" },
  { path: "/training?tab=development&xp=1", desktop: "Abilities|Rider|Natural type|Age|Rating|Potential|Rating, season|XP today|XP/day, 30 d|Next point" },
];

async function check(page, view, phone) {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  await page.addInitScript(saved => {
    localStorage.setItem("cz_lang", "en");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ necessary: true, analytics: false, updated_at: "2026-11-19T00:00:00Z" }));
    if (saved) localStorage.setItem(...saved);
  }, phone ? view.saved : null);
  await page.goto(base + view.path);
  await view.open?.(page);
  const table = page.locator("table:visible").filter({
    has: page.locator('tbody [title^="Natural role:"]:visible, tr[data-testid="planning-squad-row"]'),
  });
  const expected = (phone ? view.phone : view.desktop).toLowerCase().split("|");
  await expect(table, view.path).toBeVisible({ timeout: 30000 });
  await expect.poll(() => table.locator("thead th:visible").evaluateAll(cells => cells.map(c =>
    (c.querySelector("button") ?? c).textContent.replace(/\u2060/g, "").trim().toLowerCase()
  )), { message: view.path }).toEqual(expected);
  if (phone) {
    if (view.saved) assert.equal(await page.evaluate(k => localStorage.getItem(k), view.saved[0]), view.saved[1]);
    return;
  }
  await page.evaluate(() => document.fonts.ready);
  const result = await table.evaluate(el => {
    const cells = [...el.querySelectorAll("th, td")].filter(c => c.clientWidth);
    const clipped = [];
    for (const cell of cells) {
      // Include inner ellipsis boxes, but not visually hidden accessibility text.
      for (const item of [cell, ...cell.querySelectorAll("*")]) {
        if (item !== cell && getComputedStyle(item).overflowX === "visible") continue;
        if (item.clientWidth > 1 && item.scrollWidth > item.clientWidth + 1 && item.innerText?.trim() && !item.closest(".sr-only")) {
          clipped.push([cell.cellIndex, item.innerText, item.scrollWidth, item.clientWidth]);
        }
      }
    }
    return { count: cells.length, clipped };
  });
  assert.ok(result.count > expected.length, view.path);
  assert.deepEqual(result.clipped, [], view.path);
  console.log(view.path, result.count, "cells");
}

const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const server = await createServer({
  root, cacheDir: fileURLToPath(new URL("../../.tmp-9450/cache-verify/", import.meta.url)), logLevel: "silent",
  server: { host: "127.0.0.1", port: 59452, strictPort: true, hmr: false },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
  for (const view of tables) {
    for (const phone of view.phone ? [false, true] : [false]) {
      const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
      const page = await browser.newPage({ viewport, isMobile: phone, hasTouch: phone });
      try { await check(page, view, phone); } finally { await page.close(); }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
