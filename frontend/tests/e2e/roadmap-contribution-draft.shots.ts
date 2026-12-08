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
          async function checkBounds() {
            assert.ok(await longLink.locator("span").evaluate((name) => {
              const style = getComputedStyle(name);
              return style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis"
                && document.documentElement.scrollWidth <= innerWidth;
            }), "Single-line visual ellipsis without page overflow");
            if (mobile) assert.ok(await longLink.locator("span").evaluate((name) => name.scrollWidth > name.clientWidth));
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
            if (["en", "da"].includes(language) && width === 320) {
              await page.screenshot({ path: `${file}-full.png` });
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
            await expect(page.getByText(labels.empty)).toBeVisible();
            const vote = page.locator('a[href="/roadmap?tab=vote"]').filter({ visible: true });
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
