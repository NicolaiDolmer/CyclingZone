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
    // Fokus står på en knap, når genvejen trykkes; den skal have fokus igen bagefter.
    const before = page.getByRole("button", { name: "Rider profile" });
    await before.focus();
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
    await expect(before).toBeFocused();
  });

  // Alle fire slags skrivefelter. Ctrl/Cmd + / og G + T skal heller ikke fyre derfra.
  const fields = [
    { name: "input", get: (page: Page) => page.getByRole("textbox", { name: "Team name" }) },
    { name: "textarea", get: (page: Page) => page.getByRole("textbox", { name: "Notes" }) },
    { name: "contenteditable (tom)", get: (page: Page) => page.getByTestId("raw-editable") },
    { name: "combobox", get: (page: Page) => page.getByRole("combobox", { name: "Pick a rider" }) },
  ];
  for (const f of fields) {
    test(`ingen genvej fyrer fra et skrivefelt: ${f.name}`, async ({ page }) => {
      const el = f.get(page);
      await el.focus();
      await expect(el).toBeFocused();
      await page.keyboard.press("ControlOrMeta+Slash");
      await page.keyboard.press("Shift+Slash");
      await page.keyboard.press("g");
      await page.keyboard.press("t");
      await page.keyboard.press("Slash");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByTestId("current-path")).toHaveText("/");
      await expect(el).toBeFocused();
    });
  }

  test("tekst skrevet i et felt bliver i feltet", async ({ page }) => {
    const field = page.getByRole("textbox", { name: "Team name" });
    await field.click();
    await page.keyboard.type("?/gt");
    await expect(field).toHaveValue("?/gt");
    const editable = page.getByTestId("raw-editable");
    await editable.click();
    await page.keyboard.type("gt?");
    await expect(editable).toHaveText("gt?");
    await expect(page.getByTestId("current-path")).toHaveText("/");
  });

  test("ingen genvej fyrer bag et åbent modalt vindue", async ({ page }) => {
    await page.getByRole("button", { name: "Team settings" }).click();
    const modal = page.getByRole("dialog", { name: "Team settings" });
    await expect(modal).toBeVisible();
    await page.keyboard.press("Shift+Slash");
    await page.keyboard.press("ControlOrMeta+Slash");
    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
    await expect(page.getByTestId("current-path")).toHaveText("/");
    await expect(modal).toBeVisible();
  });

  test("/ uden søgefelt på siden: browseren får tasten", async ({ page }) => {
    await page.evaluate(() => document.querySelector<HTMLInputElement>('input[type="search"]')?.closest("label")?.remove());
    const before = page.getByRole("button", { name: "Rider profile" });
    await before.focus();
    // Lytteren sættes færdig (await), FØR tasten trykkes; ellers kan trykket nå
    // frem først, og prøven venter forgæves (CI-run 50248453984). Capture-fasen,
    // så intet stopper hændelsen før os; svaret læses efter afsendelsen.
    await page.evaluate(() => {
      const w = window as unknown as { __czSlashPrevented?: boolean };
      delete w.__czSlashPrevented;
      window.addEventListener(
        "keydown",
        (e) => setTimeout(() => (w.__czSlashPrevented = e.defaultPrevented), 0),
        { once: true, capture: true },
      );
    });
    await page.keyboard.press("Slash");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __czSlashPrevented?: boolean }).__czSlashPrevented))
      .toBe(false);
    await expect(before).toBeFocused();
  });

  test("oversigten fortæller, at / tager over for Firefox' hurtigsøgning", async ({ page }) => {
    await page.keyboard.press("Shift+Slash");
    await expect(page.getByTestId("shortcuts-overview")).toContainText("In Firefox it replaces quick find.");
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

  // #9538 · Panelerne bruger outline-hidden (Tailwind v4): ingen ring på selve
  // panelet, men knapperne inde i det har den globale fokusring, og i
  // tvungne farver (Windows høj kontrast) får panelet en synlig kant.
  const outline = (el: import("@playwright/test").Locator) =>
    el.evaluate((node) => {
      const s = getComputedStyle(node);
      return { style: s.outlineStyle, width: s.outlineWidth };
    });

  test("fokus kan ses på knapperne i vinduet og popoveren", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith("mobile-"), "tastaturfokus er til computer");
    await story(page, "taste-overlay-dialog--confirm");
    const dialog = page.getByRole("alertdialog", { name: /Bid 1,400,000/ });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Tab");
    const inDialog = dialog.locator(":focus");
    await expect(inDialog).toHaveCount(1);
    expect(await inDialog.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    expect(await outline(inDialog)).toEqual({ style: "solid", width: "2px" });

    // Kort-historien er åben fra start og har knapper i panelet.
    await story(page, "taste-overlay-popover--card");
    const panel = page.getByRole("dialog", { name: "Filters" });
    await expect(panel).toBeVisible();
    await panel.focus();
    await page.keyboard.press("Tab");
    const inPanel = panel.locator(":focus");
    await expect(inPanel).toHaveCount(1);
    expect(await inPanel.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    expect(await outline(inPanel)).toEqual({ style: "solid", width: "2px" });
  });

  test("i tvungne farver har vindues- og popoverpanelet en kant", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "forced-colors emuleres kun i Chromium");
    await page.emulateMedia({ forcedColors: "active" });
    await story(page, "taste-overlay-dialog--confirm");
    const dialog = page.getByRole("alertdialog", { name: /Bid 1,400,000/ });
    await expect(dialog).toBeVisible();
    expect((await outline(dialog)).style).not.toBe("none");

    await story(page, "taste-overlay-popover--closed");
    await page.getByRole("button", { name: "Filters" }).click();
    const panel = page.getByRole("dialog", { name: "Filters" });
    await expect(panel).toBeVisible();
    expect((await outline(panel)).style).not.toBe("none");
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

// Registrér browserens CloseWatcher-objekter, så prøven kan sende den samme
// lukkeanmodning som Androids tilbage-gestus (requestClose).
const recordCloseWatchers = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as {
      CloseWatcher?: new () => { destroy(): void };
      __czWatchers?: unknown[];
    };
    const Native = w.CloseWatcher;
    if (!Native) return;
    const live: unknown[] = [];
    w.__czWatchers = live;
    w.CloseWatcher = class extends Native {
      constructor() {
        super();
        live.push(this);
      }
      destroy() {
        const i = live.indexOf(this);
        if (i >= 0) live.splice(i, 1);
        super.destroy();
      }
    };
  });
