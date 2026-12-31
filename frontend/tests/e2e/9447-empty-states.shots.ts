// #9447 · Paritet og FØR/EFTER-billeder af de tomme sider bag empty_states_9447.
// Ad-hoc script, ikke en del af suiten (testMatch fanger kun *.spec.*). Kun testdata.
//
//   node tests/e2e/9447-empty-states.shots.ts <baseURL main> <baseURL branch> <outDir>
//
// Paritet: samme sider tegnet fra main og fra denne branch med slukket kontakt skal
// have samme HTML og samme billede. Bagefter tages billeder med kontakten slukket
// (før) og tændt (efter), med rød ramme om det, der er ændret.
import { chromium, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";

const [MAIN, BRANCH, OUT_ARG] = process.argv.slice(2);
const OUT = resolve(OUT_ARG);
mkdirSync(OUT, { recursive: true });
const NOW = new Date("2026-12-16T12:00:00Z");
const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
type Theme = "light" | "dark";

const TYPES = [["climber", "gc"], ["sprinter", "puncheur"], ["time_trialist", null], ["rouleur", "cobbler"], ["puncheur", null], ["gc", "climber"]] as const;
const NAMES = [["Alfa", "Prøvdahl"], ["Bravo", "Testesen"], ["Charlie", "Eksempelgaard"], ["Delta", "Van der Testenberghe"], ["Echo", "Demo"], ["Foxtrot", "Mønster"]];
const NATIONS = ["dk", "fr", "es", "nl", "be", "no"];
const riders = NAMES.map(([firstname, lastname], i) => ({
  id: `shot-rider-${i}`, firstname, lastname, nationality_code: NATIONS[i], birthdate: `${1996 + i}-04-12`,
  primary_type: TYPES[i][0], secondary_type: TYPES[i][1], market_value: 900000 - i * 90000, salary: 40000, prize_earnings_bonus: 0, is_u25: i > 3, team_id: null,
}));
const MINUTES = [18, 95, 200, 420, 1300, 2600];
const auctions = riders.map((rider, i) => ({
  id: `shot-auction-${i}`, rider_id: rider.id, rider, current_price: 850000 - i * 95000, min_increment: 5000, current_bidder_id: null, seller_team_id: null,
  calculated_end: new Date(NOW.getTime() + MINUTES[i] * 60_000).toISOString(), status: "active", is_guaranteed_sale: false, is_flash: false, is_youth: false, seller: null, current_bidder: null,
}));
const listings = riders.map((rider, i) => ({ id: `shot-listing-${i}`, asking_price: 700000 - i * 60000, status: "open", rider, seller: { id: `team-shot-${i}`, name: `Prøvehold ${i + 1}` } }));

interface Scene { name: string; path: string; frame: string; setup?: (page: Page) => Promise<unknown> }
const answer = (page: Page, url: string, body: unknown) => page.route(url, (route) => route.request().method() === "OPTIONS"
  ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, body));
const noRiders = (page: Page) => page.route(/\/rest\/v1\/(riders|rider_database\w*)\?/, (route) => route.request().method() === "OPTIONS"
  ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) })
  : route.fulfill({ status: 200, headers: { ...corsHeaders(route.request()), "content-type": "application/json", "content-range": "*/0" }, body: "[]" }));
const LINE = "main .border-dashed, [data-empty-line], [data-empty-list]";
const SCENES: Scene[] = [
  { name: "oenskeliste", path: "/watchlist", frame: LINE, setup: (page) => answer(page, "**/rest/v1/auctions**", auctions) },
  { name: "sendte-tilbud", path: "/transfers?tab=sent", frame: LINE, setup: (page) => answer(page, "**/api/transfers", listings) },
  { name: "rytterdatabase-uden-fund", path: "/riders?min_age=20", frame: LINE, setup: noRiders },
  { name: "ny-manager", path: "/riders", frame: `main section:first-of-type, ${LINE}`, setup: (page) => answer(page, "**/api/me/onboarding-progress**", { steps: [{ key: "first_rider_owned", done: false }], completed: 0, total: 1 }) },
];

const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });

