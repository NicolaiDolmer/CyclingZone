// #8531 · Hjælp om aldring følger gradual_aging_8531. Off = fald ved sæsonskiftet, on = ét point ad
// gangen gennem sæsonen. Aldrig begge, og intet synligt svar må sige det modsatte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isHelpBlockVisible, isHelpFaqVisible } from "./helpFlagGates.js";
import { PLAYER_VISIBLE_BINARY_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS } from "../../../backend/lib/stageFlagCatalog.js";

const FLAG = "gradual_aging_8531";
const XP = "development_xp_model";
const here = dirname(fileURLToPath(import.meta.url));
const read = (...path: string[]) => readFileSync(join(here, ...path), "utf8");
const locale = (lng: string, ns: string) => JSON.parse(read("..", "..", "public", "locales", lng, `${ns}.json`));
const helpSource = read("HelpPage.jsx");

const BLOCKS = [["riders", "agingV2Xp"], ["dailytraining", "ceilingReachedXp"]] as const;
const [FAQ, FAQ_ON] = ["restForDevelopedXpFaq", "restForDevelopedXpGradualFaq"];
// Et fald, der sker ved selve skiftet. "Ingen vokser ved selve sæsonskiftet" er stadig sandt.
const AT_CHANGE: Record<string, RegExp> = {
  en: /(at each|drop at the|happens at the) season change/i,
  da: /(ved hvert sæsonskifte|falder ved sæsonskiftet|sker ved sæsonskiftet)/i,
  es: /(en cada|bajan en el|ocurre en el) cambio de temporada/i,
  fr: /(à chaque|baissent au|a lieu au) changement de saison/i,
  nl: /(bij elke seizoenswissel|bij de seizoenswissel dalen|gebeurt bij de seizoenswissel)/i,
};

test("#8531 kontakten kan læses af spillerne, og beta tæller som slukket", () => {
  assert.ok((PLAYER_VISIBLE_FLAG_KEYS as readonly string[]).includes(FLAG));
  assert.ok((PLAYER_VISIBLE_BINARY_FLAG_KEYS as readonly string[]).includes(FLAG));
});

test("#8531 off viser dagens tekst, on viser tvillingen, aldrig begge", () => {
  const seen = (flags: Record<string, boolean> | null) => [
    ...BLOCKS.map(([section, id]) => [isHelpBlockVisible(section, id, flags), isHelpBlockVisible(section, `${id}Gradual`, flags)]),
    [isHelpFaqVisible(FAQ, flags), isHelpFaqVisible(FAQ_ON, flags)],
  ];
  for (const pair of seen({ [XP]: true })) assert.deepEqual(pair, [true, false]);
  for (const pair of seen({ [XP]: true, [FLAG]: false })) assert.deepEqual(pair, [true, false]);
  for (const pair of seen({ [XP]: true, [FLAG]: true })) assert.deepEqual(pair, [false, true]);
  const without: (Record<string, boolean> | null)[] = [{}, { [FLAG]: true }, null];
  for (const flags of without) for (const pair of seen(flags)) assert.deepEqual(pair, [false, false]);
});

test("#8531 tvillingen står lige efter sin tekst", () => {
  for (const [, id] of BLOCKS) assert.match(helpSource, new RegExp(`\\{ id: "${id}", kind: "text" \\},[^\\n]*\\n\\s+\\{ id: "${id}Gradual", kind: "text" \\}`), id);
  assert.match(helpSource, new RegExp(`"${FAQ}",[^\\n]*\\n\\s+"${FAQ_ON}",`));
});

for (const lng of Object.keys(AT_CHANGE)) {
  test(`#8531 [${lng}] teksterne passer med kontakten`, () => {
    const help = locale(lng, "help");
    const pairs: [string, string][] = [
      ...BLOCKS.map(([section, id]): [string, string] => {
        assert.equal(help.sections[section][`${id}Gradual`].title, help.sections[section][id].title);
        return [help.sections[section][id].text, help.sections[section][`${id}Gradual`].text];
      }),
      [help.faq[FAQ].a, help.faq[FAQ_ON].a],
    ];
    assert.equal(help.faq[FAQ_ON].q, help.faq[FAQ].q);
    for (const [off, on] of pairs) {
      assert.match(off, AT_CHANGE[lng]); // vagten rammer dagens tekst, så den kan fejle
      assert.doesNotMatch(on, AT_CHANGE[lng]);
      assert.doesNotMatch(on, /—/);
    }
    // Loggen hedder det samme i Hjælp som på rytterens side.
    const log = locale(lng, "rider").profile.development.log.title.toLowerCase();
    assert.ok(help.sections.riders.agingV2XpGradual.text.toLowerCase().includes(log), log);
  });
}