const liveWatchers = (page: Page) =>
  page.evaluate(() => (window as unknown as { __czWatchers?: unknown[] }).__czWatchers?.length ?? null);
const backGesture = (page: Page) =>
  page.evaluate(() => {
    const watchers = (window as unknown as { __czWatchers: { requestClose(): void }[] }).__czWatchers;
    watchers[watchers.length - 1].requestClose();
  });

// #9073 · Bundarket på telefon (ejer 17/12: React Aria for både Dialog og Sheet).
// Kører i alle projekter, også mobile-chromium og mobile-webkit (390 px, touch).
test.describe("bundarket", () => {
  test.beforeEach(async ({ page }) => {
    await recordCloseWatchers(page);
    await story(page, "taste-overlay-dialog--bottom-sheet");
    const sheet = page.getByRole("dialog", { name: "A. Pedersen" });
    await expect(sheet).toBeVisible();
    // Historien åbner af sig selv; luk og åbn med tryk, så der er en udløser at vende tilbage til.
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Actions" }).click();
    await expect(sheet).toBeVisible();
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

  test("tilbage-gestussen lukker arket via CloseWatcher, siden og historikken bliver", async ({ page }) => {
    test.skip((await liveWatchers(page)) === null, "browseren har ikke CloseWatcher; tilbage går til forrige side som i dag");
    const url = page.url();
    const length = await page.evaluate(() => window.history.length);
    expect(await liveWatchers(page)).toBe(1);
    await backGesture(page);
    await expect(page.getByRole("dialog", { name: "A. Pedersen" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Actions" })).toBeFocused();
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => window.history.length)).toBe(length);
    expect(await liveWatchers(page)).toBe(0);
  });

  test("åbn og luk efter Tilbage: Frem-historikken er uændret", async ({ page }) => {
    await page.getByRole("button", { name: "Close" }).click();
    // Læg et Frem-trin: et punkt frem og tilbage igen.
    await page.evaluate(async () => {
      window.history.pushState({ czForwardProbe: 1 }, "", window.location.href);
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        window.history.back();
      });
    });
    const length = await page.evaluate(() => window.history.length);
    await page.getByRole("button", { name: "Actions" }).click();
    await expect(page.getByRole("dialog", { name: "A. Pedersen" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "A. Pedersen" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Actions" })).toBeFocused();
    expect(await page.evaluate(() => window.history.length)).toBe(length);
    const forward = await page.evaluate(
      () =>
        new Promise<unknown>((resolve) => {
          window.addEventListener("popstate", (e) => resolve((e.state as { czForwardProbe?: number } | null)?.czForwardProbe ?? null), {
            once: true,
          });
          window.history.forward();
        }),
    );
    expect(forward).toBe(1);
  });
});

// Stablede vinduer: Tilbage lukker kun det øverste, og kun det øverste har en watcher.
test.describe("stablede vinduer", () => {
  test.beforeEach(async ({ page }) => {
    await recordCloseWatchers(page);
    await story(page, "taste-overlay-dialog--stacked");
  });

  test("Tilbage lukker kun det øverste vindue, næste Tilbage det nederste", async ({ page }) => {
    test.skip((await liveWatchers(page)) === null, "browseren har ikke CloseWatcher");
    await page.getByRole("button", { name: "Team settings" }).click();
    const outer = page.getByRole("dialog", { name: "Team settings" });
    await expect(outer).toBeVisible();
    await outer.getByRole("button", { name: "Rename team" }).click();
    const inner = page.getByRole("dialog", { name: "Rename team" });
    await expect(inner).toBeVisible();
    expect(await liveWatchers(page)).toBe(1);

    await backGesture(page);
    await expect(inner).toBeHidden();
    await expect(outer).toBeVisible();
    await expect(outer.getByRole("button", { name: "Rename team" })).toBeFocused();
    expect(await liveWatchers(page)).toBe(1);

    await backGesture(page);
    await expect(outer).toBeHidden();
    await expect(page.getByRole("button", { name: "Team settings" })).toBeFocused();
    expect(await liveWatchers(page)).toBe(0);
  });

  test("Escape lukker kun det øverste vindue", async ({ page }) => {
    await page.getByRole("button", { name: "Team settings" }).click();
    await page.getByRole("dialog", { name: "Team settings" }).getByRole("button", { name: "Rename team" }).click();
    await expect(page.getByRole("dialog", { name: "Rename team" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Rename team" })).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Team settings" })).toBeVisible();
  });
});
