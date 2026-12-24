import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

type Entry = { id: string; type: string; title: string };
const { entries } = JSON.parse(readFileSync(new URL("../../storybook-static/index.json", import.meta.url), "utf8")) as {
  entries: Record<string, Entry>;
};

const stories = Object.values(entries).filter((entry) => entry.type === "story" && entry.title.startsWith("TASTE/"));
const compare = process.platform === "linux" && process.env.PW_SNAPSHOT_BASELINE === "linux-container";
const review = process.env.STORYBOOK_VISUAL_REVIEW === "1";
const evidenceRoot = fileURLToPath(new URL("../../test-results/storybook-evidence/", import.meta.url));

async function compareScreenshot(page: Page, testInfo: TestInfo, name: string) {
  const snapshot = testInfo.snapshotPath(name, { kind: "screenshot" });
  const image = name.slice(0, -4);
  const evidence = join(evidenceRoot, testInfo.project.name, image);
  if (!existsSync(snapshot)) {
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, "after.png"), fullPage: true, animations: "disabled", scale: "css" });
    console.log(`::notice::Storybook baseline missing: ${testInfo.project.name}/${name}`);
    return;
  }

  try {
    await expect(page).toHaveScreenshot(name, {
      fullPage: true,
      // Explicit review includes small intentional changes tolerated in routine CI.
      ...(review ? { maxDiffPixels: 0, threshold: 0 } : {}),
    });
  } catch (error) {
    const actual = testInfo.outputPath(`${image}-actual.png`);
    const diff = testInfo.outputPath(`${image}-diff.png`);
    // Only a comparison with visual evidence is advisory. Browser and test
    // failures still fail CI, as do missing or invalid comparison artifacts.
    if (!(error instanceof Error) || !error.message.includes("captured a stable screenshot") ||
      existsSync(testInfo.outputPath(`${image}-previous.png`)) ||
      !existsSync(actual) || !existsSync(diff)) throw error;
    mkdirSync(evidence, { recursive: true });
    copyFileSync(snapshot, join(evidence, "before.png"));
    copyFileSync(actual, join(evidence, "after.png"));
    copyFileSync(diff, join(evidence, "diff.png"));
    console.log(`::notice::Storybook visual difference: ${testInfo.project.name}/${name}`);
  }
}

test("indexes the catalog and both wireframes", () => {
  expect(stories.map(({ id }) => id)).toEqual(expect.arrayContaining([
    "taste-table--riders",
    "taste-standard-table--ranking",
    "taste-standard-table--auctions",
    "taste-standard-table--squad",
    "taste-table--summary",
    "taste-table--summary-classic",
    "taste-controls--form-fields",
    "taste-controls--navigation",
    "taste-controls--rider-hover-card",
    "taste-surfaces--cards",
    "taste-surfaces--empty-and-error",
    "taste-templates--t-1-loading",
    "taste-templates--t-2-empty",
    "taste-templates--t-3-error",
    "taste-wireframes-tooltip--after",
    "taste-wireframes-fatigue--after",
  ]));
});

