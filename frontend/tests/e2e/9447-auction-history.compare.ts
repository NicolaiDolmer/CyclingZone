// #9447 · Før/efter-billeder med røde rammer om det, der er ændret for spilleren.
// Ad-hoc capture-script, ikke en del af CI-suiten (testMatch fanger kun *.spec.*).
//
// Kører mod MOCK-builds (VITE_PREVIEW_MOCK=1), så intet spillerdata kommer med.
// Auktionerne er opdigtede (9447-auction-history.fixture.ts).
//
//   node tests/e2e/9447-auction-history.compare.ts <før-build> <efter-build> [outDir] [--exe=<chrome>]
//
// Skriver foer-efter-computer.png (1440 px) og foer-efter-telefon.png (390 px).
// Røde rammer:
//   - rækker, hvor main viser Købt/Solgt eller prisens fortegn forkert
//     (status og pris i begge billeder),
//   - Solgt-filteret, hvis tal main tæller forkert,
//   - fanerne på main og knappen «Aktive auktioner», der afløser dem.
import { chromium } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import http from "node:http";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sirv from "sirv";
import { OWN_TEAM, buildHistory, installHistory, type HistoryData } from "./9447-auction-history.fixture.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith("--"));
if (positional.length < 2) throw new Error("Brug: node 9447-auction-history.compare.ts <før-build> <efter-build> [outDir] [--exe=<chrome>]");
const DIST = { foer: resolve(positional[0]), efter: resolve(positional[1]) } as const;
const OUT = resolve(positional[2] ?? resolve(__dirname, "../../../pr-screens/9447-auction-history"));
const CHROME_EXE = args.find((a) => a.startsWith("--exe="))?.slice(6);
for (const dir of Object.values(DIST)) {
  if (!existsSync(resolve(dir, "index.html"))) throw new Error(`Ingen build i ${dir} (byg med VITE_PREVIEW_MOCK=1).`);
}
mkdirSync(OUT, { recursive: true });

const HISTORY = buildHistory(34);
type Auction = HistoryData["auctions"][number];

// Mains logik (før #9447) og den rettede logik, så rammerne kun står om de
// rækker, hvor spilleren ser noget andet.
function mainLeader(a: Auction) {
  if (a.current_bidder_id) return a.current_bidder_id;
  if (!a.is_guaranteed_sale && a.seller_team_id && a.rider.team_id !== a.seller_team_id) return a.seller_team_id;
  return null;
}
const own = OWN_TEAM.id;
const isSelf = (a: Auction) => a.current_bidder_id === own && a.seller_team_id === own;
const mainWon = (a: Auction) => !isSelf(a) && mainLeader(a) === own;
const mainSold = (a: Auction) => !isSelf(a) && a.seller_team_id === own && a.rider.team_id === own && Boolean(a.current_bidder_id);
const nowWon = (a: Auction) => a.current_bidder_id === own && a.seller_team_id !== own;
const nowSold = (a: Auction) => a.seller_team_id === own && Boolean(a.current_bidder_id) && a.current_bidder_id !== own;
const CHANGED = HISTORY.auctions
  .filter((a) => mainWon(a) !== nowWon(a) || mainSold(a) !== nowSold(a))
  .map((a) => `${a.rider.firstname} ${a.rider.lastname}`);

const VIEWPORTS = { computer: { width: 1440, height: 900 }, telefon: { width: 390, height: 844 } } as const;
type Device = keyof typeof VIEWPORTS;

async function open(browser: Browser, base: string, device: Device, tableSwitch: boolean): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    viewport: VIEWPORTS[device],
    deviceScaleFactor: 2,
    hasTouch: device === "telefon",
    locale: "da-DK",
    colorScheme: "light",
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.localStorage.setItem("cz_lang", "da");
    window.localStorage.setItem("cz-theme", "light");
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1, necessary: true, analytics: false, marketing: false,
      email_marketing: false, updated_at: "2026-05-13T00:00:00.000Z",
    }));
  });
  await installHistory(page, HISTORY);
  await page.goto(`/auctions/history?tanstackTable=${tableSwitch ? 1 : 0}`);
  await page.waitForFunction(() => document.querySelectorAll("table[data-sortable] tbody tr").length === 30);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  return page;
}

