import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "Tabs.jsx"), "utf8");

test("Tabs deler value/onChange via context", () => {
  assert.match(src, /createContext/);
  assert.match(src, /TabsContext\.Provider/);
});

test("TabList er role=tablist med pil-navigation", () => {
  assert.match(src, /role="tablist"/);
  assert.match(src, /ArrowRight/);
  assert.match(src, /ArrowLeft/);
  assert.match(src, /tabListClass\(/);
});

// #4625 (slice 3 af #4622) — fuldt WAI-ARIA tabs-mønster (Home/End + orientation).
test("TabList understoetter Home/End og saetter aria-orientation", () => {
  assert.match(src, /"Home"/);
  assert.match(src, /"End"/);
  assert.match(src, /aria-orientation="horizontal"/);
});

// Tabs tegnes som en underline (border-b-2 + aktiv border-cz-accent), aldrig
// som kantede knapper — det praecis /team-fundet fra audit 2026-09 (fanerne
// tegnet som fire kantede knapper, ikke skabelonens underline-tabs).
test("Tab er en underline-tab, ikke en knap-flade", () => {
  const styles = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "tabsStyles.js"), "utf8");
  assert.match(styles, /border-b-2/);
  assert.match(styles, /border-cz-accent/);
  assert.doesNotMatch(styles, /bg-cz-(?:card|subtle|accent)\b/, "Tab maa ikke have en udfyldt knap-baggrund");
});

test("Tab er role=tab med aria-selected + roving tabindex + tabClass", () => {
  assert.match(src, /role="tab"/);
  assert.match(src, /aria-selected=\{active\}/);
  assert.match(src, /tabIndex=\{active \? 0 : -1\}/);
  assert.match(src, /tabClass\(/);
});

test("TabPanel er role=tabpanel og skjuler inaktive", () => {
  assert.match(src, /role="tabpanel"/);
  assert.match(src, /return null/);
});

// #9447 (MOBILE_TASTE "Trykflader, rulleområder og sortering": "Giv vandret rul
// et scroll-hint"): tegnet paa mere er STANDARD for alle fanerækker. Foer var
// det et tilvalg, som kun Indbakken brugte, saa fanerne paa de oevrige sider
// blev skaaret midt i et ord paa telefon uden pil.
test("TabList viser tegn paa mere som standard og kan slaas fra", () => {
  assert.match(src, /export function TabList\(\{[^}]*overflowHint = true[^}]*\}\)/);
  assert.match(src, /if \(!overflowHint\) return list;/);
  assert.match(src, /\{reserveGutters && hasPrevious && <OverflowHint side="left" \/>\}/);
  assert.match(src, /\{reserveGutters && hasNext && <OverflowHint side="right" \/>\}/);
});

test("tegnet paa mere er dekoration, kun under md og uden gradient eller skygge", () => {
  const block = src.slice(src.indexOf("function OverflowHint"), src.indexOf("// #4625"));
  assert.match(block, /aria-hidden="true"/);
  assert.match(block, /pointer-events-none/);
  assert.match(block, /md:hidden/);
  assert.match(block, /<ChevronLeftIcon/);
  assert.match(block, /<ChevronRightIcon/); // stroke-ikon, ikke en tekst-glyf (TASTE P7)
  assert.match(block, /border-cz-border/); // hairline
  assert.doesNotMatch(block, /shadow-|gradient|blur/); // TASTE §3
});

test("tegnet foelger raekkens indhold: rul, resize og faner der kommer til efter mount", () => {
  const block = src.slice(src.indexOf("export function TabList"), src.indexOf("export function Tab("));
  assert.match(block, /scrollLeft > 1/);
  assert.match(block, /scrollWidth - scroller\.scrollLeft - scroller\.clientWidth > 1/);
  assert.match(block, /addEventListener\("scroll", updateHints, \{ passive: true \}\)/);
  assert.match(block, /new ResizeObserver\(updateLayout\)/);
  assert.match(block, /new MutationObserver\(/);
  assert.match(block, /mutation\?\.disconnect\(\)/);
  assert.match(block, /resize\?\.disconnect\(\)/);
});

test("begge pile har plads uden for rulleomraadet, og pladsen skifter ikke ved rul", () => {
  assert.match(src, /setReserveGutters\(scroller\.scrollWidth - frame\.clientWidth > 1\)/);
  assert.match(src, /reserveGutters \? "px-6 md:px-0" : ""/);
  assert.doesNotMatch(src.match(/const updateHints = \(\) => \{[^}]+\}/)?.[0] ?? "", /setReserveGutters/);
});

test("den aktive fane bringes fri i den faktiske rullebredde uden animation", () => {
  assert.match(src, /tab\.getBoundingClientRect\(\)/);
  assert.match(src, /viewportLeft \+ scroller\.clientWidth/);
  assert.match(src, /scroller\.scrollBy\(\{ left: delta, behavior: "instant" \}\)/);
});

test("MobileColumnChips har sin egen rulleraekke som paa main", () => {
  const chips = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "MobileTableChips.jsx"), "utf8");
  assert.doesNotMatch(chips, /OverflowHint/);
  assert.match(chips, /className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto" role="group"/);
});
