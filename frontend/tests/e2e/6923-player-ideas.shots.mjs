// #6923 — før/efter-billeder af spillernes roadmap-idéer (PR #9051).
// Ad-hoc capture-script (ikke en del af CI-suiten; testMatch fanger kun *.spec.*).
// Alt er mocket via route-interception (ingen kald mod prod, ingen skrivning).
//
//   EFTER = e2e-build af branchen, FØR = e2e-build af origin/main
//   node tests/e2e/6923-player-ideas.shots.mjs <efter-url> <før-url> <ud-mappe>
//
// Skriver raa PNG'er pr. scene og viewport plus boxes.json (røde rammer).

import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const { installNetworkMocks, login, stabilizePage, corsHeaders, TEST_USER } = await import(
  pathToFileURL(resolve(__dirname, "fixtures.js")).href
);

const AFTER = process.argv[2] || "http://127.0.0.1:4801";
const BEFORE = process.argv[3] || "http://127.0.0.1:4802";
const OUT = resolve(process.argv[4] || resolve(__dirname, "../../../pr-screens/6923"));
mkdirSync(OUT, { recursive: true });

const OLD = "2026-11-20T08:00:00Z";
let n = 0;
const item = (o) => ({
  id: `00006923-0000-4000-8000-${String(++n).padStart(12, "0")}`, engine: "club", sort_order: n * 10,
  title_da: o.title_en, approved: true, status: "active", horizon: "unscheduled", beta_since: null,
  beta_soon: false, live_soon: false, created_at: OLD, shipped_at: null, issue_ref: null, flag_key: null,
  publish_on_beta: false, category: "club", secondary_categories: [], ...o,
});
const ITEMS = [
  item({ title_en: "Pick your own team kit colours and jersey design", category: "club" }),
  item({ title_en: "Team colours on the race page", category: "races", engine: "races" }),
  item({ title_en: "Send a message to another manager straight from his team page", category: "social" }),
  item({ title_en: "Copy one day's training plan to the next days", category: "training", engine: "training" }),
  item({ title_en: "Injuries reset at the season switch", category: "development", engine: "training" }),
  item({ title_en: "A clearer board meeting before each season", category: "board" }),
  item({ status: "planned", horizon: "2026-12-15", issue_ref: 7100, title_en: "Faster pages on your phone", category: "tech" }),
];
const COMMUNITY_CARD = item({ title_en: "Rest day button for the whole squad", category: "training", engine: "training", created_at: "2026-12-01T09:00:00Z" });
ITEMS.push(COMMUNITY_CARD);

const PUBLIC_IDEAS = [{
  item_id: COMMUNITY_CARD.id, title: COMMUNITY_CARD.title_en, category: "training", submitted_at: "2026-12-01T09:00:00Z",
  explanation: "One click to give every rider a rest day before a hard block of races.", handle: "Lea Hansen",
}];
const MINE = [
  {
    id: "idea-1", title: "Show the gap to the leader in the live race", explanation: "Show the time gap to the race leader next to each of my riders while the race is running.",
    category: "races", status: "needs_author_approval", public_name: true, handle: "Test Manager", version: 2,
    reason: null, item_id: null, issue: null, date: null,
  },
  {
    id: "idea-2", title: "Rest day button for the whole squad", explanation: "One click to give every rider a rest day before a hard block of races.",
    category: "training", status: "voting", public_name: false, handle: null, version: 3,
    reason: null, item_id: COMMUNITY_CARD.id, issue: null, date: null,
  },
];
const REVIEW = [
  { id: "idea-9", version: 1, status: "received", title: "Pick a favourite race for each rider",
    explanation: "Let me mark one race per rider as his favourite, so I can plan his form around it.",
    category: "selection", submitted_at: "2026-12-03T07:40:00Z" },
  { id: "idea-1", version: 2, status: "needs_author_approval", title: MINE[0].title, explanation: MINE[0].explanation,
    category: "races", submitted_at: "2026-12-02T18:10:00Z" },
  { id: "idea-2", version: 3, status: "voting", title: MINE[1].title, explanation: MINE[1].explanation,
    category: "training", submitted_at: "2026-12-01T09:00:00Z" },
];
const NOTIFICATIONS = [{
  id: "notif-6923-revision", user_id: TEST_USER.id, type: "admin_notice", title: "Review your revised idea",
  message: MINE[0].title, related_id: "idea-1", is_read: false, created_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
  metadata: { communityIdeaAction: "review_revision", titleCode: "notif.communityIdea.revisionTitle", titleParams: {} },
}, {
  id: "notif-6923-voting", user_id: TEST_USER.id, type: "admin_notice", title: "Your idea is open for voting",
  message: MINE[1].title, related_id: COMMUNITY_CARD.id, is_read: true, created_at: new Date(Date.now() - 26 * 3600_000).toISOString(),
  metadata: { itemId: COMMUNITY_CARD.id, titleCode: "notif.communityIdea.votingTitle", titleParams: {} },
}];
// En almindelig besked, der findes paa main i dag. FOER viser kun den (main kender ikke idé-beskederne),
// EFTER viser de to nye idé-beskeder oven over den.
const OLD_NOTIFICATION = {
  id: "notif-old-auction", user_id: TEST_USER.id, type: "auction_won", title: "You won the auction",
  message: "Your bid on a rider won.", related_id: null, is_read: true, created_at: new Date(Date.now() - 50 * 3600_000).toISOString(),
  metadata: {},
};

