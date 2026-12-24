// #9329 · Mit holds trup på den fælles tabel (TASTE P25, variant B) bag kontakten
// `table_team_9329`. Slukket er tabellen den samme som i dag, og telefonen er den samme
// i begge tilfælde (ejer 23/12).
import { expect, test } from "./e2e-base.js";
import type { Page } from "@playwright/test";
import { ABILITY_KEYS } from "../../src/lib/generated/abilityRegistry.js";
import { ASKING_PRICE, CURRENT_BID, EXPIRED, LEAVING, LEAVING_RACE, LISTED, ON_AUCTION, SQUAD, THREE_MARKS, openSquad } from "./9329-squad-table.fixture.ts";

const standard = (page: Page) => page.locator('[data-table-engine="standard"]');
const rows = (page: Page) => page.locator("main table tbody tr");
const row = (page: Page, r: { firstname: string; lastname: string }) => rows(page).filter({ has: page.getByRole("link", { name: `${r.firstname} ${r.lastname}`, exact: true }) }).first();
const headKeys = (page: Page) => standard(page).locator("thead th").evaluateAll((ths) => ths.map((th) => (th as HTMLElement).dataset.colKey));
const amount = (n: number) => n.toLocaleString("da-DK");
const ABILITIES = [...ABILITY_KEYS] as string[];
const LEADING = ["nation", "name", "rating", "best_role", "potential", "prognosis", "type", "age", "value", "salary", "contract", "badges", "popularity"];

/** Afkortet tekst eller noget, der stikker ud af sin celle. */
const clipped = (page: Page) => standard(page).locator("table").evaluate((el) => [...el.querySelectorAll("th, td")]
  .filter((cell) => cell.clientWidth > 0 && cell.scrollWidth > cell.clientWidth + 1)
  .map((cell) => cell.textContent));

async function openLanguage(page: Page, lang: string): Promise<void> {
  await page.evaluate((l) => sessionStorage.setItem("e2e_lang", l), lang);
  await page.goto("/team");
  await expect(rows(page)).toHaveCount(SQUAD.length);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await page.evaluate(() => document.fonts.ready);
}

/** 1440 px på Windows: sidens rullebjælke tager 15 px, og prøvernes browser viser den ikke. */
const WITH_SCROLLBAR = 1425;

