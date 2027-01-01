// #8501 (ejer 25/12, D1): top 10, egne ryttere med rigtig placering og "Vis alle" i samme liste,
// ens for etapeløb og endagsløb. Alt fra kortet "Din dag" står nu ved rækkerne.
import type { Page } from "@playwright/test";
import { expect, test } from "./e2e-base.js";
import { FINISHERS, LONG, openStageResults } from "./8501-stage-list-data.ts";

const list = (page: Page) => page.locator("table[data-sort-exempt^=Loebsresultat]").first();
const ranks = (page: Page, sel: string) => list(page).locator(sel).evaluateAll((trs) => trs.map((tr) => tr.querySelector("td")?.textContent ?? ""));
const TOP = "tbody:not([data-own-rows]) tr";
const OWN = "[data-own-rows] tr:has(td)";
// Endagsløb på en bred computer (fra ca. 1168 px) har egne ryttere i "Din dag" i højre spalte. Listens egen blok prøves under grænsen.
const SIDE_COLUMN = 1168;
const belowSideColumn = async (page: Page, oneDay: boolean) => {
  if (oneDay && page.viewportSize()!.width >= SIDE_COLUMN) await page.setViewportSize({ width: 900, height: 900 });
};
const showAll = (page: Page) => page.getByRole("button", { name: /^Vis alle \d+/ });
const noOverflow = async (page: Page) => {
  // Safari måler siden for bred i under 0,1 sekund, når vinduet skifter størrelse.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await list(page).evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(1);
};

for (const oneDay of [false, true]) {
  const kind = oneDay ? "endagsløb" : "etapeløb";

  test(`${kind}: top 10, dine ryttere, udgåede med årsag, Vis alle og søgning`, async ({ page }) => {
    await belowSideColumn(page, oneDay);
    await openStageResults(page, { oneDay, mine: [3, 17, 102], mineOut: true });
    await expect(list(page).locator(OWN)).toHaveCount(4);
    expect(await ranks(page, TOP)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(await ranks(page, OWN)).toEqual(["17", "102", "DNF", "DNS"]);
    await expect(page.getByRole("rowheader", { name: "Dine ryttere" })).toBeVisible();
    await expect(page.getByText("Din dag", { exact: true })).toHaveCount(0);
    await expect(list(page).locator("[data-own-rows] [data-dnf]")).toContainText("Uden for tidsgrænsen, træt");
    await expect(list(page).locator("[data-own-rows] [data-dns]")).toContainText("Skadet, startede ikke");
    await expect(list(page).locator("[data-own-rows] [data-dns]").getByRole("button")).toHaveCount(0);
    // Hvorfor? ved egne i mål og udgåede: 3, 17, 102 og DNF.
    await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(4);
    await noOverflow(page);
    // Årsagen står på én linje på telefon og fylder højst to i den smalle tabel, og egne rækker har lige meget luft over og under navnet.
    for (const text of ["Uden for tidsgrænsen, træt", "Skadet, startede ikke"]) {
      const lines = await list(page).locator("[data-own-rows]").getByText(text, { exact: true }).filter({ visible: true }).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      });
      expect(lines, text).toBeLessThanOrEqual((await list(page).evaluate((el) => el.parentElement!.clientWidth)) < 512 ? 1 : 2);
    }
    for (const gap of await list(page).locator("[data-own-rows] tr:has(td)").evaluateAll((trs) => trs.map((tr) => {
      const row = tr.getBoundingClientRect();
      const boxes = [...tr.children[1].querySelectorAll("a, span")].map((el) => el.getBoundingClientRect()).filter((b) => b.height > 0);
      return Math.abs((Math.min(...boxes.map((b) => b.top)) - row.top) - (row.bottom - Math.max(...boxes.map((b) => b.bottom))));
    }))) expect(gap).toBeLessThanOrEqual(5);

    await expect(showAll(page)).toContainText("2 ryttere udgik · 1 rytter startede ikke");
    await showAll(page).click();
    await expect(list(page).locator(TOP)).toHaveCount(FINISHERS + 3);
    await expect(list(page).locator("[data-own-rows]")).toHaveCount(0);
    await page.getByRole("button", { name: "Skjul", exact: true }).last().click();
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await expect(showAll(page)).toBeInViewport();

    const search = page.getByRole("searchbox");
    const target = (await list(page).locator(OWN).nth(1).getByRole("link").first().textContent())!.replace(/dig$/i, "").trim();
    await search.fill(target);
    await expect.poll(() => ranks(page, "tbody tr")).toContain("102");
    expect((await ranks(page, "tbody tr")).length).toBeLessThan(10);
    await expect(showAll(page)).toHaveCount(0);
    await search.fill("");
    await page.getByRole("button", { name: "Mit hold", exact: true }).click();
    await expect.poll(() => ranks(page, "tbody tr")).toEqual(["3", "17", "102", "DNF", "DNS"]);
  });

  test(`${kind}: ingen egne ryttere giver linjen i listen`, async ({ page }) => {
    await belowSideColumn(page, oneDay);
    await openStageResults(page, { oneDay, mine: [] });
    await expect(list(page).locator("[data-own-rows]")).toContainText("Ingen af dine ryttere er med i resultatet.");
    await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(0);
  });

  test(`${kind}: alle dine i top 10 giver ingen ekstra blok`, async ({ page }) => {
    await openStageResults(page, { oneDay, mine: [2, 5] });
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await expect(list(page).locator("[data-own-rows]")).toHaveCount(0);
    await expect(showAll(page)).toBeVisible();
  });

  test(`${kind}: skjoldet skjuler hele listen og dine placeringer`, async ({ page }) => {
    await openStageResults(page, { oneDay, mine: [3, 17], mineOut: true, shield: true });
    await expect(page.locator('[data-spoiler-switch="on"]')).toBeVisible();
    await expect(page.locator("[data-race-page]")).toBeVisible();
    await expect(page.locator("[data-race-page] table[data-sort-exempt^=Loebsresultat]")).toHaveCount(0);
    await expect(showAll(page)).toHaveCount(0);
    await expect(page.locator("[data-race-page]")).not.toContainText("tidsgrænsen");
  });

  test(`${kind}: langt navn på 360 px bryder, og Hvorfor? skæres ikke af`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await openStageResults(page, { oneDay, mine: [12, 30], longName: true, mineOut: true });
    const row = list(page).locator(OWN).first();
    await expect(row).toContainText(LONG.lastname);
    await noOverflow(page);
    const why = row.getByRole("button", { name: /^Hvorfor/ });
    const box = (await why.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    await why.click();
    await expect(why).toHaveAttribute("aria-expanded", "true");
    const line = list(page).getByRole("status");
    await expect(line).not.toBeEmpty();
    const lineBox = (await line.boundingBox())!;
    expect(lineBox.x).toBeGreaterThanOrEqual(0);
    expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(360);
    await noOverflow(page);
  });
}

