import assert from "node:assert/strict";
import test from "node:test";
import { XP_TEST_PARAMS } from "./__fixtures__/developmentXpOffScenarios.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { developmentXpTick, validateDevelopmentXpParams, xpParamsForPotential, xpPriceForNextPoint } from "./developmentXp.ts";
import { expectedCareer, lowestTopRating } from "./developmentXpExpectedTop.ts";
import { computeTrendPrognosis, priorPotentialFromEstimate } from "./prognosisTrend8604.js";
import { prognoseAbilityBands } from "./riderPrognosis.js";
import { buildTypePrognosisBands } from "./scoutingReport.js";
import { trainingProgressView } from "./trainingProgressView.js";

// Synthetic parameters. The league's curve is checked separately against its private reference.
const legacy = validateDevelopmentXpParams(XP_TEST_PARAMS);
const knee = { level: 23, extraGrowth: 0.6, power: 3 };
const price = { ...XP_TEST_PARAMS.price, knee };
const newRaw = { ...XP_TEST_PARAMS, price, potentialPrice: XP_TEST_PARAMS.price };
const repriced = validateDevelopmentXpParams(newRaw);

test("#9322 the new curve keeps the base up to the knee and has increasing steps", () => {
  let step = 0;
  for (let level = 1; level <= 99; level++) {
    const now = xpPriceForNextPoint(level, repriced);
    const before = xpPriceForNextPoint(level - 1, repriced);
    assert.ok(now > before && Number.isFinite(now));
    if (level <= knee.level) assert.equal(now, xpPriceForNextPoint(level, legacy));
    else assert.ok(now - before > step);
    const between = xpPriceForNextPoint(level - 0.5, repriced);
    assert.ok(before < between && between < now);
    step = now - before;
  }
});

test("#9322 invalid prices fail validation at both entry points", () => {
  const badPrices = [
    { ...price, knee: null }, { ...price, knee: { ...knee, unexpected: true } },
    { ...price, knee: { ...knee, level: 33.5 } }, { ...price, knee: { ...knee, level: 99 } },
    { ...price, knee: { ...knee, extraGrowth: -1 } }, { ...price, knee: { ...knee, extraGrowth: Number.MAX_VALUE } },
    { ...price, knee: { ...knee, power: 1 } }, { ...price, knee: { ...knee, power: Infinity } },
    { ...price, growth: 0.3 }, { ...price, floor: 1 }, { ...price, missing: true },
  ];
  for (const bad of badPrices) {
    assert.equal(validateDevelopmentXpParams({ ...newRaw, price: bad }), null);
    assert.equal(validateDevelopmentXpParams({ ...newRaw, potentialPrice: bad }), null);
  }
  assert.equal(validateDevelopmentXpParams({ ...newRaw, potentialPrice: null }), null);
  assert.equal(validateDevelopmentXpParams({ ...XP_TEST_PARAMS, price }), null);
});

test("#9322 race-day XP factor is an optional strict number", () => {
  for (const raceDayXpMultiplier of [null, true, "1.25", [], {}, 0, -1, NaN, Infinity, Number.MAX_VALUE]) {
    assert.equal(validateDevelopmentXpParams({ ...newRaw, raceDayXpMultiplier }), null);
  }
  assert.equal(validateDevelopmentXpParams({ ...newRaw, raceDayXpMultiplier: 1.25 }).raceDayXpMultiplier, 1.25);
  assert.equal(repriced.raceDayXpMultiplier, undefined);
  const rider = { id: "r1", age: 20, potentiale: 4, primaryType: "climber",
    abilities: Object.fromEntries(VISIBLE_ABILITIES.map((ability) => [ability, 45])) };
  assert.deepEqual(expectedCareer(rider, validateDevelopmentXpParams({ ...newRaw, raceDayXpMultiplier: 1.25 })),
    expectedCareer(rider, repriced));
});

