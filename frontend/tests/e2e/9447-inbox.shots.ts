// #9447 · FØR/EFTER-billeder af Indbakke (Mine, Skal handles, Ligaen, Beskeder) til designgennemgangen.
// Ad-hoc capture-script (ikke en del af CI-suiten; testMatch fanger kun *.spec.*),
// samme mønster som 5384-notifications.shots.mjs: prøvedata mockes i scriptets
// egen browser, og /notifications fotograferes på computer (1440) og telefon (390).
//
// Alle navne, hold og beløb er opdigtet prøvedata. Ingen rigtige spillerdata.
//
//   node tests/e2e/9447-inbox.shots.ts <baseURL> <outDir> <before|after|maal|temaer>
//
// Push-tilbuddet er slået til i begge faser (pushFake.ts): FØR viser det gamle
// kort over fanerne, EFTER knappen "Slå push til" i Mine-rammens filterrække.
// "maal" måler knap og filter ved 320, 360 og 390 px på alle fem sprog og gemmer
// et udsnit af rammens første række pr. kombination (#9447, ejer 17/12).
// "temaer" tager kun Mine og bekræftelsen, i lys og mørk (TASTE spørgsmål 16a).

import { chromium, type Page, type Route } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error fixtures.js er utypet JavaScript
import { installNetworkMocks, installMessagesMocks, login, stabilizePage, corsHeaders, TEST_USER } from "./fixtures.js";
import { installPushFake } from "./pushFake.ts";

const BASE = process.argv[2] || "http://127.0.0.1:5944";
const OUT = resolve(process.argv[3] || "../pr-screens/9447-inbox");
const MODE = process.argv[4];
const PHASE = MODE === "before" ? "before" : "after";
mkdirSync(OUT, { recursive: true });

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

// U23-løbet skal have et rigtigt uuid: mærket slås op i races.squad på løbets id.
const U23_RACE_ID = "9447aaaa-0000-4000-8000-000000000001";

const row = (id: string, type: string, hours: number, is_read: boolean, title: string, message: string, extra: object = {}) => ({
  id: `notif-9447-${id}`,
  user_id: TEST_USER.id,
  type,
  title,
  message,
  related_id: null,
  is_read,
  created_at: ago(hours),
  metadata: {},
  ...extra,
});

const NOTIFICATION_ROWS = [
  row("outbid", "auction_outbid", 0.4, false, "Du er blevet overbudt", "Hold Nordvind bød 410.000 CZ$ på Jonas Prøve."),
  row("offer", "transfer_offer_received", 2, false, "Nyt transfertilbud", "Hold Fjeldby tilbyder 275.000 CZ$ for Emil Eksempel."),
  row("u23", "race_result", 5, false, "Løbsresultat klar", "Prøveløbet U23 er kørt. Se resultatet.", {
    related_id: U23_RACE_ID,
    metadata: { raceId: U23_RACE_ID },
  }),
  ...[26, 27, 29, 31].map((hours, index) =>
    row(`bid-${index}`, "bid_received", hours, false, "Nyt bud på din auktion", `Hold ${["Havblik", "Skovbryn", "Havblik", "Bakkedal"][index]} bød ${420 - index * 15}.000 CZ$ på Mads Mønster.`, {
      related_id: "auction-9447",
      metadata: { auctionId: "auction-9447" },
    })),
  row("board", "board_update", 50, true, "Bestyrelsen har evalueret sæsonen", "Tilfredsheden er steget. Sponsorindtægten følger med."),
  row("salary", "salary_paid", 75, true, "Løn udbetalt", "Der er trukket 182.000 CZ$ i løn for denne runde."),
  row("won", "auction_won", 120, true, "Du vandt auktionen", "Anders Attrap er nu på dit hold for 365.000 CZ$."),
];

const PENDING = {
  transfer_offers: [
    { id: "offer-9447-1", kind: "transfer_offer", rider_name: "Emil Eksempel", price: 275000, counterparty_team_name: "Hold Fjeldby", role: "seller_decide", updated_at: ago(2), link: "/transfers" },
    { id: "offer-9447-2", kind: "transfer_offer", rider_name: "Jonas Prøve", price: 410000, counterparty_team_name: "Hold Nordvind", role: "buyer_confirm", updated_at: ago(20), link: "/transfers" },
  ],
  swap_offers: [
    { id: "swap-9447-1", kind: "swap_offer", offered_rider_name: "Mads Mønster", requested_rider_name: "Anders Attrap", counterparty_team_name: "Hold Havblik", cash_adjustment: 50000, role: "receiving_decide", updated_at: ago(7), link: "/transfers" },
  ],
  counts: { transfer_offers: 2, swap_offers: 1, total: 3 },
};