test("computer: top 10 og alle dine ryttere står uden lodret rul i listen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStageResults(page, { mine: [17, 34, 58, 77, 102, 120], mineOut: true });
  await expect(list(page).locator(OWN)).toHaveCount(8);
  expect(await list(page).evaluate((el) => el.parentElement!.scrollHeight - el.parentElement!.clientHeight)).toBeLessThanOrEqual(1);
});

test("telefon: hele listen kan også skjules fra toppen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { oneDay: true, mine: [17] });
  await showAll(page).click();
  await expect(list(page).locator(TOP)).toHaveCount(FINISHERS + 2);
  await page.getByRole("button", { name: "Skjul", exact: true }).first().click();
  await expect(list(page).locator(TOP)).toHaveCount(10);
  await expect(showAll(page)).toBeFocused();
});

test("telefon: Hvorfor? er mindst 44 px og gør ikke listen højere", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [17, 34], mineOut: true });
  await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(3);
  for (const button of await list(page).getByRole("button", { name: /^Hvorfor/ }).all()) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  expect(await list(page).evaluate((el) => el.parentElement!.scrollHeight - el.parentElement!.clientHeight)).toBeLessThanOrEqual(1);
});

for (const width of [768, 1024, 1100, 1200, 1265, 1280]) for (const oneDay of [false, true]) {
  test(`${oneDay ? "endagsløb" : "etapeløb"} i smalt vindue ${width} px: navne på én linje, hele årsagen og point uden vandret rul`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openStageResults(page, { oneDay, mine: [3, 17, 102], mineOut: true });
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await expect(list(page).locator(OWN)).toHaveCount(oneDay && width >= SIDE_COLUMN ? 0 : 4);
    await noOverflow(page);
    const heights = await list(page).locator("tr:has(td) td:nth-child(2) a:first-of-type").evaluateAll((links) => links.map((a) => a.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThan(32);
  });
}

test("telefon på spansk: den længste årsag rammer aldrig knappen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openStageResults(page, { mine: [17], mineOut: true, lang: "es", outKind: "withdrawal" });
  const row = list(page).locator("[data-own-rows] [data-dnf]");
  const reason = (await row.getByText(/^Se bajó/).filter({ visible: true }).boundingBox())!;
  const button = (await row.getByRole("button").boundingBox())!;
  expect(reason.x + reason.width).toBeLessThanOrEqual(button.x + 6);
});