const ok = (route, body, extra = {}) => route.fulfill({
  status: 200, contentType: "application/json", headers: { ...corsHeaders(route.request()), ...extra }, body: JSON.stringify(body),
});

async function installRoutes(page, { admin, ideaNotifs = true }) {
  const notifs = ideaNotifs ? [...NOTIFICATIONS, OLD_NOTIFICATION] : [OLD_NOTIFICATION];
  await page.route(/\/rest\/v1\/(roadmap_items|roadmap_votes|roadmap_item_scores|known_issues|known_issue_updates|known_issue_reports|known_issue_scores)(\?|$)/, (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    if (req.method() !== "GET") return route.fulfill({ status: 403, headers: corsHeaders(req), body: "{}" });
    const table = new URL(req.url()).pathname.split("/").pop();
    if (table === "roadmap_items") {
      const sel = new URL(req.url()).searchParams.get("select") || "";
      if (sel.startsWith("id, secondary") || sel.startsWith("id,secondary")) return ok(route, []);
      return ok(route, ITEMS);
    }
    if (table === "roadmap_item_scores") return ok(route, ITEMS.map((i) => ({ ...i, votes: 0, idea_avg: null, importance_avg: null })));
    return ok(route, []);
  });
  await page.route(/\/rest\/v1\/rpc\/(player_ideas|player_ideas_public|player_ideas_legacy_review|roadmap_vote_counts|roadmap_admin_stats)(\?|$)/, (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    const name = new URL(req.url()).pathname.split("/").pop();
    if (name === "player_ideas_public") return ok(route, PUBLIC_IDEAS);
    if (name === "player_ideas_legacy_review") return ok(route, []);
    if (name === "roadmap_vote_counts") return ok(route, []);
    if (name === "roadmap_admin_stats") return ok(route, [{}]);
    const { action } = JSON.parse(req.postData() || "{}");
    if (action === "gate") return ok(route, { eligible: true, admin, handle: "Test Manager" });
    if (action === "mine") return ok(route, MINE);
    if (action === "follows") return ok(route, []);
    if (action === "review") return ok(route, REVIEW);
    return ok(route, { ok: true });
  });
  await page.route(/\/api\/feature-flags(\?|$)/, (route) => ok(route, { flags: { player_ideas_6923: true } }));
  await page.route(/\/api\/me\/beta-access/, (route) => ok(route, { state: "approved" }));
  await page.route("**/rest/v1/notifications**", (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(req) });
    if (req.method() !== "GET") return ok(route, []);
    return ok(route, notifs, { "Content-Range": `0-${notifs.length - 1}/${notifs.length}` });
  });
  if (admin) {
    await page.route(/\/rest\/v1\/users/, (route) => {
      const wantsObject = (route.request().headers().accept || "").includes("vnd.pgrst.object");
      const row = { id: TEST_USER.id, role: "admin", username: "Admin", is_beta_tester: true };
      return ok(route, wantsObject ? row : [row]);
    });
    await page.route(/\/api\/admin\/feature-flags(\?|$)/, (route) => ok(route, { flags: [{ key: "player_ideas_6923", stage: "beta" }] }));
    await page.route(/\/api\/admin\/roadmap\/stats(\?|$)/, (route) => ok(route, { stats: {} }));
  }
}

