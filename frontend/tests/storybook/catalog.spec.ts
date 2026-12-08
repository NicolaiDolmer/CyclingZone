import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

type Entry = { id: string; type: string; title: string };
const { entries } = JSON.parse(readFileSync(new URL("../../storybook-static/index.json", import.meta.url), "utf8")) as {
  entries: Record<string, Entry>;
};

const stories = Object.values(entries).filter((entry) => entry.type === "story" && entry.title.startsWith("TASTE/"));
const compare = process.platform === "linux" && process.env.PW_SNAPSHOT_BASELINE === "linux-container";

test("indexes the catalog and both wireframes", () => {
  expect(stories.map(({ id }) => id)).toEqual(expect.arrayContaining([
    "taste-table--riders",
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
        await expect(page.getByRole("tooltip")).toContainText("0-100");
      }
      if (id === "taste-controls--rider-hover-card") {
        await expect(page.getByRole("dialog")).toContainText("Northern Racing");
      }
      if (["taste-ridernamecell--marks", "taste-wireframes-fatigue--before", "taste-wireframes-fatigue--after"].includes(id)) {
        await expect(page.getByTestId("champion-jersey-world")).toBeVisible();
      }

      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator("html")).toHaveJSProperty("scrollWidth", page.viewportSize()?.width);
      expect(errors).toEqual([]);

      const name = `${id}-${theme}.png`;
      if (compare) {
        await expect(page).toHaveScreenshot(name, { fullPage: true });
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
