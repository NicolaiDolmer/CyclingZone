// #4500 / #4498 forward-guard: de to elementer der baerte appens taetteste
// rage-click-klynger maa ikke falde tilbage til inert tekst.
//
// #4500 (/team): balancen stod i guld uden destination (225 doede klik, 42 rage
// clicks 25/8-5/9). Ejerens valg 17/12 (#9447) fjernede hele raekken med store
// tal: saldoen staar kun i menuen, loen og vaerdi som sum under deres kolonner.
// Vagten holder raekken vaek og forbyder guld-tal i tabellen.
//
// #4498 (/riders/:id): switcher-barens hint var strengen "‹ › skift rytter".
// De to glyffer laeste som endnu et par pile-knapper ved siden af de RIGTIGE
// prev/next-knapper, og de er samtidig paa TASTE §3's forbudsliste
// ("Unicode-pile som ikoner (→ ← ↔ ↑ ↓ › «)").
//
// Kilde-regex-guards, samme moenster som NotificationsPage.typeConfigParity:
// frontend-tests koerer paa `node --test` uden DOM/JSX-transform.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const teamPageSource = readFileSync(join(here, "TeamPage.jsx"), "utf8")
  .replace(/\r\n/g, "\n");
const localesDir = join(here, "..", "..", "public", "locales");

test("#9447 Mit hold har ingen raekke med store tal og ingen saldo over fanerne", () => {
  assert.doesNotMatch(teamPageSource, /HeroStats/, "noegletallene staar i fanen, sumlinjen og undertitlen");
  assert.doesNotMatch(teamPageSource, /auctions:stats\.balance/, "saldoen staar kun i menuen (ejer 17/12, valg 1)");
  assert.match(teamPageSource, /t\("manager\.division", \{ n: team\.division \}\)/, "divisionen staar i undertitlen");
});

test("#9447 vaerdi og loen: rene tal i raekkerne, CZ$ kun i sumlinjen, aldrig guld", () => {
  const value = teamPageSource.match(/key: "value",[\s\S]*?\n {4}\},/)?.[0] ?? "";
  const salary = teamPageSource.match(/key: "salary",[\s\S]*?\n {4}\},/)?.[0] ?? "";
  for (const block of [value, salary]) {
    const cell = block.match(/render: .*/)?.[0] ?? "";
    const sum = block.match(/summary: \(rows\) =>.*/)?.[0] ?? "";
    assert.match(cell, /formatNumber\(/);
    assert.doesNotMatch(cell, /formatCz|CZ\$/, "ejer 17/12: CZ$ kun i sumlinjen");
    assert.match(sum, /formatCz\(/, "summen staar under sin egen kolonne med CZ$");
    assert.doesNotMatch(block, /text-cz-accent/);
  }
});

// #4498: begge sprog. Hintet staar mellem to rigtige prev/next-knapper, saa en
// glyf-pil dér er ikke bare et forbudsliste-brud men en falsk knap.
for (const lang of ["en", "da"]) {
  test(`#4498 rytter-switcherens hint bruger ingen glyf-pile (${lang})`, () => {
    const source = readFileSync(join(localesDir, lang, "rider.json"), "utf8");
    const rider = JSON.parse(source);
    const hint: string = rider.profile.switcher.hint;
    assert.doesNotMatch(
      hint,
      /[‹›«»→←↔↑↓]/u,
      `switcher-hintet maa ikke tegne pile som tekst-glyffer, fik: ${hint}`,
    );
    assert.ok(hint.trim().length > 0, "hintet skal stadig sige hvordan man skifter rytter");
  });
}
