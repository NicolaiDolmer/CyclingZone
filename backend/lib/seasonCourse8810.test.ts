// #8810: potentialet flytter sig ikke med datoen, og prognosen regner med gradvis aldring.
// Tallene i params er opdigtede testværdier, ikke spillets kalibrering (hard rule 17).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { validateDevelopmentXpParams } from "./developmentXp.ts";
import type { DevelopmentXpParams } from "./developmentXp.ts";
import { STANDARD_CAREER, expectedCareer, expectedPotentialTopRating, lowestPotentialTopRating } from "./developmentXpExpectedTop.ts";
import { computeTrendPrognosis, expectedSeasonDrops, priorPotentialFromEstimate } from "./prognosisTrend8604.js";
import { xpAgingConfig } from "./riderProgression.js";
import { forSwitch9006, ON_9006 } from "./__fixtures__/gcRatingOn9006.ts";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { clearFlagStageCache } from "./featureStage.js";
import { FULL_SEASON, isSeasonAgingGradual, loadSeasonCourse, seasonProgressOn } from "./seasonCourse8810.ts";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";
import { computeOffDigests8810 } from "./__fixtures__/seasonCourse8810Scenarios.ts";

const params = validateDevelopmentXpParams({
  price: { base: 10, exponent: 2, top: 120 },
  potentialXp: [{ at: 1, value: 5 }, { at: 3, value: 15 }, { at: 6, value: 45 }],
  ageShare: {
    physical: [{ at: 28, value: 1 }, { at: 32, value: 0.5 }, { at: 36, value: 0.1 }],
    mental: [{ at: 32, value: 1 }, { at: 36, value: 0.5 }, { at: 40, value: 0.2 }],
  },
  offFocusShare: 0.1,
  raceOffFocusShare: 0.2,
  typeShare: { signatur: 1, sekundaer: 0.8, haandvaerk: 0.5, andenRolle: 0.3, svaghed: 0.1 },
  aging: {
    physical: [{ at: 30, value: 0 }, { at: 31, value: 0.1 }, { at: 40, value: 0.15 }],
    mental: [{ at: 33, value: 0 }, { at: 40, value: 0.05 }],
  },
}) as DevelopmentXpParams;

type Abilities = Record<string, number>;
const START = "2026-12-27";
const NEXT_START = "2027-01-24";
const flat = (level: number): Abilities => Object.fromEntries((VISIBLE_ABILITIES as readonly string[]).map((a) => [a, level]));
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const seasonDays = Array.from({ length: 28 }, (_, i) => addDays(START, i));
const base = { id: "r1", potentiale: 4, primaryType: "climber", secondaryType: "puncheur" };

test("fremdriften: 0 før den nye regning og på sæsonens første dag, derefter dag for dag, højst 1", () => {
  assert.equal(seasonProgressOn("2026-11-30", "2026-12-26"), 0, "før søndag 27/12 er alt som i dag");
  assert.equal(seasonProgressOn(START, START), 0);
  assert.equal(seasonProgressOn(START, addDays(START, 14)), 0.5);
  assert.equal(seasonProgressOn(START, NEXT_START), 1);
  assert.equal(seasonProgressOn(START, addDays(NEXT_START, 5)), 1, "forsinket skifte");
  assert.ok(seasonProgressOn("2026-11-30", START) > 0.9, "sæson 6 er næsten slut den 27/12");
  for (const missing of [null, undefined, ""]) assert.equal(seasonProgressOn(missing, addDays(START, 9)), 0);
});

test("samme rytter dag for dag: potentialet flytter sig højst 1 point gennem sæsonen og hen over skiftet", () => {
  const sawtooth: number[] = [];
  for (const age of [17, 20, 23, 26]) {
    const start = flat(40);
    // Rytteren træner præcis som standardkarrieren: evnerne ved sæsonens slut, jævnt fordelt på dagene.
    const end = expectedCareer({ ...base, abilities: start, age }, params, { ...STANDARD_CAREER, endAge: age })!.abilities as Abilities;
    const on = (i: number) => Object.fromEntries(Object.entries(start).map(([a, v]) => [a, v + (end[a] - v) * (i / 28)]));
    const tops = seasonDays.map((today, i) => expectedPotentialTopRating({ ...base, abilities: on(i), age, seasonProgress: seasonProgressOn(START, today) }, params)!);
    tops.push(expectedPotentialTopRating({ ...base, abilities: end, age: age + 1, seasonProgress: seasonProgressOn(NEXT_START, NEXT_START) }, params)!);
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `alder ${age}: ${tops.join(" ")}`);
    // Den gamle regning lagde altid en hel sæson til: samme rytter steg og faldt igen.
    const old = seasonDays.map((_, i) => expectedPotentialTopRating({ ...base, abilities: on(i), age }, params)!);
    sawtooth.push(Math.max(...old) - Math.min(...old));
  }
  assert.ok(Math.max(...sawtooth) >= 2, `før: ${sawtooth}`);
});