test.describe("computer", () => {
  test.skip(({ isMobile }) => isMobile, "standardens form gælder computeren");

  test("slukket kontakt: tabellen er dagens", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: false });
    await expect(standard(page)).toHaveCount(0);
    await expect(page.getByTestId("table-columns-open")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(SQUAD.length);
    await expect(page.locator("main thead th:visible")).toHaveCount(13);
    await expect(page.locator("main tfoot")).toContainText("CZ$");
  });

  test("tændt: standardens rækkefølge med alle evner sidst, og rækkerne er 42 px, hvor der er smalt", async ({ page }) => {
    await page.setViewportSize({ width: WITH_SCROLLBAR, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await expect(standard(page)).toHaveAttribute("data-table-form", "table");
    expect(await headKeys(page)).toEqual([...LEADING, ...ABILITIES, "action"]);
    const heights = await rows(page).evaluateAll((trs) => [...new Set(trs.map((tr) => Math.round(tr.getBoundingClientRect().height * 10) / 10))]);
    expect(heights).toEqual([42]);
    // Lille tekst er kun til lange ord på es og nl; på dansk er den 14 px som i dag.
    await expect(standard(page).locator("table")).toHaveAttribute("data-two-lines", "");
    expect(await clipped(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  // Ejer 23/12: kolonner som i dag, intet skåret af. Kun evnerne må ligge bag rulningen.
  test("1440 px: alt fra Nation til Omdømme og Handling ses uden vandret rul på alle fem sprog", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: WITH_SCROLLBAR, height: 900 });
    await openSquad(page, { tableSwitch: true });
    for (const lang of ["da", "en", "es", "fr", "nl"]) {
      await openLanguage(page, lang);
      const at = await standard(page).locator("table").evaluate((el) => {
        const box = (key: string) => el.querySelector(`th[data-col-key="${key}"]`)!.getBoundingClientRect();
        const frame = el.parentElement!.getBoundingClientRect();
        return { left: frame.left, right: frame.left + el.parentElement!.clientWidth, nation: box("nation").left, reputation: box("popularity").right, action: box("action"),
          half: [...el.querySelectorAll('th[data-col-slot="abilities"]')].map((th) => th.getBoundingClientRect()).filter((b) => b.left < box("action").left - 1 && b.right > box("action").left + 1).length };
      });
      expect(at.half, `${lang}: ingen evne stikker halvt frem ved Handling`).toBe(0);
      expect(at.nation, lang).toBeGreaterThanOrEqual(at.left - 1);
      expect(at.reputation, `${lang}: Omdømme går fri af Handling`).toBeLessThanOrEqual(at.action.left + 1);
      expect(at.action.right, `${lang}: Handling er inden for rammen`).toBeLessThanOrEqual(at.right + 1);
      expect(await clipped(page), lang).toEqual([]);
      // Dér, hvor dagens tabel kan være der uden at rulle, er teksten 14 px som i dag.
      if (["da", "en", "fr"].includes(lang)) await expect(standard(page).locator("table"), lang).not.toHaveAttribute("data-two-lines", "small");
      // I dag er rækkerne 57-90 px.
      expect(await rows(page).evaluateAll((trs) => Math.max(...trs.map((tr) => tr.getBoundingClientRect().height))), lang).toBeLessThanOrEqual(52);
    }
  });

  test("tre mærker på samme rytter står hele i Status og gør ikke rækken højere", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    const line = row(page, THREE_MARKS);
    const cell = line.locator("td").nth(LEADING.indexOf("badges"));
    const marks = cell.locator("[title]");
    await expect(marks).toHaveCount(3);
    const inside = await cell.evaluate((td) => {
      const c = td.getBoundingClientRect();
      const boxes = [...td.querySelectorAll("[title]")].map((m) => m.getBoundingClientRect());
      const apart = boxes.every((a, i) => boxes.every((b, k) => k <= i || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
      return { held: boxes.every((b) => b.left >= c.left && b.right <= c.right && b.top >= c.top && b.bottom <= c.bottom), apart };
    });
    expect(inside).toEqual({ held: true, apart: true });
    expect((await line.boundingBox())!.height).toBeCloseTo(42, 0);
  });

  // Mærket er det længste i Status. Det brydes som i dag, så det ikke skubber Omdømme bag Handling.
  test("1440 px: 'Forlader holdet efter løbet' brydes i Status og skubber ingen kolonner ud på fem sprog", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: WITH_SCROLLBAR, height: 900 });
    await openSquad(page, { tableSwitch: true, leaving: true });
    for (const lang of ["da", "en", "es", "fr", "nl"]) {
      await openLanguage(page, lang);
      const mark = row(page, LEAVING).getByTestId("leaving-after-race-badge");
      await expect(mark, lang).toContainText(LEAVING_RACE);
      expect(await mark.evaluate((el) => { const m = el.getBoundingClientRect(); const c = el.closest("td")!.getBoundingClientRect(); return m.left >= c.left && m.right <= c.right && m.top >= c.top && m.bottom <= c.bottom; }), `${lang}: mærket står helt inde i Status`).toBe(true);
      const at = await standard(page).locator("table").evaluate((el) => { const box = (key: string) => el.querySelector(`th[data-col-key="${key}"]`)!.getBoundingClientRect(); return { reputation: box("popularity").right, action: box("action").left }; });
      expect(at.reputation, `${lang}: Omdømme går fri af Handling`).toBeLessThanOrEqual(at.action + 1);
      expect(await clipped(page), lang).toEqual([]);
      if (lang === "da") await expect(row(page, EXPIRED)).toContainText("Udløbet");
    }
  });

  test("1920 px: rækkerne er 33 px, og summerne står på én linje", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openSquad(page, { tableSwitch: true });
    expect(await rows(page).evaluateAll((trs) => [...new Set(trs.map((tr) => Math.round(tr.getBoundingClientRect().height)))])).toEqual([33]);
    const sums = await standard(page).locator("tfoot td [data-sum-text]").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))));
    expect(sums).toEqual([1, 1, 1]);
    // Hele px: en evne bag Handling må ikke skinne igennem i den sidste brøkdel af en pixel.
    const widths = await standard(page).locator("thead th").evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));
    for (const width of widths) expect(Math.abs(width - Math.round(width))).toBeLessThan(0.02);
  });

  test("statusmærkerne står med pris, bud og udløb, og tallene er rene", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await expect(row(page, LISTED).getByRole("link", { name: /LISTE/i })).toContainText(amount(ASKING_PRICE));
    await expect(row(page, ON_AUCTION).getByRole("link", { name: /AUK/i })).toContainText(amount(CURRENT_BID));
    await expect(row(page, SQUAD[2]).getByText("UDLØB", { exact: true })).toBeVisible();
    await expect(row(page, SQUAD[3]).getByText("UD", { exact: true })).toBeVisible();
    const dot = (await row(page, SQUAD[3]).getByTestId("squad-outgoing-dot").boundingBox())!;
    expect([dot.width, dot.height], "prikken ved navnet er synlig").toEqual([8, 8]);
    await expect(rows(page).filter({ hasText: "CZ$" })).toHaveCount(0);
  });

  test("sumlinjen har alder, værdi og løn under deres egne kolonner", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    const foot = standard(page).locator("tfoot");
    await expect(foot).toContainText(`${SQUAD.length} ryttere`);
    const sum = (key: "market_value" | "salary") => SQUAD.reduce((total, r) => total + Number(r[key]), 0);
    for (const [key, text] of [["value", `${amount(sum("market_value"))} CZ$`], ["salary", `${amount(sum("salary"))} CZ$`], ["age", " år"]] as const) {
      const cell = foot.locator("td, th").filter({ hasText: text }).last();
      const under = (await cell.boundingBox())!;
      const head = (await standard(page).locator(`th[data-col-key="${key}"]`).boundingBox())!;
      expect(Math.abs(under.x + under.width - head.x - head.width), key).toBeLessThanOrEqual(1);
    }
    // Summen følger gruppefilteret.
    await page.getByTestId("squad-group-filter").getByRole("button", { name: /^Senior/ }).click();
    await expect(foot).toContainText("5 ryttere");
  });

  test("grupperne, næste sæson og Overblik/Evner virker som i dag", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    const groups = page.getByTestId("squad-group-filter").getByRole("button");
    await expect(groups).toHaveCount(3);
    await groups.nth(0).click();
    await expect(rows(page)).toHaveCount(5);
    await groups.nth(0).click();
    await page.getByRole("button", { name: /^Næste sæson/ }).click();
    await expect(page.getByRole("link", { name: "Bonaventure Alexander Kommende" })).toBeVisible();
    expect(await clipped(page), "også et meget langt navn står helt").toEqual([]);

    await page.getByRole("button", { name: "Evner", exact: true }).click();
    await expect.poll(() => headKeys(page)).toEqual(["nation", "name", "rating", "best_role", "type", ...ABILITIES]);
    // Rulleområdet er tabellens egen ramme, og skinnen er kun der, når der er noget at rulle til.
    await expect.poll(() => standard(page).locator("table").evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth), "alle evner uden vandret rul").toBeLessThanOrEqual(1);
    await expect(standard(page).locator("[data-table-rail]")).toHaveCount(0);
    await page.getByRole("button", { name: "Overblik", exact: true }).click();
    await expect.poll(() => headKeys(page)).toEqual([...LEADING, ...ABILITIES, "action"]);
  });

  test("spillerens egen rækkefølge er den samme efter et besøg i Evner", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true, prefs: { table_column_order_team: "value,rating", table_hidden_columns_team: "salary" } });
    const own = await headKeys(page);
    expect(own.indexOf("value")).toBeLessThan(own.indexOf("rating"));
    expect(own).not.toContain("salary");
    await page.getByRole("button", { name: "Evner", exact: true }).click();
    await expect.poll(() => headKeys(page)).not.toContain("value");
    await page.getByRole("button", { name: "Overblik", exact: true }).click();
    await expect.poll(() => headKeys(page)).toEqual(own);
  });

  /** Hvor meget der kan rulles, om Omdømme kan ses helt, og hver kolonnes bredde. */
  const layout = (page: Page) => standard(page).locator("table").evaluate((el) => {
    const frame = el.parentElement!;
    const at = (key: string) => el.querySelector(`th[data-col-key="${key}"]`)!.getBoundingClientRect();
    return {
      scroll: frame.scrollWidth - frame.clientWidth,
      reputationSeen: at("popularity").right <= at("action").left + 1,
      twoLines: (el as HTMLElement).dataset.twoLines ?? null,
      widths: [...el.querySelectorAll("thead th")].map((th) => Math.round(th.getBoundingClientRect().width)),
    };
  });

  for (const width of [WITH_SCROLLBAR, 1920]) {
    test(`${width} px uden evnerne: alt kan ses, intet skal rulles, og intet hopper ved sortering`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openSquad(page, { tableSwitch: true, prefs: { table_hidden_columns_team: ABILITIES.join(",") } });
      for (const lang of ["da", "en", "es", "fr", "nl"]) {
        await openLanguage(page, lang);
        const first = await layout(page);
        expect.soft({ lang, scroll: first.scroll, seen: first.reputationSeen }).toEqual({ lang, scroll: 0, seen: true });
        await standard(page).locator('th[data-col-key="rating"] button').first().click();
        await expect(page).toHaveURL(/sort=/);
        const after = await layout(page);
        expect.soft(Math.max(...after.widths.map((w, i) => Math.abs(w - first.widths[i]))), `${lang}: spring ved sortering`).toBeLessThanOrEqual(2);
      }
    });
  }

  for (const width of [WITH_SCROLLBAR, 1920]) {
    test(`${width} px: et filter frem og tilbage får ikke tabellen til at rulle`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openSquad(page, { tableSwitch: true, prefs: { table_hidden_columns_team: ABILITIES.join(",") } });
      for (const group of ["Seniorer", "U23", "Seniorer", "U23"]) {
        const before = await rows(page).count();
        await page.getByRole("button", { name: new RegExp(`^${group}`) }).first().click();
        await expect.poll(() => rows(page).count()).not.toBe(before);
        const now = await layout(page);
        expect.soft({ group, scroll: now.scroll, seen: now.reputationSeen }).toEqual({ group, scroll: 0, seen: true });
      }
    });
  }

  /**
   * Om Omdømme kan ses helt, når layoutet er faldet til ro på den nye bredde: vinduet har bredden,
   * og kolonner, ramme og tekststørrelse er ens i tre billeder i træk (tilpasningen måler i en
   * ResizeObserver, altså efter det første). Falder det aldrig til ro, fejler prøven.
   */
  const reputationSeenAt = (page: Page, width: number) => standard(page).locator("table").evaluate(async (el, wanted) => {
    const frame = el.parentElement!;
    const at = (key: string) => el.querySelector(`th[data-col-key="${key}"]`)!.getBoundingClientRect();
    let last = "";
    let same = 0;
    for (let tries = 0; tries < 120; tries += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const reputation = at("popularity").right;
      const action = at("action").left;
      const now = [window.innerWidth, frame.clientWidth, frame.scrollWidth, reputation, action, (el as HTMLElement).dataset.twoLines].join();
      same = now === last && window.innerWidth === wanted ? same + 1 : 0;
      last = now;
      if (same === 2) return reputation <= action + 1;
    }
    throw new Error(`${wanted} px: tabellen faldt ikke til ro (${last})`);
  }, width);

  for (const lang of ["da", "es"]) {
    test(`Omdømme forsvinder ikke i enkelte bredder imellem to, hvor den kan ses (${lang})`, async ({ page }) => {
      await page.setViewportSize({ width: 1460, height: 900 });
      await openSquad(page, { tableSwitch: true });
      await openLanguage(page, lang);
      const seen: boolean[] = [];
      for (let width = 1330; width <= 1460; width += 1) {
        await page.setViewportSize({ width, height: 900 });
        seen.push(await reputationSeenAt(page, width));
      }
      const from = seen.indexOf(true);
      expect.soft(from).toBeGreaterThanOrEqual(0);
      expect.soft(seen.flatMap((ok, i) => (i > from && !ok ? [1330 + i] : [])), "bredder, hvor Omdømme er væk").toEqual([]);
    });
  }

  test("evner, spilleren har skjult i Overblik, vises alle 15 i Evner", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true, prefs: { table_hidden_columns_team: ABILITIES.join(",") } });
    expect(await headKeys(page)).toEqual([...LEADING, "action"]);
    await page.getByRole("button", { name: "Evner", exact: true }).click();
    expect((await headKeys(page)).filter((key) => ABILITIES.includes(key ?? ""))).toEqual(ABILITIES);
    await page.getByRole("button", { name: "Overblik", exact: true }).click();
    expect(await headKeys(page)).toEqual([...LEADING, "action"]);
  });

  test("Tab: det, der har fokus, ligger aldrig bag en fast kolonne eller sumlinjen", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await openSquad(page, { tableSwitch: true });
    await expect.poll(async () => (await layout(page)).scroll).toBeGreaterThan(100);
    await standard(page).locator("thead button").first().focus();
    const behind: string[] = [];
    let inTable = 0;
    for (let i = 0; i < 140; i += 1) {
      const seen = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el?.closest("[data-table-engine=standard] table")) return null;
        const r = el.getBoundingClientRect();
        const cell = el.closest("th,td");
        const free = [r.left + 3, r.left + r.width / 2, r.right - 3].every((x) => {
          const top = document.elementFromPoint(x, r.top + r.height / 2);
          return Boolean(top && (el.contains(top) || cell?.contains(top)));
        });
        return { ok: free, what: `${el.tagName} ${el.textContent?.slice(0, 30)}` };
      });
      if (!seen && inTable) break;
      if (seen) { inTable += 1; if (!seen.ok) behind.push(seen.what); }
      await page.keyboard.press("Tab");
    }
    expect(inTable).toBeGreaterThan(40);
    expect(behind).toEqual([]);
  });

  test("lille tekst bruges aldrig, når tabellen alligevel skal rulle", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await openSquad(page, { tableSwitch: true, lang: "es" });
    await expect(standard(page).locator("table")).toHaveAttribute("data-two-lines", "");
    expect((await layout(page)).scroll).toBeGreaterThan(100);
  });

  test("dansk: lidt større tal i Værdi giver mindre luft, ikke mindre tekst", async ({ page }) => {
    await page.setViewportSize({ width: WITH_SCROLLBAR - 6, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await expect(standard(page).locator("table")).toHaveAttribute("data-two-lines", "tight");
    expect((await layout(page)).reputationSeen).toBe(true);
    expect(await clipped(page)).toEqual([]);
  });

  test("spansk: lille tekst måles forfra ved Næste sæson og tilbage", async ({ page }) => {
    await page.setViewportSize({ width: WITH_SCROLLBAR, height: 900 });
    await openSquad(page, { tableSwitch: true, lang: "es" });
    const table = standard(page).locator("table");
    const seasons = page.getByRole("button", { name: /\(20\)$/ });
    const [now, next] = [seasons.nth(1), seasons.nth(2)];
    await expect(table).toHaveAttribute("data-two-lines", "small");
    const first = await layout(page);
    await next.click();
    await expect(page.getByRole("link", { name: "Bonaventure Alexander Kommende" })).toBeVisible();
    await expect(table, "navnet på 30 tegn kan ikke være der, så teksten er almindelig").toHaveAttribute("data-two-lines", "");
    await now.click();
    await expect(table).toHaveAttribute("data-two-lines", "small");
    expect(await layout(page)).toEqual(first);
  });

  test("rækken åbner rytteren, knappen åbner salget, og sorteringen står i adressen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSquad(page, { tableSwitch: true });
    await standard(page).locator('th[data-col-key="value"] button').click();
    await expect(page).toHaveURL(/sort=value/);
    await page.getByRole("button", { name: "Sælg / Auktion" }).first().click();
    await expect(page).toHaveURL(/\/team/);
    await expect(page.getByRole("tab", { name: "Transferliste" }).or(page.getByRole("button", { name: "Transferliste" })).first()).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("1920 px: evnerne ses uden at skifte visning, på alle fem sprog uden afkortet tekst", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openSquad(page, { tableSwitch: true });
    const seen = await standard(page).evaluate((el) => {
      const action = el.querySelector('th[data-col-key="action"]')!.getBoundingClientRect().left;
      return [...el.querySelectorAll('th[data-col-slot="abilities"]')].filter((th) => th.getBoundingClientRect().right <= action + 1).length;
    });
    test.info().annotations.push({ type: "evner synlige ved 1920 px", description: String(seen) });
    expect(seen).toBeGreaterThanOrEqual(5);
    for (const lang of ["en", "es", "fr", "nl"]) {
      await openLanguage(page, lang);
      expect(await clipped(page), lang).toEqual([]);
      expect(await rows(page).evaluateAll((trs) => Math.max(...trs.map((tr) => tr.getBoundingClientRect().height))), lang).toBeLessThanOrEqual(["es", "fr"].includes(lang) ? 52 : 33.1);
    }
  });
});

test("telefon 390 px: præcis den samme tabel med slukket og tændt kontakt", async ({ page, isMobile, browser }, testInfo) => {
  test.skip(!isMobile, "telefonens tabel");
  const look = async (target: Page, tableSwitch: boolean) => {
    await target.setViewportSize({ width: 390, height: 844 });
    await openSquad(target, { tableSwitch });
    await expect(standard(target)).toHaveCount(0);
    return target.locator("main").evaluate((main) => {
      const table = main.querySelector("table")!;
      const cells = [...table.querySelectorAll("th, td")].map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width), Math.round(b.height)].join("/"); });
      return { text: (main as HTMLElement).innerText.replace(/\d+t \d+m|\d+m \d+s/g, ""), cells };
    });
  };
  const off = await look(page, false);
  const context = await browser.newContext({ ...testInfo.project.use });
  const on = await look(await context.newPage(), true);
  await context.close();
  expect(on).toEqual(off);
});
