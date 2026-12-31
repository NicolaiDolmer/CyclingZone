import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mountainStanceNote6912 } from "./stanceNote6912.ts";

const STANCES = ["chase", "neutral", "let_go"];
const ROAD = ["flat", "rolling", "hilly", "medium_mountain", "mountain", "high_mountain", "cobbles", "gravel"];
const OTHER = ["itt", "itt_hilly", "ttt", "classic", undefined]; // motoren holder ikke udbruddet på en klassiker
type Input = Parameters<typeof mountainStanceNote6912>[0];
const note = (over: Partial<Input> = {}) => mountainStanceNote6912({ stance: "chase", profileType: "mountain", isOneDay: false, breakawayRules: true, leaderName: "Pedersen", ...over });
const words = (lang: string) => JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/tactics.json`, import.meta.url), "utf8"));
function line(lang: string, over: Partial<Input> = {}) {
  const n = note(over);
  assert.ok(n, JSON.stringify(over));
  const raw = n.key.split(".").reduce((o, k) => o?.[k], words(lang));
  assert.equal(typeof raw, "string", `${lang} mangler ${n.key}`);
  return String(raw).replaceAll("{name}", n.params?.name ?? "{name}");
}

test("#6912: all three notes are available on every road stage of a stage race", () => {
  for (const stance of STANCES) {
    for (const profileType of ROAD) assert.deepEqual(note({ profileType, stance }), note({ stance }), `${profileType}/${stance}`);
    for (const profileType of OTHER) assert.equal(note({ profileType, stance }), null, `${profileType}/${stance}`);
  }
});

test("#6912: et loeb uden reglerne har dagens linjer", () => {
  for (const profileType of [...ROAD, ...OTHER]) for (const stance of STANCES) for (const isOneDay of [true, false]) {
    assert.equal(note({ stance, profileType, isOneDay, breakawayRules: false }), null);
  }
});

test("#6912: ordene paa dansk og engelsk er dem, ejeren valgte", () => {
  assert.deepEqual(STANCES.map((stance) => line("da", { stance })), [
    "Dine hjælpere kører forrest og holder hullet lille. Udbruddet bliver hentet sent, hvis kræfterne rækker. Det koster dem kræfter, også i morgen.",
    "Holdet vurderer selv, hvornår det skal jage for Pedersens klassement og for etapen.",
    "Holdet jager aldrig. Dine hjælpere gemmer kræfterne til Pedersen.",
  ]);
  assert.deepEqual(STANCES.map((stance) => line("en", { stance })), [
    "Your domestiques ride at the front and keep the gap small. The break is caught late, if they have the strength. It costs them energy, tomorrow too.",
    "Your team decides when to chase, for Pedersen's overall standing and for the stage.",
    "Your team never chases. Your domestiques save their energy for Pedersen.",
  ]);
});

test("#6912: alle fem sprog har hver linje, med kaptajnens navn og uden en kaptajn", () => {
  for (const lang of ["en", "da", "fr", "es", "nl"]) {
    const named = STANCES.map((stance) => line(lang, { stance }));
    assert.deepEqual(named.map((text) => text.includes("Pedersen")), [false, true, true], `${lang}: ${named}`);
    for (const text of [...named, line(lang, { stance: "neutral", leaderName: null })]) assert.doesNotMatch(text, /[{}]|__MISSING__/, `${lang}: ${text}`);
  }
});

test("#6912: uden en kaptajn beder Jag og Overlad stadig spilleren om at saette holdet", () => {
  // Dagens linje siger, at der mangler en kaptajn. Den staar ikke andre steder paa fanen.
  for (const stance of ["chase", "let_go"]) assert.equal(note({ stance, leaderName: null }), null);
  assert.deepEqual(note({ stance: "neutral", leaderName: null }), { key: "team.mountainNeutralNoLeader" });
});

test("#6912: one-day races retain their existing notes and wording", () => {
  for (const profileType of [...ROAD, ...OTHER]) {
    const oneDay = { profileType, isOneDay: true };
    assert.equal(note({ ...oneDay, stance: "neutral" }), null);
    if (profileType === "mountain" || profileType === "high_mountain") {
      assert.deepEqual(note(oneDay), { key: "team.mountainChaseOneDay" });
      assert.deepEqual(note({ ...oneDay, stance: "let_go" }), note({ stance: "let_go" }));
    } else {
      for (const stance of ["chase", "let_go"]) assert.equal(note({ ...oneDay, stance }), null);
    }
  }
  assert.equal(line("en", { isOneDay: true }), "Your domestiques ride at the front and pull the break back. It costs them energy, tomorrow too.");
  assert.equal(line("da", { isOneDay: true }), "Dine hjælpere kører forrest og henter ind på udbruddet. Det koster dem kræfter, også i morgen.");
});
