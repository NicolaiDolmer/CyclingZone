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
  assert.match(src, /\{hasMore && <OverflowHint \/>\}/);
});

test("tegnet paa mere er dekoration, kun under md og uden gradient eller skygge", () => {
  const block = src.slice(src.indexOf("export function OverflowHint"), src.indexOf("// #4625"));
  assert.match(block, /aria-hidden="true"/);
  assert.match(block, /pointer-events-none/);
  assert.match(block, /md:hidden/);
  assert.match(block, /<ChevronRightIcon/); // stroke-ikon, ikke en tekst-glyf (TASTE P7)
  assert.match(block, /border-cz-border/); // hairline
  assert.doesNotMatch(block, /shadow-|gradient|blur/); // TASTE §3
});

test("tegnet foelger raekkens indhold: rul, resize og faner der kommer til efter mount", () => {
  const block = src.slice(src.indexOf("export function useOverflowHint"), src.indexOf("export function OverflowHint"));
  assert.match(block, /scrollWidth - scroller\.scrollLeft - scroller\.clientWidth > 1/);
  assert.match(block, /addEventListener\("scroll", update, \{ passive: true \}\)/);
  assert.match(block, /new ResizeObserver\(update\)/);
  assert.match(block, /new MutationObserver\(/);
  assert.match(block, /mutation\?\.disconnect\(\)/);
  assert.match(block, /resize\?\.disconnect\(\)/);
});

// Kolonne-chipsene over de haandrullede tabeller bruger SAMME tegn, ikke en kopi.
test("MobileColumnChips genbruger fanernes tegn paa mere", () => {
  const chips = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "MobileTableChips.jsx"), "utf8");
  assert.match(chips, /import \{ OverflowHint, useOverflowHint \} from "\.\/Tabs\.jsx";/);
  const block = chips.slice(chips.indexOf("export function MobileColumnChips"));
  assert.match(block, /useOverflowHint\(scrollerRef/);
  assert.match(block, /\{hasMore && <OverflowHint testId="chip-overflow-hint" \/>\}/);
  // "Fuld tabel" staar uden for den ramme, tegnet ligger i, saa knappen aldrig daekkes.
  const frame = block.slice(block.indexOf('className="relative flex min-w-0 flex-1"'), block.indexOf("onClick={onToggleFullTable}"));
  assert.doesNotMatch(frame, /table\.fullTable/);
  assert.match(block.slice(block.indexOf("onClick={onToggleFullTable}")), /table\.fullTable/);
});
