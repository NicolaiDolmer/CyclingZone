// #8355: linjen under "Vurder undervejs" i et endagsløb. Et endagsløb har intet klassement, så linjen
// må hverken nævne et klassement eller kaptajnens navn i forbindelse med et.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const team = (lang: string): Record<string, string> => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/tactics.json`, import.meta.url), "utf8")).team;

test("#8355: endagsløbets linje findes på alle fem sprog og nævner intet klassement", () => {
  assert.equal(team("en").reactsOneDay, "Your team decides when to chase for the win.");
  assert.equal(team("da").reactsOneDay, "Holdet vurderer selv, hvornår det skal jage efter sejren.");
  const standings: Record<string, RegExp> = { en: /\bGC\b|overall|standing/i, da: /klassement|samlet/i, fr: /classement|général/i, es: /general|clasificación/i, nl: /klassement|algemeen/i };
  for (const [lang, words] of Object.entries(standings)) {
    const t = team(lang);
    assert.ok(t.reactsOneDay, `${lang} mangler linjen`);
    assert.doesNotMatch(t.reactsOneDay, words, lang);
    assert.doesNotMatch(t.reactsOneDay, /\{|—/, `${lang}: intet navn og ingen tankestreg`);
    assert.match(t.reacts, words, `${lang}: etapeløbets linje handler stadig om klassementet`);
  }
});