async function open(browser, base, { width, height, admin = false, lang = "en", ideaNotifs = true }) {
  const isMobile = width < 500;
  const context = await browser.newContext({ baseURL: base, viewport: { width, height }, deviceScaleFactor: 2, colorScheme: "light", isMobile, hasTouch: isMobile });
  const page = await context.newPage();
  await installNetworkMocks(page);
  await installRoutes(page, { admin, ideaNotifs });
  await stabilizePage(page);
  await page.addInitScript((shotLang) => {
    if (sessionStorage.getItem("cz_shot_en") === "1") localStorage.setItem("cz_lang", shotLang);
    localStorage.setItem("cz_roadmap_last_seen", "2026-12-03T00:00:00.000Z");
  }, lang);
  await login(page);
  await page.evaluate(() => sessionStorage.setItem("cz_shot_en", "1"));
  return { context, page };
}

const rect = (loc) => loc.first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height };
}).catch(() => null);

const VIEWPORTS = [{ name: "desktop", width: 1280, height: 900 }, { name: "mobile", width: 390, height: 844 }];
const browser = await chromium.launch();
const boxes = {};
// Helsidebilleder paa mobil: den faste bundmenu ville ellers staa midt i billedet. Den flyttes til
// sidens bund, som naar man har scrollet helt ned. Kun billedteknik; appen er uaendret.
const pinFixedToBottom = (page) => page.evaluate(() => {
  document.body.style.position = "relative";
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (cs.position === "fixed" && cs.bottom === "0px" && el.getBoundingClientRect().height < 200) el.style.position = "absolute";
  }
});
const settle = (page) => page.waitForLoadState("networkidle").catch(() => {}).then(() => page.waitForTimeout(1200));

async function fillForm(page, t) {
  await page.getByRole("button", { name: t.suggest }).click();
  await page.getByLabel(t.title).fill("Team kit colours");
  await page.getByLabel(t.explanation).fill("Let me choose my team colours so riders are easy to spot in the race.");
  await page.getByLabel(t.category).selectOption("club");
  await page.getByText(t.similar).waitFor();
}
const EN = { suggest: "Suggest an idea", title: "Title in English", explanation: "Short explanation in English", category: "Category", similar: "Similar public ideas", tab: "Ideas", mine: "My ideas" };
const DA = { suggest: "Foreslå en idé", title: "Titel på engelsk", explanation: "Kort forklaring på engelsk", category: "Kategori", similar: "Lignende offentlige idéer", tab: "Idéer", mine: "Mine idéer" };

