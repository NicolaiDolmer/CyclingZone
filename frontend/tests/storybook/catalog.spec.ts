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
      expect(Math.round(bar!.height)).toBe(40);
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
        range.selectNodeContents(cell.querySelector("span")!.firstChild!);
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

  // Sumlinjen må ikke gøre telefonens tabel bredere, og teksterne må ikke ramme hinanden.
  // Dokumentets bredde afslører det ikke: rammen klipper, så tabellen måles mod rammen.
  for (const width of [320, 360, 390]) {
    test(`${id} / sumlinjen gør ikke tabellen bredere på telefon (${width} px)`, async ({ page }, testInfo) => {
      test.skip(!testInfo.project.name.startsWith("mobile-"), "kun telefonens tabel");
      await page.setViewportSize({ width, height: 760 });
      await page.goto(`/iframe.html?id=${id}&viewMode=story&globals=theme:light;locale:en`);
      await expect(page.locator("tfoot[data-table-summary]")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const measure = () => page.evaluate(() => {
        const foot = document.querySelector<HTMLElement>("tfoot[data-table-summary]")!;
        const table = foot.closest("table")!;
        const texts = [...foot.querySelectorAll("[data-sum-text]")].map((el) => el.getBoundingClientRect());
        const gaps = texts.slice(1).map((box, i) => box.left - texts[i].right);
        const withSum = table.getBoundingClientRect().width;
        foot.style.display = "none";
        const without = table.getBoundingClientRect().width;
        foot.style.display = "";
        return { extra: Math.round(withSum - without), smallestGap: Math.min(...gaps) };
      });
      const standard = await measure();
      expect(standard.extra).toBe(0);
      expect(standard.smallestGap).toBeGreaterThanOrEqual(8);
      await page.getByRole("button", { name: "Salary" }).click();
      await expect(page.locator("tfoot")).toContainText("181,560 CZ$");
      const withSalary = await measure();
      expect(withSalary.extra).toBe(0);
      expect(withSalary.smallestGap).toBeGreaterThanOrEqual(8);

      // Store beløb og en smal kolonne: to summer må aldrig støde sammen til ét tal.
      for (const [value, salary] of [["10,800,000", "108,000"], ["108,000,000", "1,080,000"]]) {
        await page.evaluate(([big, small]) => {
          const table = document.querySelector("tfoot[data-table-summary]")!.closest("table")!;
          const heads = [...table.tHead!.rows[0].cells];
          const at = heads.findIndex((cell) => /Salary/.test(cell.textContent ?? "") || cell.dataset.narrow === "1");
          heads[at].dataset.narrow = "1";
          heads[at].textContent = "Pay";
          for (const row of table.tBodies[0].rows) if (row.cells[at]) row.cells[at].textContent = "4,500";
          const sums = [...table.tFoot!.querySelectorAll("td [data-sum-text]")];
          sums[0].textContent = `${big} CZ$`;
          sums[1].textContent = `${small} CZ$`;
        }, [value, salary]);
        await expect.poll(async () => (await measure()).smallestGap).toBeGreaterThanOrEqual(8);
        if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${testInfo.project.name}-${id}-${width}-${value.length}.png` });
        const overflow = await page.evaluate(() => {
          const table = document.querySelector("tfoot[data-table-summary]")!.closest("table")!;
          return Math.round(table.getBoundingClientRect().width - table.parentElement!.getBoundingClientRect().width);
        });
        if (width >= 360 && value === "10,800,000") expect(overflow, `${value} på ${width} px`).toBeLessThanOrEqual(0);
      }
    });
  }
}