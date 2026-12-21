// #6584 · Play-appen viser intet om køb af CZ Pro (ejer 16/12); nettet er uændret.
//
// Testen besøger alle ruter fra side-inventaret (4624-audit-routes.mjs) to gange i samme
// opsætning: som Play-app og som net-bruger. I appen må ingen side vise et købsord eller et
// link til en købsside, og en købsside må aldrig blive stående. På nettet skal de samme
// købsflader stadig være der; det er testens kontrol af, at den ikke bare ser for tidligt.
//
// Appen kendes på ?app=play på den første adresse (twa-manifest.json). Resten af besøget sker
// UDEN mærket, så testen også viser, at fanen husker appen ved hvert sideskift.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { ROUTES, RIDER_ID } from "./4624-audit-routes.mjs";
import { isPurchasePath } from "../../src/pwa/playApp.ts";
import { installSurveyRoutes } from "../../src/preview/surveyMock.js";

type Mode = "play" | "web";
interface Seen { url: string; links: string[]; words: string[]; savedButton: boolean }

// Tekster, der kun findes om køb af Pro (pro.json, auth.json, landing.json, profile.json).
const PURCHASE_TEXT = /CZ Pro|\bSee Pro\b|\bSe Pro\b|Founder Supporter|terms of sale|handelsbetingelse|Opgradér til|Upgrade to/i;
// Selve ordet Pro, men ikke andre spils navne eller holdniveauer.
const PRO_WORD = /\bPro\b(?! (?:Cycling|Team)\b)/;
// Den låste knap til gemte filtre (med lås) åbner et ark med "Se Pro"; uden Pro må den ikke stå
// i appen. Tabellernes egen knap "Gemte filtre" (data-testid table-*) er ikke et opsalg.
const LOCKED_CHIP = "Låst: gemte filtre";

// Sider, hvor Pro-opsalget sidder bag en fane eller en sekundær visning.
// Bølge-review 17/12: side-inventaret mangler syv rigtige sider; de står her, så alle spillets ruter besøges.
const SURVEY_PATH = "/survey/2026-09-features";
const EXTRA_PATHS = [
  `/riders/${RIDER_ID}?tab=development`, "/pro/success", "/founder-supporter",
  "/sponsors", "/board/meeting", "/planning/workbench", "/squads/u23", "/youth-races", SURVEY_PATH, "/roadmap/contributions",
];
// Tabellens "Gemte filtre"-knap: i appen uden Pro må den ikke stå og åbne et tomt ark.
const SAVED_BUTTON = "[data-testid=table-saved-open], [data-testid=table-chip-saved]";

const publicPaths = ROUTES.filter((r) => r.auth === "public").map((r) => r.path);
const protectedPaths = [...ROUTES.filter((r) => r.auth === "protected").map((r) => r.path), ...EXTRA_PATHS];

/** Ruterne i små bundter, så hvert bundt er en test med sin egen tid. */
function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => {});
  await expect(page.locator("#root")).not.toBeEmpty();
  // Abonnementet og flagene hentes efter første tegning; giv dem en runde til at lande.
  await page.waitForTimeout(300);
}

/** Hvad siden viser: links til en købsside og linjer med et købsord. */
async function scan(page: Page): Promise<Seen> {
  const { url, hrefs, text, locked, savedButton } = await page.evaluate((savedSelector) => ({
    url: location.pathname,
    hrefs: [...document.querySelectorAll("a[href]")].map((a) => {
      const u = new URL(a.getAttribute("href") ?? "", location.href);
      return u.origin === location.origin ? u.pathname + u.search : "";
    }),
    text: document.body.innerText,
    locked: [...document.querySelectorAll("button")].some((b) =>
      /^(?:Gemte filtre|Saved filters)$/.test(b.textContent?.trim() ?? "") && !(b.dataset.testid ?? "").startsWith("table-")),
    savedButton: [...document.querySelectorAll(savedSelector)].some((el) => (el as HTMLElement).offsetParent !== null),
  }), SAVED_BUTTON);
  const links = [...new Set(hrefs.filter((h) => h && isPurchasePath(h.split("?")[0])))];
  const words = text.split("\n").map((l) => l.trim()).filter((l) => PURCHASE_TEXT.test(l) || PRO_WORD.test(l));
  if (locked) words.push(LOCKED_CHIP);
  return { url, links, words: [...new Set(words)], savedButton };
}

async function visit(page: Page, path: string): Promise<Seen> {
  await page.goto(path);
  await settle(page);
  return scan(page);
}

async function start(page: Page, mode: Mode, auth: "public" | "protected"): Promise<void> {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await installSurveyRoutes(page);
  // Appen åbner på sin startadresse med mærket; derefter navigerer spilleren uden det.
  if (mode === "play") await page.goto("/login?app=play");
  if (auth === "protected") await login(page);
}

function assertPlayClean(path: string, seen: Seen): void {
  expect(isPurchasePath(seen.url), `${path} blev stående på en købsside (${seen.url})`).toBe(false);
  expect(seen.links, `${path} linker til køb i appen`).toEqual([]);
  expect(seen.words, `${path} viser købsord i appen`).toEqual([]);
  expect(seen.savedButton, `${path} viser knappen Gemte filtre uden Pro i appen`).toBe(false);
}