for (const { id } of stories) {
  for (const theme of ["light", "dark"]) {
    test(`${id} / ${theme}`, async ({ page }, testInfo) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.clock.setFixedTime(new Date("2026-12-03T11:00:00Z"));
      await page.goto(`/iframe.html?id=${id}&viewMode=story&globals=theme:${theme};locale:en`);
      await expect(page.locator("#storybook-root > div")).toBeVisible();

      if (id === "taste-wireframes-tooltip--after") {
        const trigger = page.getByRole("button", { name: "Form and Fatigue" });
        await expect(trigger).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(trigger).toBeFocused();
        const tip = page.getByRole("tooltip");
        await expect(tip).toBeVisible();
        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        await page.keyboard.press("Escape");
        await expect(tip).toBeHidden();
        if (testInfo.project.name.startsWith("mobile-")) await trigger.tap();
        else await trigger.click();
        await expect(tip).toBeVisible();
      }
      if (id === "taste-wireframes-tooltip--before") {
        const trigger = page.getByRole("button", { name: "Form and Fatigue" });
        await expect(trigger).toHaveAttribute("title", /0-100/);
        await expect(page.getByRole("tooltip")).toHaveCount(0);
      }
      if (id === "taste-controls--rider-hover-card") {
        await expect(page.getByRole("dialog")).toContainText("Northern Racing");
      }
      if (["taste-ridernamecell--marks", "taste-wireframes-fatigue--before", "taste-wireframes-fatigue--after"].includes(id)) {
        await expect(page.getByTestId("champion-jersey-world")).toBeVisible();
      }

      if (id.startsWith("taste-wireframes-fatigue--") && testInfo.project.name.startsWith("mobile-")) {
        const name = page.getByRole("link", { name: "Maximiliano Alejandro Fernández-Castellanos de la Vega" });
        await expect(name).toHaveCSS("white-space", "normal");
        expect(await name.evaluate((link) => link.scrollWidth <= link.clientWidth)).toBe(true);
      }
      if (id === "taste-wireframes-fatigue--after") {
        const amber = "color-mix(in srgb, rgb(var(--cz-chart-4)) 45%, rgb(var(--warning)))";
        for (const [value, expectedColor] of [[39, "rgb(var(--success))"], [40, amber], [69, amber], [70, "rgb(var(--danger))"]] as const) {
          const meter = page.getByRole("meter").and(page.locator(`[aria-valuenow="${value}"]`));
          await expect(meter).toHaveText(String(value));
          const reading = await meter.evaluate((element, css) => {
            const style = getComputedStyle(element);
            const arc = element.querySelector("circle:last-child")!;
            const luminance = (rgb: number[]) => rgb
              .map((channel) => channel / 255)
              .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
              .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
            const swatch = element.ownerDocument.createElement("span");
            swatch.style.color = css;
            element.appendChild(swatch);
            const expectedStyle = getComputedStyle(swatch).color;
            swatch.remove();
            const context = document.createElement("canvas").getContext("2d")!;
            const rgb = (cssColor: string) => {
              context.fillStyle = cssColor;
              context.fillRect(0, 0, 1, 1);
              return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
            };
            const stroke = rgb(getComputedStyle(arc).stroke);
            const background = rgb(style.getPropertyValue("--bg-body").trim());
            const [hi, lo] = [luminance(stroke), luminance(background)].sort((a, b) => b - a);
            return {
              expected: rgb(expectedStyle),
              stroke,
              fill: arc.getAttribute("stroke-dasharray"),
              contrast: (hi + 0.05) / (lo + 0.05),
            };
          }, expectedColor);
          expect(reading.stroke).toEqual(reading.expected);
          expect(reading.fill).toBe(`${value} 100`);
          expect(reading.contrast).toBeGreaterThanOrEqual(3);
        }
        const full = page.getByRole("meter").and(page.locator('[aria-valuenow="100"]'));
        const partial = page.getByRole("meter").and(page.locator('[aria-valuenow="70"]'));
        await expect(full).toHaveCSS("font-variant-numeric", "tabular-nums");
        const fontSize = (meter: typeof full) => meter.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
        expect(await fontSize(full)).toBeLessThan(await fontSize(partial));
      }
      if (/^taste-templates--t-[12]-/.test(id)) {
        const main = page.getByRole("main");
        await expect(main).toHaveCSS("padding-top", "28px");
        await expect(main).toHaveCSS("padding-bottom", "64px");
        await expect(main).toHaveCSS("padding-left", testInfo.project.name.startsWith("mobile-") ? "16px" : "32px");
        await expect(main.locator("..")).toHaveCSS("padding-left", "0px");
      }
      // #9329: fundamentet bærer placeringens egen kolonne, auktionernes Status og telefonens skifter.
      if (id.startsWith("taste-standard-table--")) {
        const phone = testInfo.project.name.startsWith("mobile-");
        const heads = () => page.locator("[data-table-engine] thead th").evaluateAll((ths) => ths.map((th) => (th as HTMLElement).dataset.colKey));
        if (id.endsWith("--ranking")) {
          expect(await heads()).toEqual(["place", "change", "team", "points", "wins"]);
          await expect(page.locator("[data-table-engine] thead th").first()).toHaveAttribute("aria-sort", "ascending");
        }
        if (id.endsWith("--auctions")) {
          // Telefonen har mærket under beløbet i stedet for en kolonne til.
          expect(await heads()).toEqual(["nation", "name", "rating", "value", ...(phone ? [] : ["bid"])]);
          await expect(page.locator("[data-table-engine] tbody tr").first().locator("td").nth(3)).toHaveText(phone ? "812.400You lead" : "812.400");
        }
        if (id.endsWith("--squad")) {
          // Skifteren er telefonens; computeren viser alle kolonner.
          const overview = ["nation", "name", "rating", "value", "bid"];
          expect(await heads()).toEqual(phone ? overview : [...overview, "climbing", "sprint", "stamina"]);
          const view = page.getByTestId("table-view");
          if (phone) {
            await view.getByRole("button", { name: "Abilities" }).click();
            await expect(view.getByRole("button", { name: "Abilities" })).toHaveAttribute("aria-pressed", "true");
            expect(await heads()).toEqual(["nation", "name", "rating", "climbing", "sprint"]);
            await view.getByRole("button", { name: "Overview" }).click();
          } else await expect(view).toBeHidden();
        }
      }
      if (id.startsWith("taste-templates--t-3-")) {
        await expect(page.getByRole("main").locator("> div").first()).toHaveCSS("border-top-width", "2px");
      }

      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator("html")).toHaveJSProperty("scrollWidth", page.viewportSize()?.width);
      expect(errors).toEqual([]);

      const name = `${id}-${theme}.png`;
      if (compare) {
        await compareScreenshot(page, testInfo, name);
      } else {
        const path = testInfo.outputPath(name);
        await page.screenshot({ path, fullPage: true, animations: "disabled", scale: "css" });
        await testInfo.attach(name, { path, contentType: "image/png" });
      }

      const a11y = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      const findings = a11y.violations.flatMap(({ id, nodes }) =>
        nodes.map(({ target }) => ({ rule: id, target })));
      // Existing light-theme StatusBadge warning contrast (#9023). Keep the
      // debt visible and fail on every added finding, including another node.
      const existing = id === "taste-surfaces--badges" && theme === "light"
        ? [{ rule: "color-contrast", target: [".text-cz-warning"] }]
        : [];
      expect(findings).toEqual(existing);
    });
  }
}

