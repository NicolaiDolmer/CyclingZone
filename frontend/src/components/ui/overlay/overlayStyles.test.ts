// #9073 punkt 2 · Kittets overlays holder TASTE: 5 px radius, hairlines,
// skygge kun på svævende flader, 44 px på touch, aldrig bredere end skærmen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  closeButtonClass,
  dialogPanelClass,
  kbdClass,
  menuItemClass,
  menuPopoverClass,
  menuSectionHeaderClass,
  menuSeparatorClass,
  modalOverlayClass,
  popoverClass,
  sheetPanelClass,
  tooltipClass,
} from "./overlayStyles.ts";

const here = dirname(fileURLToPath(import.meta.url));

const ALL = {
  menuPopover: menuPopoverClass(),
  menuItem: menuItemClass(),
  menuItemDanger: menuItemClass({ danger: true }),
  sectionHeader: menuSectionHeaderClass(),
  separator: menuSeparatorClass(),
  popover: popoverClass(),
  popoverAuto: popoverClass({ width: "auto" }),
  overlay: modalOverlayClass(),
  sheetOverlay: modalOverlayClass({ sheet: true }),
  dialog: dialogPanelClass(),
  sheet: sheetPanelClass(),
  close: closeButtonClass(),
  tooltip: tooltipClass(),
  kbd: kbdClass(),
};

test("én radius (rounded-cz), ingen andre radier, ingen glow eller gradient", () => {
  for (const [name, cls] of Object.entries(ALL)) {
    assert.doesNotMatch(cls, /rounded-(sm|md|lg|xl|2xl|3xl|\[)/, `${name}`);
    assert.doesNotMatch(cls, /drop-shadow|blur|gradient|shadow-\[/, `${name}`);
    assert.doesNotMatch(cls, /text-\[\d+px\]/, `${name} bruger en vilkårlig skriftstørrelse`);
  }
  for (const name of ["menuPopover", "popover", "dialog", "tooltip", "kbd", "close"] as const) {
    assert.match(ALL[name], /\brounded-cz\b/, `${name}`);
  }
});

test("skygge kun på svævende flader (menu, popover, tooltip), aldrig på vinduer, ark eller taster", () => {
  for (const name of ["menuPopover", "popover", "tooltip"] as const) assert.match(ALL[name], /\bshadow-overlay\b/);
  for (const name of ["dialog", "sheet", "overlay", "sheetOverlay", "kbd", "menuItem", "close"] as const) {
    assert.doesNotMatch(ALL[name], /shadow/, `${name} må ikke have skygge`);
  }
});

test("hairline-kanter og kort-baggrund på alle flader", () => {
  for (const name of ["menuPopover", "popover", "dialog", "tooltip", "kbd"] as const) {
    assert.match(ALL[name], /\bborder\b/);
    assert.match(ALL[name], /\bborder-cz-border\b/);
  }
  assert.match(ALL.sheet, /\bborder-t\b.*\bborder-cz-border\b/);
  assert.match(ALL.separator, /\bh-px\b.*\bbg-cz-border\b/);
});

test("bredder fra TASTE §5a: menu 256 px, kort 384 px, aldrig bredere end skærmen", () => {
  assert.match(ALL.menuPopover, /\bw-64\b/);
  assert.match(ALL.popover, /\bw-96\b/);
  assert.match(ALL.popoverAuto, /\bw-max\b/);
  for (const name of ["menuPopover", "popover", "popoverAuto"] as const) {
    assert.match(ALL[name], /max-w-\[calc\(100vw-1rem\)\]/);
  }
});

test("trykflader: menupunkter og lukkeknap er mindst 44 px på touch", () => {
  assert.match(ALL.menuItem, /\bmin-h-9\b/);
  const touch = "[@media(max-width:640px),(pointer:coarse)]:";
  assert.ok(ALL.menuItem.includes(`${touch}min-h-11`));
  assert.ok(ALL.close.includes(`${touch}h-11`) && ALL.close.includes(`${touch}w-11`));
});

test("guld er ikke i overlays; farlige punkter er røde", () => {
  for (const [name, cls] of Object.entries(ALL)) assert.doesNotMatch(cls, /gold|accent(?!-t)/, `${name}`);
  assert.match(ALL.menuItemDanger, /\btext-cz-danger\b/);
});

test("arket: bundark på telefon (85 % højde, sikkert område), vindue fra 640 px", () => {
  assert.match(ALL.sheet, /\bmax-h-\[85dvh\]/);
  assert.match(ALL.sheet, /env\(safe-area-inset-bottom\)/);
  assert.match(ALL.sheet, /\bsm:rounded-cz\b/);
  assert.match(ALL.sheetOverlay, /\bitems-end\b.*\bsm:items-center\b/);
});

test("siden bagved ruller ikke med (TASTE §3a punkt 3), og bevægelse følger P14", () => {
  assert.match(ALL.overlay, /\boverscroll-contain\b/);
  assert.match(ALL.menuPopover, /\bcz-menu-panel\b/);
  for (const name of ["popover", "dialog", "sheet"] as const) assert.match(ALL[name], /\bcz-overlay-panel\b/);
  assert.match(ALL.overlay, /\bcz-overlay-backdrop\b/);
  assert.match(ALL.tooltip, /\bcz-tooltip\b/);
});

test("komponenterne bruger React Aria og ingen emoji eller tekst-pile som ikoner", () => {
  const files = readdirSync(here).filter((f) => /\.tsx$/.test(f) && !f.includes(".stories."));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const src = readFileSync(join(here, f), "utf8");
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}←-⇿✓✕✖▲▼ⓘ]/u, `${f} har emoji eller glyf`);
    if (f !== "Kbd.tsx") assert.match(src, /from "react-aria-components"/, `${f} bygger ikke på React Aria`);
  }
});
