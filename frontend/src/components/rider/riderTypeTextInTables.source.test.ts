// #9447 (ejer 17/12, ordret: "Ja, tekst overalt (Recommended)"): rytterens naturlige rolle
// staar som almindelig tekst i alle tabeller, som i Rytterdatabasen (#9065, ejer 3/12: guld
// er sidens ene primary). Kildevagt: fejler, hvis en af tabelkolonnerne herunder igen bruger
// den guldtonede boks (RiderTypeBadge uden appearance="text").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const badges = (src: string) => src.match(/<RiderTypeBadge\b[^>]*>/g) ?? [];

// Fil -> antal steder, hvor rollen vises med RiderTypeBadge i tabellen (og dens udfoldning).
const TABLES: Array<[file: string, uses: number]> = [
  ["../ScoutReportsTable.tsx", 1],
  ["../TeamDevelopmentTab.jsx", 1],
  ["../academy-v2/TalentTable.tsx", 1],
  ["../squad/YouthSquadTable.tsx", 1],
  ["../planning/SquadTable.tsx", 1],
  ["../race/RaceSelectionPanel.jsx", 1],
  ["../training/DevelopmentTabXp.tsx", 2],
];

// #9447 (kontrol 17/12): tabellernes rolletekst maa bryde og orddeles paa telefon (`wrap`), saa
// rollen aldrig goer en tabel bredere end sin plads. De to rene computerkolonner i traening
// (#7947) og planlaegning (#9504) har kun den primaere rolle. Planlaegning styrer selv smalle rammer.
const ONE_LINE = /primaryType=\{(?:line\.primary|row\.type)\} secondaryType=\{null\}/;

for (const [file, uses] of TABLES) {
  test(`#9447 natural role is plain text in ${file.slice(3)}`, () => {
    const found = badges(read(file));
    assert.equal(found.length, uses, `expected ${uses} RiderTypeBadge in ${file}; update this guard if the table changed`);
    for (const tag of found) {
      assert.match(tag, /\bappearance="text"/, `the gold box is back: ${tag}`);
      assert.doesNotMatch(tag, /\bstacked\b/, `stacked belongs to the gold box and does nothing for text: ${tag}`);
      if (ONE_LINE.test(tag)) assert.doesNotMatch(tag, /\bwrap\b/, `desktop-only role stays on one line: ${tag}`);
      else assert.match(tag, /\bwrap\b/, `the role must be allowed to wrap in a table: ${tag}`);
    }
  });
}

test("#9447 scout reports show the secondary role too", () => {
  const [tag] = badges(read("../ScoutReportsTable.tsx"));
  assert.match(tag ?? "", /secondaryType=\{r\.rider\.secondary_type\}/);
});

test("#9447 training: the natural column grows to the widest name instead of a fixed 128 px", () => {
  const src = read("../training/DevelopmentTabXp.tsx");
  assert.doesNotMatch(src, /k="natural"[^\n]*w-\[128px\]/, "a fixed width lets French and Spanish run into the age column");
  assert.match(src, /k="natural"[^\n]*style=\{\{ width: natural\.width \}\}/);
  assert.match(src, /function useNaturalColumnWidth/);
});

test("#9447 the badge still has the plain-text appearance the tables rely on", () => {
  const src = read("./RiderTypeBadge.jsx");
  const text = src.slice(src.indexOf('if (appearance === "text")'), src.indexOf("if (stacked)"));
  assert.ok(text.length > 0, "appearance=\"text\" branch is missing");
  assert.doesNotMatch(text, /bg-cz-accent|text-cz-accent/, "the text appearance must not be gold");
});

test("#9447 race selection: the phone card shows the full role names as plain text (no abbreviations)", () => {
  const src = read("../race/RaceSelectionPanel.jsx");
  const card = src.slice(src.indexOf('<ul className="sm:hidden'), src.indexOf('<div className="hidden sm:block'));
  assert.ok(card.length > 0, "the phone card list is missing");
  assert.doesNotMatch(card, /<RiderTypeBadge\b/, "no badge in the phone card");
  assert.match(card, /<RiderTypeCardText primaryType=\{rider\.primaryType\} secondaryType=\{rider\.secondaryType\} \/>/);
  const helper = read("../race/RiderTypeCardText.tsx");
  assert.doesNotMatch(helper, /short\./, "the short names are abbreviations (ejer: ingen forkortelser i spillet)");
  assert.match(helper, /t\(`types\.\$\{primaryType\}`\)/);
  assert.doesNotMatch(helper, /bg-cz-accent|text-cz-accent|rounded/, "no box, no gold");
  // #6139-kommentaren staar igen ved sin egen funktion.
  assert.match(src, /\/\/ #6139: rytteren traenede i dag \("Train now"\) og er derfor afgjort for dagens loeb\.\nfunction TrainNowRiderBadge/);
});
