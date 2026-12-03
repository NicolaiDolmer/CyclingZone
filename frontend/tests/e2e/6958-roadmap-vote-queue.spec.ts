import type { Page, Locator } from "@playwright/test";
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, json, corsHeaders, evidenceShotPath } from "./fixtures.js";

const items = Array.from({ length: 42 }, (_, i) => ({
  id: `queue-${i}`, engine: i % 2 ? "races" : "market",
  title_da: `Idé til kø ${i + 1}`, title_en: `Queue idea ${i + 1}`,
  status: "active", approved: true, sort_order: i,
  created_at: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
}));
const votes = items.map((item, i) => ({ item_id: item.id, votes: i < 37 ? 4 : 16 }));
const category = "Kategori";
const date = "Tilføjet";
const rows = (page: Page) => page.getByTestId("roadmap-vote-queue").locator(":scope > li");
const row = (page: Page, i: number) => page.locator(`#roadmap-row-queue-${i}`);
const ids = (page: Page) => rows(page).evaluateAll((nodes) => nodes.map((node) => node.id));
const idea = (scope: Locator, n: string) => scope.getByRole("radiogroup", { name: "God idé?" }).getByRole("radio", { name: n, exact: true });
const important = (scope: Locator, n: string) => scope.getByRole("radiogroup", { name: "Vigtigt for dig?" }).getByRole("radio", { name: n, exact: true });

async function expand(scope: Locator) {
  const button = scope.locator("[data-idea-toggle]");
  if (await button.isVisible() && (await button.getAttribute("aria-expanded")) !== "true") await button.click();
}

async function setup(page: Page, url = "/roadmap?tab=vote") {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await page.addInitScript(() => {
    localStorage.setItem("cz_roadmap_only_unrated", "1");
    localStorage.setItem("cz-theme", "system");
  });
  await page.route("**/rest/v1/roadmap_items*", (route) => json(route, items));
  await page.route("**/rest/v1/rpc/roadmap_vote_counts*", (route) => json(route, votes));
  let shouldFail = false;
  const posts: Record<string, unknown>[] = [];
  const stored = new Map<string, Record<string, unknown>>();
  await page.route("**/rest/v1/roadmap_votes*", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders(request) });
    if (request.method() !== "POST") return json(route, [...stored.values()]);
    const body = request.postDataJSON() as Record<string, unknown>;
    posts.push(body);
    if (shouldFail) return json(route, { message: "Synthetic save failure" }, 400);
    stored.set(String(body.item_id), body);
    return json(route, []);
  });
  await login(page);
  await page.goto(url);
  await expect(rows(page)).toHaveCount(10);
  return { fail: (value: boolean) => { shouldFail = value; }, posts };
}

test("10/20/30, gemte svar fylder nedefra, fejl beholder kladde og rækkefølge", async ({ page }) => {
  const { fail, posts } = await setup(page);
  await expect(row(page, 36)).toBeVisible();
  await expect(row(page, 41)).toHaveCount(0);
  const original = await ids(page);
  const first = rows(page).first();
  await expand(first);
  await idea(first, "4").click();
  expect(await ids(page)).toEqual(original);
  expect(posts).toHaveLength(0);
  fail(true);
  const score = important(first, "6");
  await score.focus();
  await score.press("Enter");
  await expect(first.getByText("Din stemme blev ikke gemt. Prøv igen.")).toBeVisible();
  await expect(idea(first, "4")).toBeChecked();
  await expect(score).toBeChecked();
  await expect(score).toBeFocused();
  expect(await ids(page)).toEqual(original);
  fail(false);
  await score.evaluate((element: HTMLButtonElement) => { element.click(); element.click(); });
  await expect(page.getByRole("status").filter({ hasText: "Gemt:" })).toBeVisible();
  expect((await ids(page)).slice(0, 9)).toEqual(original.slice(1));
  expect(await ids(page)).not.toContain(original[0]);
  await expect(rows(page)).toHaveCount(10);
  expect(posts).toHaveLength(2);
  const nextFocus = rows(page).first();
  const nextToggle = nextFocus.locator("[data-idea-toggle]");
  await expect(await nextToggle.isVisible() ? nextToggle : nextFocus).toBeFocused();
  if (await nextToggle.isVisible()) await expect(nextToggle).toHaveAttribute("aria-expanded", "false");

  const next = await ids(page);
  await expand(rows(page).first());
  await rows(page).first().getByRole("button", { name: "Ved ikke" }).click();
  await expect.poll(async () => (await ids(page)).slice(0, 9)).toEqual(next.slice(1));
  await expect(rows(page)).toHaveCount(10);
  await page.getByRole("button", { name: "Vis op til 20" }).click();
  await expect(rows(page)).toHaveCount(20);
  await page.getByRole("button", { name: "Vis op til 30" }).click();
  await expect(rows(page)).toHaveCount(30);
  await page.getByRole("button", { name: "Næste idéer" }).click();
  await expect(rows(page)).toHaveCount(5);
  await page.getByRole("button", { name: /Vis idéer med 10 stemmer/ }).click();
  await expect(rows(page)).toHaveCount(5);
  await expect(row(page, 41)).toBeVisible();
  await page.getByLabel("Sortér idéer").selectOption("newest");
  expect((await ids(page))[0]).toBe("roadmap-row-queue-41");
  const search = page.getByRole("searchbox");
  if (!(await search.isVisible())) await page.getByRole("button", { name: "Søg i roadmappet" }).click();
  await search.fill("Idé til kø 37");
  await page.getByRole("button", { name: /Idé til kø 37/ }).click();
  await expect(page.locator(`#${original[0]}`)).toBeVisible();
  await expect(rows(page)).toHaveCount(10);
  await page.reload();
  await expect(rows(page)).toHaveCount(10);
  expect(await ids(page)).not.toContain(original[0]);
  expect(await ids(page)).not.toContain(next[0]);
});

