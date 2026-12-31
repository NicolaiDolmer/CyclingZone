import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeNameToken, nameSearchTokens, applyNameSearch, buildAccentInsensitivePattern } from "./riderNameSearch.js";

function mockQuery() {
  const calls = [];
  const q = { or(s) { calls.push(s); return q; }, _calls: calls };
  return q;
}

test("nameSearchTokens splitter på whitespace og dropper tomme", () => {
  assert.deepEqual(nameSearchTokens("Tadej Pog"), ["Tadej", "Pog"]);
  assert.deepEqual(nameSearchTokens("  Tadej   Pogacar  "), ["Tadej", "Pogacar"]);
  assert.deepEqual(nameSearchTokens(""), []);
  assert.deepEqual(nameSearchTokens(null), []);
});

test("sanitizeNameToken fjerner injektions-tegn + wildcards, bevarer navne-tegn", () => {
  assert.equal(sanitizeNameToken("a,b"), "ab");
  assert.equal(sanitizeNameToken("(x)"), "x");
  assert.equal(sanitizeNameToken("50%"), "50");
  assert.equal(sanitizeNameToken("a_b"), "ab");
  assert.equal(sanitizeNameToken("a\\b"), "ab");
  assert.equal(sanitizeNameToken("a*b"), "ab");
  assert.equal(sanitizeNameToken("O'Brien-Smith"), "O'Brien-Smith");
  assert.equal(sanitizeNameToken("Pogačar"), "Pogačar");
});

test("applyNameSearch bygger ét or-kald pr. token", () => {
  const q = applyNameSearch(mockQuery(), "Tadej Pog");
  assert.deepEqual(q._calls, [
    `firstname.imatch.${buildAccentInsensitivePattern("Tadej", { wordStart: true })},lastname.imatch.${buildAccentInsensitivePattern("Tadej", { wordStart: true })}`,
    `firstname.imatch.${buildAccentInsensitivePattern("Pog", { wordStart: true })},lastname.imatch.${buildAccentInsensitivePattern("Pog", { wordStart: true })}`,
  ]);
});

test("applyNameSearch med tom / kun-metakarakter q tilføjer intet filter", () => {
  assert.deepEqual(applyNameSearch(mockQuery(), "")._calls, []);
  assert.deepEqual(applyNameSearch(mockQuery(), "   ")._calls, []);
  assert.deepEqual(applyNameSearch(mockQuery(), ",,,")._calls, []);
});

test("injektions-token kan ikke åbne en ny or-betingelse", () => {
  const q = applyNameSearch(mockQuery(), "x,or(id.gt.0)");
  assert.equal(q._calls.length, 1);
  const p = buildAccentInsensitivePattern("xorid.gt.0", { wordStart: true });
  assert.equal(q._calls[0], `firstname.imatch.${p},lastname.imatch.${p}`);
  assert.ok(!/[()]/.test(q._calls[0]));
});

test("#5941: backend-moenstret er ord-praefiks og accent-ufoelsomt (samme kontrakt som frontend)", () => {
  const p = buildAccentInsensitivePattern("Lopez", { wordStart: true });
  assert.ok(p.startsWith("\\m"), "ord-start");
  const re = new RegExp(p.replace(/^\\m/, "(?:^|[^a-z0-9])"), "i");
  assert.ok(re.test("L\u00f3pez"), "accent-ufoelsom");
  const jong = new RegExp(buildAccentInsensitivePattern("ong", { wordStart: true }).replace(/^\\m/, "(?:^|[^a-z0-9])"), "i");
  assert.ok(!jong.test("Jong"), "ikke midt i ordet");
});

// #6782/#8746: de samme navne prøves i frontend og backend, så de to søgninger ikke skrider fra hinanden.
// Hvert mønster køres, som Postgres gør det: \m er starten af et ord, og store/små bogstaver er ens.
const SEARCH_CASES = [
  // [navn i databasen, det spilleren skriver, findes?]
  ["Lopez", "L\u00f3pez", true],
  ["L\u00f3pez", "Lopez", true],
  ["L\u00f3pez", "L\u00f3pez", true],
  ["L\u00f3pez", "Lo\u0301pez", true], // o + løs accent, som en Mac kan sende
  ["Kj\u00e6r", "Kjaer", true],
  ["Kj\u00e6r", "Kj\u00e6r", true],
  ["Kjaer", "Kj\u00e6r", true],
  ["S\u00e6ther", "saeth", true],
  ["Michael", "michael", true],
  ["Michal", "michael", false],
  ["Sigur\u00f0ur", "sigurdur", true],
  ["Rare\u0219", "rares", true],
  ["\u0218tefan", "stefan", true],
  ["\u021a\u0103ranu", "taranu", true],
  ["\u0136irsis", "kirsis", true],
  ["\u0141ukasz", "lukasz", true],
  ["Kocjan\u010di\u010d", "KOCJANCIC", true],
  ["\u03a0\u03b1\u03c0\u03b1\u03b4\u03cc\u03c0\u03bf\u03c5\u03bb\u03bf\u03c2", "\u03c0\u03b1\u03c0\u03b1\u03b4\u03bf\u03c0", true],
  ["\u03a0\u03b1\u03c0\u03b1\u03b4\u03cc\u03c0\u03bf\u03c5\u03bb\u03bf\u03c2", "\u03c0\u03b1\u03c0\u03b1\u03b4\u03cc\u03c0", true],
  ["De Jong", "ong", false],
];

function serverFinds(name, q) {
  const words = applyNameSearch(mockQuery(), q)._calls;
  return words.length > 0 && words.every((or) => {
    const patterns = or.split(",").filter((part) => part.startsWith("lastname.imatch.")).map((part) => part.slice("lastname.imatch.".length));
    return patterns.some((p) => new RegExp(p.replace(/^\\m/, "(?<![\\p{L}\\p{N}])"), "iu").test(name));
  });
}

for (const [name, q, found] of SEARCH_CASES) {
  test(`#6782: "${q}" ${found ? "finder" : "finder ikke"} "${name}"`, () => {
    assert.equal(serverFinds(name, q), found);
  });
}

test("#6782: et ord med ae spørger også efter \u00e6, uden parenteser i filteret", () => {
  const [or] = applyNameSearch(mockQuery(), "kjaer")._calls;
  assert.equal(or.split(",").length, 4, "fornavn og efternavn, med ae og med \u00e6");
  assert.ok(!/[()]/.test(or));
  assert.equal(applyNameSearch(mockQuery(), "jonas")._calls[0].split(",").length, 2, "andre ord koster det samme som før");
});
