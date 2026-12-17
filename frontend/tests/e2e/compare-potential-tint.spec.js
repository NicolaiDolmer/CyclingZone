// Forward-guard for the malformed-Tailwind regression on RiderComparePage's
// "Potential" row: the highlighted row carried `bg-cz-accent/10/30` (two opacity
// modifiers → invalid class → Tailwind emitted nothing → no tint rendered).
// This spec asserts the row gets a real accent tint while the regular stat rows
// stay transparent, so a future double-modifier slip fails CI instead of shipping
// an invisible highlight.
import { test, expect } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage } from "./fixtures.js";

test("compare potential row renders an accent tint, not a transparent/no-op background", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);

  // Deep-link two riders; the scouting-estimates mock returns non-null for both,
  // so the gated Potential row (`scouting.estimateFor(r.id) !== null`) renders.
  await page.goto("/compare?ids=rider-1,rider-2");

  // Locale- and icon-independent anchor for the Potential row. (#1639 swapped the
  // ◆ glyph for a StarIcon SVG, so we key off a stable data-testid, not the marker.)
  const potentialRow = page.locator('[data-testid="compare-potential-row"]:visible').first();
  await expect(potentialRow).toBeVisible();

  const styles = await potentialRow.evaluate(potentialRow => {
    const container = potentialRow?.parentElement;
    // First grid row that is NOT the potential row = a regular stat row (transparent).
    const statRow = container
      ? [...container.children].find(c => c !== potentialRow && c.className.includes("grid"))
      : null;
    const bg = el => (el ? getComputedStyle(el).backgroundColor : null);
    return { potentialBg: bg(potentialRow), statBg: bg(statRow) };
  });

  // Potential row must have a painted background (the accent tint), not transparent.
  expect(styles.potentialBg).toBeTruthy();
  expect(styles.potentialBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(styles.potentialBg).not.toBe("transparent");

  // Regular stat rows stay transparent — confirms the tint is the row's own, the
  // highlight reads as distinct, and we didn't accidentally tint the whole table.
  expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(styles.statBg);
});

test("#7925 stacks rider comparisons without horizontal overflow at 390px", async ({ page, isMobile }) => {
  test.skip(!isMobile, "mobile comparison layout");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date("2026-11-25T12:00:00Z"));
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
  await page.goto("/compare?ids=rider-1,rider-2");

  const riders = page.getByTestId("compare-mobile-stack").getByTestId("compare-rider-card");
  await expect(riders).toHaveCount(2);
  await expect(riders.nth(0)).toBeVisible();
  await expect(riders.nth(1)).toBeVisible();
  const first = await riders.nth(0).boundingBox();
  const second = await riders.nth(1).boundingBox();
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(second.y).toBeGreaterThan(first.y + first.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.getByTestId("compare-mobile-stack").evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  // P16 (#9447): krydset skal have en rigtig trykflade på mindst 44 × 44 px på telefon.
  const remove = riders.nth(1).getByRole("button", { name: /fjern fra sammenligning|remove from comparison/i });
  const removeBox = await remove.boundingBox();
  expect(removeBox).not.toBeNull();
  expect(removeBox.width).toBeGreaterThanOrEqual(44);
  expect(removeBox.height).toBeGreaterThanOrEqual(44);
  await remove.click();
  await expect(riders).toHaveCount(1);
});

// #9447 (designgennemgang 17/12): den tomme side følger skabelonens tomme
// tilstand (PAGE_TEMPLATES "Canonical states", TASTE P6): en titel der er en
// handling, én sætning og én knap der fører videre. Søgefeltet er kittets Input.
test("#9447 empty compare page names an action and links to the rider database", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
  await page.goto("/compare");

  await expect(page.getByRole("heading", { name: "Sammenlign ryttere" })).toBeVisible();
  await expect(page.getByText("Vælg din første rytter til sammenligningen")).toBeVisible();
  const cta = page.getByRole("link", { name: "Åbn rytterdatabasen" });
  await expect(cta).toBeVisible();
  await expect(cta).toHaveAttribute("href", "/riders");

  // Kittets Input (fieldStyles.controlClass) har kortets flade og 5 px hjørner,
  // ikke den grå flade og guldkant det håndlavede felt havde.
  const search = page.getByRole("textbox", { name: "Søg rytter at tilføje..." });
  await expect(search).toBeVisible();
  await expect(search).toHaveClass(/\bbg-cz-card\b/);
  await expect(search).not.toHaveClass(/focus:border-cz-accent/);

  // TASTE P3: værdien i søgeresultatet står i --text-1, aldrig i guld.
  await search.fill("an");
  const value = page.locator("span.font-mono", { hasText: "CZ$" }).first();
  await expect(value).toBeVisible();
  await expect(value).toHaveClass(/\btext-cz-1\b/);
  await expect(value).not.toHaveClass(/text-cz-accent/);
});
