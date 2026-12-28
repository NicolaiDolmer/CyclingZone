import type { Locator, Page, Route } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { corsHeaders, installNetworkMocks, json, login, stabilizePage } from "./fixtures.js";
import { PLANNING_PREVIEW_TODAY, PLANNING_SEASON_SEED, planningSelectionSeed } from "../../src/preview/planningWorkbenchMock.ts";

// #8419: hurtige klik på uge- og etapepilen ramte linjen bagved. Pilene flyttede sig, når teksten ved siden af skiftede
// bredde, og en slukket pil lod klikket gå igennem.
const isPhone = () => test.info().project.name.startsWith("mobile");
const widths = () => (isPhone() ? [360, 393, 412] : [1024, 1280]);
const LANGS = ["da", "en", "es", "fr", "nl"];

async function open(page: Page, path: string, lang = "da") {
  const answer = (pattern: string, body: (url: URL) => unknown) => page.route(pattern, (route: Route) =>
    route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: corsHeaders(route.request()) }) : json(route, body(new URL(route.request().url()))));
  await answer("**/api/feature-flags**", () => ({ flags: { planning_workbench: true, planning_v2_default_8419: true } }));
  await answer("**/api/races/selection/season**", () => PLANNING_SEASON_SEED);
  await answer("**/api/races/*/selection", (url) => planningSelectionSeed(url.pathname.split("/").at(-2)!));
  // 21 etaper: teksten bliver bredere fra "9 af 21" til "10 af 21".
  await answer("**/rest/v1/race_stage_profiles**", () => Array.from({ length: 21 }, (_, i) => ({
    race_id: "wb-preview", stage_number: i + 1, profile_type: i % 3 ? "mountain" : "flat", distance_km: 100 + i * 7.3, elevation_gain_m: 300 + i * 217,
  })));
  await page.clock.setFixedTime(new Date(`${PLANNING_PREVIEW_TODAY}T08:30:00Z`));
  await login(page);
  await page.addInitScript((l) => { localStorage.setItem("cz_lang", l); sessionStorage.setItem("e2e_lang", l); }, lang);
  await page.goto(path);
}

/** Pilenes plads i rækken, i hele pixels. */
const places = (row: Locator) => row.evaluate((el) => {
  const base = el.getBoundingClientRect();
  return [...el.querySelectorAll("button[aria-label]")].filter((b) => b.querySelector("svg")).map((b) => {
    const r = b.getBoundingClientRect();
    return `${Math.round(r.x - base.x)},${Math.round(r.y - base.y)}`;
  }).join(" ") + ` højde ${Math.round(base.height)}`;
});

/** Klikker flere gange samme sted og svarer med de klik, der ramte noget andet end pilen. */
async function clicksBehind(page: Page, arrow: Locator, times: number) {
  await arrow.scrollIntoViewIfNeeded();
  const box = (await arrow.boundingBox())!;
  await page.evaluate(() => {
    const w = window as unknown as { behind: string[] };
    w.behind = [];
    document.addEventListener("click", (e) => { const t = e.target as Element; if (!t.closest("button")) w.behind.push(t.tagName); }, true);
  });
  for (let i = 0; i < times; i++) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return page.evaluate(() => (window as unknown as { behind: string[] }).behind);
}

const openProfile = async (page: Page, lang?: string) => {
  await open(page, isPhone() ? "/planning/workbench?show=list" : "/planning/workbench?race=wb-preview", lang);
  if (isPhone()) await page.getByTestId("planning-race-row").filter({ hasText: "Tour de Preview" }).click();
  const line = page.getByTestId("planning-stage-line").locator("visible=true").first();
  await expect(line).toBeVisible();
  return line;
};

test.beforeEach(async ({ page }) => {
  await installNetworkMocks(page);
  await stabilizePage(page);
});