test("skønnets bund og prognosens omregning bruger samme forløb som skønnet", () => {
  for (const seasonProgress of [0, 0.5, 0.9]) {
    const rider = { ...base, abilities: flat(50), age: 22, seasonProgress, gradualAging: true };
    const estimate = expectedPotentialTopRating(rider, params)!;
    assert.ok(lowestPotentialTopRating(rider, params)! <= estimate);
    const potentiale = priorPotentialFromEstimate({
      id: rider.id, abilities: rider.abilities, seasonAge: 22, primaryType: "climber", secondaryType: "puncheur", seasonProgress, gradualAging: true,
    }, estimate, params)!;
    assert.equal(expectedPotentialTopRating({ ...rider, potentiale }, params), estimate, `fremdrift ${seasonProgress}`);
  }
});

// ── Gradvis aldring ────────────────────────────────────────────────────────────────

const forecast = (abilities: Abilities, seasonAge: number, seasonProgress: number, gradualAging?: boolean) => computeTrendPrognosis({
  rider: { ...base, potentiale: 1, abilities, bars: {} }, dates: [], teamId: "own", today: START, seasonAge, seasonProgress, gradualAging,
}, params)!;
const fallen = (abilities: Abilities, newAge: number, share: number): Abilities => {
  const drops = expectedSeasonDrops(abilities, "climber", newAge, xpAgingConfig(params), STANDARD_CAREER.declineLoad) as Abilities;
  return Object.fromEntries(Object.entries(abilities).map(([a, v]) => [a, v - (drops[a] ?? 0) * share]));
};

test("op til 28 år ændrer gradvis aldring ikke prognosen", () => {
  for (const age of [18, 22, 26, 28]) for (const p of [0, 0.5, 0.95]) {
    assert.deepEqual(forecast(flat(60), age, p, true), forecast(flat(60), age, p, false));
  }
});

test("29 år: prognosen er toppen, og den er ens med og uden gradvis aldring på sæsonens første dag", () => {
  assert.equal(forecast(flat(70), 29, 0, true).horizon, forecast(flat(70), 29, 0, false).horizon);
});

test("31 år og ældre: prognosen følger styrken gennem sæsonen og hopper ikke ved skiftet", () => {
  for (const age of [31, 33, 35]) {
    const start = flat(70);
    const on = (p: number) => fallen(start, age, p);
    const values = [0, 0.5, 0.95].map((p) => forecast(on(p), age, p, true).value);
    const nextSeason = forecast(on(1), age + 1, 0, true).value;
    assert.ok(values[0] >= values[1] && values[1] >= values[2], `alder ${age}: ${values}`);
    assert.ok(Math.abs(nextSeason - values[2]) <= 1, `alder ${age}: ${values[2]} → ${nextSeason}`);
    // Den gamle regning trak næste fald på forhånd oven i det, der allerede var sket.
    const oldLate = forecast(on(0.95), age, 0.95, false).value;
    const oldNext = forecast(on(1), age + 1, 0, false).value;
    assert.ok(oldNext - oldLate >= 2, `alder ${age}, før: ${oldLate} → ${oldNext}`);
  }
});

test("30 år: intet fald i egen sæson, og tallet glider mod det første fald uden hop ved skiftet", () => {
  const values = [0, 0.5, 0.95].map((p) => forecast(flat(70), 30, p, true).value);
  const nextSeason = forecast(flat(70), 31, 0, true).value;
  assert.ok(values[0] > values[2], `${values}`);
  assert.ok(Math.abs(nextSeason - values[2]) <= 1, `${values[2]} → ${nextSeason}`);
});

