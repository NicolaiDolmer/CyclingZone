import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeNameToken, nameSearchTokens, applyNameSearch, buildAccentInsensitivePattern, riderNameMatches,
} from "./riderNameSearch.js";

// #5941: ord-præfiks-match, aldrig spredte bogstaver eller midt-i-ord.
test("riderNameMatches — 'Jonas' finder Jonas men ikke 'Lars De Jong'", () => {
  assert.ok(riderNameMatches("Jonas Frank", "Jonas"));
  assert.ok(!riderNameMatches("Lars De Jong", "Jonas"));
  assert.ok(riderNameMatches("Lars De Jong", "Jong"), "ord-præfiks");
  assert.ok(riderNameMatches("Lars De Jong", "de jon"), "flere tokens");
  assert.ok(!riderNameMatches("Lars De Jong", "ong"), "ikke midt-i-ord");
});

test("riderNameMatches — accent- og case-ufølsom, tom q matcher alt", () => {
  assert.ok(riderNameMatches("Tadej Pogačar", "pogacar"));
  assert.ok(riderNameMatches("Alejandro López", "LOPEZ"));
  assert.ok(riderNameMatches("Søren Kragh", "soren"));
  assert.ok(riderNameMatches("Jean-Pierre Bidard", "Jean-Pierre"), "bindestreg i token");
  assert.ok(riderNameMatches("Dylan O'Brien", "O'Brien"), "apostrof i token");
  assert.ok(riderNameMatches("Jean-Pierre Bidard", "pierre"), "ord efter bindestreg");
  assert.ok(riderNameMatches("Dylan O'Brien", "brien"));
  assert.ok(riderNameMatches("Hvem Som Helst", "  "));
});

test("applyNameSearch — mønsteret er ord-start (\\m)", () => {
  const q = applyNameSearch(mockQuery(), "Jonas");
  assert.ok(q._calls[0].startsWith("firstname.imatch.\\mj"));
});

// Mock-query der opsamler .or()-kald (efterligner supabase-js's kæde-API).
function mockQuery() {
  const calls = [];
  const q = { or(s) { calls.push(s); return q; }, _calls: calls };
  return q;
}

test("nameSearchTokens splitter på whitespace og dropper tomme", () => {
  assert.deepEqual(nameSearchTokens("Tadej Pog"), ["Tadej", "Pog"]);
  assert.deepEqual(nameSearchTokens("  Tadej   Pogacar  "), ["Tadej", "Pogacar"]);
  assert.deepEqual(nameSearchTokens(""), []);
  assert.deepEqual(nameSearchTokens("   "), []);
  assert.deepEqual(nameSearchTokens(null), []);
});

test("sanitizeNameToken fjerner injektions-tegn + wildcards, bevarer navne-tegn", () => {
  assert.equal(sanitizeNameToken("a,b"), "ab");      // komma = or-betingelses-separator
  assert.equal(sanitizeNameToken("(x)"), "x");       // parentes = gruppering
  assert.equal(sanitizeNameToken("50%"), "50");      // % = ILIKE-wildcard
  assert.equal(sanitizeNameToken("a_b"), "ab");      // _ = ILIKE-single-char-wildcard
  assert.equal(sanitizeNameToken("a\\b"), "ab");     // backslash = escape-tegn
  assert.equal(sanitizeNameToken("a*b"), "ab");      // * = wildcard-alias
  // Legitime navne-tegn bevares (apostrof, bindestreg, diacritics):
  assert.equal(sanitizeNameToken("O'Brien-Smith"), "O'Brien-Smith");
  assert.equal(sanitizeNameToken("Pogačar"), "Pogačar");
});

test("applyNameSearch bygger ét or-kald pr. token, med imatch accent-fold-mønster", () => {
  const q = applyNameSearch(mockQuery(), "Tadej Pog");
  assert.deepEqual(q._calls, [
    `firstname.imatch.${buildAccentInsensitivePattern("Tadej", { wordStart: true })},lastname.imatch.${buildAccentInsensitivePattern("Tadej", { wordStart: true })}`,
    `firstname.imatch.${buildAccentInsensitivePattern("Pog", { wordStart: true })},lastname.imatch.${buildAccentInsensitivePattern("Pog", { wordStart: true })}`,
  ]);
});