// Mit hold tømmer listen for tider og point, når alle egne er udgået. Knappen står så ved årsagen i stedet for i tidskolonnen.
for (const oneDay of [false, true]) for (const width of [390, 600, 768, 900]) {
  test(`${oneDay ? "endagsløb" : "etapeløb"} ${width} px: Mit hold har Hvorfor?, også når alle dine ryttere udgik`, async ({ page, isMobile }) => {
    await page.setViewportSize({ width, height: 844 });
    await openStageResults(page, { oneDay, mine: [], mineOut: true });
    await page.getByRole("button", { name: "Mit hold", exact: true }).click();
    await expect.poll(() => ranks(page, "tbody tr")).toEqual(["DNF", "DNS"]);
    const row = list(page).locator("[data-dnf]");
    const why = row.getByRole("button", { name: /^Hvorfor/ });
    await expect(why).toHaveCount(1);
    const box = (await why.boundingBox())!;
    // Tabellens kontroller er mindst 26 px med mus (TABLE_STANDARD) og 44 px med touch.
    expect(box.height).toBeGreaterThanOrEqual(width !== 390 && width !== 768 && !isMobile ? 26 : 44);
    const reason = (await row.getByText(/^Uden for tidsgrænsen/).filter({ visible: true }).boundingBox())!;
    expect(reason.x + reason.width <= box.x + 6 || reason.y >= box.y + box.height - 12).toBe(true);
    await why.click();
    await expect(why).toHaveAttribute("aria-expanded", "true");
    await noOverflow(page);
  });
}

// Ejerens billeder 28/12: 44 px på telefon, 33 px på en smal computer, hele navnet på én linje.
const rowHeights = (page: Page, sel: string) => list(page).locator(sel).evaluateAll((trs) => trs.map((tr) => Math.round(tr.getBoundingClientRect().height)));
const FINISHED = "tr:has(td):not([data-dnf]):not([data-dns])";
/** Antal linjer i rytterens navn (linket), i hver række. */
const nameLines = (page: Page) => list(page).locator("tr td:nth-child(2) a[href^='/riders/']").evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height / 19)));

for (const oneDay of [false, true]) for (const [width, colorScheme, lang] of [[390, "light", "da"], [375, "dark", "en"]] as const) {
  test(`telefon ${width} px ${colorScheme} ${lang}, ${oneDay ? "endagsløb" : "etapeløb"}: alle rækker er 44 px`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 844 });
    await openStageResults(page, { oneDay, lang, mine: [3, 17, 102], noOut: true });
    await expect(list(page).locator(OWN)).toHaveCount(2);
    await expect(list(page).getByRole("button")).toHaveCount(3);
    expect(new Set(await rowHeights(page, FINISHED))).toEqual(new Set([44]));
    await noOverflow(page);
  });
}

for (const width of [320, 360, 375, 390]) {
  test(`telefon ${width} px: de længste navne i spillet kan læses helt, og intet ruller`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openStageResults(page, { mine: [3, 17, 102], fullNames: true });
    await expect(list(page).locator("[data-rider-card-icon]").first()).toBeVisible();
    await noOverflow(page);
    expect(Math.max(...await nameLines(page))).toBeLessThanOrEqual(2);
    expect(await list(page).locator("td a").evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).length)).toBe(0);
  });
}

for (const oneDay of [false, true]) {
  test(`smal computer 1024 px, ${oneDay ? "endagsløb" : "etapeløb"}: 33 px, Hold, Præmiepoint og Hvorfor? i egne kolonner`, async ({ page, isMobile }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    await openStageResults(page, { oneDay, mine: [3, 5, 17], fullNames: true, noOut: true });
    for (const name of ["Hold", "Præmiepoint", "Hvorfor?"]) await expect(list(page).getByRole("columnheader", { name, exact: true })).toBeVisible();
    await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(3);
    if (isMobile) {
      // Skillelinjen er under 1 px på en telefonskærm, så rækken med knappen er 43,3-44 px. Trykfladen er altid 44.
      const heights = await list(page).locator(FINISHED).evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
      for (const h of heights) expect(h === 36 || (h > 43 && h <= 44), `rækken er ${h} px`).toBe(true);
      for (const button of await list(page).getByRole("button", { name: /^Hvorfor/ }).all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    } else expect(new Set(await rowHeights(page, FINISHED))).toEqual(new Set([33]));
    await noOverflow(page);
    if (!oneDay) return;
    // Listen har hele bredden med dine ryttere under top 10; Holdkonkurrence står under den og er ikke strakt.
    await expect(list(page).locator(OWN)).toHaveCount(1);
    await expect(yourDay(page)).toHaveCount(0);
    const box = (await list(page).boundingBox())!;
    const team = (await page.locator("table[data-sort-exempt^=Loebsresultat]").nth(1).boundingBox())!;
    expect(team.y).toBeGreaterThan(box.y + box.height);
    expect(team.width).toBeLessThan(box.width / 2);
  });
}

test("computer: Hvorfor?-kolonnen findes ikke, når dine ryttere står i Din dag", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await openStageResults(page, { oneDay: true, mine: [3, 30] });
  await expect(yourDay(page)).toBeVisible();
  await expect(list(page).getByRole("columnheader", { name: "Hvorfor?" })).toHaveCount(0);
});