test("ugepilen: hurtige klik samme sted rammer aldrig linjen bagved", async ({ page }) => {
  await open(page, "/planning/workbench?race=wb-preview&show=week");
  const head = page.getByTestId("planning-week-board").locator("header");
  await expect(head).toBeVisible();
  const next = head.getByRole("button", { name: "Næste uge" });
  const prev = head.getByRole("button", { name: "Forrige uge" });
  expect(await clicksBehind(page, next, 6)).toEqual([]);
  await expect(next).toBeDisabled();
  expect(await clicksBehind(page, prev, 6)).toEqual([]);
  await expect(prev).toBeDisabled(); // alle uger er nået, uden at musen er flyttet
});

test("etapepilen: hurtige klik samme sted rammer aldrig linjen bagved", async ({ page }) => {
  const line = await openProfile(page);
  const next = line.getByRole("button", { name: "Næste etape" });
  const prev = line.getByRole("button", { name: "Forrige etape" });
  expect(await clicksBehind(page, next, 24)).toEqual([]);
  await expect(next).toBeDisabled();
  await expect(line).toContainText("Etape 21 af 21");
  expect(await clicksBehind(page, prev, 24)).toEqual([]);
  await expect(prev).toBeDisabled();
  await expect(line).toContainText("Etape 1 af 21");
});

for (const lang of LANGS) {
  test(`ugepilene står stille i alle årets uger (${lang})`, async ({ page }) => {
    await open(page, "/planning/workbench?race=wb-preview&show=week", lang);
    const head = page.getByTestId("planning-week-board").locator("header");
    await expect(head).toBeVisible();
    for (const width of widths()) {
      await page.setViewportSize({ width, height: 900 });
      // Prøvedata har tre uger; her skrives årets 53 uger ind i den samme tekst.
      const seen = await head.evaluate((el, l) => {
        const text = el.querySelector("b")!;
        const [week, dates] = [text.childNodes[0], text.querySelector("span:last-child")!];
        const word = week.textContent!;
        const day = (time: number) => new Intl.DateTimeFormat(l, { day: "numeric", month: "short", timeZone: "UTC" }).format(time);
        const found = new Set<string>();
        for (let i = 0; i < 53; i++) {
          const monday = Date.UTC(2026, 0, 5 + i * 7);
          week.textContent = word.replace(/\d+/, String(i + 1));
          dates.textContent = `${day(monday)} - ${day(monday + 6 * 864e5)}`;
          const base = el.getBoundingClientRect();
          found.add([...el.querySelectorAll("button")].map((b) => { const r = b.getBoundingClientRect(); return `${Math.round(r.x - base.x)},${Math.round(r.y - base.y)}`; }).join(" ") + ` højde ${Math.round(base.height)}`);
        }
        const title = el.querySelector("h2")!, words = document.createRange(); words.selectNodeContents(title);
        return { found: [...found], over: el.scrollWidth - el.clientWidth, gap: Math.round(el.querySelector("button")!.getBoundingClientRect().left - words.getBoundingClientRect().right) };
      }, lang);
      expect(seen.found, `ugen ved ${width} px`).toHaveLength(1);
      expect(seen.over, `ugens hoved ved ${width} px`).toBeLessThanOrEqual(0);
      expect(seen.gap, `overskriften går ikke ind i pilen ved ${width} px`).toBeGreaterThanOrEqual(4);
    }
  });

  test(`etapepilene står stille på alle 21 etaper (${lang})`, async ({ page }) => {
    const line = await openProfile(page, lang);
    for (const width of widths()) {
      await page.setViewportSize({ width, height: 900 });
      const arrows = line.locator("button[aria-label]:has(svg)");
      while (await arrows.first().isEnabled()) await arrows.first().click();
      const first = await places(line);
      for (let stage = 2; stage <= 21; stage++) {
        await arrows.last().click();
        expect(await places(line), `etape ${stage} ved ${width} px`).toBe(first);
      }
    }
  });
}
