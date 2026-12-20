import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "Tooltip.jsx"), "utf8");

test("Tooltip er group-ankret med role=tooltip + tooltipClass", () => {
  assert.match(src, /className=\{`group relative \$\{anchorClassName\}`\}/);
  assert.match(src, /anchorClassName = "inline-flex"/);
  assert.match(src, /role="tooltip"/);
  assert.match(src, /tooltipClass\(/);
});

test("open tvinger boblen synlig (kitchen-sink/snapshot)", () => {
  assert.match(src, /hovered \|\| focused \|\| open/);
  assert.match(src, /opacity-100!/);
});

// #6728: en lukket boble maa ikke ligge usynligt i siden, ellers kan den goere
// siden bredere end skaermen (loebssiden var 461 px bred paa 375 px).
test("lukket boble renderes ikke; aaben boble ligger i en Portal med fixed position", () => {
  assert.match(src, /\{visible && \(/);
  assert.match(src, /<Portal>/);
  assert.match(src, /position: "fixed"/);
  assert.match(src, /placeTooltip\(/);
});

// Codex-review #6734: boblen findes kun aaben, saa ankeret skal pege paa en
// altid tilstedevaerende sr-only-kopi af teksten.
test("ankeret faar aria-describedby til en sr-only-kopi af teksten", () => {
  assert.match(src, /"aria-describedby"/);
  assert.match(src, /<span id=\{descId\} className="sr-only">\{label\}<\/span>/);
});

// Codex-review #6734: hover og fokus er hver sin tilstand, saa den ene ikke
// lukker boblen, mens den anden stadig er aktiv.
test("hover og fokus spores hver for sig", () => {
  assert.match(src, /onMouseLeave=\{\(\) => setHovered\(false\)\}/);
  assert.match(src, /onBlur=\{\(\) => setFocused\(false\)\}/);
});

// Codex-review #6734: boblen skal maales med det endelige bredde-loft, ellers
// passer hoejden ikke paa skaerme under 336 px.
test("bredde-loftet saettes foer boblen maales", () => {
  const set = src.indexOf("bubble.style.maxWidth");
  const measure = src.indexOf("bubble.getBoundingClientRect()");
  assert.ok(set > 0 && measure > set, "maxWidth skal saettes foer getBoundingClientRect");
});