test("smal computer: Hvorfor?-kolonnen findes ikke, når historien mangler", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await openStageResults(page, { mine: [3, 17], storyFails: true });
  await expect(list(page).locator(TOP)).toHaveCount(10);
  await expect(list(page).getByRole("columnheader", { name: "Hvorfor?" })).toHaveCount(0);
});

test("Holdkonkurrence: point og overskrift skæres ikke af i den smalle spalte", async ({ page }) => {
  await openStageResults(page, { oneDay: true, mine: [3], teamPoints: true });
  const team = page.locator("table").filter({ hasText: "12:06:30" });
  for (const width of [390, 1024, 1168, 1208, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(team.getByText("120 pt")).toBeVisible();
    await expect.poll(() => team.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test("mærker og dagsform må bryde, så listen aldrig ruller til siden", async ({ page }) => {
  await openStageResults(page, { mine: [7, 17], fullNames: true, tags: true });
  for (const width of [360, 641, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await noOverflow(page);
  }
});

test("Hold-klassementet er ikke højere end før, og Trøjepoint står helt ud på computer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [3] });
  const lens = page.locator("[data-v6-class-switch]");
  await lens.getByText("Hold", { exact: true }).click();
  await expect(list(page)).toContainText("E2E Racing");
  await expect.poll(async () => Math.max(...await rowHeights(page, "tr:has(td)"))).toBeLessThanOrEqual(37);
  await page.setViewportSize({ width: 1024, height: 900 });
  await lens.getByText("Point", { exact: true }).click();
  await expect(list(page).getByRole("columnheader", { name: "Trøjepoint", exact: true })).toBeVisible();
});

for (const width of [390, 1024]) {
  test(`${width} px: navnene flytter sig ikke, når Hvorfor? kommer til`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await openStageResults(page, { mine: [3, 17], noOut: true, holdStory: gate });
    await expect(list(page).locator(TOP)).toHaveCount(10);
    const boxes = () => list(page).locator("tr td").evaluateAll((tds) => tds.map((td) => { const b = td.getBoundingClientRect(); return `${Math.round(b.width)}x${Math.round(b.height)}`; }));
    const before = await boxes();
    release();
    await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(2);
    expect(await boxes()).toEqual(before);
  });
}

test("telefon: egne udgåede har holdnavnet med, som resten af listen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [17], mineOut: true });
  for (const sel of ["[data-dnf]", "[data-dns]"]) {
    await expect(list(page).locator(`[data-own-rows] ${sel}`).getByText("E2E Racing", { exact: true }).filter({ visible: true })).toHaveCount(1);
  }
});

test("computer: Hvorfor? kan rammes i 44 px højde med touch og 30 px med mus i hver af dine rækker", async ({ page, isMobile }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStageResults(page, { mine: [17, 34, 58], mineOut: true });
  const buttons = list(page).getByRole("button", { name: /^Hvorfor/ });
  await expect(buttons).toHaveCount(4);
  for (const button of await buttons.all()) {
    await button.scrollIntoViewIfNeeded();
    const hit = await button.evaluate((el) => {
      const b = el.getBoundingClientRect();
      let n = 0;
      for (let y = Math.floor(b.top) - 4; y < b.bottom + 4; y += 1) if (el.contains(document.elementFromPoint(b.left + b.width / 2, y))) n += 1;
      return n;
    });
    expect(hit).toBeGreaterThanOrEqual(isMobile ? 43 : 30);
  }
});

for (const width of [1280, 1440]) {
  test(`endagsløb ${width} px: Din dag står øverst i højre spalte, og listen har kun top 10`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openStageResults(page, { oneDay: true, mine: [3, 17, 102], mineOut: true });
    const container = page.locator("#race-results-anchor");
    const widthInRem = () => container.evaluate(el =>
      el.getBoundingClientRect().width / parseFloat(getComputedStyle(document.documentElement).fontSize));
    await expect.poll(widthInRem, "bredden på resultatets container i rem").toBeGreaterThanOrEqual(56);
    const day = container.locator('[data-race-section="your_day"]').filter({ has: yourDay(page) });
    await expect(day).toBeVisible();
    await expect(day.getByRole("listitem")).toHaveCount(5);
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await expect(list(page).locator("[data-own-rows]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Hvorfor/ })).toHaveCount(4);
    await noOverflow(page);
    const top = async (name: string) => (await page.getByRole("heading", { name, exact: true }).boundingBox())!;
    const [mine, team, out, result] = [await top("Din dag"), await top("Holdkonkurrence"), await top("Udgåede"), (await list(page).boundingBox())!];
    for (const box of [mine, team, out]) expect(box.x).toBeGreaterThan(result.x + result.width);
    expect(mine.y).toBeLessThan(team.y);
    expect(team.y).toBeLessThan(out.y);
    // Samme sted og samme bredde under en søgning og med hele listen åben.
    await page.getByRole("searchbox").fill("Ricci");
    await expect(page.getByText(/^Viser \d+ af \d+/)).toBeVisible();
    expect(await top("Din dag")).toEqual(mine);
    expect((await list(page).boundingBox())!.x).toBe(result.x);
    await page.getByRole("searchbox").fill("");
    await showAll(page).click();
    await expect(day.getByRole("listitem")).toHaveCount(5);
    expect((await top("Din dag")).x).toBe(mine.x);
  });

  test(`endagsløb ${width} px: Tab følger det viste, først listen og så højre spalte oppefra`, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: 900 });
    await openStageResults(page, { oneDay: true, mine: [3, 17], mineOut: true });
    await expect(page.locator('[data-race-section="your_day"]').getByRole("button")).toHaveCount(3);
    await page.getByRole("searchbox").focus();
    const seen: Array<{ inList: boolean; section: string; y: number }> = [];
    for (let n = 0; n < 60; n += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement!;
        if (!el.closest("#race-results-anchor")) return null;
        let card = el.parentElement!;
        while (!card.querySelector("h2, h3")) card = card.parentElement!;
        const section = card.querySelector("h2, h3")!.textContent!.trim();
        return { inList: section === "Resultat", section, y: card.getBoundingClientRect().top + window.scrollY };
      });
      if (!stop) break;
      seen.push(stop);
    }
    const right = seen.filter((stop) => !stop.inList);
    expect(right.map((stop) => stop.section).filter((name, i, all) => name !== all[i - 1])).toEqual(expect.arrayContaining(browserName === "webkit" ? ["Din dag"] : ["Din dag", "Holdkonkurrence"])); // Safari springer links over med Tab
    expect(seen.findIndex((stop) => !stop.inList)).toBeGreaterThan(seen.filter((stop) => stop.inList).length - 1);
    for (let i = 1; i < right.length; i += 1) expect(right[i].y).toBeGreaterThanOrEqual(right[i - 1].y);
  });
}

