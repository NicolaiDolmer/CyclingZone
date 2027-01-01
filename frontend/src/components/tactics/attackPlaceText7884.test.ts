import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { placeChosen7884, placeSub7884, placeTitle7884 } from "./attackPlaceText7884.ts";
import type { AttackPlace7884 } from "./longAttack7884Model.ts";

const t = (key: string, p: Record<string, unknown> = {}) => [key.replace("attack7884.", ""), ...["name", "place", "ground", "climb", "surface", "km"].filter((k) => p[k] !== undefined).map((k) => p[k])].join("|");
const place = (kind: AttackPlace7884["kind"], label: AttackPlace7884["label"], facts: Partial<AttackPlace7884["facts"]> = {}): AttackPlace7884 =>
  ({ key: "x", kind, trigger: { at: "finale" }, label, facts: { foot_km: 90, climbs_after: 0, summit_finish: false, ...facts } });
const sector = (name: string | null, facts: Partial<AttackPlace7884["facts"]>, surface: "cobbles" | "gravel" = "cobbles") => place("sector", { key: "sector", name, surface }, facts);
const climb = (facts: Partial<AttackPlace7884["facts"]>) => place("climb", { key: "climb", name: "Muur", summit_finish: false }, facts);

test("et stykke siger underlag, om det er hårdt, og bakken i det", () => {
  assert.equal(placeSub7884(t, sector("Haaghoek", { length_km: 2, stars: 3 })), "sector|ground.cobbles|2");
  assert.equal(placeSub7884(t, sector("Arenberg", { length_km: 2, stars: 4 }, "gravel")), "sector|ground.gravelHard|2");
  assert.equal(placeSub7884(t, sector("Paddestraat", { length_km: 2, stars: 5, climb_name: "Molenhoek" })), "sectorClimb|ground.cobblesHard|Molenhoek|2");
  assert.equal(placeSub7884(t, sector("Nokereberg", { length_km: 2, stars: 1, climb_name: "Nokereberg" })), "sectorUphill|ground.cobbles|Nokereberg|2");
  assert.equal(placeSub7884(t, sector("Vej", { length_km: 2, stars: 1, climb_name: null })), "sectorUphill|ground.cobbles|2");
  assert.equal(placeTitle7884(t, sector(null, { length_km: 2, stars: 5 })), "ground.cobblesHard", "uden navn: aldrig tomt");
});

test("en stigning siger, hvor lang og stejl den er, og hvad den ligger på", () => {
  assert.match(placeSub7884(t, climb({ length_km: 2.5 }))!, /^hill\|none\|2[.,]5$/);
  assert.equal(placeSub7884(t, climb({ length_km: 1, gradient: 8, surface: "cobbles" })), "hillSteep|cobbles|1");
  assert.equal(placeSub7884(t, climb({ length_km: 9, gradient: 7.9 })), "climb|none|9");
  assert.equal(placeSub7884(t, climb({ length_km: 9, gradient: 9 })), "climbSteep|none|9");
  assert.equal(placeSub7884(t, climb({})), null, "et ældre svar uden længde viser ingen linje");
});

test("den sidste del siger 10 km, når den er 10 km, og ellers hvor og hvor langt", () => {
  const finale = (l: object) => place("finale", { key: "finale", from_km: 90, ...l });
  assert.deepEqual([{}, { to_go_km: 10 }, { to_go_km: 9 }, { to_go_km: 19, name: "Portet" }].map((l) => placeChosen7884(t, finale(l))), ["orders.lastTen", "orders.lastTen", "lastKm|9", "top|Portet, toGo|19"]);
  assert.equal(placeChosen7884(t, climb({ length_km: 9 })), "from|Muur|90");
});

const words = (lang: string, file: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/${file}.json`, import.meta.url), "utf8"));
const legendGravel = (node: unknown): string | null => {
  if (!node || typeof node !== "object") return null;
  const { legend } = node as { legend?: { gravel?: string; cobbles?: string } };
  if (legend?.gravel && legend.cobbles) return legend.gravel;
  for (const child of Object.values(node)) { const hit = legendGravel(child); if (hit) return hit; }
  return null;
};

test("grus hedder det samme i listen og i rutens farveforklaring lige over den, på alle sprog", () => {
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const { ground, hill, hillSteep, climb: long, climbSteep } = words(lang, "tactics").attack7884, word = legendGravel(words(lang, "races"));
    assert.ok(word, lang);
    for (const text of [ground.gravel, ground.gravelHard, ...[hill, hillSteep, long, climbSteep].map((s: string) => /gravel \{([^}]+)\}/.exec(s)![1])]) assert.ok(text.toLowerCase().includes(word), `${lang}: "${text}" siger ikke "${word}"`);
  }
});

test("fransk skriver ikke Côte to gange, når bakken selv hedder Côte", () => {
  assert.doesNotMatch(words("fr", "tactics").attack7884.sectorClimb, /côte \{climb\}/i);
});

test("hårdt grus er bøjet rigtigt på hollandsk: grind er et het-ord", () => {
  assert.equal(words("nl", "tactics").attack7884.ground.gravelHard, "Zwaar grind");
});