const FEED_ROWS = [
  { id: "feed-9447-1", type: "auction_won", team_name: "Hold Nordvind", team_id: "team-9447-a", rider_name: "Jonas Prøve", rider_id: null, amount: 410000, meta: {}, created_at: ago(1) },
  { id: "feed-9447-2", type: "transfer_accepted", team_name: "Hold Fjeldby", team_id: "team-9447-b", rider_name: "Emil Eksempel", rider_id: null, amount: 275000, meta: {}, created_at: ago(6) },
  { id: "feed-9447-3", type: "rider_listed", team_name: "Hold Havblik", team_id: "team-9447-c", rider_name: "Mads Mønster", rider_id: null, amount: 0, meta: {}, created_at: ago(28) },
  { id: "feed-9447-4", type: "race_results_approved", team_name: null, team_id: null, rider_name: null, rider_id: null, amount: 0, meta: { race_name: "Prøveløbet" }, created_at: ago(52) },
  { id: "feed-9447-5", type: "season_started", team_name: null, team_id: null, rider_name: null, rider_id: null, amount: 0, meta: { season_number: 3 }, created_at: ago(140) },
];

function fulfillJson(route: Route, body: unknown, extraHeaders: Record<string, string> = {}) {
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { ...corsHeaders(route.request()), ...extraHeaders },
    body: JSON.stringify(body),
  });
}

async function installSampleData(page: Page) {
  const rows = NOTIFICATION_ROWS.map((item) => ({ ...item }));
  await page.route("**/rest/v1/notifications**", (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    // "Markér læst" huskes, så en stille genindlæsning ikke gør beskederne ulæste igen.
    if (request.method() === "PATCH") {
      const ids = new URL(request.url()).searchParams.get("id") ?? "";
      for (const item of rows) if (!ids || ids.includes(item.id)) item.is_read = true;
    }
    return fulfillJson(route, request.method() === "GET" ? rows : [], {
      "Content-Range": `0-${rows.length - 1}/${rows.length}`,
    });
  });
  await page.route(
    (url) => url.pathname.endsWith("/rest/v1/races") && url.searchParams.get("select") === "id,squad",
    (route: Route) => fulfillJson(route, [{ id: U23_RACE_ID, squad: "u23" }]),
  );
  await page.route("**/rest/v1/activity_feed**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return fulfillJson(route, FEED_ROWS);
  });
  await page.route("**/api/inbox/pending**", (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(route.request()) });
    return fulfillJson(route, PENDING);
  });
}

type Shot = { width: number; height: number; label: string; mobile: boolean };

async function shoot({ width, height, label, mobile }: Shot) {
  // PW_CHROMIUM_PATH: valgfri sti til en allerede installeret Chromium (cloud-sessioner).
  const browser = await chromium.launch({
    args: ["--font-render-hinting=none"],
    executablePath: process.env.PW_CHROMIUM_PATH || undefined,
  });
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: "light",
  });
  const page = await context.newPage();
  await installNetworkMocks(page);
  installMessagesMocks(page);
  await installSampleData(page);
  await stabilizePage(page);
  await installPushFake(page, { permission: "default" });
  await login(page);

  const snap = async (name: string) => {
    await page.waitForTimeout(500); // skrifttyper og maling falder til ro
    await page.screenshot({ path: resolve(OUT, `${PHASE}-${label}-${name}.png`) });
  };
  // Hele listen på ét billede: skærmen gøres høj nok, så bundmenuen står nederst.
  const tall = (h: number) => page.setViewportSize({ width, height: h });

  // 1. Mine: det første skærmbillede, som siden åbner på.
  await page.goto("/notifications");
  await page.getByText("Du er blevet overbudt").first().waitFor();
  await snap("mine");

  // 2. Mine: hele listen med den samlede linje foldet ud.
  await page.getByText("Nyt bud på din auktion").first().click();
  await tall(mobile ? await page.evaluate(() => document.documentElement.scrollHeight) : 1280);
  await snap("mine-hele-listen");

  // 3. Mine: filteret sat til én kategori.
  await tall(height);
  await page.getByLabel("Filtrér notifikationer").selectOption("board");
  await snap("mine-filter");

  // 3b. Mine: tom tilstand (alt læst, filteret står på Ulæste).
  await page.getByRole("button", { name: "Marker alle læst" }).click();
  await page.getByLabel("Filtrér notifikationer").selectOption("unread");
  await page.getByText("Ingen ulæste notifikationer").waitFor();
  await snap("mine-tom");

  // 4. Bekræftelsen bag "Slet læste" (findes kun EFTER).
  if (PHASE === "after") {
    await page.goto("/notifications");
    await page.getByRole("button", { name: "Slet læste" }).click();
    await page.getByRole("dialog").waitFor();
    await snap("slet-laeste-bekraeft");
    await page.keyboard.press("Escape");
  }

  // 5. Skal handles.
  await page.goto("/notifications?tab=skal_handles");
  await page.getByText("Emil Eksempel").first().waitFor();
  await snap("skal-handles");

  // 6. Ligaen.
  await page.goto("/notifications?tab=ligaen");
  await page.getByText("Jonas Prøve").first().waitFor();
  await snap("ligaen");

  // 7. Beskeder med sentence case slået til (beta-kontakten sentence_case_8725),
  //    så de små labels kan ses uden versaler.
  await page.goto("/notifications?tab=messages");
  await page.getByText("Regression VC").first().waitFor();
  await page.evaluate(() => document.documentElement.setAttribute("data-sentence-case", ""));
  await snap("beskeder-sentence-case");

  await browser.close();
}