/** To tegninger, så ResizeObserver har nået at svare, og svaret er tegnet. */
const settled = (page: Page) => page.evaluate(async () => {
  for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
});

const setAmounts = (page: Page, amounts: readonly string[]) => page.evaluate((texts) => {
  const sums = [...document.querySelectorAll("tfoot td [data-sum-text]")].filter((el) => el.textContent!.includes("CZ$"));
  sums.forEach((el, i) => { if (texts[i]) (el.firstElementChild ?? el).textContent = texts[i]; });
}, amounts);

/** Tabellen med og uden sumlinjen, og om linjens tekster er hele og har luft. */
const measureSums = (page: Page) => page.evaluate(() => {
  const foot = document.querySelector<HTMLElement>("tfoot[data-table-summary]")!;
  const table = foot.closest("table")!;
  const frame = table.parentElement!;
  const size = () => ({
    table: table.getBoundingClientRect().width,
    name: [...table.tHead!.rows[0].cells].find((cell) => cell.textContent === "Rider")!.getBoundingClientRect().width,
    rows: table.tBodies[0].getBoundingClientRect().height,
  });
  const edge = frame.getBoundingClientRect();
  const texts = [...foot.querySelectorAll<HTMLElement>("[data-sum-text]")];
  const boxes = texts.map((el) => el.getBoundingClientRect());
  const tight = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.top < b.bottom && b.top < a.bottom && b.left < a.right + 7.9 && a.left < b.right + 7.9)).length;
  // Er alle synlige tegn øverst på deres egen plads, og er ingen uden for rammen?
  const covered = (el: HTMLElement) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].some((line) => {
      for (let x = line.left + 1; x < line.right - 1; x += 3) {
        const hit = document.elementFromPoint(x, (line.top + line.bottom) / 2);
        if (!hit || !(el.contains(hit) || hit.contains(el))) return true;
      }
      return line.left < edge.left - 1;
    });
  };
  const canScroll = table.getBoundingClientRect().width > frame.clientWidth + 1;
  const label = foot.querySelector<HTMLElement>("th [data-sum-text]")!;
  const result = {
    fit: foot.querySelector("tr")!.dataset.fit ?? "",
    height: Math.round(foot.getBoundingClientRect().height),
    frame: frame.clientWidth,
    tight,
    outside: canScroll ? [] : texts.filter(covered).map((el) => el.textContent),
    label: { text: label.textContent, cut: covered(label) },
    with: size(),
  };
  foot.style.display = "none";
  const without = size();
  foot.style.display = "";
  return { ...result, without };
});

