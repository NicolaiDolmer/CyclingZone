// #9465 · FØR/EFTER-billeder af telefonens navigation (390 px, lys og mørk) og
// måling af layout-hop ved indlæsning (#9156). Ad-hoc script, ikke en del af
// suiten (testMatch fanger kun *.spec.*). Testdata, ingen rigtige spillere.
//
//   node tests/e2e/9465-phone-nav.shots.ts <baseURL main> <baseURL branch> <outDir>
//
// Først paritet: med slukket kontakt skal siderne se ud som på main på telefon og
// computer, og med tændt kontakt skal computeren se ud som med slukket.

import { chromium, type Browser, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders } from "./fixtures.js";

const [MAIN, BASE, OUT_ARG] = process.argv.slice(2);
const OUT = resolve(OUT_ARG);
mkdirSync(OUT, { recursive: true });
const VIEW = { width: 390, height: 844 };
type Phase = "foer" | "efter";
type Theme = "light" | "dark";

async function mock(page: Page, url: string, body: unknown, delayMs = 0) {
  await page.route(url, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return json(route, body).catch(() => {});
  });
}

async function open(browser: Browser, phase: Phase, theme: Theme, flagDelayMs = 0, baseURL = BASE, computer = false) {
  const context = await browser.newContext(computer
    ? { baseURL, viewport: { width: 1440, height: 900 } }
    : { baseURL, viewport: VIEW, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await installNetworkMocks(page);
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  await mock(page, "**/api/forum/unread-status**", { has_unread: true });
  await page.addInitScript((t) => localStorage.setItem("cz-theme", t), theme);
  await mock(page, "**/api/me/selection-reminder**", {
    enabled: true, tone: "warning", count: 2, window_hours: 36, urgent_hours: 24,
    races: [{ id: "wp-4", name: "Critérium Preview", race_class: "ProSeries", deadline_at: "2026-09-12T15:00:00.000Z", hours_until: 30, entry_count: 0, target_size: 7, min_size: 6, will_not_start: true, tone: "warning" }],
  });
  await mock(page, "**/api/feature-flags**", { flags: { sentence_case_8725: true, phone_nav_9465: phase === "efter" } }, flagDelayMs);
  await stabilizePage(page);
  await login(page);
  return { context, page };
}

// Vent på ro på netværket, men højst 10 sekunder: et kald, der hænger, må ikke vælte hele kørslen.
async function visit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
}

// Sammenlign-bjælken: på telefonen står knappen kun i "Fuld tabel".
async function pickForCompare(page: Page, computer: boolean) {
  await visit(page, "/riders");
  if (!computer) {
    await page.getByRole("button", { name: /^Kolonner/ }).click();
    const sheet = page.getByRole("dialog", { name: "Kolonner" });
    await sheet.getByRole("button", { name: "Fuld tabel" }).click();
    await sheet.getByRole("button", { name: "Luk" }).click();
    await sheet.waitFor({ state: "detached" });
  }
  await page.getByTitle("Vælg til sammenligning").and(page.getByRole("button")).filter({ visible: true }).first().click();
  await page.getByText(/^1\/3 valgt/).waitFor();
}

// Rød ramme om det, der er ændret.
async function frame(page: Page, selectors: string[]) {
  await page.evaluate((list) => {
    document.querySelectorAll("[data-shot-frame]").forEach((n) => n.remove());
    for (const selector of list) for (const el of document.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const box = document.createElement("div");
      box.setAttribute("data-shot-frame", "");
      Object.assign(box.style, {
        position: "fixed", left: `${r.left + 1}px`, top: `${r.top + 1}px`, width: `${r.width - 2}px`, height: `${r.height - 2}px`,
        border: "3px solid #e11d48", zIndex: "2147483647", pointerEvents: "none", boxSizing: "border-box",
      });
      document.body.appendChild(box);
    }
  }, selectors);
}

async function shoot(browser: Browser, phase: Phase, theme: Theme) {
  const { context, page } = await open(browser, phase, theme);
  await page.waitForTimeout(900);
  const name = (what: string) => join(OUT, `9698-${what}-${theme}-${phase}.png`);
  await frame(page, phase === "foer" ? ["[data-mobile-quick-nav]", "main > div.md\\:hidden"] : ["[data-mobile-quick-nav]"]);
  await page.screenshot({ path: name("side") });
  await frame(page, []);
  await pickForCompare(page, false);
  await page.waitForTimeout(400);
  await frame(page, ["div.fixed.z-overlay"]);
  await page.screenshot({ path: name("sammenlign") });
  await frame(page, []);
  await page.goto("/dashboard");
  await page.waitForTimeout(700);
  if (phase === "foer") await page.getByRole("button", { name: /^Åbn menu/ }).click();
  else await page.locator("[data-mobile-quick-nav] button").click();
  await page.waitForTimeout(500);
  await frame(page, [phase === "foer" ? "div.fixed.inset-0 aside" : "[data-phone-menu]"]);
  await page.screenshot({ path: name("menu") });
  if (phase === "efter") {
    await frame(page, []);
    await page.getByRole("dialog").getByRole("button", { name: /^Klubhus/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Marked/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Konto/ }).click();
    await page.screenshot({ path: name("menu-konto") });
    await page.getByRole("dialog").getByRole("button", { name: /^Sprog/ }).click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: name("menu-sprog") });
    // Telefon med bundstreg: samme side med 34 px nederst og 47 px øverst.
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: 47, bottom: 34 } } as never);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    await page.screenshot({ path: name("menu-bundstreg") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.screenshot({ path: name("side-bundstreg") });
  }
  await context.close();
}