test("#9322 96 riders keep potential, floor, scouting bands and starting pace while the forecast responds", (t) => {
  const types = ["climber", "rouleur", "sprinter", "puncheur", "baroudeur", "brostensrytter", "gc", "tt"];
  let changed = 0;
  for (let i = 0; i < 96; i++) {
    const abilities = Object.fromEntries(VISIBLE_ABILITIES.map((a, j) => [a, 25 + (i * 3 + j * 7) % 70]));
    const id = `rider-${i}`;
    const age = 16 + i % 23;
    const rider = { id, age, seasonAge: age, abilities, potentiale: 1 + (i % 11) / 2,
      primaryType: types[i % types.length], secondaryType: types[(i + 3) % types.length] };
    const expected = expectedCareer(rider, legacy);
    assert.ok(expected);
    assert.deepEqual(expectedCareer(rider, repriced), expected);
    assert.equal(lowestTopRating(rider, repriced), lowestTopRating(rider, legacy));
    const scout = { ...rider, nowAbilities: abilities, riderId: id, teamId: "team", level: 1, potLo: 2, potHi: 5 };
    for (const bands of [prognoseAbilityBands, buildTypePrognosisBands]) {
      assert.deepEqual(bands({ ...scout, developmentXp: repriced }), bands({ ...scout, developmentXp: legacy }));
    }
    const prior = priorPotentialFromEstimate(rider, expected.rating, legacy);
    assert.equal(priorPotentialFromEstimate(rider, expected.rating, repriced), prior);
    const forecast = { rider: { ...rider, potentiale: prior }, seasonAge: age, today: "2026-12-29" };
    const before = computeTrendPrognosis(forecast, legacy);
    const after = computeTrendPrognosis(forecast, repriced);
    if (after.value !== before.value) changed++;
  }
  assert.ok(changed > 0);
  t.diagnostic(`Forecast rating changed for ${changed} of 96 synthetic riders`);
});

test("#9322 the live bar keeps its fill after repricing", () => {
  const row = { rider_id: "r1", climbing: 59, ability_progress: { climbing: 0.63 } };
  const oldView = trainingProgressView([row], legacy);
  const newView = trainingProgressView([row], repriced);
  const before = oldView.xpBar.r1.climbing;
  const after = newView.xpBar.r1.climbing;
  assert.ok(after.price > before.price && after.xp > before.xp);
  assert.equal(after.fill, before.xp / before.price);
  assert.deepEqual(newView.progress, oldView.progress);
  const withoutKnee = validateDevelopmentXpParams({ ...XP_TEST_PARAMS, potentialPrice: { base: 32, growth: 0.1 } });
  assert.deepEqual(trainingProgressView([row], withoutKnee), oldView, "a reference price alone does not turn on repricing");
});

test("#9322 a set potentialPrice is always the potential's price, with or without a knee", () => {
  const potentialPrice = { base: 32, growth: 0.1 };
  const withoutKnee = validateDevelopmentXpParams({ ...XP_TEST_PARAMS, potentialPrice });
  assert.deepEqual(xpParamsForPotential(withoutKnee).price, withoutKnee.potentialPrice);
  assert.equal(xpParamsForPotential(legacy), legacy);
});

test("#9322 training buys less progress above the knee with the same XP", (t) => {
  const tick = {
    abilities: { climbing: 59 },
    progress: { climbing: 0.63 },
    rider: { age: 20 },
    xpFor: (ability) => ability === "climbing" ? 35 : 0,
  };
  const oldTick = developmentXpTick(tick, legacy);
  const newTick = developmentXpTick(tick, repriced);
  assert.deepEqual(newTick.xp, { climbing: 35 });
  assert.deepEqual(newTick.xp, oldTick.xp);
  const progress = (out) => out.abilities.climbing + out.progress.climbing - 59.63;
  assert.ok(progress(newTick) < progress(oldTick), "the purchase itself must use the new price");
  assert.ok(newTick.score < oldTick.score);
  t.diagnostic(`Same 35 test XP: ${progress(oldTick).toFixed(6)} → ${progress(newTick).toFixed(6)} climbing progress`);
});
