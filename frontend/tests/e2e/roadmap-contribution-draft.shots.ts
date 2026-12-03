// Run from frontend against the local draft's synthetic PostgreSQL endpoint.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import type { Contribution, Metric } from "../../src/components/roadmapContributions/publicRows.ts";
import {
  metrics,
  readPublicRows,
  sortRows,
} from "../../src/components/roadmapContributions/publicRows.ts";

const origin = "http://127.0.0.1:4186";
const labels = ["Ideas rated", "Rated before launch", "Rated 5–6 at launch", "Own ideas live"];
const out = process.argv[2] ?? "../pr-screens/roadmap-contributions";
await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
  args: [
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
  ],
});
try {
  for (const mobile of [true, false])
    for (const theme of ["light", "dark"] as const) {
      const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
      const context = await browser.newContext({
        viewport,
        colorScheme: theme,
        hasTouch: mobile,
        isMobile: mobile,
        serviceWorkers: "block",
        locale: "en-US",
      });
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        return route.continue();
      });
      await context.addInitScript(() => {
        localStorage.setItem("cz_lang", "en");
        localStorage.setItem(
          "cz_consent_v1",
          JSON.stringify({
            version: 1,
            necessary: true,
            analytics: false,
            marketing: false,
            email_marketing: false,
            updated_at: "2026-12-02T00:00:00Z",
          })
        );
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const apiResponse = (period: string) =>
        page.waitForResponse(
          (response) =>
            response.url() === `${origin}/api/local-roadmap-contributions?period=${period}` &&
            response.ok()
        );
      const [initial] = await Promise.all([
        apiResponse("season"),
        page.goto(`${origin}/roadmap/contributions`, { waitUntil: "domcontentloaded" }),
      ]);
      const season = readPublicRows(await initial.json());
      assert.ok(
        season.length > 1,
        "The integrated synthetic fixture must include several managers"
      );
      const list = mobile
        ? page.getByRole("list", { name: "Roadmap contributions" })
        : page.getByRole("table", { name: "Roadmap contributions" });
      const visibleHandles = mobile ? list.locator("li strong") : list.locator("tbody th");
      async function checkRows(rows: Contribution[], key: Metric, ascending: boolean) {
        const ordered = sortRows(rows, key, ascending);
        await expect(visibleHandles).toHaveText(ordered.map((row) => row.handle));
        await expect(list.locator(mobile ? "li dd" : "tbody td")).toHaveText(
          ordered.flatMap((row) => metrics.map((metric) => String(row[metric])))
        );
      }
      await checkRows(season, "rated", false);
      const panel = page.getByRole("tabpanel");
      const seasonTab = page.getByRole("tab", { name: "This season" });
      const allTab = page.getByRole("tab", { name: "All time" });
      await expect(seasonTab).toHaveAttribute("aria-selected", "true");
      assert.equal(
        await page.locator("html").getAttribute("data-theme"),
        theme === "dark" ? "dark" : null
      );
      assert.ok(
        await list.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth
        )
      );
      const controls = [seasonTab, allTab, ...await panel.locator("button:visible, select:visible").all()];
      for (const button of controls) {
        const box = await button.boundingBox();
        assert.ok(box && box.height >= 44 && box.width >= 44, "44px minimum target");
      }
      await page.screenshot({ path: `${out}/${mobile ? "390x844" : "1440x900"}-${theme}.png` });
      const allRequest = apiResponse("all");
      if (mobile) await allTab.tap();
      else {
        await seasonTab.focus();
        await page.keyboard.press("ArrowRight");
      }
      const all = readPublicRows(await (await allRequest).json());
      await expect(allTab).toHaveAttribute("aria-selected", "true");
      assert.notDeepEqual(all, season);
      await checkRows(all, "rated", false);
      for (const [i, key] of metrics.entries()) {
        if (mobile) {
          const selector = page.getByLabel("Sort by");
          await selector.tap();
          await selector.selectOption(key);
          await page.keyboard.press("Escape");
          await checkRows(all, key, false);
          await page.getByRole("button", { name: "Highest first" }).tap();
          await checkRows(all, key, true);
          await page.getByRole("button", { name: "Lowest first" }).tap();
        } else {
          const header = list.getByRole("button", { name: labels[i] });
          await header.focus();
          await page.keyboard.press("Enter");
          await checkRows(all, key, i === 0);
          await page.keyboard.press("Space");
          await checkRows(all, key, i !== 0);
        }
      }
      if (!mobile && theme === "light") {
        const publicRequests: string[] = [];
        page.on("request", (request) => publicRequests.push(new URL(request.url()).pathname));
        await page.goto(`${origin}/roadmap/feedback`, { waitUntil: "domcontentloaded" });
        await expect(
          page.getByText("Community feedback was mixed. The idea was declined.")
        ).toBeVisible();
        assert.ok(!publicRequests.includes("/api/local-roadmap-own-feedback"));
        await page.goto(`${origin}/roadmap/my-feedback`, { waitUntil: "domcontentloaded" });
        await expect(page.getByText("Sign in to see your own rating.")).toBeVisible();
        const value = process.env.CZ_DRAFT_VIEWER_TOKEN;
        assert.ok(value, "Set CZ_DRAFT_VIEWER_TOKEN to the launcher's synthetic reviewer token");
        await context.addCookies([
          { name: "cz_draft_viewer", value, url: origin, httpOnly: true, sameSite: "Strict" },
        ]);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByText("Your idea rating was 2 out of 6.")).toBeVisible();
        await page.goto(`${origin}/roadmap/contributions`, { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("table")).toBeVisible();
        await expect(page.getByText("Your idea rating", { exact: false })).toHaveCount(0);
        console.log(
          "Public decline, guest denial, own authenticated score and public separation passed"
        );
      }
      assert.deepEqual(errors, []);
      console.log(
        `${viewport.width}x${viewport.height} ${theme}: two API periods, four sort keys, interaction, 44px targets, overflow, screenshot passed`
      );
      await context.close();
    }
} finally {
  await browser.close();
}
