// Run from frontend with the loopback PG17 fixture launcher.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { columns, metrics, readPublicRows, sortRows } from "../../src/components/roadmapContributions/publicRows.ts";
import type { Contribution, SortColumn } from "../../src/components/roadmapContributions/publicRows.ts";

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
      const mobile = width <= 640;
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
          await page.evaluate(() => document.fonts.ready);
          await expect(page.getByRole("table")).toHaveCount(1);
          await expect(page.getByRole("tab").first()).toHaveText(labels.season);
          await expect(page.getByRole("tab", { name: labels.season })).toHaveAttribute("aria-selected", "true");
          assert.deepEqual(season.find(({ handle }) => handle === "Preview Cirrus"), {
            teamId: season.find(({ handle }) => handle === "Preview Cirrus")?.teamId,
            handle: "Preview Cirrus", rated: 2, shipped: 1, strong: 1, authored: 1,
          });
          const longHandle = season.find(({ handle }) => handle.length > 50)?.handle;
          assert.ok(longHandle);
          const longCell = table.getByRole("rowheader", { name: longHandle, exact: true });
          const longLink = longCell.getByRole("link", { name: longHandle });
          const teamId = season.find(({ handle }) => handle === longHandle)?.teamId;
          await expect(longLink).toHaveAttribute("href", `/managers/${teamId}`);
          await expect(longCell).toBeVisible();
          async function checkRows(rows: Contribution[], metric: SortColumn, ascending: boolean) {
            const expected = sortRows(rows, metric, ascending, language);
            await expect(table.getByRole("rowheader")).toHaveText(expected.map((row) => row.handle));
            for (const [index, row] of expected.entries()) {
              await expect(table.locator("tbody tr").nth(index).locator("td")).toHaveText(
                metrics.map((key) => String(row[key]))
              );
            }
          }
          const nameText = (handle: string) => table.getByRole("link", { name: handle, exact: true }).locator("span");
          const isClipped = (el: HTMLElement) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
          async function checkBounds() {
            assert.ok(await longLink.locator("span").evaluate((name, mobileViewport) => {
              const style = getComputedStyle(name);
              return (mobileViewport
                ? style.webkitLineClamp === "2" && name.clientHeight <= parseFloat(style.lineHeight) * 2 + 1
                : style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis")
                && document.documentElement.scrollWidth <= innerWidth;
            }, mobile), "Responsive name clamp without page overflow");
            assert.ok(await longLink.locator("span").evaluate(isClipped), "The long fixture name is truncated");
            assert.equal(await nameText("Preview Boreal").evaluate(isClipped), false, "Preview Boreal is fully visible");
            const padding = await table.locator("tbody tr").first().locator("td:visible").evaluateAll((cells) =>
              cells.map((cell) => parseFloat(getComputedStyle(cell).paddingRight))
            );
            assert.ok(padding.every((value) => value === padding[0] && value >= 8), "Every number gets at least the compact right gutter");
            const headers = await table.getByRole("button").all();
            for (const header of headers) {
              const box = await header.boundingBox();
              assert.ok(box && box.width >= 44 && box.height >= 44, "44px header control");
              assert.ok(await header.evaluate((button) => {
                const style = getComputedStyle(button);
                return style.overflowWrap === "normal" && style.wordBreak === "normal"
                  && button.scrollWidth <= button.clientWidth + 1;
              }), "Header words fit without forced breaks");
            }
          }
          await checkRows(season, "rated", false);
          await expect(table.getByRole("columnheader")).toHaveCount(mobile ? 4 : 5);
          await checkBounds();
          const boreal = table.getByRole("link", { name: "Preview Boreal", exact: true });
          const tooltip = page.getByRole("tooltip", { includeHidden: true });
          await boreal.focus();
          await expect(tooltip.filter({ hasText: "Preview Boreal" })).toHaveCount(0);
          await boreal.hover();
          await expect(tooltip.filter({ hasText: "Preview Boreal" })).toHaveCount(0);
          await page.mouse.move(0, 0);
          await boreal.blur();
          if (mobile) {
            const manager = await table.getByRole("columnheader", { name: labels.manager }).boundingBox();
            const bounds = await table.boundingBox();
            assert.ok(manager && bounds && Math.abs(manager.width / bounds.width - 0.46) < 0.02);
            for (const key of ["rated", "shipped", "strong"] as const) {
              assert.match(labels.short[key], /^\p{L}+$/u, "Compact headers must be a whole word");
              const header = table.getByRole("columnheader", { name: labels[key], exact: true });
              await expect(header).toHaveAttribute("title", labels[key]);
              await expect(header.getByRole("button", { name: labels[key], exact: true })).toHaveText(labels.short[key]);
              const textDifference = await header.evaluate((cell) => {
                const table = cell.closest("table")!;
                const columnIndex = (cell as HTMLTableCellElement).cellIndex;
                const number = table.tBodies[0].rows[0].cells[columnIndex];
                const label = cell.querySelector("button > span")!;
                const range = document.createRange();
                range.selectNodeContents(label);
                const labelRight = range.getBoundingClientRect().right;
                range.selectNodeContents(number);
                return labelRight - range.getBoundingClientRect().right;
              });
              assert.ok(Math.abs(textDifference) <= 1, `${key} label and number right edges differ by ${textDifference}px`);
            }
          }
          const file = `${out}/${language}-${width}x${viewport.height}-${colorScheme}`;
          if (["en", "da"].includes(language)) await page.screenshot({ path: `${file}.png` });
          if (mobile) await longLink.tap();
          else await longLink.hover();
          await expect(page.getByRole("tooltip", { includeHidden: true }).filter({ hasText: longHandle })).toBeVisible();
          if (language === "da" && colorScheme === "light" && width !== 320) {
            await page.screenshot({ path: `${file}-name.png` });
          }
          if (mobile) {
            await page.getByRole("button", { name: common.fullTable }).tap();
            await expect(table.getByRole("columnheader")).toHaveCount(5);
            await expect(page.getByRole("table")).toHaveCount(1);
            await checkBounds();
            const scroller = page.getByRole("region", { name: common.fullTable });
            assert.ok(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth), "Full table has horizontal scroll");
            for (const metric of metrics) {
              await expect(table.getByRole("button", { name: labels[metric], exact: true })).toHaveText(labels[metric]);
            }
            if (["en", "da"].includes(language) && width === 320) {
              await page.screenshot({ path: `${file}-full.png` });
              if (language === "da" && colorScheme === "light") {
                await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
                await page.screenshot({ path: `${file}-full-right.png` });
                await scroller.evaluate((el) => { el.scrollLeft = 0; });
              }
            }
          }
          const nameHeader = table.getByRole("button", { name: labels.manager, exact: true });
          if (mobile) await nameHeader.tap();
          else await nameHeader.press("Enter");
          await checkRows(season, "handle", true);
          const [all] = await Promise.all([
            responseRows("all"),
            page.getByRole("tab", { name: labels.all }).click(),
          ]);
          assert.notDeepEqual(all, season);
          await checkRows(all, "handle", true);
          if (mobile) await expect(page.getByRole("button", { name: common.fullTable })).toHaveAttribute("aria-pressed", "true");
          for (const metric of columns) {
            const label = labels[metric === "handle" ? "manager" : metric];
            const header = table.getByRole("button", { name: label, exact: true });
            const cell = table.getByRole("columnheader", { name: label, exact: true });
            const ascending = false;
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
          const [back] = await Promise.all([
            responseRows("season"),
            page.getByRole("tab", { name: labels.season }).click(),
          ]);
          await checkRows(back, "authored", true);
          if (mobile) await expect(page.getByRole("button", { name: common.fullTable })).toHaveAttribute("aria-pressed", "true");
          if (language === "en" && width === 390 && colorScheme === "light") {
            // Profile links preserve their real app route and respect its normal sign-in guard.
            await longLink.tap();
            await expect(page.getByRole("tooltip", { includeHidden: true }).filter({ hasText: longHandle })).toBeVisible();
            await longLink.tap();
            await expect(page).toHaveURL(new RegExp(`/login.*${teamId}`));

            let retryResult = false;
            await page.route("**/api/local-roadmap-contributions?period=season", (route) =>
              retryResult ? route.fulfill({ json: { rows: [] } }) : route.fulfill({ status: 503 })
            );
            await page.goto(`${origin}/roadmap/contributions`);
            const failure = page.getByRole("alert").filter({ hasText: labels.error });
            await expect(failure).toBeVisible();
            retryResult = true;
            await failure.getByRole("button", { name: labels.retry }).tap();
            await expect(page.getByText(labels.emptyTitle)).toBeVisible();
            await expect(page.getByText(labels.empty)).toBeVisible();
            const vote = page.getByRole("link", { name: labels.emptyAction, exact: true });
            await expect(vote).toHaveAttribute("href", "/roadmap?tab=vote");
            await expect(vote).toBeVisible();
            await vote.tap();
            await expect(page).toHaveURL(/\/roadmap\?tab=vote$/);
          }
          assert.deepEqual(errors, []);
          console.log(`${language} ${width}px ${colorScheme}: table, periods, full names, five columns, both directions, and retained controls passed`);
        } finally {
          await context.close();
        }
      }
    }
  }
} finally {
  await browser.close();
}
