import { expect, test } from "@playwright/test";
import { tableLegibility } from "./lib/table-legibility";
import { openTable, tableReady, type TablePage, TABLES } from "./lib/table-legibility-pages";

// #9329 (ejer 23/12): intet skåret af, luft mellem kolonnerne, hele ord i overskrifterne, og alt,
// der kan ses uden at rulle i den gamle tabel ved 1440 px, kan også ses i den nye.

// Uden dette kører en fil i én arbejder, prøve for prøve: 7-9 min i samme lane (24/12).
// Hver prøve har sin egen side, så de kan køre samtidig og deles mellem lanerne.
test.describe.configure({ mode: "parallel" });

test.describe("Brede tabeller kan læses (#9329)", () => {
  test.skip(({ isMobile }) => isMobile, "computerens tabel");

  for (const name of Object.keys(TABLES) as (keyof typeof TABLES)[]) {
    for (const width of [1440, 1920]) {
      test(`${name}, ${width} px: intet skåret af, luft mellem kolonnerne og hele ord`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await openTable(page, name, true);
        const now = await tableLegibility(page);
        expect.soft(now.cut, "skåret tekst").toEqual([]);
        expect.soft(now.tight, "for lidt luft").toEqual([]);
        expect.soft(now.brokenHeads, "delte ord eller mere end to linjer i overskriften").toEqual([]);
      });
    }

    if (["Auktioner", "Transfers"].includes(name)) {
      // Auktioner prøves her med 8-cifrede værdier der kun kan være der ved 1920 px, når Live bud er lukket.
      // 1920 px med almindelige beløb står i 9329-auctions-table-standard.spec.ts.
      test(`${name}: den lille tekst bruges kun, hvor pladsen kræver det (ejer 23/12)`, async ({ page }) => {
        const small = page.locator("[data-table-text='small']");
        await page.setViewportSize({ width: 1920, height: 900 });
        await openTable(page, name, true);
        if (name === "Auktioner") await page.getByRole("button", { name: "Live bud", exact: true }).click();
        await expect(small).toHaveCount(0);
        await page.setViewportSize({ width: 1440, height: 900 });
        await expect(small).toHaveCount(1);
        await page.setViewportSize({ width: 1920, height: 900 });
        await expect(small).toHaveCount(0);
      });
    }

    test(`${name}, 1440 px: også på engelsk, spansk, fransk og hollandsk`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await openTable(page, name, true);
      for (const lang of ["en", "es", "fr", "nl"]) {
        await page.evaluate((code) => sessionStorage.setItem("e2e_lang", code), lang);
        await page.reload();
        await tableReady(page);
        const { cut, tight, brokenHeads } = await tableLegibility(page);
        expect.soft({ cut, tight, brokenHeads }, lang).toEqual({ cut: [], tight: [], brokenHeads: [] });
      }
    });

    test(`${name}, 1440 px: alt, der kan ses i dag uden at rulle, kan stadig ses`, async ({ page, browser }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openTable(page, name, false);
      const before = await tableLegibility(page);
      // En ny browser uden login og gemte valg, som den første.
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const next = await context.newPage();
      await openTable(next, name, true);
      const now = await tableLegibility(next);
      await context.close();
      const wanted = before.seen.flatMap((column) => (TABLES[name] as TablePage).nowCalled?.[column] ?? [column]);
      expect(wanted.filter((column) => !now.seen.includes(column)), `ses nu: ${now.seen.join(", ")}`).toEqual([]);
    });
  }
});
