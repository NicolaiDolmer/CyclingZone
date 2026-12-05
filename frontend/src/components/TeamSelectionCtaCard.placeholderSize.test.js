// #9181 (Codex P2): når pladsholderen har været vist, må det rigtige kort ikke
// være lavere, heller ikke uden nedtælling eller med kortere tekst. Kildekode-
// guard som TeamSelectionCtaCard.countdown.test.js (ingen DOM-renderer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const card = readFileSync(join(__dirname, "TeamSelectionCtaCard.jsx"), "utf8");
const page = readFileSync(join(__dirname, "../pages/DashboardPage.jsx"), "utf8");

test("pladsholderens tekstkolonne er 20 + 2 + 32 + 4 + 13 = 71 px, og kortet holder samme minimum", () => {
  assert.match(card, /<div className="h-5 flex items-center">/, "titel 20 px");
  assert.match(card, /<div className="mt-0\.5 h-8 flex flex-col/, "to linjer brødtekst 2 + 32 px");
  assert.match(card, /<div className="mt-1 h-\[13px\] flex items-center">/, "nedtælling 4 + 13 px");
  assert.match(card, /keepPlaceholderSize \? " min-h-\[71px\]" : ""/, "kortet holder pladsholderens 71 px");
});

test("slottet husker, at pladsholderen var vist, som ReservedBody", () => {
  assert.match(card, /const \[placeholderShown, setPlaceholderShown\] = useState\(pending\);/);
  assert.match(card, /useEffect\(\(\) => \{ if \(pending\) setPlaceholderShown\(true\); \}, \[pending\]\);/);
  assert.match(page, /<TeamSelectionCtaSlot pending=\{reserveTeamSelectionCta\}>/);
  assert.match(page, /keepPlaceholderSize=\{keepPlaceholderSize\}/);
});
