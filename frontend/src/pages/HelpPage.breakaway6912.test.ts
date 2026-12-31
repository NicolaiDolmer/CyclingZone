// #6912/#7884 · Hjælp om Jag og om at angribe fra et bestemt sted følger de to kontakter.
// Slukket = dagens tekst og intet spørgsmål om steder. Aldrig begge tekster om Jag på én gang.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { helpGateFlagKeys, isHelpBlockVisible, isHelpFaqVisible } from "./helpFlagGates.js";
import { PLAYER_VISIBLE_BINARY_FLAG_KEYS, PLAYER_VISIBLE_FLAG_KEYS } from "../../../backend/lib/stageFlagCatalog.js";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "HelpPage.jsx"), "utf8");
const HOLD = "breakaway_hold_6912", ATTACK = "long_attack_7884";
type Flags = Record<string, boolean> | null;
const block = (id: string, flags: Flags) => isHelpBlockVisible("raceSelection", id, flags);
const help = (lng: string) => JSON.parse(readFileSync(join(here, "..", "..", "public", "locales", lng, "help.json"), "utf8"));

test("kontakterne er med i svaret fra backend, og de er enten tændt eller slukket", () => {
  for (const key of [HOLD, ATTACK]) {
    assert.ok((helpGateFlagKeys() as readonly string[]).includes(key), key);
    assert.ok((PLAYER_VISIBLE_FLAG_KEYS as readonly string[]).includes(key), key);
    assert.ok([...(PLAYER_VISIBLE_BINARY_FLAG_KEYS as Iterable<string>)].includes(key), key);
  }
});

test("slukket viser dagens tekst om Jag, tændt viser den nye, aldrig begge", () => {
  assert.deepEqual([block("ordersGc", { [HOLD]: false }), block("ordersGcHeld", { [HOLD]: false })], [true, false]);
  assert.deepEqual([block("ordersGc", { [HOLD]: true }), block("ordersGcHeld", { [HOLD]: true })], [false, true]);
  for (const flags of [null, {}, { [ATTACK]: true }] as Flags[]) {
    assert.equal(block("ordersGcHeld", flags), false, JSON.stringify(flags));
  }
  const ids = [...source.matchAll(/\{ id: "(\w+)", kind: "text"/g)].map((m) => m[1]);
  assert.equal(ids[ids.indexOf("ordersGc") + 1], "ordersGcHeld");
});

test("spørgsmålet om at angribe fra et sted vises kun, når stederne er tændt", () => {
  assert.match(source, /"attackPlaceFaq"/);
  assert.equal(isHelpFaqVisible("attackPlaceFaq", { [ATTACK]: true }), true);
  for (const flags of [null, {}, { [ATTACK]: false }, { [HOLD]: true }] as Flags[]) assert.equal(isHelpFaqVisible("attackPlaceFaq", flags), false);
});

for (const lng of ["en", "da", "es", "fr", "nl"]) {
  test(`[${lng}] teksterne findes, og dagens tekst er en anden`, () => {
    const h = help(lng), { ordersGc, ordersGcHeld } = h.sections.raceSelection;
    assert.equal(ordersGcHeld.title, ordersGc.title);
    assert.notEqual(ordersGcHeld.text, ordersGc.text);
    assert.ok(h.faq.attackPlaceFaq.q && h.faq.attackPlaceFaq.a);
    assert.doesNotMatch(ordersGcHeld.text + h.faq.attackPlaceFaq.a, /—|10 km/);
  });
}