/** Tegner røde rammer om de ændrede celler og kontroller (oven på siden, uden at flytte noget). */
async function frame(page: Page) {
  await page.evaluate((changed) => {
    // Kun det, der faktisk ses: et element under en fast bjælke (telefonens
    // bundmenu) får ingen ramme.
    const boxes: DOMRect[] = [];
    const visible = (el: Element) => {
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return Boolean(hit && (el === hit || el.contains(hit)));
    };
    const table = document.querySelector("table[data-sortable]") as HTMLTableElement;
    const headers = [...table.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").replace(/[\u2060↑↓]/g, "").trim());
    const wanted = ["Status", "Pris"].map((h) => headers.indexOf(h)).filter((i) => i >= 0);
    for (const row of table.querySelectorAll("tbody tr") as NodeListOf<HTMLTableRowElement>) {
      const name = row.querySelector('a[href^="/riders/"]')?.textContent?.trim() ?? "";
      if (!changed.includes(name)) continue;
      for (const i of wanted) if (row.cells[i] && visible(row.cells[i])) boxes.push(row.cells[i].getBoundingClientRect());
    }
    const controls = [...document.querySelectorAll("main a, main button")].filter((el) => {
      const text = (el.textContent ?? "").trim();
      return /^Solgt/.test(text) || /^Aktive/.test(text) || /^Historik/.test(text);
    });
    for (const el of controls) if (visible(el)) boxes.push(el.getBoundingClientRect());
    for (const b of boxes) {
      if (b.width === 0 || b.bottom < 0 || b.top > window.innerHeight) continue;
      const div = document.createElement("div");
      Object.assign(div.style, {
        position: "fixed", left: `${b.left - 2}px`, top: `${b.top - 2}px`,
        width: `${b.width + 4}px`, height: `${b.height + 4}px`,
        border: "3px solid #e00000", borderRadius: "3px", zIndex: "2147483647", pointerEvents: "none",
      });
      document.body.appendChild(div);
    }
  }, CHANGED);
}

async function shot(browser: Browser, base: string, device: Device, tableSwitch: boolean) {
  const page = await open(browser, base, device, tableSwitch);
  await frame(page);
  const png = await page.screenshot();
  await page.context().close();
  return `data:image/png;base64,${png.toString("base64")}`;
}

async function serve(dir: string) {
  const server = http.createServer(sirv(dir, { single: true, dev: true }));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function compose(browser: Browser, panels: { title: string; src: string }[], columns: number, panelWidth: number, file: string) {
  const page = await browser.newPage({ viewport: { width: columns * (panelWidth + 24) + 24, height: 600 } });
  await page.setContent(`<!doctype html><html><body style="margin:0;padding:12px;background:#fff;font:700 18px system-ui,sans-serif">
    <div style="display:grid;grid-template-columns:repeat(${columns},${panelWidth}px);gap:24px;padding:12px">
      ${panels.map((p) => `<figure style="margin:0"><figcaption style="margin:0 0 8px">${p.title}</figcaption>
        <img src="${p.src}" style="width:${panelWidth}px;border:1px solid #999;display:block"></figure>`).join("")}
    </div></body></html>`);
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
  await page.screenshot({ path: resolve(OUT, file), fullPage: true });
  await page.close();
}

const browser = await chromium.launch({ executablePath: CHROME_EXE, args: ["--font-render-hinting=none"] });
try {
  const before = await serve(DIST.foer);
  const after = await serve(DIST.efter);
  try {
    await compose(browser, [
      { title: "FØR (main)", src: await shot(browser, before.base, "computer", false) },
      { title: "EFTER: kontakt slukket (det spillerne ser)", src: await shot(browser, after.base, "computer", false) },
      { title: "EFTER: kontakt tændt", src: await shot(browser, after.base, "computer", true) },
    ], 2, 900, "foer-efter-computer.png");
    await compose(browser, [
      { title: "FØR (main)", src: await shot(browser, before.base, "telefon", false) },
      { title: "EFTER (ens slukket og tændt)", src: await shot(browser, after.base, "telefon", false) },
    ], 2, 390, "foer-efter-telefon.png");
  } finally {
    before.server.close();
    after.server.close();
  }
} finally {
  await browser.close();
}
console.log(`Røde rammer om ${CHANGED.length} ændrede rækker: ${CHANGED.join(", ")}`);
