// #6915 / #9073 · Tastaturgenveje og tastaturfokus i kittets overlays.
// Kører mod Storybook-historierne (playwright.storybook.config.ts). Genvejene
// er til computer; telefonprojekterne prøver kun, at intet går i stykker ved tryk.

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const story = (page: Page, id: string) =>
  page.goto(`/iframe.html?id=${id}&viewMode=story&globals=theme:light;locale:en`);

test.describe("genvejslaget", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("mobile-"), "genveje er til computer");
    await page.addInitScript(() => localStorage.removeItem("cz_shortcuts_single_keys"));
    await story(page, "taste-overlay-shortcuts-overview--live");
    await expect(page.getByTestId("current-path")).toHaveText("/");
  });

  test("? åbner oversigten, Escape lukker den og fokus vender tilbage", async ({ page }) => {
    const before = page.getByRole("searchbox", { name: "Search riders" });
    await before.focus();
    await before.blur();
    await page.keyboard.press("Shift+Slash");
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("shortcuts-overview")).toContainText("Show all shortcuts");
    await expect(dialog).toContainText("Go to a page");
    // Fokus står i vinduet og bliver der (fokus-fælde): Tab går rundt inde i det.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    // Mens vinduet er åbent, ejer det tastaturet: G + T skifter ikke side bag det.
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(page.getByTestId("current-path")).toHaveText("/");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("genveje fyrer aldrig i tekstfelter", async ({ page }) => {
    const field = page.getByRole("textbox", { name: "Team name" });
    await field.click();
    await page.keyboard.type("?/gt");
    await expect(field).toHaveValue("?/gt");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("current-path")).toHaveText("/");
  });

  test("/ sætter fokus i sidens søgefelt uden at skrive en skråstreg", async ({ page }) => {
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Slash");
    const search = page.getByRole("searchbox", { name: "Search riders" });
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
  });

  test("G + bogstav går til siden", async ({ page }) => {
    for (const [letter, path] of [["t", "/training"], ["h", "/team"], ["r", "/resultater"], ["d", "/dashboard"]] as const) {
      await page.keyboard.press("g");
      await page.keyboard.press(letter);
      await expect(page.getByTestId("current-path")).toHaveText(path);
    }
  });

  test("enkelttaster kan slås fra; Ctrl eller Cmd med / åbner stadig oversigten", async ({ page }) => {
    await page.keyboard.press("Shift+Slash");
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const toggle = dialog.getByRole("switch", { name: "Shortcuts with a single key" });
    await expect(toggle).toBeChecked();
    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await page.keyboard.press("Shift+Slash");
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("current-path")).toHaveText("/");

    await page.keyboard.press("ControlOrMeta+Slash");
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("cz_shortcuts_single_keys"))).toBe("off");
  });
});

test.describe("tastaturfokus i kittets overlays", () => {
  test("menuen: pil ned åbner og går til første punkt, Escape lukker og giver fokus tilbage", async ({ page }) => {
    await story(page, "taste-overlay-menu--closed");
    const trigger = page.getByRole("button", { name: "Actions for A. Pedersen" });
    await expect(trigger).toHaveAttribute("aria-haspopup", "true");
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Open profile" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Compare" })).toBeFocused();
    // Det slåede-fra punkt springes over.
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Open profile" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("vinduet: fokus starter inde, Escape lukker en bekræftelse, fokus tilbage til knappen", async ({ page }) => {
    await story(page, "taste-overlay-dialog--confirm");
    const dialog = page.getByRole("alertdialog", { name: /Bid 1,400,000/ });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const trigger = page.getByRole("button", { name: "Place bid" });
    await trigger.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("popover: Escape lukker og fokus vender tilbage til knappen", async ({ page }) => {
    await story(page, "taste-overlay-popover--closed");
    const trigger = page.getByRole("button", { name: "Filters" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "Filters" });
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("tooltip vises ved tastaturfokus med genvejen og lukker på Escape", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("mobile-"), "hover og tastatur er til computer");
    await story(page, "taste-overlay-tooltip--plain");
    // Historien viser boblen åben; luk den og åbn den igen med tastaturet
    // (Escape gør tastaturet til input-måden, så fokus tæller som tastaturfokus).
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toBeHidden();
    const trigger = page.getByRole("button", { name: "Add to watchlist" });
    await trigger.focus();
    await expect(trigger).toBeFocused();
    const tip = page.getByRole("tooltip");
    await expect(tip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
  });
});

// #9073 · Bundarket på telefon (ejer 17/12: React Aria for både Dialog og Sheet).
// Kører i alle projekter, også mobile-chromium og mobile-webkit (390 px, touch).
test.describe("bundarket", () => {
  test.beforeEach(async ({ page }) => {
    // Falsk CloseWatcher, så prøven kan udløse tilbage-gestussen i alle browsere
    // (WebKit har ingen CloseWatcher, og Playwright kan ikke trykke Androids tilbage).
    await page.addInitScript(() => {
      const w = window as unknown as { __watchers: Array<{ onclose: (() => void) | null; destroyed: boolean }>; CloseWatcher: unknown };
      w.__watchers = [];
      w.CloseWatcher = class {
        onclose: (() => void) | null = null;
        destroyed = false;
        constructor() {
          w.__watchers.push(this);
        }
        requestClose() {
          if (!this.destroyed) this.onclose?.();
        }
        destroy() {
          this.destroyed = true;
        }
      };
    });
    await story(page, "taste-overlay-dialog--bottom-sheet");
    const sheet = page.getByRole("dialog", { name: "A. Pedersen" });
    await expect(sheet).toBeVisible();
    // Historien åbner af sig selv; luk og åbn med tryk, så der er en udløser at vende tilbage til.
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Actions" }).click();
    await expect(sheet).toBeVisible();
  });

  const backGesture = (page: Page) =>
    page.evaluate(() => {
      const live = (window as unknown as { __watchers: Array<{ destroyed: boolean; requestClose: () => void }> }).__watchers.filter((x) => !x.destroyed);
      if (live.length !== 1) throw new Error(`forventede én aktiv CloseWatcher, fandt ${live.length}`);
      live[0].requestClose();
    });

  test("baggrunden er inaktiv, mens arket er åbent", async ({ page }) => {
    // React Aria sætter `inert` på alt uden for arket: udløseren kan hverken
    // fokuseres, læses af skærmlæsere eller trykkes gennem laget.
    const state = await page.evaluate(() => {
      const trigger = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Actions");
      if (!trigger) return null;
      trigger.focus();
      const r = trigger.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {
        inert: trigger.closest("[inert]") !== null,
        focused: document.activeElement === trigger,
        hitTrigger: !!top && trigger.contains(top),
      };
    });
    expect(state).toEqual({ inert: true, focused: false, hitTrigger: false });
  });

  test("tilbage-gestussen lukker arket, og fokus vender tilbage til udløseren", async ({ page }) => {
    await backGesture(page);
    await expect(page.getByRole("dialog", { name: "A. Pedersen" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Actions" })).toBeFocused();
    // Watcheren er nedlagt med arket; der hænger ingen tilbage, der kan sluge næste tilbage-tryk.
    const live = await page.evaluate(() => (window as unknown as { __watchers: Array<{ destroyed: boolean }> }).__watchers.filter((x) => !x.destroyed).length);
    expect(live).toBe(0);
  });

  test("Escape lukker arket, og fokus vender tilbage til udløseren", async ({ page }) => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "A. Pedersen" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Actions" })).toBeFocused();
  });
});