const LANGS = ["en", "da", "es", "fr", "nl"] as const;
const WIDTHS = [320, 360, 390] as const;

/** Rammens første række på telefon: filter og "Slå push til" ved 320/360/390 på fem sprog. */
async function measure() {
  const browser = await chromium.launch({
    args: ["--font-render-hinting=none"],
    executablePath: process.env.PW_CHROMIUM_PATH || undefined,
  });
  const rows: Record<string, unknown>[] = [];
  for (const width of WIDTHS) {
    for (const lang of LANGS) {
      const context = await browser.newContext({
        baseURL: BASE, viewport: { width, height: 740 }, deviceScaleFactor: 2,
        isMobile: true, hasTouch: true, colorScheme: "light",
      });
      const page = await context.newPage();
      await installNetworkMocks(page);
      installMessagesMocks(page);
      await installSampleData(page);
      await stabilizePage(page);
      // Efter stabilizePage (som låser DA): sproget skiftes først efter login.
      await page.addInitScript(() => {
        const lang = window.localStorage.getItem("cz.shotLang");
        if (lang) window.localStorage.setItem("cz_lang", lang);
      });
      await installPushFake(page, { permission: "default" });
      await login(page);
      await page.evaluate((l) => window.localStorage.setItem("cz.shotLang", l), lang);
      await page.goto("/notifications");
      const button = page.getByTestId("push-inbox-enable-mobile");
      await button.waitFor();
      await page.waitForTimeout(400);
      const m = await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="push-inbox-enable-mobile"]') as HTMLElement;
        const bar = document.querySelector('[data-testid="table-title-bar"]') as HTMLElement;
        const row = bar.parentElement as HTMLElement;
        const select = bar.querySelector("select") as HTMLSelectElement | null;
        const label = select?.parentElement as HTMLElement | null;
        const r = (el: Element | null) => {
          const b = el?.getBoundingClientRect();
          return b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right) } : null;
        };
        // Afkortet filtertekst: et barn med tekst, der er bredere end sin boks.
        const clipped = Array.from(bar.querySelectorAll("*")).some(
          (el) => (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1 && (el as HTMLElement).innerText?.trim(),
        );
        return {
          buttonText: btn.innerText.trim(), button: r(btn), bar: r(bar), row: r(row), filterLabel: r(label),
          selected: select?.selectedOptions?.[0]?.text ?? null,
          overlap: (label?.getBoundingClientRect().right ?? 0) > btn.getBoundingClientRect().left,
          clipped, oneLine: Math.abs(btn.getBoundingClientRect().top - bar.getBoundingClientRect().top) < 30,
          pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      rows.push({ width, lang, ...m });
      const box = await page.getByTestId("table-title-bar").first().locator("xpath=..").boundingBox();
      if (box) {
        await page.screenshot({
          path: resolve(OUT, `maal-${width}-${lang}.png`),
          clip: { x: 0, y: Math.max(0, box.y - 120), width, height: box.height + 200 },
        });
      }
      await context.close();
    }
  }
  await browser.close();
  console.log(JSON.stringify(rows, null, 1));
}

/** Mine og bekræftelsen på 1440 og 390 i lys og mørk. Lys har samme filnavn som i "after". */
async function themes() {
  const browser = await chromium.launch({
    args: ["--font-render-hinting=none"],
    executablePath: process.env.PW_CHROMIUM_PATH || undefined,
  });
  for (const { width, height, label, mobile } of [
    { width: 1440, height: 900, label: "computer-1440", mobile: false },
    { width: 390, height: 844, label: "telefon-390", mobile: true },
  ]) {
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({
        baseURL: BASE, viewport: { width, height }, deviceScaleFactor: 2,
        isMobile: mobile, hasTouch: mobile, colorScheme: theme,
      });
      const page = await context.newPage();
      await installNetworkMocks(page);
      installMessagesMocks(page);
      await installSampleData(page);
      await stabilizePage(page);
      await page.addInitScript((value) => window.localStorage.setItem("cz-theme", value), theme);
      await installPushFake(page, { permission: "default" });
      await login(page);
      const suffix = theme === "dark" ? "-moerk" : "";
      await page.goto("/notifications");
      await page.getByText("Du er blevet overbudt").first().waitFor();
      await page.getByRole("button", { name: "Slå push til" }).filter({ visible: true }).waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({ path: resolve(OUT, `after-${label}-mine${suffix}.png`) });
      await page.getByRole("button", { name: "Slet læste" }).click();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({ path: resolve(OUT, `after-${label}-slet-laeste-bekraeft${suffix}.png`) });
      await context.close();
    }
  }
  await browser.close();
  console.log(`skrev lys og mørk til ${OUT}`);
}

if (MODE === "maal") {
  await measure();
} else if (MODE === "temaer") {
  await themes();
} else {
  await shoot({ width: 1440, height: 900, label: "computer-1440", mobile: false });
  await shoot({ width: 390, height: 844, label: "telefon-390", mobile: true });
  console.log(`skrev ${PHASE}-billeder til ${OUT}`);
}
