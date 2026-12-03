import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #9065: rytterdatabasen sorteres efter Rating som standard på telefon, mens
// computer beholder Værdi. Standarden afgøres én gang ved mount, og alle
// URL/session-afledninger bruger den samme filterDefaults, så en udeladt
// sort-parameter betyder det samme hele besøget.
// node --test uden DOM → kildekode-strukturel guard.

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, "RidersPage.jsx"), "utf8");

test("#9065 telefon-standard er rating desc, computer beholder RiderFilters' standard", () => {
  assert.match(src, /isMobile \? \{ \.\.\.FILTER_DEFAULTS, sort: "rating", sort_dir: "desc" \} : FILTER_DEFAULTS/);
  assert.match(src, /const MOBILE_SORT_QUERY = "\(max-width: 640px\)";/);
});

test("#9065 standarden låses ved mount og bruges af alle URL-afledninger", () => {
  assert.match(src, /const \[filterDefaults\] = useState\(initialFilterDefaults\);/);
  const body = src.slice(src.indexOf("const [filterDefaults]"));
  assert.doesNotMatch(body, /FILTER_DEFAULTS/, "komponenten må ikke bruge den faste computer-standard direkte");
});
