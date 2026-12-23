// #8875 · Hjælp, Regler og Finansers rundvisning følger auctions_cross_season_8875.
// Off = dagens tekster, on = "CrossSeason"-tvillingerne. Aldrig begge, aldrig et løfte om et
// automatisk nødlån, når kontakten er tændt, og ingen omtale af en besked før skiftet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELP_BLOCK_FLAGS, HELP_FAQ_FLAGS, isHelpBlockVisible, isHelpFaqVisible, visibleFaqId } from "./helpFlagGates.js";
import { PLAYER_VISIBLE_BINARY_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS, STAGE_FLAGS } from "../../../backend/lib/stageFlagCatalog.js";

const FLAG = "auctions_cross_season_8875";
const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8");
const locale = (lng: string, ns: string) => JSON.parse(read(join("..", "..", "public", "locales", lng, `${ns}.json`)));
const helpSource = read("HelpPage.jsx");
const rulesSource = read("RulesPage.jsx");

const LANGS = ["en", "da", "es", "fr", "nl"] as const;
const BLOCKS = [["season", "seasonFlow"], ["riders", "salary"], ["auctions", "whenExpires"], ["contracts", "contractOnTrade"]] as const;
const FAQS = [
  "newPlayerEconomyFaq", "seasonChangeMoneyFaq", "salaryShortfall", "debtCeiling",
  "forecastCalculation", "season0To1Special", "contractExpiryRetirementFaq",
];
const EMERGENCY = /emergency loan|nødlån|préstamos? de emergencia|emprunts? d'urgence|noodlening/i;

test("#8875 kontakten er et stadie-flag, spillerne kan læse, og beta tæller som slukket", () => {
  assert.ok((STAGE_FLAGS as readonly { key: string }[]).some((f) => f.key === FLAG));
  assert.ok((PLAYER_VISIBLE_FLAG_KEYS as readonly string[]).includes(FLAG));
  assert.ok((PLAYER_VISIBLE_BINARY_FLAG_KEYS as readonly string[]).includes(FLAG));
  assert.ok(read("../lib/auctionsCrossSeasonFlag.ts").includes(`"${FLAG}"`));
});

test("#8875 off viser dagens tekst, on viser tvillingen, aldrig begge", () => {
  const seen = (flags: Record<string, boolean> | null) => [
    ...BLOCKS.map(([section, id]) => [isHelpBlockVisible(section, id, flags), isHelpBlockVisible(section, `${id}CrossSeason`, flags)]),
    ...FAQS.map((id) => [isHelpFaqVisible(id, flags), isHelpFaqVisible(`${id}CrossSeason`, flags)]),
  ];
  for (const pair of seen({ [FLAG]: false })) assert.deepEqual(pair, [true, false]);
  for (const pair of seen({})) assert.deepEqual(pair, [true, false]); // fejlsvar = off
  for (const pair of seen({ [FLAG]: true })) assert.deepEqual(pair, [false, true]);
  for (const pair of seen(null)) assert.deepEqual(pair, [false, false]); // svaret hentes
  // Ingen tvilling uden for listerne her.
  const twins = [...Object.values(HELP_BLOCK_FLAGS).flatMap((b) => Object.keys(b)), ...Object.keys(HELP_FAQ_FLAGS)].filter((k) => k.endsWith("CrossSeason"));
  assert.deepEqual(twins.sort(), [...BLOCKS.map(([, id]) => id), ...FAQS].map((id) => `${id}CrossSeason`).sort());
});

test("#8875 et link til et svar åbner det svar, der gælder nu", () => {
  assert.equal(visibleFaqId("debtCeiling", { [FLAG]: false }), "debtCeiling");
  assert.equal(visibleFaqId("debtCeiling", { [FLAG]: true }), "debtCeilingCrossSeason");
  assert.equal(visibleFaqId("auctionExpiry", { [FLAG]: true }), "auctionExpiry");
  assert.equal(visibleFaqId("howToWinRace", { [FLAG]: true, team_class_per_stage_9357: true }), "howToWinRace");
  assert.equal(visibleFaqId(null, { [FLAG]: true }), null);
});

test("#8875 tvillingen står lige efter sin tekst på begge sider", () => {
  for (const [, id] of BLOCKS) assert.match(helpSource, new RegExp(`\\{ id: "${id}", kind: "(\\w+)" \\},\\r?\\n\\s+\\{ id: "${id}CrossSeason", kind: "\\1" \\}`), id);
  for (const id of FAQS) assert.match(helpSource, new RegExp(`"${id}",\\r?\\n\\s+"${id}CrossSeason",`), id);
  for (const id of ["debtCeiling", "emergencyLoan"]) {
    assert.match(rulesSource, new RegExp(`\\{ id: "${id}", crossSeason: false \\},\\r?\\n\\s+\\{ id: "${id}CrossSeason", crossSeason: true \\}`), id);
  }
});

for (const lng of LANGS) {
  test(`#8875 [${lng}] tvillingerne findes og lover ikke et nødlån`, () => {
    const help = locale(lng, "help");
    const rules = locale(lng, "rules").sections.economy.blocks;
    const tour = locale(lng, "finance").tour.balance;
    const pairs: [string, string, string][] = [
      ...BLOCKS.map(([s, id]): [string, string, string] => {
        const text = (b: { text?: string; steps?: string[] }) => b.text ?? b.steps!.join("\n");
        assert.equal(help.sections[s][`${id}CrossSeason`].title, help.sections[s][id].title);
        return [id, text(help.sections[s][id]), text(help.sections[s][`${id}CrossSeason`])];
      }),
      ...FAQS.map((id): [string, string, string] => {
        assert.equal(help.faq[`${id}CrossSeason`].q, help.faq[id].q);
        return [id, help.faq[id].a, help.faq[`${id}CrossSeason`].a];
      }),
      ["rules.debtCeiling", rules.debtCeiling.text, rules.debtCeilingCrossSeason.text],
      ["tour", tour.body, tour.bodyCrossSeason],
    ];
    for (const [id, off, on] of pairs) {
      assert.ok(on && on !== off, id);
      assert.doesNotMatch(on, EMERGENCY, id);
      assert.doesNotMatch(on, /—/, id);
    }
    // Regler nævner kun et nødlån fra en tidligere sæson.
    assert.equal(rules.emergencyLoanCrossSeason.text.match(new RegExp(EMERGENCY, "gi"))?.length, 1);
    // Tallene er spillets egne: 10 % rente og mindst 10 minutter.
    assert.match(help.faq.salaryShortfallCrossSeason.a, /10\s?%/);
    assert.match(help.sections.auctions.whenExpiresCrossSeason.text, /\b10 min/);
  });
}
