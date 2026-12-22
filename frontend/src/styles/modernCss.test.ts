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
  assert.doesNotMatch(outsideSupports(css), /row-rule|column-rule|overscroll-behavior|contrast-color|overflow/);
});

test("farvet flade har kalderens tekstfarve uden contrast-color", () => {
  assert.match(outsideSupports(css), /\.cz-on-fill\s*\{[^}]*color:\s*var\(--cz-on-fill\)/);
});

test("laget er koblet på: index.css importerer filen, og HeroStats bærer gitterklassen", () => {
  assert.match(read("../index.css"), /@import '\.\/styles\/modernCss\.css'/);
  assert.match(readFileSync(new URL("../components/ui/HeroStats.jsx", import.meta.url), "utf8"), /cz-field-rules/);
});

test("vinduer med egen rulning beholder den, og brudpunktet følger sm", () => {
  assert.match(css, /\.relative\.z-10\[[^{]*:not\(\[class\*="overflow"\]\)\s*\{/);
  assert.match(css, /@media \(min-width: 40rem\)/);
});
