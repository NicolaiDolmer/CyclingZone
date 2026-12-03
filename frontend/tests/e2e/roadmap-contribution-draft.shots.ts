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
  for (const language of ["da", "en"]) {
    const dictionary = JSON.parse(
      await fs.readFile(
        new URL(`../../public/locales/${language}/roadmap.json`, import.meta.url),
        "utf8"
      )
    ).contributions;
    const labels = metrics.map((key) => dictionary[key]);
    for (const mobile of [true, false])
      for (const theme of ["light", "dark"] as const) {
        const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
        const context = await browser.newContext({
          viewport,
          colorScheme: theme,
          hasTouch: mobile,
          isMobile: mobile,
          serviceWorkers: "block",
          locale: language === "da" ? "da-DK" : "en-US",
        });
        await context.route("**/*", (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          return route.continue();
        });
        await context.addInitScript((locale) => {
          localStorage.setItem("cz_lang", locale);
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
        }, language);
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const apiResponse = (period: string) =>
          page.waitForResponse(
            (response) =>
              response.url() === `${origin}/api/local-roadmap-contributions?period=${period}` &&
              response.ok()
          );
        await page.goto(`${origin}/roadmap`, { waitUntil: "domcontentloaded" });
        const entry = page.getByRole("link", { name: dictionary.title });
        await expect(entry).toBeVisible();
        await expect(entry).toHaveAttribute("href", "/roadmap/contributions");
        const [initial] = await Promise.all([
          apiResponse("season"),
          mobile ? entry.tap() : entry.click(),
        ]);
        const season = readPublicRows(await initial.json());
        assert.ok(
          season.length > 1,
          "The integrated synthetic fixture must include several managers"
        );
        const list = mobile
          ? page.getByRole("list", { name: dictionary.title })
          : page.getByRole("table", { name: dictionary.title });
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
        const seasonTab = page.getByRole("tab", { name: dictionary.season });
        const allTab = page.getByRole("tab", { name: dictionary.all });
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
        const controls = [
          seasonTab,
          allTab,
          ...(await panel.locator("button:visible, select:visible").all()),
        ];
        for (const button of controls) {
          const box = await button.boundingBox();
          assert.ok(box && box.height >= 44 && box.width >= 44, "44px minimum target");
        }
        await page.screenshot({
          path: `${out}/${language}-${mobile ? "390x844" : "1440x900"}-${theme}.png`,
        });
        // Reach the selector / first column using a real Tab keystroke.
        await seasonTab.focus();
        await page.keyboard.press("Tab");
        const sortControl = mobile
          ? panel.getByLabel(dictionary.sort)
          : list.getByRole("button", { name: labels[0], exact: true });
        await expect(sortControl).toBeFocused();
        const focusVisible = await sortControl.evaluate((el) => {
          const style = getComputedStyle(el);
          return (
            el.matches(":focus-visible") &&
            ((style.outlineStyle === "solid" &&
              parseFloat(style.outlineWidth) >= 2 &&
              style.outlineColor !== "transparent") ||
              (style.boxShadow !== "none" &&
                style.boxShadow !== "rgba(0, 0, 0, 0) 0px 0px 0px 0px"))
          );
        });
        assert.ok(focusVisible, "Keyboard focus must be visibly painted");
        if (language === "da" && theme === "dark" && !mobile) {
          await page.screenshot({ path: `${out}/da-keyboard-focus.png` });
        }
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
            const selector = page.getByLabel(dictionary.sort);
            await selector.tap();
            await selector.selectOption(key);
            await page.keyboard.press("Escape");
            await checkRows(all, key, false);
            await page.getByRole("button", { name: dictionary.highest }).tap();
            await checkRows(all, key, true);
            await page.getByRole("button", { name: dictionary.lowest }).tap();
          } else {
            const header = list.getByRole("button", { name: labels[i], exact: true });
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
          await expect(page.getByText(dictionary.feedback.mixed)).toBeVisible();
          assert.ok(!publicRequests.includes("/api/local-roadmap-own-feedback"));
          await page.goto(`${origin}/roadmap/my-feedback`, { waitUntil: "domcontentloaded" });
          await expect(page.getByText(dictionary.feedback.guest)).toBeVisible();
          const value = process.env.CZ_DRAFT_VIEWER_TOKEN;
          assert.ok(value, "Set CZ_DRAFT_VIEWER_TOKEN to the launcher's synthetic reviewer token");
          await context.addCookies([
            { name: "cz_draft_viewer", value, url: origin, httpOnly: true, sameSite: "Strict" },
          ]);
          await page.reload({ waitUntil: "domcontentloaded" });
          await expect(
            page.getByText(dictionary.feedback.ownScore.replace("{score}", "2"))
          ).toBeVisible();
          await page.goto(`${origin}/roadmap/contributions`, { waitUntil: "domcontentloaded" });
          await expect(page.getByRole("table")).toBeVisible();
          await expect(
            page.getByText(dictionary.feedback.ownScore.replace("{score}", "2"))
          ).toHaveCount(0);
          console.log(
            "Public decline, guest denial, own authenticated score and public separation passed"
          );
        }
        assert.deepEqual(errors, []);
        console.log(
          `${language} ${viewport.width}x${viewport.height} ${theme}: two API periods, four sort keys, interaction, 44px targets, overflow, screenshot passed`
        );
        await context.close();
      }
  }
} finally {
  await browser.close();
}