test("potentialet falder ikke på forhånd, når faldet sker gennem sæsonen", () => {
  const rider = { ...base, potentiale: 1, abilities: flat(70), age: 33 };
  const now = expectedCareer({ ...rider, gradualAging: true }, params)!;
  assert.ok(now.rating >= now.ratingNow);
  assert.ok(Object.values(now.abilities).every((v) => Number.isInteger(v)));
});

test("toppen midt i en sæson tælles med, når evnerne falder dag for dag", () => {
  const rider = { ...base, potentiale: 6, abilities: flat(42), age: 30, gradualAging: true };
  const full = expectedPotentialTopRating(rider, params)!;
  // Karrieren stoppet efter hver dato i det første år med fald må aldrig nå højere end toppen.
  const before = expectedCareer(rider, params, { ...STANDARD_CAREER, endAge: 30 })!.abilities as Abilities;
  for (const seasonProgress of [0, 0.25, 0.5, 0.75]) {
    const later = expectedPotentialTopRating({ ...rider, abilities: before, age: 31, seasonProgress }, params)!;
    assert.ok(full >= later - 1, `${full} mod ${later}`);
  }
  assert.equal(full, 62, "tallet i prøven er toppen undervejs, ikke ved sæsonens slut (61)");
});

// ── Læsningen af kontakten ─────────────────────────────────────────────────────────

const client = (flag: string | null, plan: object[] = []) => {
  clearFlagStageCache();
  return createFakeSupabase({
    app_config: flag ? [{ key: "gradual_aging_8531", value: flag }] : [], rider_aging_plan: plan,
  });
};

// Frossen golden (#7587): digest skrevet af merge-basens kode (sourceCommit i filen), aldrig af den nye.
// #9006: er klassementskontakten tændt, er kun trendvisningen anderledes.
const golden = JSON.parse(readFileSync(new URL("./__fixtures__/seasonCourse8810Golden.json", import.meta.url), "utf8"));

test("golden: slukket giver topniveauet, omregningen af skønnet og prognosen præcis som merge-basen", async () => {
  const plan = [{ rider_id: "x", season_number: 7 }];
  for (const flag of [null, "off", "beta"]) {
    const course = await loadSeasonCourse(client(flag, plan), { number: 7, start_date: START }, new Date("2026-12-20T12:00:00Z"));
    assert.deepEqual(course, FULL_SEASON, `kontakten ${flag}`);
  }
  const expected = Object.fromEntries(Object.entries(golden.digests as Record<string, Record<string, string>>).map(([ages, digests]) => [
    ages, { ...digests, computeTrendPrognosis: forSwitch9006(digests.computeTrendPrognosis, ON_9006.seasonCourseTrend[ages]) },
  ]));
  assert.deepEqual(computeOffDigests8810(FULL_SEASON), expected);
});

test("gradvis aldring gælder kun, når den er tændt og sæsonens fald er lagt i en plan", async () => {
  const plan = [{ rider_id: "x", season_number: 7 }];
  assert.equal(await isSeasonAgingGradual(client(null, plan), 7), false);
  assert.equal(await isSeasonAgingGradual(client("off", plan), 7), false);
  assert.equal(await isSeasonAgingGradual(client("on", []), 7), false);
  assert.equal(await isSeasonAgingGradual(client("on", plan), 6), false, "tændt midt i en sæson, hvis fald allerede er sket");
  assert.equal(await isSeasonAgingGradual(client("on", plan), 7), true);
});

test("slukket læses planen aldrig, og en læsefejl giver ikke forkerte tal", async () => {
  const failing = (table: string, stage: string) => {
    clearFlagStageCache();
    const sb = client(stage);
    const from = sb.from.bind(sb);
    return { from: (name: string) => {
      if (name === table) throw new Error(`${table} nede`);
      return from(name);
    } };
  };
  assert.equal(await isSeasonAgingGradual(failing("rider_aging_plan", "off"), 7), false);
  await assert.rejects(isSeasonAgingGradual(failing("rider_aging_plan", "on"), 7));
  await assert.rejects(isSeasonAgingGradual(failing("app_config", "on"), 7));
});

test("forløbet bruger dansk dato", async () => {
  const season = { number: 7, start_date: START };
  // 23:30 UTC den 9/1 er den 10/1 i Danmark: 14 af 28 datoer er gået.
  assert.deepEqual(await loadSeasonCourse(client(null), season, new Date("2027-01-09T23:30:00Z")), { seasonProgress: 0.5, gradualAging: false });
});
