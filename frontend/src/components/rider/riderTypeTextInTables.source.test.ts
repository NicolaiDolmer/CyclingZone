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

for (const [file, uses] of TABLES) {
  test(`#9447 natural role is plain text in ${file.slice(3)}`, () => {
    const found = badges(read(file));
    assert.equal(found.length, uses, `expected ${uses} RiderTypeBadge in ${file}; update this guard if the table changed`);
    for (const tag of found) {
      assert.match(tag, /\bappearance="text"/, `the gold box is back: ${tag}`);
      assert.doesNotMatch(tag, /\bstacked\b/, `stacked belongs to the gold box and does nothing for text: ${tag}`);
    }
  });
}

test("#9447 the badge still has the plain-text appearance the tables rely on", () => {
  const src = read("./RiderTypeBadge.jsx");
  const text = src.slice(src.indexOf('if (appearance === "text")'), src.indexOf("if (stacked)"));
  assert.ok(text.length > 0, "appearance=\"text\" branch is missing");
  assert.doesNotMatch(text, /bg-cz-accent|text-cz-accent/, "the text appearance must not be gold");
});

test("#9447 race selection: the phone card shows the role as short plain text like the rider database on phone", () => {
  const src = read("../race/RaceSelectionPanel.jsx");
  const card = src.slice(src.indexOf('<ul className="sm:hidden'), src.indexOf('<div className="hidden sm:block'));
  assert.ok(card.length > 0, "the phone card list is missing");
  assert.doesNotMatch(card, /<RiderTypeBadge\b/, "no badge in the phone card");
  assert.match(card, /<RiderTypeShortText primaryType=\{rider\.primaryType\} secondaryType=\{rider\.secondaryType\} \/>/);
  const short = src.slice(src.indexOf("function RiderTypeShortText"), src.indexOf("function TrainNowRiderBadge"));
  assert.match(short, /t\(`short\.\$\{k\}`\)/, "the short names from riderTypes.short");
  assert.match(short, /className="whitespace-normal text-xs text-cz-2"/, "same plain text as the rider database on phone");
  assert.doesNotMatch(short, /bg-cz-accent|text-cz-accent|rounded/, "no box, no gold");
  // Samme udseende som Rytterdatabasen paa telefon: de to maa ikke drive fra hinanden.
  assert.match(read("../../pages/RidersPage.jsx"), /<span className="whitespace-normal text-xs text-cz-2">\{\[r\.primary_type[^\n]*tTypes\(`short\.\$\{k\}`\)/);
});