for (const vp of VIEWPORTS) {
  // ---- 1. Egen fane "Ideas": formular med lignende idéer (FØR: Vote-fanen på main, ingen fane)
  for (const [label, base] of [["foer", BEFORE], ["efter", AFTER]]) {
    const { context, page } = await open(browser, base, vp);
    await page.goto(label === "efter" ? "/roadmap?tab=ideas" : "/roadmap?tab=vote");
    await settle(page);
    if (label === "efter") {
      await fillForm(page, EN);
      boxes[`ideas-${vp.name}`] = [await rect(page.getByRole("tab", { name: EN.tab })), await rect(page.getByText(EN.similar).locator(".."))];
    }
    await pinFixedToBottom(page);
    await page.screenshot({ path: resolve(OUT, `1-ideer-fane-${vp.name}-${label}.png`), fullPage: true });
    await context.close();
  }

  // ---- 2. Vote-fanen: kompakt community-linje i stemmerækken, ingen formular over fanerne
  for (const [label, base] of [["foer", BEFORE], ["efter", AFTER]]) {
    const { context, page } = await open(browser, base, vp);
    await page.goto("/roadmap?tab=vote");
    await settle(page);
    if (label === "efter") {
      boxes[`vote-${vp.name}`] = [
        await rect(page.getByText("Player idea from Lea Hansen").locator("..").locator("..")),
        await rect(page.getByRole("tab", { name: EN.tab })),
        await rect(page.getByRole("link", { name: /Suggest it under Ideas/ })),
      ];
    }
    await pinFixedToBottom(page);
    await page.screenshot({ path: resolve(OUT, `2-stem-fane-${vp.name}-${label}.png`), fullPage: true });
    await context.close();
  }

  // ---- 3. Opfølgning: beskeden i indbakken og Mine idéer (åbnet fra beskeden)
  for (const [label, base] of [["foer", BEFORE], ["efter", AFTER]]) {
    const { context, page } = await open(browser, base, { ...vp, ideaNotifs: label === "efter" });
    await page.goto("/notifications");
    await settle(page);
    if (label === "efter") {
      boxes[`indbakke-${vp.name}`] = [
        await rect(page.getByText("Review your revised idea").locator("xpath=ancestor::*[self::a or self::button or self::li][1]")),
        await rect(page.getByText("Your idea is open for voting").locator("xpath=ancestor::*[self::a or self::button or self::li][1]")),
      ];
    }
    await page.screenshot({ path: resolve(OUT, `3a-indbakke-${vp.name}-${label}.png`) });
    await page.goto(label === "efter" ? "/roadmap?tab=ideas&myIdeas=1" : "/roadmap?tab=vote&myIdeas=1");
    await settle(page);
    if (label === "efter") {
      boxes[`mine-${vp.name}`] = [await rect(page.locator("#my-ideas"))];
    }
    await pinFixedToBottom(page);
    await page.screenshot({ path: resolve(OUT, `3b-mine-ideer-${vp.name}-${label}.png`), fullPage: true });
    await context.close();
  }

  // ---- 4. Dansk: samme fane oversat (i18n)
  for (const [label, base] of [["foer", BEFORE], ["efter", AFTER]]) {
    const { context, page } = await open(browser, base, { ...vp, lang: "da" });
    await page.goto(label === "efter" ? "/roadmap?tab=ideas" : "/roadmap?tab=vote");
    await settle(page);
    if (label === "efter") {
      await fillForm(page, DA);
      boxes[`dansk-${vp.name}`] = [await rect(page.getByRole("tab", { name: DA.tab })), await rect(page.getByText(DA.similar).locator("..").locator(".."))];
    }
    await pinFixedToBottom(page);
    await page.screenshot({ path: resolve(OUT, `4-dansk-${vp.name}-${label}.png`), fullPage: true });
    await context.close();
  }
}

// ---- 5. Admin i Growth: arkivér et offentligt spillerkort (kun desktop: admin-fladen)
for (const [label, base] of [["foer", BEFORE], ["efter", AFTER]]) {
  const { context, page } = await open(browser, base, { width: 1280, height: 900, admin: true });
  await page.goto("/admin/growth?tab=roadmap");
  await settle(page);
  await page.getByRole("button", { name: /Spilleridéer/ }).click().catch(() => {});
  await page.getByLabel("Vælg idé").selectOption("idea-2").catch(() => {});
  await page.waitForTimeout(600);
  if (label === "efter") {
    await page.getByLabel("Handling").selectOption("archive");
    await page.getByLabel("Privat begrundelse til forfatteren").fill("Covered by the new squad rest plan on the roadmap.");
    const section = page.locator('section[aria-label="Spilleridéer"]');
    boxes["growth-desktop"] = [await rect(section.locator("form"))];
  }
  await page.screenshot({ path: resolve(OUT, `5-growth-arkiv-desktop-${label}.png`), fullPage: true });
  await context.close();
}

writeFileSync(resolve(OUT, "boxes.json"), JSON.stringify(boxes, null, 2));
await browser.close();
console.log(`skrev billeder til ${OUT}`);