// #4031: "Lopez" (uden accent) skal finde "López" (med accent) — samme
// normaliseringsfunktion driver RidersPage/Rider Database, RiderComparePage
// og AdminUsersTab (alle kalder applyNameSearch).
test("buildAccentInsensitivePattern — 'Lopez' matcher 'López' case-insensitivt", () => {
  const pattern = buildAccentInsensitivePattern("Lopez");
  const re = new RegExp(pattern, "i");
  assert.ok(re.test("López"), "skal matche López");
  assert.ok(re.test("LOPEZ"), "skal matche versaler");
  assert.ok(re.test("lopez"), "skal matche uden accent (uændret adfærd)");
});

test("buildAccentInsensitivePattern — 'Muller' matcher 'Müller', 'Broz' matcher 'Brož'", () => {
  assert.ok(new RegExp(buildAccentInsensitivePattern("Muller"), "i").test("Müller"));
  assert.ok(new RegExp(buildAccentInsensitivePattern("Broz"), "i").test("Brož"));
});

test("buildAccentInsensitivePattern escaper regex-metategn i navne-tegn (fx apostrof/bindestreg er sikre, punktum escapes)", () => {
  const pattern = buildAccentInsensitivePattern("O'Brien-Smith");
  const re = new RegExp(pattern, "i");
  assert.ok(re.test("O'Brien-Smith"));
  // Punktum i mønsteret må IKKE opføre sig som regex-wildcard.
  const dotPattern = buildAccentInsensitivePattern("a.b");
  assert.ok(new RegExp(dotPattern, "i").test("a.b"));
  assert.ok(!new RegExp(dotPattern, "i").test("axb"));
});

test("applyNameSearch — accent-fold-mønsteret bruges også ved referencedTable (evne-sortering)", () => {
  const q = applyNameSearch(mockQuery(), "Lopez", { referencedTable: "riders" });
  assert.equal(q._calls.length, 1);
  assert.ok(q._calls[0].startsWith("firstname.imatch."));
});

test("applyNameSearch med tom / kun-metakarakter q tilføjer intet filter", () => {
  assert.deepEqual(applyNameSearch(mockQuery(), "")._calls, []);
  assert.deepEqual(applyNameSearch(mockQuery(), "   ")._calls, []);
  assert.deepEqual(applyNameSearch(mockQuery(), ",,,")._calls, []);
});

test("injektions-token kan ikke åbne en ny or-betingelse", () => {
  // Ét token uden whitespace → præcis ét or-kald; komma+parentes strippes, så det
  // eneste komma i strengen er det vi selv indsætter mellem firstname/lastname.
  const q = applyNameSearch(mockQuery(), "x,or(id.gt.0)");
  assert.equal(q._calls.length, 1);
  const cleaned = buildAccentInsensitivePattern("xorid.gt.0", { wordStart: true });
  assert.equal(q._calls[0], `firstname.imatch.${cleaned},lastname.imatch.${cleaned}`);
  // Ingen parentes i den producerede streng (kun de escapede punktummer fra "id.gt.0").
  assert.ok(!/[()]/.test(q._calls[0]));
});

test("#5941 (Codex): ikke-ASCII-bogstaver er en del af ordet (ß, kyrillisk)", () => {
  assert.equal(riderNameMatches("Felix Großschartner", "schartner"), false);
  assert.equal(riderNameMatches("Felix Großschartner", "gross"), false, "ß foldes ikke til ss; praefiks kraever ß");
  assert.equal(riderNameMatches("Felix Großschartner", "groß"), true);
  assert.equal(riderNameMatches("Иван Петров", "етров"), false);
  assert.equal(riderNameMatches("Иван Петров", "Пет"), true);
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
  test(`#6782: "${q}" ${found ? "finder" : "finder ikke"} "${name}", både på siden og i databasen`, () => {
    assert.equal(serverFinds(name, q), found, "databasen");
    assert.equal(riderNameMatches(name, q), found, "siden");
  });
}

test("#6782: et ord med ae spørger også efter \u00e6, uden parenteser i filteret", () => {
  const [or] = applyNameSearch(mockQuery(), "kjaer", { referencedTable: "riders" })._calls;
  assert.equal(or.split(",").length, 4, "fornavn og efternavn, med ae og med \u00e6");
  assert.ok(!/[()]/.test(or));
  assert.equal(applyNameSearch(mockQuery(), "jonas")._calls[0].split(",").length, 2, "andre ord koster det samme som før");
});