// #9447 · Sumlinjen (docs/design/TABLE_STANDARD.md §6): målt i browseren, i begge tabeller.
for (const id of ["taste-table--summary", "taste-table--summary-classic"]) {
  test(`${id} / sumlinjen står fast, følger filteret og flugter med kolonnerne`, async ({ page }, testInfo) => {
    const phone = testInfo.project.name.startsWith("mobile-");
    const navOffset = phone ? 56 : 0;
    await page.goto(`/iframe.html?id=${id}&viewMode=story&globals=theme:light;locale:en`);
    await page.evaluate((px) => document.documentElement.style.setProperty("--cz-mobile-nav-offset", `${px}px`), navOffset);
    const label = page.getByRole("rowheader", { name: "Total · 24 riders" });
    await expect(label).toBeVisible();
    const foot = page.locator("tfoot[data-table-summary]");
    await expect(foot).toContainText("7,917,000 CZ$");
    await page.evaluate(() => document.fonts.ready);
    // Den nye tabel nummererer rækkerne: sumlinjen er den sidste.
    const [rowCount, rowIndex] = await foot.evaluate((el) => [el.closest("table")!.getAttribute("aria-rowcount"), el.querySelector("tr")!.getAttribute("aria-rowindex")]);
    expect(rowIndex).toBe(rowCount);

    // Tallet står i sin egen kolonne: samme højre kant som kolonnens celler.
    const rightEdges = await page.evaluate(() => {
      const right = (cell: Element | undefined) => {
        const range = document.createRange();
        range.selectNodeContents(cell!);
        return Math.round(range.getBoundingClientRect().right);
      };
      const inColumn = (row: Element) => [...row.children].find((cell) => /\d,\d{3}/.test(cell.textContent ?? ""));
      return [right(inColumn(document.querySelector("#storybook-root tbody tr")!)), right(inColumn(document.querySelector("#storybook-root tfoot tr")!))];
    });
    expect(Math.abs(rightEdges[0] - rightEdges[1])).toBeLessThanOrEqual(1);

    // Fast nederst (over bundmenuen på telefon), før og efter der er rullet.
    const bottomGap = () => label.evaluate((cell, offset) => {
      const scroller = cell.closest("table")!.parentElement!;
      const boxed = getComputedStyle(scroller).overflowY === "auto" && scroller.scrollHeight > scroller.clientHeight;
      const floor = boxed ? scroller.getBoundingClientRect().bottom : window.innerHeight - offset;
      const rail = scroller.parentElement?.querySelector<HTMLElement>("[data-table-rail]")?.offsetHeight ?? 0;
      return Math.abs(floor - rail - cell.getBoundingClientRect().bottom);
    }, navOffset);
    expect(await bottomGap()).toBeLessThanOrEqual(1);
    await page.locator("#storybook-root tbody tr").nth(6).hover();
    await page.evaluate(() => {
      const scroller = document.querySelector("tfoot")!.closest("table")!.parentElement!;
      if (scroller.scrollHeight > scroller.clientHeight) scroller.scrollTop += 120;
      window.scrollBy(0, 120);
    });
    expect(await bottomGap()).toBeLessThanOrEqual(1);

    if (phone) {
      // Telefonen viser kun tal for de valgte kolonner. Løn er ikke valgt fra start.
      await expect(foot).not.toContainText("181,560 CZ$");
      const bar = await label.boundingBox();
      // CZ$ står under tallet: navnekolonnen beholder sin bredde.
      expect(Math.round(bar!.height)).toBe(52);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByRole("button", { name: "Salary" }).click();
      await expect(foot).toContainText("181,560 CZ$");
      await page.getByRole("button", { name: /full table/i }).click();
      await expect(page.locator("tfoot[data-table-summary=static]")).toHaveCount(2);
      const heights = await page.locator("tfoot tr").evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top)));
      expect(heights[0]).toBe(heights[1]);
      // Talrækken har selv intet navn at læse op; den låner etikettens.
      await expect(page.locator("tfoot tr").nth(1)).toHaveAccessibleName("Total · 24 riders");
      const labelLines = await page.getByRole("rowheader", { name: "Total · 24 riders" }).evaluate((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      });
      expect(labelLines).toBe(1);
      await page.getByRole("button", { name: /full table/i }).click();
    } else {
      await expect(foot).toContainText("181,560 CZ$");
      await expect(foot).toContainText("years");
    }

    // Tallene regnes på de viste rækker.
    await page.getByLabel("Listed only").check();
    await expect(page.getByRole("rowheader", { name: "Total · 8 riders" })).toBeVisible();
    await expect(foot).not.toContainText("7,917,000 CZ$");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
  });

  const goto = async (page: Page, args = "") => {
    await page.goto(`/iframe.html?id=${id}&viewMode=story&globals=theme:light;locale:en&args=${args}`);
    await expect(page.locator("#storybook-root tbody tr").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
  };

  // På en tabel, der ikke kan rulle vandret, må linjen aldrig ændre bredden. På telefon må
  // den heller ikke ændre navnekolonnen eller rækkernes højde. To summer må aldrig støde sammen.
  for (const [width, layouts] of [
    [320, ["standard", "lead", "four"]], [360, ["standard", "lead", "four"]], [390, ["standard", "lead", "four"]],
    [700, ["standard"]], [1024, ["standard", "wide"]], [1440, ["standard", "wide"]], [1536, ["standard", "wide"]],
  ] as const) {
    for (const layout of layouts) {
      test(`${id} / sumlinjen ændrer ikke tabellen (${width} px, ${layout})`, async ({ page }, testInfo) => {
        const phone = width < 641;
        test.skip(testInfo.project.name.startsWith("mobile-") !== phone, "bredden hører til den anden slags skærm");
        await page.setViewportSize({ width, height: phone ? 760 : 900 });
        await goto(page, `layout:${layout}`);
        const row = page.locator("tfoot[data-table-summary] tr");
        for (const amounts of [null, ["10,800,000 CZ$", "108,000 CZ$"], ["108,000,000 CZ$", "1,080,000 CZ$"]]) {
          if (amounts) await setAmounts(page, amounts);
          await settled(page);
          const m = await measureSums(page);
          const scrolls = !phone && m.without.table > m.frame + 1;
          expect(m.fit === "wide", `${amounts} kan rulle`).toBe(scrolls);
          if (!scrolls) expect(Math.round(m.with.table - m.without.table), `${amounts} bredde`).toBe(0);
          if (phone) expect(m.with, `${amounts} navn og rækker`).toEqual(m.without);
          expect(m.tight, `${amounts} luft`).toBe(0);
          expect(m.outside, `${amounts} afskåret`).toEqual([]);
          expect(m.height).toBeLessThanOrEqual(84);
          // Er der plads, står linjen som på tegningen: én linje på 40 px. Kan tabellen rulle,
          // falder CZ$ ned under tallet (52 px), så summerne ikke gør tabellen endnu bredere.
          if (!phone && (scrolls || layout === "standard")) expect(m.height).toBe(scrolls ? 52 : 40);
        }
        // Formen ligger fast, når intet ændrer sig: ingen måling i ring og intet flimmer.
        const changes = await row.evaluate(async (tr) => {
          for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
          let count = 0;
          const observer = new MutationObserver((list) => { count += list.length; });
          observer.observe(tr, { attributes: true, attributeFilter: ["data-fit"] });
          for (let i = 0; i < 20; i += 1) await new Promise(requestAnimationFrame);
          observer.disconnect();
          return count;
        });
        expect(changes).toBe(0);
      });
    }
  }

  test(`${id} / vandret rul: en sum er fuldt synlig, når dens kolonne er det`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("mobile-"), "telefonens tabel ruller ikke");
    await page.setViewportSize({ width: 1000, height: 900 });
    await goto(page, "layout:wide");
    await setAmounts(page, ["108,000,000 CZ$", "1,080,000 CZ$"]);
    await settled(page);
    const result = await page.evaluate(async () => {
      const foot = document.querySelector<HTMLElement>("tfoot[data-table-summary]")!;
      const table = foot.closest("table")!;
      const frame = table.parentElement!;
      const name = [...table.tHead!.rows[0].cells].find((cell) => cell.textContent === "Rider")!;
      const seen = new Set<string>();
      const faults: string[] = [];
      for (let x = 0; x <= frame.scrollWidth - frame.clientWidth; x += 23) {
        frame.scrollLeft = x;
        await new Promise(requestAnimationFrame);
        const edge = frame.getBoundingClientRect();
        const pinned = name.getBoundingClientRect();
        const label = foot.querySelector("th [data-sum-text]")!.getBoundingClientRect();
        if (Math.abs(pinned.right - name.offsetWidth - Math.max(edge.left, pinned.left)) > 1) faults.push(`${x}: navnet`);
        const labelHit = (at: number) => document.elementFromPoint(at, (label.top + label.bottom) / 2)?.closest("th") != null;
        if (label.left < edge.left + 15 || label.right > pinned.right || !labelHit(label.left + 2) || !labelHit(label.right - 2)) faults.push(`${x}: etiketten`);
        for (const text of foot.querySelectorAll<HTMLElement>("td [data-sum-text]")) {
          const cell = text.closest("td")!.getBoundingClientRect();
          const box = text.getBoundingClientRect();
          if (box.left < cell.left || box.right > cell.right) faults.push(`${x}: ${text.textContent} uden for sin kolonne`);
          if (cell.left < pinned.right - 1 || cell.right > edge.right + 1) continue;
          seen.add(text.textContent!);
          for (const at of [box.left + 2, box.right - 2]) {
            if (!text.contains(document.elementFromPoint(at, (box.top + box.bottom) / 2))) faults.push(`${x}: ${text.textContent} dækket`);
          }
        }
      }
      return { faults, seen: seen.size, scrolled: frame.scrollLeft > 184 };
    });
    expect(result).toEqual({ faults: [], seen: 3, scrolled: true });
  });

  test(`${id} / en lang etiket brydes og skæres ikke`, async ({ page }, testInfo) => {
    const phone = testInfo.project.name.startsWith("mobile-");
    await page.setViewportSize({ width: phone ? 320 : 1000, height: 760 });
    await goto(page, `label:long;layout:${phone ? "four" : "wide"}`);
    if (!phone) await page.evaluate(() => { document.querySelector("tfoot")!.closest("table")!.parentElement!.scrollLeft = 300; });
    await settled(page);
    const m = await measureSums(page);
    expect(m.label).toEqual({ text: "Total · 24 riders in the whole squad", cut: false });
    expect(m.tight).toBe(0);
    expect(m.height).toBeLessThanOrEqual(84);
  });

  test(`${id} / en etiket, der får en linje mere uden at blive bredere, lægger sig ikke oven i en sum`, async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("mobile-"), "kun telefonens etiket deler plads med summerne");
    await page.setViewportSize({ width: 320, height: 760 });
    await goto(page, "label:long;layout:four");
    const label = page.locator("tfoot th [data-sum-text]");
    const before = (await label.boundingBox())!;
    await label.evaluate((el) => { el.textContent += " today, all of them"; });
    await settled(page);
    const after = (await label.boundingBox())!;
    expect(after.width).toBe(before.width);
    expect(after.height).toBeGreaterThan(before.height);
    expect((await measureSums(page)).tight).toBe(0);
  });

  test(`${id} / linjen følger rammen, når kun rammen ændrer sig`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("mobile-"), "telefonens tabel ruller ikke");
    await page.setViewportSize({ width: 1000, height: 900 });
    await goto(page, "layout:wide");
    await setAmounts(page, ["108,000,000 CZ$", "1,080,000 CZ$"]);
    await settled(page);
    const narrow = await measureSums(page);
    expect(narrow.fit).toBe("wide");
    // Lige bred nok til rækkerne, men ikke til summernes fulde bredde: ingen kolonne flytter sig selv.
    const room = Math.ceil(narrow.without.table) + 12;
    expect(narrow.with.table).toBeGreaterThan(room);
    await page.setViewportSize({ width: 1000 + room - narrow.frame, height: 900 });
    await settled(page);
    const wide = await measureSums(page);
    expect(wide.frame).toBe(room);
    expect(wide.fit).not.toBe("wide");
    expect(wide.with.table).toBeLessThanOrEqual(room + 0.5);
    await page.setViewportSize({ width: 1000, height: 900 });
    await settled(page);
    expect((await measureSums(page)).fit).toBe("wide");
  });

  test(`${id} / linjen følger kolonnerne, når kun de flytter sig`, async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("mobile-"), "kolonnerne er smallest på telefon");
    await page.setViewportSize({ width: 390, height: 760 });
    await goto(page);
    await page.getByRole("button", { name: "Salary" }).click();
    // Tallet fylder mere end kolonnen, så summens egen bredde ikke ændrer sig med den.
    await setAmounts(page, ["920,000 CZ$", "181,560 CZ$"]);
    await settled(page);
    expect((await measureSums(page)).fit).toBe("");
    await page.evaluate(() => {
      const table = document.querySelector("tfoot")!.closest("table")!;
      const at = [...table.tHead!.rows[0].cells].findIndex((cell) => /Salary/.test(cell.textContent!));
      for (const row of [...table.tHead!.rows, ...table.tBodies[0].rows]) row.cells[at].textContent = "1";
    });
    await settled(page);
    const m = await measureSums(page);
    expect(m.fit).toBe("rows");
    expect(m.tight).toBe(0);
  });

  test(`${id} / observatørerne ryddes op, og en gentegning måler ikke igen`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("mobile-"), "samme kode på telefon");
    await page.addInitScript(() => {
      const Native = window.ResizeObserver;
      const live = new Map<ResizeObserver, Set<Element>>();
      let made = 0;
      window.ResizeObserver = class extends Native {
        observe(target: Element) { if (target.matches("[data-sum-text]") && !live.get(this)?.has(target)) made += 1; live.set(this, (live.get(this) ?? new Set()).add(target)); super.observe(target); }
        disconnect() { live.delete(this); super.disconnect(); }
      };
      const sums = () => [...live.values()].filter((targets) => [...targets].some((el) => el.matches("[data-sum-text]")));
      (window as any).sumObserved = () => made;
      (window as any).sumObservers = () => ({ count: sums().length, stale: sums().filter((targets) => [...targets].some((el) => !el.isConnected)).length });
    });
    await goto(page);
    const observers = () => page.evaluate(() => (window as any).sumObservers());
    expect(await observers()).toEqual({ count: 1, stale: 0 });
    for (const width of [390, 1440, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      expect(await observers()).toEqual({ count: 1, stale: 0 });
    }
    // Filteret skifter rækkerne, men ikke kolonnesættet: samme observatør, ingen ny opsætning.
    const made = await page.evaluate(() => (window as any).sumObserved());
    await page.getByLabel("Listed only").check();
    await settled(page);
    expect(await observers()).toEqual({ count: 1, stale: 0 });
    expect(await page.evaluate(() => (window as any).sumObserved())).toBe(made);
  });

  test(`${id} / fokus lander aldrig bag linjen`, async ({ page }, testInfo) => {
    const phone = testInfo.project.name.startsWith("mobile-");
    await page.setViewportSize({ width: phone ? 320 : 1440, height: 760 });
    await goto(page, `label:long;layout:${phone ? "four" : "wide"}`);
    if (phone) await page.evaluate(() => document.documentElement.style.setProperty("--cz-mobile-nav-offset", "56px"));
    const result = await page.evaluate(() => {
      const foot = document.querySelector("tfoot[data-table-summary]")!;
      const rows = [...foot.closest("table")!.tBodies[0].rows];
      const bar = foot.querySelector("th")!; // cellerne er faste, ikke selve <tfoot>
      const hidden: number[] = [];
      for (const [i, row] of rows.entries()) {
        const button = document.createElement("button");
        button.textContent = "x";
        row.cells[row.cells.length - 1].replaceChildren(button);
        // Som tabellens egne piletaster: rul kun så langt, som det er nødvendigt.
        button.focus({ preventScroll: true });
        button.scrollIntoView({ block: "nearest" });
        if (button.getBoundingClientRect().bottom > bar.getBoundingClientRect().top) hidden.push(i);
      }
      return { rows: rows.length, hidden };
    });
    expect(result).toEqual({ rows: 24, hidden: [] });
  });
}