async function open(baseURL: string, scene: Scene, size: typeof PC, theme: Theme, on: boolean) {
  const phone = size.width < 640;
  const context = await browser.newContext({ baseURL, viewport: size, locale: "da-DK", hasTouch: phone, isMobile: phone, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((t) => localStorage.setItem("cz-theme", t), theme);
  await installNetworkMocks(page);
  await answer(page, "**/api/feature-flags**", { flags: { sentence_case_8725: true, empty_states_9447: on } });
  await answer(page, "**/rest/v1/rider_watchlist**", []);
  await scene.setup?.(page);
  await stabilizePage(page);
  await login(page);
  await page.goto(scene.path);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(700);
  return { context, page };
}

let failed = 0;
async function parity(scene: Scene, size: typeof PC) {
  const capture = async (baseURL: string) => {
    const { context, page } = await open(baseURL, scene, size, "light", false);
    const html = (await page.locator("#root").innerHTML()).replace(/_r_[0-9a-z]+_/g, "_r_").replace(/(\/assets\/[\w.]+?)-[\w-]{8}\./g, "$1.").replaceAll(baseURL, "");
    const image = (await page.screenshot({ animations: "disabled" })).toString("base64");
    await context.close();
    return { html, image };
  };
  const [a, b] = await Promise.all([capture(MAIN), capture(BRANCH)]);
  const before = new Set([a.image]);
  const after = new Set([b.image]);
  // En enkelt pixel kan skifte fra gang til gang (skrift); ens = fundet magen til i op til fire forsøg.
  const sameImage = () => [...after].some((image) => before.has(image));
  for (let i = 0; i < 3 && !sameImage(); i += 1) { before.add((await capture(MAIN)).image); after.add((await capture(BRANCH)).image); }
  const same = a.html === b.html;
  if (!same || !sameImage()) failed += 1;
  console.log(`slukket mod main | ${scene.name} | ${size.width} px | HTML ${same ? "ens" : "FORSKEL"} (${a.html.length} tegn) | billede ${sameImage() ? "ens" : "FORSKEL"}`);
  if (!same) {
    const i = [...a.html].findIndex((char, n) => char !== b.html[n]);
    console.log("  main:  ", a.html.slice(Math.max(0, i - 120), i + 200));
    console.log("  branch:", b.html.slice(Math.max(0, i - 120), i + 200));
  }
}

async function shoot(scene: Scene, size: typeof PC, theme: Theme) {
  const shots: string[] = [];
  for (const on of [false, true]) {
    const { context, page } = await open(BRANCH, scene, size, theme, on);
    const framed = await page.evaluate((selector) => {
      const all = [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.getBoundingClientRect().height > 0);
      for (const el of all.filter((el) => !all.some((other) => other !== el && other.contains(el)))) { el.style.outline = "3px solid #e11d48"; el.style.outlineOffset = "4px"; }
      return all.length;
    }, scene.frame);
    if (!framed) console.log(`  ingen ramme: ${scene.name} ${size.width} ${on ? "efter" : "før"}`);
    shots.push((await page.screenshot({ animations: "disabled" })).toString("base64"));
    await context.close();
  }
  const gap = 24;
  const page = await browser.newPage({ viewport: { width: size.width * 2 + gap * 3, height: size.height + 70 } });
  await page.setContent(`<body style="margin:0;padding:14px ${gap}px;background:#fff;font:600 20px system-ui;display:flex;gap:${gap}px">
    ${shots.map((src, i) => `<figure style="margin:0"><figcaption style="margin-bottom:8px">${i ? "Efter (kontakten tændt)" : "Før (som i dag)"}</figcaption><img width="${size.width}" src="data:image/png;base64,${src}"></figure>`).join("")}</body>`);
  const file = join(OUT, `9696-${scene.name}-${size.width}-${theme === "light" ? "lys" : "moerk"}-foer-efter.png`);
  await page.screenshot({ path: file });
  await page.close();
  console.log(file);
}

for (const size of [PC, PHONE]) await Promise.all(SCENES.map((scene) => parity(scene, size)));
for (const theme of ["light", "dark"] as const) for (const size of [PC, PHONE]) await Promise.all(SCENES.map((scene) => shoot(scene, size, theme)));
await browser.close();
process.exit(failed ? 1 : 0);
