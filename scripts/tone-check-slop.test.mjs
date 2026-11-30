import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  loadPatterns,
  scanSource,
  textsForJsLines,
  textsForJsonLines,
  parseAddedLines,
  pickBlocking,
  parseBasePaths,
} from "./tone-check-slop.mjs";

const cfg = loadPatterns(
  readFileSync(new URL("./tone-slop-patterns.json", import.meta.url), "utf8"),
);
const ids = (found) => found.map((f) => f.id);

test("forbudslisten indlaeses og hvert moenster har forklaring og forslag", () => {
  assert.ok(cfg.patterns.length >= 10);
  for (const p of cfg.patterns) {
    assert.ok(p.why && p.suggestion && p.added && p.source, p.id);
  }
});

test("fanger de formuleringer ejeren afviste 30/11 (DA)", () => {
  const cases = {
    "da-fra-bunden": "Jeg har bygget træningen om fra bunden.",
    "da-helt-ny": "Der er et helt nyt udviklingssystem.",
    "da-det-stoerste-er": "Det største er, at lofterne er væk.",
    "da-spejl-slogan": "Det, dine ryttere træner og kører, er det, de bliver til.",
    "da-ikke-bare-men": "Det er ikke bare et spil, men en klub.",
    "da-venter-paa-dig": "Dit hold venter på dig.",
  };
  for (const [id, text] of Object.entries(cases)) {
    const found = scanSource(`{\n  "k": ${JSON.stringify(text)}\n}`, "da.json", cfg);
    assert.deepEqual(ids(found), [id], text);
  }
});

test("fanger de formuleringer ejeren afviste 30/11 (EN)", () => {
  const cases = {
    "en-ground-up": "Training was rebuilt from the ground up.",
    "en-brand-new": "A brand new development system.",
    "en-the-biggest-colon": "The biggest change: no more caps.",
    "en-mirror-slogan": "What your riders train and race is what they become.",
    "en-not-just-but": "It's not just a game, but a club.",
    "en-waiting-for-you": "Your team is still waiting for you.",
    "en-thanks-part-of-it": "Thanks for being part of it.",
    "en-theres-more": "There's more.",
  };
  for (const [id, text] of Object.entries(cases)) {
    const found = scanSource(`const s = ${JSON.stringify(text)};`, "x.js", cfg);
    assert.deepEqual(ids(found), [id], text);
  }
});

test("ejerens godkendte S6-saetninger passerer", () => {
  const approved = [
    "Jeg har lavet træning og udvikling om. Der er ikke længere et loft over dine rytteres evner.",
    "Sæson 6 er gået i gang. Jeg har lavet træning og udvikling om, og den største forskel er, at der ikke længere er et loft over dine rytteres evner.",
    "I've reworked training and development. Your riders no longer have a cap on their abilities.",
    "Dit hold og dine ryttere er der stadig, og du logger ind som før.",
    "Tak fordi du er med.",
    "Thanks for playing.",
    "Den nye planlægningsside",
  ];
  for (const text of approved) {
    assert.deepEqual(scanSource(`const s = ${JSON.stringify(text)};`, "x.js", cfg), [], text);
  }
});

test("taeller-tekster med 'venter på dig' / 'waiting for you' er ikke slop", () => {
  const src = [
    "{",
    '  "a": "{count, plural, one {1 samtale venter på dig} other {# samtaler venter på dig}}",',
    '  "b": "{count, plural, one {# conversation waiting for you} other {# conversations waiting for you}}"',
    "}",
  ].join("\n");
  assert.deepEqual(scanSource(src, "n.json", cfg), []);
});

test("JSON: noegler scannes ikke, kun vaerdier", () => {
  assert.deepEqual(textsForJsonLines('  "helt ny": "ok tekst",'), [{ line: 1, text: "ok tekst" }]);
});

test("JS: kommentarer scannes ikke, og disable-markoerer virker", () => {
  const src = [
    "// Det største er, at dette er en kommentar",
    "/* helt nyt",
    "   stadig kommentar */",
    'const a = "helt nyt"; // tone-check-slop:disable-line (citat af afvist tekst)',
    "// tone-check-slop:disable-next-line",
    'const b = "from the ground up";',
    'const c = "brand new";',
  ].join("\n");
  const found = scanSource(src, "x.js", cfg);
  assert.deepEqual(found.map((f) => [f.line, f.id]), [[7, "en-brand-new"]]);
});

test("JS: URL'er i strenge bevares, // i strenge er ikke en kommentar", () => {
  assert.deepEqual(textsForJsLines('const u = "https://x.dk helt nyt";'), [
    { line: 1, text: "https://x.dk helt nyt" },
  ]);
});

test("allow-listen undtager en kendt JSON-vaerdi", () => {
  const withAllow = { ...cfg, allow: [{ file: "a.json", contains: "helt nyt" }] };
  assert.deepEqual(scanSource('{\n  "k": "helt nyt"\n}', "a.json", withAllow), []);
});

test("parseAddedLines laeser tilfoejede linjenumre fra unified diff", () => {
  const diff = [
    "diff --git a/f.json b/f.json",
    "--- a/f.json",
    "+++ b/f.json",
    "@@ -3,0 +4,2 @@",
    '+  "a": "x",',
    '+  "b": "y",',
    "@@ -10 +12 @@",
    '-  "c": "old"',
    '+  "c": "new"',
  ].join("\n");
  assert.deepEqual([...parseAddedLines(diff).get("f.json")], [4, 5, 12]);
});

test("pickBlocking: kun ny slop paa tilfoejede linjer blokerer", () => {
  const f = (line, id) => ({ file: "f.json", line, id });
  const added = new Map([["f.json", new Set([5, 9])]]);
  // Base havde allerede 1 'helt ny' (nu linje 2) og 1 'brand new' paa en linje
  // der redigeres (linje 9). Ny 'helt ny' paa linje 5 skal blokere.
  const current = [f(2, "da-helt-ny"), f(5, "da-helt-ny"), f(9, "en-brand-new")];
  const base = [f(2, "da-helt-ny"), f(9, "en-brand-new")];
  assert.deepEqual(pickBlocking(current, base, added), [f(5, "da-helt-ny")]);
});

test("pickBlocking: eksisterende slop i en redigeret linje blokerer ikke", () => {
  const f = (line, id) => ({ file: "h.json", line, id });
  const added = new Map([["h.json", new Set([3])]]);
  assert.deepEqual(pickBlocking([f(3, "en-mirror-slogan")], [f(3, "en-mirror-slogan")], added), []);
});

test("parseBasePaths: omdoebte filer laeses under den gamle sti, nye filer springes over", () => {
  const ns = [
    "M\tfrontend/public/locales/da/help.json",
    "R100\tfrontend/public/locales/en/old.json\tfrontend/public/locales/en/new.json",
    "A\tfrontend/public/locales/en/brand-new-file.json",
    "D\tmarketing/locales/da/landing.json",
    "M\tfrontend/src/pages/Other.jsx",
  ].join("\n");
  assert.deepEqual(parseBasePaths(ns), [
    "frontend/public/locales/da/help.json",
    "frontend/public/locales/en/old.json",
    "marketing/locales/da/landing.json",
  ]);
});

test("pickBlocking: tekst flyttet til en anden fil blokerer ikke", () => {
  const added = new Map([["new.json", new Set([4])]]);
  const current = [{ file: "new.json", line: 4, id: "da-helt-ny" }];
  const base = [{ file: "old.json", line: 9, id: "da-helt-ny" }];
  assert.deepEqual(pickBlocking(current, base, added), []);
});