for (const mode of ["play", "web"] as const) {
  test.describe(`${mode === "play" ? "Play-appen" : "Nettet"}: alle ruter (#6584)`, () => {
    test(`offentlige sider som ${mode}`, async ({ page }) => {
      test.setTimeout(120_000);
      await start(page, mode, "public");
      const seen = new Map<string, Seen>();
      for (const path of publicPaths) {
        seen.set(path, await visit(page, path));
        if (path === "/") {
          // #6583: marketing redirects Play users back to the landing page.
          await expect(page.locator('footer a[href*="/guides/"]')).toHaveCount(mode === "play" ? 0 : 1);
        }
      }

      if (mode === "play") {
        for (const [path, s] of seen) assertPlayClean(path, s);
        return;
      }
      // Nettet: købssiderne står, og forsiden og login linker stadig til Founder og vilkår.
      for (const path of publicPaths) expect(seen.get(path)?.url, path).toBe(path);
      expect(seen.get("/")?.links).toEqual(expect.arrayContaining(["/founder-supporter", "/handelsbetingelser"]));
      expect(seen.get("/login")?.links).toContain("/handelsbetingelser");
      expect(seen.get("/handelsbetingelser")?.words.length).toBeGreaterThan(0);
    });

    chunks(protectedPaths, 12).forEach((paths, i) => {
      test(`sider bag login som ${mode}, bundt ${i + 1}`, async ({ page }) => {
        test.setTimeout(180_000);
        await start(page, mode, "protected");
        const seen = new Map<string, Seen>();
        for (const path of paths) seen.set(path, await visit(page, path));

        if (mode === "play") {
          for (const [path, s] of seen) assertPlayClean(path, s);
          return;
        }
        // Nettet er uændret: købssiderne står, og opsalget er der, hvor det var.
        for (const path of paths) {
          if (isPurchasePath(path)) expect(seen.get(path)?.url, path).toBe(path);
        }
        if (seen.has("/pro")) expect(seen.get("/pro")?.words.some((w) => PURCHASE_TEXT.test(w))).toBe(true);
        if (seen.has("/riders")) expect(seen.get("/riders")?.words, "låst knap til gemte filtre").toContain(LOCKED_CHIP);
        const development = `/riders/${RIDER_ID}?tab=development`;
        if (seen.has(development)) expect(seen.get(development)?.links, "opsalg af evnehistorik").toContain("/pro?benefit=history");
        if (seen.has("/dashboard")) expect(seen.get("/dashboard")?.links, "menuen linker til Pro").toContain("/pro");
        for (const table of ["/auctions", "/transfers"]) {
          if (seen.has(table)) expect(seen.get(table)?.savedButton, `${table}: Gemte filtre står på nettet`).toBe(true);
        }
        if (seen.has(SURVEY_PATH)) expect(seen.get(SURVEY_PATH)?.words, "skemaets Pro-afsnit står på nettet").toContain("Pro");
      });
    });
  });
}

const PRO_NOW = new Date("2026-12-18T12:00:00Z");

test.describe("Play-appen med Pro købt på nettet (#6584)", () => {
  test("Pro virker og står som aktivt, uden knapper til køb eller opsigelse", async ({ page, isMobile }) => {
    // AGENTS regel 16: et fast ur, så "aktivt" aldrig afhænger af dags dato. Perioden løber
    // en måned frem fra uret (kontrol 18/12).
    await page.clock.setFixedTime(PRO_NOW);
    await start(page, "play", "public");
    // Seneste route vinder i Playwright: abonnementet er aktivt resten af testen.
    await page.route("**/rest/v1/subscriptions**", (route) =>
      json(route, { status: "active", current_period_end: "2027-01-18T12:00:00.000Z", is_founder: false, last_event_at: "2026-12-01T00:00:00.000Z" }));
    await login(page);

    await page.goto("/profile?tab=account");
    await settle(page);
    await expect(page.getByText(/^(CZ Pro er aktivt på din konto\.|CZ Pro is active on your account\.)$/)).toBeVisible();
    await expect(page.getByRole("link", { name: /handelsbetingelser|terms of sale/i })).toHaveCount(0);
    expect((await scan(page)).links).toEqual([]);

    // Gemte filtre er en Pro-funktion og står i appen, uden lås og uden "Se Pro".
    await page.goto("/riders");
    await settle(page);
    const riders = await scan(page);
    expect(riders.links).toEqual([]);
    expect(riders.words.filter((w) => PURCHASE_TEXT.test(w))).toEqual([]);

    if (!isMobile) {
      await expect(page.locator("aside").first().getByRole("link", { name: "Pro", exact: true })).toHaveCount(0);
    }
  });

  test("fejler opslaget af abonnementet, kan spilleren prøve igen, uden at Pro nævnes", async ({ page }) => {
    await start(page, "play", "public");
    await page.route("**/rest/v1/subscriptions**", (route) => route.fulfill({ status: 400, json: { message: "test" } }));
    await login(page);
    for (const path of ["/riders", "/riders/rider-1?tab=development"]) {
      await page.goto(path);
      await settle(page);
      await expect(page.locator("main").getByRole("button", { name: /^(Prøv igen|Try again)$/ }).first(), path).toBeVisible();
      const seen = await scan(page);
      expect(seen.links, path).toEqual([]);
      expect(seen.words, path).toEqual([]);
    }
  });
});