// Den virtualiserede krop (over 100 rækker) findes kun i rammens "box"-form (Safari, Firefox),
// så den fremtvinges her. Kroppen låser kolonnerne til deres målte bredde.
test("taste-table--summary / over 100 rækker: linjen låses ikke med i kolonnernes bredde", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith("mobile-"), "kun computerens tabel virtualiseres");
  await page.addInitScript(() => { CSS.supports = () => false; });
  const read = async (args: string) => {
    await page.goto(`/iframe.html?id=taste-table--summary&viewMode=story&globals=theme:light;locale:en&args=count:120;${args}`);
    await expect(page.locator("#storybook-root thead th").first()).toHaveAttribute("style", /min-width/);
    await page.evaluate(() => document.fonts.ready);
    const state = () => page.evaluate(() => {
      const table = document.querySelector("#storybook-root table") as HTMLTableElement;
      return {
        rows: table.tBodies[0].rows.length,
        table: Math.round(table.getBoundingClientRect().width),
        frame: table.parentElement!.clientWidth,
        locks: [...table.tHead!.rows[0].cells].map((th) => Math.round(parseFloat(th.style.minWidth))),
        fit: table.tFoot?.rows[0].dataset.fit ?? "",
      };
    });
    await settled(page);
    const start = await state();
    // Nye rækker ruller ind, mens linjen er bred: låsen må stadig kun kende rækkerne.
    await page.evaluate(() => { document.querySelector("#storybook-root table")!.parentElement!.scrollTop = 2400; });
    await settled(page);
    return { start, end: await state() };
  };
  const plain = await read("layout:standard;total:!false");
  const summed = await read("layout:standard");
  expect(summed.start.rows).toBeLessThan(120);
  expect([summed.start.table, summed.end.table]).toEqual([plain.start.table, plain.end.table]);
  expect(summed.end.table).toBe(summed.end.frame);

  await page.setViewportSize({ width: 1000, height: 900 });
  const plainWide = await read("layout:wide;total:!false");
  const summedWide = await read("layout:wide");
  expect(summedWide.start.fit).toBe("wide");
  expect(summedWide.start.locks).toEqual(plainWide.start.locks);
  expect(summedWide.end.locks).toEqual(plainWide.end.locks);
});

