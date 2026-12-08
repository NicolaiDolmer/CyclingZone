// Run from frontend with the loopback PG17 fixture launcher.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { metrics, readPublicRows, sortRows } from "../../src/components/roadmapContributions/publicRows.ts";
import type { Contribution, Metric } from "../../src/components/roadmapContributions/publicRows.ts";

const origin = `http://127.0.0.1:${process.env.CZ_ROADMAP_PREVIEW_PORT ?? 4186}`;
const out = process.argv[2] ?? "../pr-screens/roadmap-contributions/9108-table";
await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: [
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
  ],
});

async function dictionary(language: string, ns: string) {
  return JSON.parse(await fs.readFile(new URL(`../../public/locales/${language}/${ns}.json`, import.meta.url), "utf8"));
}

try {
  for (const language of ["en", "da", "es", "fr", "nl"]) {
    const { contributions: labels } = await dictionary(language, "roadmap");
    const { table: common } = await dictionary(language, "common");
    for (const width of [1440, 390, 320]) {
      const mobile = width < 640;
      const viewport = { width, height: mobile ? 844 : 900 };
      for (const colorScheme of ["light", "dark"] as const) {
        const context = await browser.newContext({
          viewport, colorScheme, hasTouch: mobile, isMobile: mobile, serviceWorkers: "block",
        });
        try {
          await context.route("**/*", (route) =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
          );
          await context.addInitScript((locale) => {
            localStorage.setItem("cz_lang", locale);
            localStorage.setItem("cz_consent_v1", JSON.stringify({
              version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false,
              updated_at: "2026-12-08T00:00:00Z",
            }));
          }, language);
          const page = await context.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          const responseRows = async (period: string) => {
            const response = await page.waitForResponse(
              (r) => r.url() === `${origin}/api/local-roadmap-contributions?period=${period}` && r.ok()
            );
            return readPublicRows(await response.json());
          };
          await page.goto(`${origin}/roadmap`);
          const [season] = await Promise.all([
            responseRows("season"),
            page.getByRole("link", { name: labels.title }).click(),
          ]);
          const table = page.getByRole("table", { name: labels.title });
          await expect(table).toBeVisible();
          await expect(page.getByRole("table")).toHaveCount(1);
          await expect(page.getByRole("tab").first()).toHaveText(labels.season);
          await expect(page.getByRole("tab", { name: labels.season })).toHaveAttribute("aria-selected", "true");
          assert.deepEqual(season.find(({ handle }) => handle === "Preview Cirrus"), {
            handle: "Preview Cirrus", rated: 2, shipped: 1, strong: 1, authored: 1,
          });
          const longHandle = season.find(({ handle }) => handle.length > 50)?.handle;
          assert.ok(longHandle);
          const longCell = table.getByRole("rowheader", { name: longHandle, exact: true });
          await expect(longCell).toBeVisible();
          async function checkRows(rows: Contribution[], metric: Metric, ascending: boolean) {
            const expected = sortRows(rows, metric, ascending);
            await expect(table.getByRole("rowheader")).toHaveText(expected.map((row) => row.handle));
            for (const [index, row] of expected.entries()) {
              await expect(table.locator("tbody tr").nth(index).locator("td")).toHaveText(
                metrics.map((key) => String(row[key]))
              );
            }
          }
          async function checkBounds() {
            assert.ok(await longCell.evaluate((cell) => {
              const range = document.createRange();
              range.selectNodeContents(cell);
              const box = cell.getBoundingClientRect();
              return [...range.getClientRects()].every((rect) =>
                rect.left >= box.left && rect.right <= box.right + 1 &&
                rect.top >= box.top && rect.bottom <= box.bottom + 1
              ) && document.documentElement.scrollWidth <= innerWidth;
            }), "Every line of the long name must fit without page overflow");
            const headers = await table.getByRole("button").all();
            for (const header of headers) {
              const box = await header.boundingBox();
              assert.ok(box && box.width >= 44 && box.height >= 44, "44px header control");
            }
          }
          await checkRows(season, "rated", false);
          await expect(table.getByRole("columnheader")).toHaveCount(mobile ? 4 : 5);
          await checkBounds();
          const file = `${out}/${language}-${width}x${viewport.height}-${colorScheme}`;
          if (["en", "da"].includes(language)) await page.screenshot({ path: `${file}.png` });
          if (mobile) {
            await page.getByRole("button", { name: common.fullTable }).tap();
            await expect(table.getByRole("columnheader")).toHaveCount(5);
            await expect(page.getByRole("table")).toHaveCount(1);
            await checkBounds();
            if (["en", "da"].includes(language) && width === 320) {
              await page.screenshot({ path: `${file}-full.png` });
            }
          }
          const [all] = await Promise.all([
            responseRows("all"),
            page.getByRole("tab", { name: labels.all }).click(),
          ]);
          assert.notDeepEqual(all, season);
          await checkRows(all, "rated", false);
          if (mobile) await page.getByRole("button", { name: common.fullTable }).tap();
          for (const [index, metric] of metrics.entries()) {
            const header = table.getByRole("button", { name: labels[metric], exact: true });
            const cell = table.getByRole("columnheader", { name: labels[metric], exact: true });
            const ascending = index === 0;
            if (mobile) await header.tap();
            else await header.press("Enter");
            await checkRows(all, metric, ascending);
            await expect(cell).toHaveAttribute("aria-sort", ascending ? "ascending" : "descending");
            await expect(table.locator("th[aria-sort]")).toHaveCount(1);
            if (mobile) await header.tap();
            else await header.press("Space");
            await checkRows(all, metric, !ascending);
            if (!mobile) await expect(header).toBeFocused();
          }
          assert.deepEqual(errors, []);
          console.log(`${language} ${width}px ${colorScheme}: table, periods, full names, four metrics and both directions passed`);
        } finally {
          await context.close();
        }
      }
    }
  }
} finally {
  await browser.close();
}
