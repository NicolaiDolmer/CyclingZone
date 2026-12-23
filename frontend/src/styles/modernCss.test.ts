// #9327 (TASTE P26): det ekstra lag må aldrig kræves. Alt nyt står bag
// @supports, og siden skal virke fuldt uden.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = read("./modernCss.css");

/** Fjerner hver @supports-blok, så kun reglerne uden feature-test er tilbage. */
function outsideSupports(source: string) {
  let out = "";
  for (let i = 0; i < source.length; i++) {
    if (!source.startsWith("@supports", i)) {
      out += source[i];
      continue;
    }
    let depth = 0;
    for (i = source.indexOf("{", i); i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}" && --depth === 0) break;
    }
  }
  return out;
}

test("nye egenskaber står kun bag @supports", () => {
  assert.doesNotMatch(outsideSupports(css), /row-rule|column-rule|overscroll-behavior|overflow/);
});

test("laget er koblet på: index.css importerer filen, og begge HeroStats-gitre bærer klassen", () => {
  assert.match(read("../index.css"), /@import '\.\/styles\/modernCss\.css'/);
  const heroStats = readFileSync(new URL("../components/ui/HeroStats.jsx", import.meta.url), "utf8");
  const grids = heroStats.match(/`[^`]*grid grid-cols-\d[^`]*`/g) ?? [];
  assert.equal(grids.length, 2, "2 og 3 kolonner");
  for (const grid of grids) assert.match(grid, /^`cz-field-rules /);
});

test("vinduer med egen rulning beholder den", () => {
  assert.match(css, /\.relative\.z-10\[[^{]*:not\(\[class\*="overflow"\]\)\s*\{/);
});

test("begge slags bagtæpper holder på rullet, og opslag, der lukker ved rul, er undtaget", () => {
  const backdrop = css.match(/([^{}]*)\{\s*overflow: hidden;\s*overscroll-behavior: contain;\s*\}/);
  assert.ok(backdrop, "bagtæppet skal både være rullecontainer og holde på rullet");
  assert.match(backdrop[1], /\.cz-overlay-backdrop,/);
  assert.match(backdrop[1], /\.absolute\.inset-0:has\(~ \[aria-modal="true"\]\)/);
  assert.match(css, /\[role="dialog"\]\[aria-modal="true"\]:not\(\[data-closes-on-scroll\]\),/);
});

test("fra sm og op rører laget ikke nøgletalsrækken", () => {
  const phoneOnly = css.match(/@media not all and \(min-width: 40rem\)\s*\{\s*\.cz-field-rules\s*\{[^}]*\}\s*\}/);
  assert.ok(phoneOnly, "gitterstregerne skal stå bag brudpunktet for telefon");
  assert.doesNotMatch(css.replace(phoneOnly[0], ""), /cz-field-rules/);
});