// Uden sumlinje skal den virtualiserede krop stå som før #9447: kolonnerne læses og låses
// én ad gangen, så tabellen fylder rammen. Læses alle først, bliver den 62 px bredere ved 1200 px.
test("taste-table--summary / over 100 rækker uden sumlinje: samme bredde og rækkehøjde som før", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith("mobile-"), "kun computerens tabel virtualiseres");
  await page.addInitScript(() => { CSS.supports = () => false; });
  for (const width of [1200, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const read = async (count: number) => {
      await page.goto(`/iframe.html?id=taste-table--summary&viewMode=story&globals=theme:light;locale:en&args=count:${count};total:!false`);
      // goto er færdig, før historien er tegnet: uden ventetiden læses en tabel, der ikke findes endnu.
      await expect(page.locator("#storybook-root tbody tr").first()).toBeVisible();
      if (count > 100) await expect(page.locator("#storybook-root thead th").first()).toHaveAttribute("style", /min-width/);
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      return page.evaluate(async () => {
        const table = document.querySelector("#storybook-root table") as HTMLTableElement;
        const frame = table.parentElement!;
        const size = () => ({
          extra: Math.round(table.getBoundingClientRect().width) - frame.clientWidth,
          row: Math.round(table.querySelector("tbody tr:not([data-virtual-spacer])")!.getBoundingClientRect().height),
        });
        const start = size();
        frame.scrollTop = 2400;
        for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
        return [start, size()];
      });
    };
    const short = await read(24);
    expect(short[0].extra).toBe(0);
    expect(await read(160), `${width} px`).toEqual([short[0], short[0]]);
  }
});
