// #8875 · Hjælp følger auctions_cross_season_8875: off = dagens tekster om auktioner, on =
// "CrossSeason"-tvillingerne, aldrig begge. Reglen om udækket løn (#9670) følger ingen kontakt:
// den står ét sted i Hjælp og ét sted i Regler, og ingen tekst lover et automatisk nødlån.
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

const LANGS = ["en", "da", "es", "fr", "nl"] as const;
const BLOCKS = [["auctions", "whenExpires"], ["contracts", "contractOnTrade"]] as const;
const FAQS = ["salaryShortfall", "contractExpiryRetirementFaq"];
const EMERGENCY = /emergency loan|nødlån|préstamos? de emergencia|emprunts? d'urgence|noodlening/i;
const ZERO = /below zero|under nul|baja de cero|sous zéro|onder nul/;
const NO_LOAN = /no automatic loan|ikke noget automatisk lån|ningún préstamo automático|aucun emprunt automatique|geen automatische lening/;

test("#8875 kontakten er et stadie-flag, spillerne kan læse, og beta tæller som slukket", () => {
  assert.ok((STAGE_FLAGS as readonly { key: string }[]).some((f) => f.key === FLAG));
  assert.ok((PLAYER_VISIBLE_FLAG_KEYS as readonly string[]).includes(FLAG));
  assert.ok((PLAYER_VISIBLE_BINARY_FLAG_KEYS as readonly string[]).includes(FLAG));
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
  assert.equal(visibleFaqId("salaryShortfall", { [FLAG]: false }), "salaryShortfall");
  assert.equal(visibleFaqId("salaryShortfall", { [FLAG]: true }), "salaryShortfallCrossSeason");
  assert.equal(visibleFaqId("auctionExpiry", { [FLAG]: true }), "auctionExpiry");
  assert.equal(visibleFaqId("howToWinRace", { [FLAG]: true, team_class_per_stage_9357: true }), "howToWinRace");
  assert.equal(visibleFaqId(null, { [FLAG]: true }), null);
});

test("#8875 tvillingen står lige efter sin tekst", () => {
  for (const [, id] of BLOCKS) assert.match(helpSource, new RegExp(`\\{ id: "${id}", kind: "(\\w+)" \\},\\r?\\n\\s+\\{ id: "${id}CrossSeason", kind: "\\1" \\}`), id);
  for (const id of FAQS) assert.match(helpSource, new RegExp(`"${id}",\\r?\\n\\s+"${id}CrossSeason",`), id);
});

for (const lng of LANGS) {
  test(`#8875 [${lng}] tvillingerne findes, og reglen om udækket løn står ét sted`, () => {
    const help = locale(lng, "help");
    const rules = locale(lng, "rules").sections.economy.blocks;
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
    ];
    for (const [id, off, on] of pairs) {
      assert.ok(on && on !== off, id);
      assert.doesNotMatch(on, /—/, id);
    }
    for (const ns of ["help", "rules", "seasonChange", "errors"]) assert.doesNotMatch(JSON.stringify(locale(lng, ns)), EMERGENCY, ns);
    assert.doesNotMatch(locale(lng, "finance").tour.balance.body, EMERGENCY);
    // Med og uden kontakten: samme regel, og kun tvillingen nævner de auktioner, holdet fører.
    assert.ok(help.faq.salaryShortfallCrossSeason.a.startsWith(`${help.faq.salaryShortfall.a} `));
    const [rule] = rules.uncoveredWages.text.split(/(?<=\.)\s/);
    assert.match(rule, ZERO);
    const texts = (node: unknown): string[] => (typeof node === "string" ? [node] : Object.values(node as object).flatMap(texts));
    assert.equal(texts(help).filter((text) => ZERO.test(text) && NO_LOAN.test(text)).length, 2, "svaret og dets tvilling");
    // Tallene er spillets egne: 10 % rente og mindst 10 minutter.
    assert.match(help.faq.salaryShortfall.a, /10\s?%/);
    assert.match(help.sections.auctions.whenExpiresCrossSeason.text, /\b10 min/);
  });
}