for (const width of [390, 768, 1024, 1265, 1440]) for (const oneDay of [false, true]) {
  test(`${oneDay ? "endagsløb" : "etapeløb"} ${width} px: listen hopper ikke, når søgefelterne er hentet`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let held = 0;
    await page.route(/V6ResultsControls[^/]*\.js/, async (route) => { held += 1; await gate; await route.continue(); });
    await openStageResults(page, { oneDay, mine: [17], mineOut: true });
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await expect(page.getByRole("searchbox")).toHaveCount(0);
    // Afstanden fra holdvælgeren i kortets hoved, så anden indlæsning højere oppe på siden ikke tæller med.
    const teams = page.getByRole("combobox").filter({ hasText: "Alle hold" }).first();
    const select = await teams.elementHandle();
    const gap = () => list(page).evaluate((el, from) => el.getBoundingClientRect().top - from!.getBoundingClientRect().top, select);
    const before = await gap();
    expect(held).toBeGreaterThan(0);
    release();
    await expect(page.getByRole("searchbox")).toBeVisible();
    expect(Math.abs((await gap()) - before)).toBeLessThanOrEqual(1);
  });
}

// #9447: på touch er skriften i felterne 16 px. De skal stadig stå på én linje, også med et langt landenavn på listen.
for (const lang of ["da", "en", "es", "fr", "nl"] as const) {
  test(`søgefelterne står på én linje med et langt landenavn (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 1265, height: 900 });
    await openStageResults(page, { mine: [17], mineOut: true, lang });
    const row = page.locator("[data-results-controls]");
    await row.locator("select").evaluate((el) => el.append(new Option("Forenede Arabiske Emirater", "zz")));
    for (const width of [844, 860, 1024, 1265, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await row.evaluate((el) => {
        const input = el.querySelector("input")!;
        const style = getComputedStyle(input);
        const pen = document.createElement("canvas").getContext("2d")!;
        pen.font = `${getComputedStyle(input, "::placeholder").fontSize} ${style.fontFamily}`;
        const select = el.querySelector("select")!;
        const allSpare = () => { const own = getComputedStyle(select); pen.font = `${own.fontWeight} ${own.fontSize} ${own.fontFamily}`; return select.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight) - 26 - pen.measureText(select.options[0].text).width; };
        const room = input.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2;
        return { lines: new Set([...el.querySelectorAll("input, button, select")].map((field) => Math.round(field.getBoundingClientRect().top / 8))).size,
          over: el.querySelector("select")!.getBoundingClientRect().right - el.getBoundingClientRect().right, spare: room - pen.measureText(input.placeholder).width, all: allSpare() };
      });
      expect(box.lines, `${width} px`).toBe(1);
      expect(box.over, `${width} px`).toBeLessThanOrEqual(0.5);
      expect(box.all, `${width} px: "Alle nationer" er ikke skåret af`).toBeGreaterThanOrEqual(0);
      if (lang !== "fr" && lang !== "es") expect(box.spare, `${width} px`).toBeGreaterThanOrEqual(0); // de to tekster er længere end feltet ved 844 px
    }
    await noOverflow(page);
  });
}

// 1265 px er en skærm på 1280 px, hvor browserens rullebjælke tager 15 px; 844 px er en telefon på tværs.
for (const width of [844, 1024, 1265, 1280, 1366]) for (const oneDay of [false, true]) {
  test(`${oneDay ? "endagsløb" : "etapeløb"} ${width} px: holdet har sin egen kolonne, og andres rækker er én linje`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openStageResults(page, { oneDay, mine: [17], mineOut: true });
    await expect(list(page).getByRole("columnheader", { name: "Hold", exact: true })).toBeVisible();
    const heights = await list(page).locator(TOP).evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThan(42);
    await noOverflow(page);
  });
}

for (const width of [768, 1024, 1265, 1440]) {
  test(`endagsløb ${width} px: listen flytter sig ikke under en søgning, og Din dag har hele navne`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openStageResults(page, { oneDay: true, mine: [17, 34], mineOut: true });
    const top = async () => (await list(page).evaluate((el) => el.getBoundingClientRect().top + window.scrollY));
    await page.getByRole("searchbox").waitFor();
    const before = await top();
    await page.getByRole("searchbox").fill("Ricci");
    await expect(page.getByText(/^Viser \d+ af \d+/)).toBeVisible();
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
    const names = page.locator('[data-race-section="your_day"] li a');
    await expect(names).toHaveCount(4);
    expect(await names.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);
    await noOverflow(page);
  });
}

test("telefon på tværs: Skjul står også øverst", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openStageResults(page, { mine: [17] });
  await showAll(page).click();
  await expect(page.getByRole("button", { name: "Skjul", exact: true })).toHaveCount(2);
});

test("telefon: under en søgning står Din dag før trøjerne, som før", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [17] });
  await page.getByRole("searchbox").fill("Ricci");
  const day = (await yourDay(page).boundingBox())!;
  const jerseys = (await page.getByRole("heading", { name: "Trøjer efter etapen" }).boundingBox())!;
  expect(day.y).toBeLessThan(jerseys.y);
});

const yourDay = (page: Page) => page.getByRole("heading", { name: "Din dag", exact: true });

test("Vis alle huskes til næste gang, og egne placeringer står så i Din dag", async ({ page }) => {
  await openStageResults(page, { mine: [3, 17], mineOut: true });
  await expect(yourDay(page)).toHaveCount(0);
  const saved = page.waitForRequest((r) => r.url().includes("/api/me/ui-prefs") && r.method() === "PUT");
  await showAll(page).click();
  expect((await saved).postDataJSON()).toMatchObject({ prefs: { race_results_all: true } });
  await expect(yourDay(page)).toBeVisible();
  await page.reload();
  await expect(list(page).locator(TOP)).toHaveCount(FINISHERS + 3);
  await expect(yourDay(page)).toBeVisible();
  await page.getByRole("button", { name: "Skjul", exact: true }).last().click();
  await expect(list(page).locator(OWN)).toHaveCount(3);
  await expect(yourDay(page)).toHaveCount(0);
});

for (const oneDay of [false, true]) {
  test(`${oneDay ? "endagsløb" : "etapeløb"}: med et andet hold eller en søgning står egne placeringer i Din dag`, async ({ page }) => {
    await belowSideColumn(page, oneDay);
    await openStageResults(page, { oneDay, mine: [3, 17] });
    await expect(list(page).locator(OWN)).toHaveCount(1);
    const day = page.locator('[data-race-section="your_day"]');
    await page.getByRole("searchbox").fill("Ricci");
    await expect(yourDay(page)).toBeVisible();
    await expect(day.getByRole("listitem")).toHaveCount(2);
    await page.getByRole("searchbox").fill("");
    await expect(yourDay(page)).toHaveCount(0);
    await page.locator("select").filter({ hasText: "Alle hold" }).selectOption({ label: "Hold 1" });
    await expect(yourDay(page)).toBeVisible();
    await page.getByRole("button", { name: "Mit hold", exact: true }).click();
    await expect(yourDay(page)).toHaveCount(0);
  });
}

test("Samlet har også top 10 og dine ryttere, men Hvorfor? hører til etapen", async ({ page }) => {
  await openStageResults(page, { mine: [3, 17] });
  await page.locator("[data-v6-class-switch]").getByText("Samlet", { exact: true }).click();
  await expect(page.getByRole("heading", { name: /Samlet/ })).toBeVisible();
  expect(await ranks(page, OWN)).toEqual(["17"]);
  await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(0);
  // Etapens egne placeringer og Hvorfor? står ved siden af, som før.
  await expect(yourDay(page)).toBeVisible();
});

test("endagsløb med klassementsrækker alene har stadig Hvorfor?", async ({ page }) => {
  await openStageResults(page, { oneDay: true, gcOnly: true, mine: [17] });
  await expect(page.getByRole("button", { name: /^Hvorfor/ })).toHaveCount(1);
});

test("kan historien ikke hentes, står listen uden Hvorfor?", async ({ page }) => {
  await openStageResults(page, { mine: [17], storyFails: true });
  await expect(list(page).locator(OWN)).toHaveCount(1);
  await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(0);
});

for (const width of [1024, 1100, 1168, 1208, 1280]) {
  test(`endagsløb ${width} px: et langt holdnavn bryder aldrig rytternavnet, og overskriften Præmiepoint står helt ud`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openStageResults(page, { oneDay: true, mine: [12], longName: true });
    await expect(list(page).locator(TOP)).toHaveCount(10);
    await noOverflow(page);
    const names = await list(page).locator(`${TOP} td:nth-child(2) a:first-of-type`).evaluateAll((links) => links.map((a) => a.getBoundingClientRect().height));
    expect(Math.max(...names)).toBeLessThan(32);
    const team = list(page).getByText("Konfederationen af Cykelvenner Nordvest").first();
    expect(await team.evaluate((el) => { const box = el.closest("span")!; return box.scrollWidth - box.clientWidth; })).toBeLessThanOrEqual(1);
    await expect(list(page).getByRole("columnheader", { name: "Præmiepoint", exact: true })).toBeVisible();
    if (width >= SIDE_COLUMN && width < 1280) expect(await page.locator('[data-race-section="your_day"] li a').first().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });
}

for (const width of [1366, 1440, 1920]) for (const oneDay of [false, true]) {
  test(`bred computer ${width} px, ${oneDay ? "endagsløb" : "etapeløb"}: alle rækker er 33 px, også dine`, async ({ page, isMobile }) => {
    test.skip(isMobile, "med touch er rækkerne 36 px og dine egne 44");
    await page.setViewportSize({ width, height: 900 });
    await openStageResults(page, { oneDay, mine: [3, 17], noOut: true });
    await expect(page.getByRole("button", { name: /^Hvorfor/ })).toHaveCount(2);
    expect(new Set(await rowHeights(page, FINISHED))).toEqual(new Set([33]));
  });
}

test("etapeløb: højre spalte er 400 px, og de længste navne ruller ikke listen", async ({ page }) => {
  await openStageResults(page, { mine: [3, 7, 17], mineOut: true, fullNames: true });
  for (const width of [1200, 1265, 1280, 1366, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await noOverflow(page);
    const [left, right] = await list(page).evaluate((el) => {
      let grid = el.parentElement!;
      while (getComputedStyle(grid).display !== "grid") grid = grid.parentElement!;
      return getComputedStyle(grid).gridTemplateColumns.split(" ").map(parseFloat);
    });
    expect(right).toBe(400);
    expect(left).toBeGreaterThan(400);
  }
});

test("telefon: et tryk på udbrudsflaget viser forklaringen og åbner ikke holdet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [3], flags: [1, 3] });
  for (const rank of [1, 3]) {
    const flag = list(page).locator(TOP).nth(rank - 1).getByRole("img", { name: /udbrud/i }).filter({ visible: true });
    await expect(flag).toHaveCount(1);
    await flag.scrollIntoViewIfNeeded();
    const box = (await flag.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByRole("tooltip")).toBeVisible();
    await expect(page).toHaveURL(/\/races\//);
    await page.keyboard.press("Escape");
  }
  expect(new Set(await rowHeights(page, FINISHED))).toEqual(new Set([44]));
});

test("telefon: navn og hold deler hele rækken uden at overlappe, og nummeret har 8 px luft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [102], noOut: true });
  for (const row of [list(page).locator(TOP).nth(1), list(page).locator(OWN).first()]) {
    await row.evaluate((tr) => tr.scrollIntoView({ block: "center" }));
    const m = await row.evaluate((tr) => {
      const r = tr.getBoundingClientRect();
      const [name, team] = ["/riders/", "/teams/"].map((path) => [...tr.querySelectorAll(`a[href^="${path}"]`)].find((a) => (a as HTMLElement).offsetParent)!);
      const x = name.getBoundingClientRect().left + 60;
      const seen = { name: 0, team: 0, none: 0 };
      for (let y = r.top + 0.5; y < r.bottom - 1; y += 1) {
        const at = document.elementFromPoint(x, y);
        seen[name.contains(at) ? "name" : team.contains(at) ? "team" : "none"] += 1;
      }
      const range = document.createRange();
      range.selectNodeContents(tr.children[0]);
      return { ...seen, gap: name.getBoundingClientRect().left - range.getBoundingClientRect().right };
    });
    expect(m.none).toBeLessThanOrEqual(1);
    expect(m.name).toBeGreaterThanOrEqual(21);
    expect(m.team).toBeGreaterThanOrEqual(19);
    expect(m.gap).toBeGreaterThanOrEqual(8);
  }
});

test("telefon med større tekst i browseren: ingen linjer overlapper", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [3, 17], fullNames: true, noOut: true });
  await expect(list(page).getByRole("button", { name: /^Hvorfor/ })).toHaveCount(2);
  await page.addStyleTag({ content: "html { font-size: 24px !important; }" });
  const lines = await list(page).locator("tr td:nth-child(2) a").evaluateAll((links) => links.filter((a) => (a as HTMLElement).offsetParent).map((a) => {
    const style = getComputedStyle(a);
    return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
  }));
  expect(lines.length).toBeGreaterThan(10);
  expect(Math.min(...lines)).toBeGreaterThanOrEqual(1.2);
});

test("bred computer 1440 px: årsagen til en udgået står på én linje, som før", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStageResults(page, { mine: [3, 7, 17], mineOut: true, fullNames: true });
  const reason = list(page).locator("[data-own-rows]").getByText("Uden for tidsgrænsen, træt", { exact: true }).filter({ visible: true });
  expect((await reason.boundingBox())!.height).toBeLessThan(20);
});

for (const lang of ["da", "en", "es", "fr", "nl"] as const) {
  test(`computer på ${lang}: den længste årsag står på én linje, og listen ruller ikke til siden`, async ({ page, isMobile }) => {
    await openStageResults(page, { lang, outKind: "withdrawal", mine: [3, 7, 17], mineOut: true, fullNames: true });
    for (const width of [1024, 1100, 1167, 1240, 1265, 1280, 1300, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(list(page).locator("[data-own-rows] [data-dnf]")).toHaveCount(1);
      await noOverflow(page);
      // I den brede tabel er rækken lige så lav som resten.
      if ([1024, 1100, 1167, 1440, 1920].includes(width) && !isMobile) expect(await rowHeights(page, "[data-own-rows] [data-dnf], [data-own-rows] [data-dns]")).toEqual([33, 33]);
    }
  });
}

test("telefon: et tryk på et historiemærke åbner rytteren, som før", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStageResults(page, { mine: [3], tags: true });
  const badge = list(page).locator(TOP).nth(2).locator("[title]").filter({ hasText: /\S/, visible: true }).filter({ hasNot: page.locator("a") }).last();
  await badge.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await badge.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page).toHaveURL(/\/riders\/r-3$/);
});