async function sideBySide(browser: Browser, what: string, theme: Theme) {
  const src = (phase: Phase) => `data:image/png;base64,${readFileSync(join(OUT, `9698-${what}-${theme}-${phase}.png`)).toString("base64")}`;
  const page = await browser.newPage({ viewport: { width: 860, height: 910 }, deviceScaleFactor: 2 });
  await page.setContent(`<body style="margin:0;padding:16px 24px;background:#fff;font:600 16px system-ui;display:flex;gap:32px">
    ${(["foer", "efter"] as const).map((p) => `<figure style="margin:0"><figcaption style="margin-bottom:8px">${p === "foer" ? "Før" : "Efter"}</figcaption><img width="390" src="${src(p)}"></figure>`).join("")}</body>`);
  await page.screenshot({ path: join(OUT, `9698-${what}-${theme}-foer-efter.png`) });
  await page.close();
}

// #9156: samlet layout-hop ved en frisk indlæsning, når kontakternes svar først
// kommer efter 400 ms. `nav` = de hop, hvor topbjælke eller bundmenu flyttede sig
// eller skubbede sidens indhold (kilden ligger direkte i <main> eller er menuen).
async function measure(browser: Browser, phase: Phase, cached: boolean, path: string) {
  const { context, page } = await open(browser, phase, "light", 400);
  await page.addInitScript((keep) => {
    if (!keep) localStorage.removeItem("cz_phone_nav_9465");
    const store = { total: 0, entries: [] as { value: number; at: number; nodes: string[] }[] };
    Object.assign(window, { __cls: store });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; startTime: number; hadRecentInput: boolean; sources: { node: Element | null; previousRect: DOMRect; currentRect: DOMRect }[] }[]) {
        if (e.hadRecentInput) continue;
        store.total += e.value;
        store.entries.push({ value: e.value, at: Math.round(e.startTime), nodes: e.sources.map((s) => `${(s.node?.nodeName || "?").toLowerCase()} y${Math.round(s.previousRect.y)}→${Math.round(s.currentRect.y)}`) });
      }
    }).observe({ type: "layout-shift", buffered: true });
  }, cached);
  const runs: { total: number; entries: { value: number; at: number; nodes: string[] }[] }[] = [];
  // Første indlæsning husker svaret; den tælles ikke med i "husket".
  if (cached) { await visit(page, path); await page.waitForTimeout(600); }
  for (let i = 0; i < 3; i += 1) {
    await visit(page, path);
    await page.waitForTimeout(900);
    runs.push(await page.evaluate(() => (window as unknown as { __cls: (typeof runs)[number] }).__cls));
  }
  await context.close();
  return runs;
}

