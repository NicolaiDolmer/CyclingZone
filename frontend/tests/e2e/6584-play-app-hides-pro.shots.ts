// #6584 · FØR/EFTER-billeder af skjult Pro i Play-appen.
// Ad-hoc capture-script, ikke en del af CI-suiten (testMatch fanger kun *.spec.*).
// Serverer en allerede bygget dist/ (fx fra e2e-kørslen) med sirv i processen; data er e2e-mockens seed.
//
// FØR = samme build uden appens mærke. Sådan ser Play-appen ud i dag, for på main kan den ikke
// skelnes fra nettet. Det er også sådan nettet ser ud efter PR'en. EFTER = åbnet med ?app=play.
// Ét billede pr. tilstand og bredde, før og efter side om side, højst 1200 px bredt.
// Røde rammer om det, der forsvinder i appen.
//
//   node tests/e2e/6584-play-app-hides-pro.shots.ts [outDir]
import { chromium } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import http from "node:http";
import { mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sirv from "sirv";

const __dirname = dirname(fileURLToPath(import.meta.url));
const { installNetworkMocks, TEST_USER, json } = await import(pathToFileURL(resolve(__dirname, "fixtures.js")).href);
const { installSurveyRoutes } = await import(pathToFileURL(resolve(__dirname, "../../src/preview/surveyMock.js")).href);
const { PURCHASE_PATHS } = await import(pathToFileURL(resolve(__dirname, "../../src/pwa/playApp.ts")).href);

const OUT = resolve(process.argv[2] || resolve(__dirname, "../../../pr-screens/6584"));
const DIST = resolve(__dirname, "../../dist");

interface Shot {
  key: string;
  title: string;
  path: string;
  login: boolean;
  pro?: boolean;
  /** Elementet, billedet centreres vandret om på computer. */
  focus: string;
  /** Fælles element, der står samme sted lodret i før og efter. */
  anchor?: string;
  /** Tekst på elementer, der også rammes ind (ud over købslinks og den låste knap). */
  extra?: RegExp;
  menu?: boolean;
  /** Kun et bånd under ankeret, højde i px (forsidens bund er lav og bred). */
  band?: number;
  /** Spørgeskemaets mock (#6584, bølge-review 18/12). */
  survey?: boolean;
  /** Ram også tabellens egen knap "Gemte filtre" ind (#6584, bølge-review 18/12). */
  tableSaved?: boolean;
}

const SHOTS: Shot[] = [
  { key: "menu", title: "Menuen: punktet Pro", path: "/dashboard", login: true, focus: "a[href='/pro']", menu: true },
  { key: "indstillinger-pro", title: "Indstillinger, spiller med Pro købt på nettet", path: "/profile?tab=account", login: true, pro: true, focus: "#settings-subscription", anchor: "#settings-subscription", extra: /^(Administrér abonnement|Åbner selvbetjeningsportalen)/ },
  { key: "rytterdatabase", title: "Rytterdatabasen, spiller uden Pro: gemte filtre", path: "/riders", login: true, focus: "main" },
  { key: "udvikling", title: "Rytterprofil, Udvikling, spiller uden Pro: evnehistorik", path: "/riders/rider-1?tab=development", login: true, focus: "main", anchor: "text=Udviklingslog" },
  { key: "forside", title: "Forsiden: bunden", path: "/", login: false, focus: "footer a[href='/founder-supporter']", anchor: "footer", band: 300 },
  { key: "login", title: "Login: bunden", path: "/login", login: false, focus: "#auth-password" },
  // 18/12 (bølge-review): tabellens egen knap og spørgeskemaets Pro-afsnit.
  { key: "auktioner", title: "Auktioner, spiller uden Pro: tabellens Gemte filtre", path: "/auctions", login: true, focus: "[data-testid=table-saved-open], [data-testid=table-chip-saved]", tableSaved: true },
  { key: "spoergeskema", title: "Spørgeskemaet: Pro-afsnittet og svaret om Pro", path: "/survey/2026-09-features", login: true, survey: true, focus: "main",
    anchor: "text=Hvad ville få dig til at invitere en ven med?",
    extra: /^(Pro|En belønning til os begge, for eksempel Pro i en periode|Hvad hører hjemme i Pro.*|Er der noget der ikke skal ind i Pro.*|Ville du betale for Pro.*)$/ },
];
// SHOTS_ONLY=auktioner,spoergeskema tager kun de nævnte billeder.
const ONLY = (process.env.SHOTS_ONLY ?? "").split(",").filter(Boolean);

const ANCHOR_TOP = 96;

const SIZES = [
  { name: "telefon", width: 390, height: 844, clip: 390 },
  { name: "computer", width: 1280, height: 900, clip: 574 },
];

async function frameTargets(page: Page, extra: RegExp | undefined, tableSaved = false) {
  await page.evaluate(({ paths, extra, tableSaved }) => {
    const re = extra ? new RegExp(extra) : null;
    const targets = new Set<Element>();
    for (const a of document.querySelectorAll("a[href]")) {
      const u = new URL(a.getAttribute("href") ?? "", location.href);
      if (u.origin === location.origin && paths.includes(u.pathname.replace(/\/+$/, "").toLowerCase())) targets.add(a);
    }
    for (const b of document.querySelectorAll("button")) {
      if (/^(?:Gemte filtre|Saved filters)$/.test(b.textContent?.trim() ?? "") && !(b.dataset.testid ?? "").startsWith("table-")) targets.add(b);
    }
    if (tableSaved) for (const b of document.querySelectorAll("[data-testid=table-saved-open], [data-testid=table-chip-saved]")) targets.add(b);
    if (re) for (const el of document.querySelectorAll("button, p, span, h2, legend, label")) if (re.test(el.textContent?.trim() ?? "")) targets.add(el);
    // Hele opsalgskortet på Udvikling-fanen: rammen om kortet, ikke kun linket.
    for (const a of [...targets]) {
      const section = a.closest("section");
      if (section && /\/pro\?benefit=history/.test(a.getAttribute("href") ?? "")) { targets.delete(a); targets.add(section); }
    }
    for (const t of targets) {
      const r = t.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const box = document.createElement("div");
      Object.assign(box.style, {
        position: "fixed", left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px`,
        border: "2px solid #e11d48", borderRadius: "4px", zIndex: "2147483647", pointerEvents: "none",
      });
      document.body.appendChild(box);
    }
  }, { paths: [...PURCHASE_PATHS], extra: extra?.source, tableSaved });
}

interface View { x: number }

/** FØR bestemmer udsnittet; EFTER fotograferes på præcis samme sted, så de kan sammenlignes. */
async function capture(browser: Browser, base: string, shot: Shot, size: (typeof SIZES)[number], same?: View): Promise<{ png: Buffer; view: View }> {
  const play = Boolean(same);
  const context = await browser.newContext({ baseURL: base, viewport: { width: size.width, height: size.height }, deviceScaleFactor: 1, locale: "da-DK", isMobile: size.width < 768, hasTouch: size.width < 768 });
  const page = await context.newPage();
  await installNetworkMocks(page);
  if (shot.survey) await installSurveyRoutes(page);
  if (shot.pro) {
    await page.route("**/rest/v1/subscriptions**", (route) =>
      json(route, { status: "active", current_period_end: "2099-01-01T00:00:00.000Z", is_founder: false, last_event_at: "2026-12-01T00:00:00.000Z" }));
  }
  await page.addInitScript(() => {
    window.localStorage.setItem("cz_lang", "da");
    window.localStorage.setItem("cz_consent_v1", JSON.stringify({
      version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00.000Z",
    }));
  });
  // Appen åbner på sin startadresse med mærket; resten af besøget sker uden det.
  if (play) await page.goto("/login?app=play");
  if (shot.login) {
    await page.goto("/login");
    await page.getByPlaceholder("din@email.dk").fill(TEST_USER.email);
    await page.locator("#auth-password").fill("playwright-password");
    await page.getByRole("button", { name: "Log ind" }).click();
    await page.waitForURL(/\/dashboard$/);
  }
  await page.goto(shot.path);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(600);
  if (shot.menu) {
    if (size.width < 768) {
      await page.getByRole("button", { name: /^Åbn menu/ }).click();
      await page.waitForTimeout(300);
    }
    // Kontodelen af menuen står nederst: rul menuen helt ned i begge tilstande.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll("aside, aside *")) {
        if (el.scrollHeight > el.clientHeight + 4) el.scrollTop = el.scrollHeight;
      }
    });
  }
  // Lodret: et fælles element står samme sted i før og efter.
  if (shot.anchor) {
    await page.evaluate(({ sel, top }) => {
      // Luft under siden, så en kortere side (efter) kan rulles lige så langt som før.
      document.body.style.paddingBottom = "2000px";
      const text = sel.slice(5);
      const el = sel.startsWith("text=")
        ? [...document.querySelectorAll("main h2, main h3")].find((h) => h.textContent?.includes(text))
          ?? [...document.querySelectorAll("main legend, main label, main p, main span")].find((h) => h.textContent?.trim().startsWith(text))
        : document.querySelector(sel);
      if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - top);
    }, { sel: shot.anchor, top: ANCHOR_TOP });
    // Forsiden viser sine afsnit, når de ruller ind: giv dem tid til at komme frem.
    await page.waitForTimeout(500);
  }
  let view: View;
  if (same) {
    view = same;
  } else {
    await frameTargets(page, shot.extra, shot.tableSaved);
    const focus = page.locator(shot.focus).first();
    const box = (await focus.count()) ? await focus.boundingBox() : null;
    // "main": venstrestillet ved indholdets start; ellers centreret om elementet.
    const want = box ? (shot.focus === "main" ? box.x : box.x + box.width / 2 - size.clip / 2) : 0;
    const x = size.clip >= size.width ? 0 : Math.max(0, Math.min(size.width - size.clip, Math.round(want)));
    view = { x };
  }
  await page.waitForTimeout(150);
  const y = shot.band ? ANCHOR_TOP - 24 : 0;
  const png = await page.screenshot({ clip: { x: view.x, y, width: size.clip, height: shot.band ?? size.height } });
  await context.close();
  return { png, view };
}

/** Før og efter side om side med overskrift, som ét billede. */
async function compose(browser: Browser, title: string, before: Buffer, after: Buffer, width: number, file: string) {
  const page = await browser.newPage({ viewport: { width: (width + 2) * 2 + 48, height: 400 }, deviceScaleFactor: 1 });
  const img = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;
  await page.setContent(`<!doctype html><html><body style="margin:0;padding:12px 16px 16px;background:#f3f1ec;font:14px system-ui,sans-serif;color:#1b1f2a">
    <div style="font-weight:600;margin-bottom:8px">${title}</div>
    <div style="display:flex;gap:16px">
      <figure style="margin:0"><figcaption style="margin-bottom:6px">Før: nettet, og Play-appen i dag</figcaption><img src="${img(before)}" style="display:block;border:1px solid #c9c4b8"></figure>
      <figure style="margin:0"><figcaption style="margin-bottom:6px">Efter: Play-appen</figcaption><img src="${img(after)}" style="display:block;border:1px solid #c9c4b8"></figure>
    </div></body></html>`);
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}

async function main() {
  if (!existsSync(DIST)) throw new Error(`Ingen dist/ i ${DIST}. Byg foerst (fx via e2e-koerslen).`);
  mkdirSync(OUT, { recursive: true });
  const handler = sirv(DIST, { single: true, etag: true, dev: true });
  const server = http.createServer((req, res) => handler(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser = await chromium.launch();
  try {
    for (const shot of SHOTS.filter((s) => !ONLY.length || ONLY.includes(s.key))) {
      for (const size of SIZES) {
        const before = await capture(browser, base, shot, size);
        const after = await capture(browser, base, shot, size, before.view);
        const file = resolve(OUT, `${shot.key}-${size.name}.png`);
        await compose(browser, `${shot.title} (${size.name}, ${size.width} px)`, before.png, after.png, size.clip, file);
        console.log(file);
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
