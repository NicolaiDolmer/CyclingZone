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
          expect(await heads()).toEqual(["place", "team", "change", "points", "wins"]);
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