// Slukket kontakt mod main (telefon og computer), og computeren med kontakten tændt mod slukket.
let failed = 0;
async function parity(browser: Browser, label: string, path: string, computer: boolean, a: [string, Phase], b: [string, Phase], step: "" | "menu" | "sammenlign" = "") {
  const capture = async ([baseURL, phase]: [string, Phase]) => {
    const { context, page } = await open(browser, phase, "light", 0, baseURL, computer);
    await visit(page, path);
    if (step === "menu") await page.getByRole("button", { name: /^Åbn menu/ }).click();
    if (step === "sammenlign") await pickForCompare(page, computer);
    await page.waitForTimeout(800);
    const html = (await page.locator("body").innerHTML())
      .replace(/_r_[0-9a-z]+_/g, "_r_").replace(/(\/assets\/[\w.]+?)-[\w-]{8}\./g, "$1.").replaceAll(baseURL, "");
    const image = (await page.screenshot({ animations: "disabled" })).toString("base64");
    await context.close();
    return { html, image };
  };
  const [x, y] = await Promise.all([capture(a), capture(b)]);
  const before = new Set([x.image]);
  const after = new Set([y.image]);
  const sameImage = () => [...after].some((image) => before.has(image));
  for (let i = 0; i < 3 && !sameImage(); i += 1) { before.add((await capture(a)).image); after.add((await capture(b)).image); }
  if (!sameImage()) {
    failed += 1;
    writeFileSync(join(OUT, `forskel-${failed}-a.png`), Buffer.from(x.image, "base64"));
    writeFileSync(join(OUT, `forskel-${failed}-b.png`), Buffer.from(y.image, "base64"));
  }
  const at = x.html === y.html ? -1 : [...x.html].findIndex((char, n) => char !== y.html[n]);
  console.log(`${label} | ${path} ${step} | ${computer ? 1440 : 390} px | billede ${sameImage() ? "ens" : "FORSKEL"} | HTML ${at < 0 ? "ens" : `forskel: ${y.html.slice(Math.max(0, at - 60), at + 140)}`}`);
}

const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
for (const computer of [false, true]) {
  await Promise.all(["/dashboard", "/team", "/planning", "/standings"].map((path) => parity(browser, "slukket mod main", path, computer, [MAIN, "foer"], [BASE, "foer"])));
  await parity(browser, "slukket mod main", "/riders", computer, [MAIN, "foer"], [BASE, "foer"], "sammenlign");
}
await parity(browser, "slukket mod main", "/dashboard", false, [MAIN, "foer"], [BASE, "foer"], "menu");
await Promise.all(["/dashboard", "/team", "/planning", "/standings"].map((path) => parity(browser, "computer: tændt mod slukket", path, true, [BASE, "foer"], [BASE, "efter"])));
await parity(browser, "computer: tændt mod slukket", "/riders", true, [BASE, "foer"], [BASE, "efter"], "sammenlign");
for (const theme of ["light", "dark"] as const) {
  for (const phase of ["foer", "efter"] as const) await shoot(browser, phase, theme);
  for (const what of ["side", "menu", "sammenlign"]) await sideBySide(browser, what, theme);
}
const result: Record<string, unknown> = {};
for (const path of ["/dashboard", "/team", "/planning"]) {
  for (const [label, phase, cached] of [["slukket", "foer", true], ["tændt, første besøg", "efter", false], ["tændt, husket", "efter", true]] as const) {
    const runs = await measure(browser, phase, cached, path);
    result[`${path} · ${label}`] = runs;
    console.log(`${path} · ${label}: ${runs.map((r) => r.total.toFixed(4)).join(" / ")}  ${JSON.stringify(runs[2].entries)}`);
  }
}
writeFileSync(join(OUT, "9698-cls.json"), JSON.stringify(result, null, 2));
await browser.close();
process.exit(failed ? 1 : 0);