test("delt link kan afsløre et punkt uden for stemmekøen inden for loftet", async ({ page }) => {
  await setup(page, "/roadmap?tab=vote&idea=queue-0");
  await expect(row(page, 0)).toBeVisible();
  await expect(rows(page)).toHaveCount(10);
  const search = page.getByRole("searchbox");
  if (!(await search.isVisible())) await page.getByRole("button", { name: "Søg i roadmappet" }).click();
  await search.fill("Idé til kø 42");
  await page.getByRole("button", { name: /Idé til kø 42/ }).click();
  await expect(row(page, 41)).toBeVisible();
  await expect(rows(page)).toHaveCount(10);
});

test("samme data på telefon og desktop i lyst og mørkt tema", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Same screenshot fixtures run once");
  await setup(page);
  for (const [width, height] of [[390, 844], [1440, 900], [375, 667]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveJSProperty("scrollLeft", 0);
      if (colorScheme === "dark") await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      else await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({ path: evidenceShotPath(`pr-screens/6958/vote-${width}x${height}-${colorScheme}.png`) });
    }
  }
  const metrics = await rows(page).evaluateAll((nodes) => {
    const first = nodes[0]?.getBoundingClientRect();
    const header = [...document.querySelectorAll("h1")].find((node) => node.textContent === "Roadmap")?.closest("header")?.getBoundingClientRect();
    const nav = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cz-mobile-nav-offset")) || 0;
    return { gapBelowHeading: first && header ? first.top - header.bottom : null, completeRows: nodes.filter((node) => node.getBoundingClientRect().bottom <= innerHeight - nav).length, overflow: document.documentElement.scrollWidth - innerWidth };
  });
  console.log("375x667 density", metrics);
  await testInfo.attach("375x667 density", { body: JSON.stringify(metrics), contentType: "application/json" });
  expect(metrics.overflow).toBeLessThanOrEqual(0);
  expect(metrics.gapBelowHeading).not.toBeNull();
  expect(metrics.gapBelowHeading).toBeLessThanOrEqual(130);
  expect(metrics.completeRows).toBeGreaterThanOrEqual(6);
  const a = rows(page).nth(0);
  const b = rows(page).nth(1);
  await expect(a.locator("[data-idea-toggle]")).toHaveAttribute("aria-expanded", "false");
  await expand(a);
  await expect(idea(a, "4")).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: evidenceShotPath(`pr-screens/6958/vote-375x667-${colorScheme}-expanded.png`) });
  }
  const box = await idea(a, "4").boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
  await expand(b);
  await expect(a.locator("[data-idea-toggle]")).toHaveAttribute("aria-expanded", "false");
  await expect(idea(b, "4")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText(category, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(date, { exact: true }).first()).toBeVisible();
});

test("grovere berøring i landskabsformat har 44×44 stemmeknapper", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "Coarse Chromium context");
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, baseURL: String(testInfo.project.use.baseURL) });
  const page = await context.newPage();
  try {
    await setup(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const first = rows(page).first();
    await expand(first);
    for (const target of [idea(first, "4"), first.getByRole("button", { name: "Ved ikke" })]) {
      const box = await target.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
  } finally { await context.close(); }
});

test("verified queue ballot can be replayed by the isolated contribution fixture", async ({ page }, testInfo) => {
  const { posts } = await setup(page);
  const first = rows(page).first();
  await expect(first).toHaveAttribute("id", "roadmap-row-queue-36");
  await expand(first);
  await idea(first, "4").click();
  await important(first, "6").click();
  await expect(page.getByRole("status").filter({ hasText: "Gemt:" })).toBeVisible();
  expect(posts).toHaveLength(1);
  const { TEST_USER } = await import("./fixtures.js");
  expect(posts[0]).toMatchObject({ item_id: "queue-36", user_id: TEST_USER.id, idea_score: 4, importance_score: 6 });
  // The private fixture adapter translates only the synthetic actor. The client
  // timestamp is deliberately never carried into the trusted evidence record.
  const evidence = { actor: "queue-test-manager", item: posts[0].item_id, idea_score: posts[0].idea_score,
    importance_score: posts[0].importance_score };
  await testInfo.attach("queue-ballot.json", { body: Buffer.from(JSON.stringify(evidence)), contentType: "application/json" });
  await page.getByRole("button", { name: "Vis op til 20" }).click();
  await expect(rows(page)).toHaveCount(20);
  await page.getByRole("button", { name: "Vis op til 30" }).click();
  await expect(rows(page)).toHaveCount(30);
  const categoryFilter = page.locator("select").filter({ has: page.locator("option[value='races']") });
  await categoryFilter.selectOption("races");
  await expect(rows(page)).toHaveCount(10);
  for (const id of await ids(page)) expect(Number(id.split("-").at(-1)) % 2).toBe(1);
});
