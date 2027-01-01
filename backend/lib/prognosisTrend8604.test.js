// #8604 Trend-prognosen: beregningen, læsningen, batchen og den frosne golden (#7587).
// Tallene i params her er opdigtede testværdier, ikke spillets kalibrering (hard rule 17).

import test from "node:test";
import assert from "node:assert/strict";

import { validateDevelopmentXpParams } from "./developmentXp.ts";
import { STANDARD_CAREER, expectedCareer, expectedPotentialTopRating, lowestPotentialTopRating } from "./developmentXpExpectedTop.ts";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { AGING_V2_CONFIG, xpAgingConfig } from "./riderProgression.js";
import { clearFlagStageCache } from "./featureStage.js";
import {
  CARRY_FLOOR, DEFAULT_PERSISTENCE, PERSISTENCE_MIN_RIDERS, PROGNOSIS_TREND_VERSION, TREND_CAREER, TREND_LEARNED_DATES,
  blendPace, carriedShare, computeTrendPrognosis, expectedSeasonDrops, loadTrendPrognoses, loadTrendTypesArriving, measurePersistence, measurePersistenceByAge, priorDatesAt, validPersistence,
  priorFactorFromSamples, priorPotentialFromEstimate, prognosisPoints, settledXpDates, simulateTrend,
  standardPriorPace, trendPace, trendRowContradicts, trendTypes, trendView,
} from "./prognosisTrend8604.js";
import { buildEstimatesFromViews, buildScoutingReportFromView } from "./potentialEstimateRead.js";
import { DISPLAY_RECIPE_KEYS, roleOutputRaw } from "./weights/displayRecipes.js";
import { forSwitch9006 } from "./__fixtures__/gcRatingOn9006.ts";
import { auditPrognoses, publishTeam, runPrognosisTrendBatch, summarizeTeam, supabaseTrendIo, supabaseTrendStateStore } from "./prognosisTrendSweep.js";
import { GOLDEN_STAGES, GOLDEN_TEAM, goldenDigests, goldenSupabase, goldenSurfaces, goldenTables } from "./prognosisTrend8604.golden.mjs";

// ── Frossen golden ─────────────────────────────────────────────────────────────────
// Digest fra merge-basen 4c0b328b8edea7829d89dd8363ea83799045e6e7 (main før #8604, efter #8873/#8834), genereret
// med `node backend/lib/prognosisTrend8604.golden.mjs` i en read-only checkout af basen.
// Genereres ALDRIG med den nye kode.
const BASE_DIGEST = "25fee7bb736e5d383a4dcb9c9abf39402d8121d24839c7af542a3e09be2af71b";

test("golden: manglende, off og beta er bit for bit som merge-basen", async () => {
  const digests = await goldenDigests(GOLDEN_STAGES);
  for (const stage of GOLDEN_STAGES) assert.equal(digests[stage], BASE_DIGEST, `kontakten ${stage}`);
});

test("golden: slukket læser aldrig trend-tabellen", async () => {
  for (const stage of GOLDEN_STAGES) {
    clearFlagStageCache();
    const supabase = goldenSupabase(goldenTables(stage));
    const { buildEstimatesFromViews } = await import("./potentialEstimateRead.js");
    await buildEstimatesFromViews(supabase, { teamId: GOLDEN_TEAM, riderIds: ["young", "prime"] });
    assert.ok(!supabase.reads.some((read) => read.table === "rider_prognosis_trend"), `kontakten ${stage}`);
  }
});

test("tændt: egne ryttere læser trend-rækken på alle flader, modstandere får ingen prognose", async () => {
  const on = await goldenSurfaces("on");
  assert.deepEqual(on.estimates.young.prognosisView, { hidden: false, value: 81, basis: "trend", learning: true });
  assert.deepEqual(on.estimates.veteran.prognosisView, { hidden: false, value: 83, basis: "trend", learning: true, horizon: "year" });
  assert.equal(on.estimates.rival.prognosisView, undefined);
  assert.deepEqual(on.projection.young.prognosisView, on.estimates.young.prognosisView);
  assert.deepEqual(on.academy.roster[0].prognosisView, on.estimates.youth.prognosisView);
  assert.deepEqual(on.report.young.prognosisView, on.estimates.young.prognosisView);
  assert.equal(on.report.rival.prognosisView, undefined);
  // Ingen bånd forlader serveren.
  assert.ok(!JSON.stringify(on).includes("band"));
});

// ── Beregningen ────────────────────────────────────────────────────────────────────

const params = validateDevelopmentXpParams({
  price: { base: 10, exponent: 2 },
  potentialXp: [{ at: 1, value: 10 }, { at: 3, value: 30 }, { at: 6, value: 90 }],
  ageShare: {
    physical: [{ at: 28, value: 1 }, { at: 32, value: 0.5 }, { at: 36, value: 0.1 }],
    mental: [{ at: 32, value: 1 }, { at: 36, value: 0.5 }, { at: 40, value: 0.2 }],
  },
  offFocusShare: 0.1,
  raceOffFocusShare: 0.2,
  typeShare: { signatur: 1, sekundaer: 0.8, haandvaerk: 0.5, andenRolle: 0.3, svaghed: 0.1 },
});

const flat = (level, over = {}) => ({ ...Object.fromEntries(VISIBLE_ABILITIES.map((a) => [a, level])), ...over });
const baseRider = (over = {}) => ({
  id: "r1", abilities: flat(50), bars: {}, potentiale: 4, primaryType: "climber", secondaryType: "puncheur", birthdate: "2004-06-15", ...over,
});
const TODAY = "2026-11-27";
const isoMinus = (days, from = TODAY) => new Date(Date.parse(`${from}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);

// Datoer med XP i klatring og bjerg-evnerne; `team` er holdet, datoen blev trænet på.
function datesWith({ count, xp, team = "own", seasonAge = 22, startDaysAgo = count, extra = {} }) {
  return Array.from({ length: count }, (_, i) => ({
    date: isoMinus(startDaysAgo - i), xp: { climbing: xp, endurance: xp / 2, ...extra }, teams: [team], seasonAge,
  }));
}

const prognosis = (over = {}) => computeTrendPrognosis({
  rider: baseRider(), dates: [], teamId: "own", today: TODAY, seasonAge: 22, seasonProgress: 0.4, ...over,
}, params);

test("params er gyldige (forudsætning for resten)", () => {
  assert.ok(params);
});

test("procent-aldring: én sæsons fald er motorens fald fra værdien ved skiftet, ikke forrentet dato for dato (Codex #8876 P2)", () => {
  // Prisens top og aldringen er én pakke (developmentXp.ts): begge eller ingen.
  const pctParams = validateDevelopmentXpParams({
    price: { base: 10, exponent: 2, top: 120 },
    potentialXp: [{ at: 1, value: 10 }, { at: 3, value: 30 }, { at: 6, value: 90 }],
    ageShare: {
      physical: [{ at: 28, value: 1 }, { at: 32, value: 0.5 }, { at: 36, value: 0.1 }],
      mental: [{ at: 32, value: 1 }, { at: 36, value: 0.5 }, { at: 40, value: 0.2 }],
    },
    offFocusShare: 0.1,
    raceOffFocusShare: 0.2,
    typeShare: { signatur: 1, sekundaer: 0.8, haandvaerk: 0.5, andenRolle: 0.3, svaghed: 0.1 },
    aging: {
      physical: [{ at: 30, value: 0 }, { at: 34, value: 0.08 }],
      mental: [{ at: 30, value: 0 }, { at: 34, value: 0.02 }],
    },
  });
  assert.ok(pctParams, "procent-aldringen skal være gyldig");
  const cfg = xpAgingConfig(pctParams);
  assert.ok(cfg?.percent);
  const start = flat(70);
  const sim = simulateTrend({ ...baseRider({ abilities: start }), seasonAge: 33, seasonProgress: 0 }, {}, pctParams);
  const drops = expectedSeasonDrops(start, "climber", 34, cfg);
  assert.ok(Object.keys(drops).length > 0, "der skal være et fald ved 34");
  const expectedState = Object.fromEntries(Object.entries(start).map(([a, v]) => [a, v - (drops[a] ?? 0)]));
  // Ratingen af den forventede tilstand: en rytter uden fald (alder 20) og uden fart.
  const expected = simulateTrend({ ...baseRider({ abilities: expectedState }), seasonAge: 20, seasonProgress: 0 }, {}, pctParams).ratingNow;
  const afterOneSeason = sim.ratings[TREND_CAREER.datesPerSeason];
  assert.ok(Math.abs(afterOneSeason - expected) < 1e-9, `${afterOneSeason} = ${expected}`);
});

test("hård træning giver en højere prognose end let træning", () => {
  const hard = prognosis({ dates: datesWith({ count: 40, xp: 60 }) });
  const light = prognosis({ dates: datesWith({ count: 40, xp: 15 }) });
  assert.ok(hard.value > light.value, `${hard.value} > ${light.value}`);
});

test("løbsdage løfter: samme datoer med løbets XP oveni giver en højere prognose", () => {
  const training = prognosis({ dates: datesWith({ count: 40, xp: 30 }) });
  const withRaces = prognosis({ dates: datesWith({ count: 40, xp: 30, extra: { punch: 40, acceleration: 30 } }) });
  assert.ok(withRaces.value >= training.value);
  const dates = datesWith({ count: 40, xp: 30 }).map((d, i) => (i % 3 ? d : { ...d, xp: { ...d.xp, climbing: d.xp.climbing + 40 } }));
  assert.ok(prognosis({ dates }).value > training.value);
});

test("prisen pr. trin bremser: samme fart løfter en lav rytter flere point end en høj", () => {
  const pace = { climbing: 80, endurance: 40, punch: 20 };
  const gain = (level) => {
    const sim = simulateTrend({ ...baseRider({ abilities: flat(level) }), seasonAge: 22, seasonProgress: 0 }, pace, params);
    return sim.ratings[sim.topIndex] - sim.ratingNow;
  };
  assert.ok(gain(40) > gain(60) && gain(60) > gain(75), `${gain(40)} > ${gain(60)} > ${gain(75)}`);
});

test("aldrig under ratingen nu før toppen, også uden fart", () => {
  const none = computeTrendPrognosis({
    rider: { ...baseRider(), potentiale: null }, dates: [], teamId: "own", today: TODAY, seasonAge: 22, seasonProgress: 0.5,
  }, { ...params, potentialXp: [{ at: 1, value: 0 }] });
  assert.equal(none.horizon, "top");
  assert.ok(none.value >= 50);
  for (const age of [18, 22, 26, 29]) {
    const r = prognosis({ seasonAge: age, dates: datesWith({ count: 10, xp: 1, seasonAge: age }) });
    if (r.horizon === "top") assert.ok(r.value >= 50, `alder ${age}: ${r.value}`);
  }
});

test("efter toppen: forventet rating om et år med det løbende fald", () => {
  const old = computeTrendPrognosis({
    rider: baseRider({ abilities: flat(70), birthdate: "1990-01-01" }), dates: datesWith({ count: 40, xp: 1, seasonAge: 35 }),
    teamId: "own", today: TODAY, seasonAge: 35, seasonProgress: 0.5,
  }, params);
  assert.equal(old.horizon, "year");
  assert.ok(old.value < 70, `${old.value}`);
});

// Samme øjeblik set fra to sider af sæsonskiftet: sidste dag i sæsonen (fremdrift 1) og første
// dag i den nye (fremdrift 0, alderen ét år op, motorens fald trukket fra evnerne).
function aroundSeasonChange({ abilities, age, dates }) {
  const before = computeTrendPrognosis({
    rider: baseRider({ abilities }), dates, teamId: "own", today: TODAY, seasonAge: age, seasonProgress: 1,
  }, params);
  const drops = expectedSeasonDrops(abilities, "climber", age + 1, AGING_V2_CONFIG, STANDARD_CAREER.declineLoad);
  const afterAbilities = Object.fromEntries(Object.entries(abilities).map(([a, v]) => [a, v - (drops[a] ?? 0)]));
  const after = computeTrendPrognosis({
    rider: baseRider({ abilities: afterAbilities }), dates, teamId: "own", today: TODAY, seasonAge: age + 1, seasonProgress: 0,
  }, params);
  return { before, after };
}

test("sæsonskiftet: 0 fald før toppen og intet hop efter toppen", () => {
  const riders = [
    { abilities: flat(45), age: 19 }, { abilities: flat(55), age: 23 }, { abilities: flat(60, { climbing: 72 }), age: 26 },
    { abilities: flat(65), age: 28 }, { abilities: flat(68), age: 29 },
  ];
  for (const r of riders) {
    const dates = datesWith({ count: 20, xp: 25, seasonAge: r.age });
    const { before, after } = aroundSeasonChange({ ...r, dates });
    if (before.horizon === "top") assert.ok(after.value >= before.value, `alder ${r.age}: ${before.value} → ${after.value}`);
  }
  for (const r of [{ abilities: flat(70), age: 32 }, { abilities: flat(66), age: 34 }]) {
    const dates = datesWith({ count: 20, xp: 5, seasonAge: r.age });
    const { before, after } = aroundSeasonChange({ ...r, dates });
    assert.ok(Math.abs(after.value - before.value) <= 1, `alder ${r.age}: ${before.value} → ${after.value}`);
  }
});

test("fødselsdagen: dagen før og dagen efter giver samme prognose", () => {
  const birthday = "2026-11-27";
  const dates = datesWith({ count: 12, xp: 30, startDaysAgo: 14 });
  for (const age of [21, 27, 33]) {
    const at = (today) => computeTrendPrognosis({
      rider: baseRider({ birthdate: `${2026 - age}-11-27` }), dates, teamId: "own", today, seasonAge: age, seasonProgress: 0.6,
    }, params);
    assert.equal(at(isoMinus(1, birthday)).value, at(isoMinus(-1, birthday)).value, `alder ${age}`);
  }
});

test("læres: prognosen er usikker, indtil holdet har nok egne datoer; gamle holds datoer tæller i farten", () => {
  const old = datesWith({ count: 40, xp: 40, team: "old", startDaysAgo: 60 });
  const own = datesWith({ count: TREND_LEARNED_DATES - 1, xp: 40, team: "own" });
  const learning = prognosis({ dates: [...old, ...own] });
  assert.equal(learning.learning, true);
  assert.equal(learning.ownDates, TREND_LEARNED_DATES - 1);
  assert.equal(learning.careerDates, 40 + TREND_LEARNED_DATES - 1);
  const learned = prognosis({ dates: datesWith({ count: TREND_LEARNED_DATES, xp: 40, team: "own" }) });
  assert.equal(learned.learning, false);
  // Det gamle holds datoer flytter farten: uden dem er prognosen en anden.
  assert.notEqual(prognosis({ dates: own }).value, prognosis({ dates: [...datesWith({ count: 40, xp: 90, team: "old", startDaysAgo: 60 }), ...own] }).value);
});

test("egen fart overtager fra normal træning, dato for dato, aldrig helt uden data", () => {
  const own = { climbing: 100 };
  const normal = { climbing: 0 };
  assert.equal(blendPace(own, normal, 0, 4).climbing, 0);
  assert.equal(blendPace(own, normal, 4, 4).climbing, 50);
  assert.ok(blendPace(own, normal, 12, 4).climbing > blendPace(own, normal, 4, 4).climbing);
  assert.equal(blendPace(null, normal, 0).climbing, 0);
  assert.equal(blendPace(own, null, 1).climbing, 100);
});

test("usædvanlig fart glider delvist tilbage mod normal træning, aldrig under den lange andel", () => {
  assert.equal(carriedShare(0.9, 0), 1);
  assert.ok(carriedShare(0.9, 10) < 1 && carriedShare(0.9, 10) > CARRY_FLOOR);
  assert.ok(Math.abs(carriedShare(0.9, 1000) - CARRY_FLOOR) < 1e-9);
  const rider = { ...baseRider(), seasonAge: 20, seasonProgress: 0 };
  const normal = { climbing: 20, endurance: 10 };
  const top = (pace, drift) => Math.max(...simulateTrend(rider, pace, params, TREND_CAREER, drift).ratings);
  const high = { climbing: 80, endurance: 40 };
  assert.ok(top(high, { normal, carryPerDate: 0.95 }) < top(high, null), "høj fart trækkes ned");
  assert.ok(top(high, { normal, carryPerDate: 0.95 }) > top(normal, null), "men ikke helt til normalen");
  const low = { climbing: 2, endurance: 1 };
  assert.ok(top(low, { normal, carryPerDate: 0.95 }) > top(low, null), "lav fart trækkes op");
});

// Deterministisk tilfældighed: testene læser aldrig ur eller Math.random.
function rng(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

test("målingen: støj fra dag til dag giver normal træning mere vægt, og for lidt data bruger standarden", () => {
  const make = (noise, riders = PERSISTENCE_MIN_RIDERS * 2) => {
    const next = rng(7);
    return Array.from({ length: riders }, () => {
      const level = 0.5 + next();
      return Array.from({ length: 28 }, () => Math.max(0, level + noise * (next() - 0.5)));
    });
  };
  const calm = measurePersistence(make(0.2));
  const noisy = measurePersistence(make(3));
  assert.ok(noisy.priorDates > calm.priorDates, `${noisy.priorDates} > ${calm.priorDates}`);
  assert.ok(calm.carryPerDate > 0.98, "en varig forskel glider ikke tilbage");
  assert.deepEqual(measurePersistence(make(0.2, 10)), { ...DEFAULT_PERSISTENCE });
  assert.deepEqual(measurePersistence([]), { ...DEFAULT_PERSISTENCE });
  const short = make(0.2).map((ratios) => ratios.slice(0, 16));
  assert.equal(measurePersistence(short).carryPerDate, DEFAULT_PERSISTENCE.carryPerDate, "kort historik måler ikke langtidsfarten");
});

// ── #9230: én beregning. Det store tal er altid den højeste type ─────────────────────

test("modsigelse umulig: 400 tilfældige ryttere, det store tal er altid den højeste type", () => {
  const next = rng(9230);
  const keys = ["sprinter", "puncheur", "brostensrytter", "baroudeur", "rouleur", "tt", "gc", "climber"];
  const horizons = new Set();
  for (let i = 0; i < 400; i++) {
    const age = 16 + Math.floor(next() * 22);
    const abilities = Object.fromEntries(VISIBLE_ABILITIES.map((a) => [a, 5 + Math.floor(next() * 80)]));
    const xp = Object.fromEntries(VISIBLE_ABILITIES.filter(() => next() > 0.4).map((a) => [a, next() * 30]));
    const dates = Array.from({ length: Math.floor(next() * 12) }, (_, d) => ({ date: isoMinus(12 - d), xp, teams: ["own"], seasonAge: age }));
    const result = computeTrendPrognosis({
      rider: baseRider({ abilities, potentiale: 1 + next() * 5, primaryType: keys[i % 8], secondaryType: keys[(i + 3) % 8] }),
      dates, teamId: "own", today: TODAY, seasonAge: age, seasonProgress: next(),
      persistence: { priorDates: 2, carryPerDate: 0.97 },
    }, params);
    horizons.add(result.horizon);
    assert.deepEqual(Object.keys(result.types).sort(), [...DISPLAY_RECIPE_KEYS].sort());
    assert.equal(result.value, Math.max(...Object.values(result.types)), `rytter ${i}, alder ${age}`);
    const now = Object.fromEntries(DISPLAY_RECIPE_KEYS.map((type) => [type, roleOutputRaw(abilities, type)]));
    const row = { value: result.value, types: result.types, horizon: result.horizon, model_version: PROGNOSIS_TREND_VERSION };
    const best = Math.round(Math.max(...Object.values(now)));
    assert.equal(trendRowContradicts(row), false);
    assert.equal(trendView(row, { currentRating: best }).value, Math.max(...trendTypes(row, now).map((t) => t.prog)), "også efter visningens gulv");
  }
  assert.deepEqual([...horizons].sort(), ["top", "year"], "begge slags ryttere er prøvet");
});

test("efter toppen aflæses alle typer på samme dato: en type, der topper tidligere, kan ikke løfte sit tal over det store", () => {
  const entry = (series, topIndex) => ({ series, topIndex, now: series[0] });
  const sim = {
    ratings: [68, 70, 67], ratingNow: 68, topIndex: 1, horizonIndex: 2,
    byType: { climber: entry([68, 70, 66], 1), gc: entry([60, 64, 67], 2) },
  };
  assert.deepEqual(prognosisPoints(sim), { types: { climber: 66, gc: 67 }, horizon: "year" });
  assert.deepEqual(prognosisPoints({ ...sim, horizonIndex: 0 }), { types: { climber: 70, gc: 67 }, horizon: "top" });
});

test("vagten på rækker: forkert maksimum, manglende type og manglende typer er modsigelser", async () => {
  const types = Object.fromEntries(DISPLAY_RECIPE_KEYS.map((type, i) => [type, 40 + i]));
  const good = { value: 47, types };
  assert.equal(trendRowContradicts(good), false);
  assert.equal(trendRowContradicts({ value: 55, types }), true);
  assert.equal(trendRowContradicts({ value: 47, types: null }), true);
  const { climber: _gone, ...missing } = types;
  assert.equal(trendRowContradicts({ value: 47, types: missing }), true);
  assert.equal(await auditPrognoses({ audit: async () => [good, { value: 46, types }, good] }), 1);
});

test("prognosen må overstige potentialet: ingen lofter", () => {
  const hard = prognosis({ dates: datesWith({ count: 20, xp: 200 }), rider: baseRider({ potentiale: 1 }) });
  const normal = prognosis({ rider: baseRider({ potentiale: 1 }) });
  assert.ok(hard.value > normal.value);
});

const nowTypes = (abilities) => Object.fromEntries(DISPLAY_RECIPE_KEYS.map((type) => [type, Math.round(roleOutputRaw(abilities, type))]));

async function reportFor(row, { missingColumn = false, noEstimate = false, state = null, noAbilities = false, noBirthdate = false } = {}) {
  clearFlagStageCache();
  const tables = goldenTables("on");
  if (state) tables.prognosis_trend_state = [{ id: 1, ...state }];
  if (noAbilities) tables.rider_derived_abilities = tables.rider_derived_abilities.filter((r) => r.rider_id !== "young");
  tables.rider_prognosis_trend = row ? [{ rider_id: "young", team_id: GOLDEN_TEAM, learning: false, horizon: "top", ...row }] : [];
  if (noEstimate) tables.rider_potential_estimates = tables.rider_potential_estimates.filter((r) => r.rider_id !== "young");
  const supabase = goldenSupabase(tables);
  if (missingColumn) {
    const from = supabase.from.bind(supabase);
    supabase.from = (table) => {
      const query = from(table);
      if (table !== "rider_prognosis_trend") return query;
      const select = query.select.bind(query);
      query.select = (columns) => {
        select(columns);
        if (/types/.test(columns)) query.range = async () => ({ data: null, error: { code: "42703", message: "column rider_prognosis_trend.types does not exist" } });
        return query;
      };
      return query;
    };
  }
  const clock = new Date(`${TODAY}T10:00:00Z`);
  const rider = tables.riders.find((r) => r.id === "young");
  if (noBirthdate) rider.birthdate = null;
  const report = await buildScoutingReportFromView(supabase, {
    teamId: GOLDEN_TEAM, rider, own: true, level: 3, maxLevel: 3, looks: 1, age: noBirthdate ? null : 21, scout: null,
    generatedAt: clock.toISOString(), bandScout: null, clock, fillMissing: null,
  });
  const estimates = await buildEstimatesFromViews(supabase, { teamId: GOLDEN_TEAM, riderIds: ["young"], clock, fillMissing: null });
  return { report, estimate: estimates.young, abilities: tables.rider_derived_abilities.find((r) => r.rider_id === "young"), supabase };
}

test("svaret til fladerne: typelisten og det store tal kommer fra samme række og er enige", async () => {
  const types = { sprinter: 58, puncheur: 63, brostensrytter: 50, baroudeur: 66, rouleur: 61, tt: 59, gc: 78, climber: 81 };
  for (const horizon of ["top", "year"]) {
    const { report, estimate, abilities, supabase } = await reportFor({ value: 81, types, horizon, model_version: PROGNOSIS_TREND_VERSION });
    assert.equal(report.typesBasis, "prognosis");
    assert.equal(report.types.length, 8);
    assert.equal(Math.max(...report.types.map((t) => t.prog)), report.prognosisView.value);
    assert.deepEqual(estimate.prognosisView, report.prognosisView);
    const now = nowTypes(abilities);
    for (const t of report.types) assert.equal(t.prog, horizon === "top" ? Math.max(types[t.key], now[t.key]) : types[t.key], t.key);
    assert.ok(!supabase.reads.some((read) => read.table === "rider_derived_ability_history"), "den gamle fart-prognose læses ikke");
  }
});

test("overgangen: en række fra den gamle beregning viser det store tal, men ingen gamle typer", async () => {
  const { report } = await reportFor({ value: 81, model_version: "8604-trend-v1" });
  assert.equal(report.prognosisView.value, 81);
  assert.equal(report.types, undefined);
  const types = Object.fromEntries(DISPLAY_RECIPE_KEYS.map((type) => [type, type === "gc" ? 81 : 75]));
  // #9006: types written with the switch the other way are never shown.
  const otherSide = await reportFor({ value: 81, types, model_version: forSwitch9006("9006-types-v4", "9230-types-v3") });
  assert.equal(otherSide.report.prognosisView.value, 81);
  assert.equal(otherSide.report.types, undefined);
  assert.equal(PROGNOSIS_TREND_VERSION, forSwitch9006("9230-types-v3", "9006-types-v4"));
  const early = await reportFor({ value: 81, model_version: "8604-trend-v1" }, { missingColumn: true });
  assert.equal(early.report.prognosisView.value, 81, "kolonnen mangler i minutterne før databaseændringen");
  assert.equal(early.report.types, undefined);
});

test("overgangen: \"klar om lidt\" loves kun, mens listen er på vej", async () => {
  const old = { value: 81, model_version: "8604-trend-v1" };
  const day = (n) => isoMinus(n);
  const pending = async (row, options) => (await reportFor(row, options)).report.typesPending;
  assert.equal(await pending(old, { state: { full_run_date: day(0), model_version: null } }), true, "kørslen mangler endnu");
  assert.equal(await pending(old, { state: { full_run_date: day(1), model_version: "8604-trend-v1" } }), true);
  assert.equal(await pending(old, { state: { full_run_date: day(2), model_version: null } }), undefined, "kørslen står stille");
  assert.equal(await pending(old, { state: { full_run_date: day(0), model_version: PROGNOSIS_TREND_VERSION } }), undefined, "den fulde kørsel sprang rytteren over");
  assert.equal(await pending(old), undefined, "ingen kørsel kendt");
  const fresh = { state: { full_run_date: day(0), model_version: null } };
  assert.equal(await pending(old, { ...fresh, noAbilities: true }), undefined, "uden evner kommer der aldrig en liste");
  assert.equal(await pending(old, { ...fresh, noBirthdate: true }), undefined, "uden fødselsdato kommer der aldrig en liste");
  assert.equal(await pending(null, fresh), undefined, "uden række står ventebeskeden ved prognosen");
  const types = { sprinter: 58, puncheur: 63, brostensrytter: 50, baroudeur: 66, rouleur: 61, tt: 59, gc: 78, climber: 81 };
  assert.equal(await pending({ value: 81, types, model_version: PROGNOSIS_TREND_VERSION }, fresh), undefined, "listen er der");
});

test("overgangen: hukommelsen læses også, før kolonnen findes, og en fejl lover intet", async () => {
  const stateClient = (answers) => ({ from: () => ({ select: (columns) => ({ eq: () => ({ maybeSingle: async () => answers(columns) }) }) }) });
  const now = new Date(`${TODAY}T10:00:00Z`);
  const missing = { data: null, error: { code: "42703", message: "column model_version does not exist" } };
  const before = stateClient((columns) => (columns.includes("model_version") ? missing : { data: { full_run_date: TODAY }, error: null }));
  assert.equal(await loadTrendTypesArriving(before, now), true);
  assert.equal(await loadTrendTypesArriving(stateClient(() => ({ data: null, error: { code: "500", message: "nede" } })), now), false);
});

test("tændt uden række: nykøbt rytter med skøn venter på kørslen, uden skøn mangler skønnet; aldrig den gamle model", async () => {
  const state = { full_run_date: TODAY, model_version: PROGNOSIS_TREND_VERSION };
  for (const [options, reason] of [[{ state }, "pending"], [{ state, noEstimate: true }, "noEstimate"]]) {
    const { report, estimate } = await reportFor(null, options);
    assert.deepEqual(report.prognosisView, { hidden: true, reason });
    assert.equal(report.types, undefined);
    assert.deepEqual(estimate.prognosisView, report.prognosisView);
  }
});

test("nykøbt rytter: \"klar inden for en time\" loves kun, mens kørslen er i gang i dag eller i går", async () => {
  for (const [days, shown] of [[0, true], [1, true], [2, false], [30, false]]) {
    const { report, estimate } = await reportFor(null, { state: { full_run_date: isoMinus(days), model_version: PROGNOSIS_TREND_VERSION } });
    const expected = shown ? { hidden: true, reason: "pending" } : undefined;
    assert.deepEqual(report.prognosisView, expected, `${days} dage siden`);
    assert.deepEqual(estimate.prognosisView, expected, `${days} dage siden`);
    assert.equal("prognosisView" in estimate, shown, "efter grænsen mangler feltet helt");
  }
  assert.equal((await reportFor(null)).report.prognosisView, undefined, "ingen kørsel kendt");
});

test("uden træningsdage på noget hold mærkes prognosen, så teksten kan sige normal træning", async () => {
  const row = { value: 81, types: { climber: 81 }, model_version: PROGNOSIS_TREND_VERSION };
  assert.equal((await reportFor({ ...row, career_dates: 0 })).report.prognosisView.untrained, true);
  for (const career_dates of [1, null]) {
    assert.equal("untrained" in (await reportFor({ ...row, career_dates })).report.prognosisView, false);
  }
});

test("normal træning for potentialet: højere potentiale = mere XP, faktoren måles på alle ryttere", () => {
  const low = standardPriorPace({ potentiale: 2, primaryType: "climber" }, params);
  const high = standardPriorPace({ potentiale: 5, primaryType: "climber" }, params);
  const total = (p) => Object.values(p).reduce((s, v) => s + v, 0);
  assert.ok(total(high) > total(low));
  const std = { climbing: 10 };
  assert.equal(priorFactorFromSamples([]), 1);
  assert.equal(priorFactorFromSamples([{ trend: { climbing: 12 }, standard: std, recentDates: 10 }, { trend: { climbing: 8 }, standard: std, recentDates: 10 },
    { trend: { climbing: 11 }, standard: std, recentDates: 10 }, { trend: { climbing: 1000 }, standard: std, recentDates: 1 }]), 1.1);
  assert.ok(priorFactorFromSamples([{ trend: { climbing: 1000 }, standard: std, recentDates: 10 }]) <= 1.5);
});

test("afregnede datoer: skade og sygdom tæller ikke, felter uden XP heller ikke, datoen summeres", () => {
  const seasonNumberById = new Map([["s6", 6]]);
  const dates = settledXpDates([
    { tick_date: "2026-11-20", team_id: "own", season_id: "s6", xp: { climbing: 10 } },
    { tick_date: "2026-11-20", team_id: "own", season_id: "s6", xp: { climbing: 5, sprint: 2 } },
    { tick_date: "2026-11-21", team_id: "own", season_id: "s6", xp: { climbing: 10 }, injured: true },
    { tick_date: "2026-11-22", team_id: "own", season_id: "s6", xp: { climbing: 10 }, illness: 2 },
    { tick_date: "2026-11-23", team_id: "old", season_id: "s6", xp: null },
    { tick_date: "2026-11-24", team_id: "old", season_id: "s6", xp: "{\"climbing\":7}" },
  ], { seasonNumberById, birthdate: "2004-06-15" });
  assert.deepEqual(dates.map((d) => d.date), ["2026-11-20", "2026-11-24"]);
  assert.deepEqual(dates[0].xp, { climbing: 15, sprint: 2 });
  assert.deepEqual(dates[1].teams, ["old"]);
  assert.ok(Number.isFinite(dates[0].seasonAge));
});

test("trend-farten vægter de seneste datoer mest", () => {
  const recent = { date: isoMinus(2), xp: { climbing: 30 }, teams: ["own"], seasonAge: 22 };
  const old = { date: isoMinus(90), xp: { climbing: 0 }, teams: ["own"], seasonAge: 22 };
  const pace = trendPace([recent, old], { today: TODAY, params });
  assert.ok(pace.climbing > 15, `${pace.climbing}`);
});

test("visningen: gulv ved ratingen nu før toppen, intet gulv efter toppen, kun mærker", () => {
  assert.deepEqual(trendView({ value: 60, learning: true, horizon: "top" }, { currentRating: 64 }), { hidden: false, value: 64, basis: "trend", learning: true });
  assert.deepEqual(trendView({ value: 60, learning: false, horizon: "year" }, { currentRating: 64 }), { hidden: false, value: 60, basis: "trend", horizon: "year" });
  assert.equal(trendView(null), null);
});

test("læsningen: slukket returnerer intet og læser ikke tabellen", async () => {
  clearFlagStageCache();
  const supabase = goldenSupabase(goldenTables("off"));
  const trend = await loadTrendPrognoses(supabase, { teamId: GOLDEN_TEAM, riderIds: ["young"] });
  assert.equal(trend.enabled, false);
  assert.equal(trend.views.size, 0);
  assert.ok(!supabase.reads.some((read) => read.table === "rider_prognosis_trend"));
});

test("målingen deles efter alder: de unges første dage vejer mindre, når de svinger mere", () => {
  const next = rng(11);
  const samples = [[17, 3], [20, 0.2], [32, 0.2]].flatMap(([age, noise]) => Array.from({ length: PERSISTENCE_MIN_RIDERS * 2 }, () => {
    const level = 0.5 + next();
    return { age, ratios: Array.from({ length: 28 }, () => Math.max(0, level + noise * (next() - 0.5))) };
  }));
  const measured = measurePersistenceByAge([...samples, { age: 23, ratios: samples[0].ratios }]);
  const { byAge } = measured;
  assert.deepEqual(byAge.map((p) => p.age), [17, 20, 32], "en gruppe, der aldrig er målt, udelades");
  assert.ok(byAge[0].priorDates > byAge[1].priorDates);
  assert.equal(priorDatesAt(measured, 16), byAge[0].priorDates);
  assert.equal(priorDatesAt(measured, 40), byAge[2].priorDates);
  const middle = [byAge[1].priorDates, byAge[2].priorDates].sort((a, b) => a - b);
  assert.ok(priorDatesAt(measured, 23) >= middle[0] && priorDatesAt(measured, 23) <= middle[1], "de nærmeste grupper gælder");
  const between = priorDatesAt(measured, 18.5);
  assert.ok(between < byAge[0].priorDates && between > byAge[1].priorDates, "glidende mellem grupperne");
  assert.equal(priorDatesAt({ priorDates: 2 }, 20), 2);
  assert.deepEqual(measurePersistenceByAge([]), { ...DEFAULT_PERSISTENCE, byAge: [] });
});

// Unge med store udsving og ældre med faste forskelle, som i spillet.
const agedSamples = (counts) => {
  const next = rng(23);
  return Object.entries(counts).flatMap(([age, count]) => Array.from({ length: count }, () => {
    const level = 0.5 + next();
    const noise = Number(age) <= 18 ? 3 : 0.2;
    return { age: Number(age), ratios: Array.from({ length: 28 }, () => Math.max(0, level + noise * (next() - 0.5))) };
  }));
};

test("sæsonskiftet: de yngste beholder deres måling, når gruppen bliver for lille på én dag", () => {
  const before = agedSamples({ 16: 90, 17: 90, 18: 90, 20: 400, 23: 400, 27: 400, 32: 400 });
  // Gemt i databasen som JSON og læst igen af den næste kørsel.
  const saved = JSON.parse(JSON.stringify(measurePersistenceByAge(before)));
  assert.equal(saved.byAge.length, 5);
  const after = before.map((s) => ({ ...s, age: s.age + 1 })); // 16-18 falder fra 270 til 180
  const next = measurePersistenceByAge(after, saved);
  assert.deepEqual(next.byAge[0], saved.byAge[0]);
  for (const age of [16, 17]) assert.equal(priorDatesAt(next, age), priorDatesAt(saved, age));
  assert.ok(priorDatesAt(next, 17) > next.priorDates, "ikke tallet for alle");
  // Også når der går mange kørsler, før gruppen er stor nok igen.
  const later = measurePersistenceByAge(after.filter((s) => s.age > 18), JSON.parse(JSON.stringify(next)));
  assert.deepEqual(later.byAge[0], saved.byAge[0], "en tom gruppe beholder også sin måling");
  // Uden gemt måling gælder den nærmeste gruppe.
  const fresh = measurePersistenceByAge(after);
  assert.equal(fresh.byAge[0].from, 18);
  assert.equal(priorDatesAt(fresh, 17), fresh.byAge[0].priorDates);
  // For lidt data i alt: hele den gemte måling står.
  assert.deepEqual(measurePersistenceByAge([], saved), saved);
});

test("ingen blafren omkring grænsen: 201, 199, 201 og 199 ryttere giver næsten samme vægt", () => {
  const rest = agedSamples({ 20: 400, 32: 400 });
  const young = agedSamples({ 17: PERSISTENCE_MIN_RIDERS + 1 });
  const at = (count, previous) => measurePersistenceByAge([...young.slice(0, count), ...rest], previous);
  const over = at(PERSISTENCE_MIN_RIDERS + 1, null);
  const under = at(PERSISTENCE_MIN_RIDERS - 1, over);
  const again = at(PERSISTENCE_MIN_RIDERS + 1, under);
  const last = at(PERSISTENCE_MIN_RIDERS - 1, again);
  const values = [over, under, again, last].map((m) => priorDatesAt(m, 17));
  assert.ok(values.every((v) => v === values[0]), values.join(" "));
  assert.ok(values[0] > over.priorDates, "forskellen til tallet for alle er reel");
  // Præcis på grænsen måles der igen, og ét menneske flytter kun målingen lidt.
  assert.ok(Math.abs(priorDatesAt(at(PERSISTENCE_MIN_RIDERS, last), 17) - values[0]) < 0.2);
});

test("carryPerDate: for få ryttere med lang historik beholder den gemte værdi (201 til 199)", () => {
  const next = rng(31);
  const long = Array.from({ length: PERSISTENCE_MIN_RIDERS + 1 }, () => {
    let level = next() * 2;
    return { age: 25, ratios: Array.from({ length: 28 }, () => { level += 0.06 * (1 - level) + 0.3 * (next() - 0.5); return Math.max(0, level); }) };
  });
  const short = long.map((s) => ({ ...s, ratios: s.ratios.slice(0, 12) })); // kort historik holder resten af målingen i gang
  const at = (count, previous) => measurePersistenceByAge([...long.slice(0, count), ...short], previous);
  const over = at(PERSISTENCE_MIN_RIDERS + 1, null);
  assert.notEqual(over.carryPerDate, DEFAULT_PERSISTENCE.carryPerDate);
  const under = at(PERSISTENCE_MIN_RIDERS - 1, over);
  assert.equal(under.carryPerDate, over.carryPerDate);
  assert.equal(at(PERSISTENCE_MIN_RIDERS - 1, null).carryPerDate, DEFAULT_PERSISTENCE.carryPerDate, "aldrig målt: standarden");
});

test("ingen varig forskel at måle: den gemte måling står", () => {
  // Skiftevis høj og lav blok: nabo-blokke følges ikke ad.
  const samples = Array.from({ length: PERSISTENCE_MIN_RIDERS * 2 }, (_, i) => ({
    age: 17, ratios: Array.from({ length: 28 }, (__, d) => ((Math.floor(d / 4) + i) % 2 ? 1.5 : 0.5)),
  }));
  const saved = { priorDates: 1.2, carryPerDate: 0.987, byAge: [{ from: 0, age: 17.4, priorDates: 3.1 }] };
  assert.deepEqual(measurePersistenceByAge(samples, saved), saved);
});

test("en gemt måling valideres ved læsning: ugyldige grupper kasseres", async () => {
  const good = { from: 18, age: 20.1, priorDates: 1.9 };
  const base = { priorDates: 1.2, carryPerDate: 0.987 };
  const read = async (persistence) => (await supabaseTrendStateStore(goldenSupabase({
    prognosis_trend_state: [{ id: 1, persistence }],
  })).read()).persistence;
  for (const priorDates of [null, 0, NaN, 0.4, 10.1, Infinity, "2", undefined]) {
    assert.deepEqual(await read({ ...base, byAge: [{ from: 0, age: 17, priorDates }, good] }), { ...base, byAge: [good] }, String(priorDates));
    assert.equal(await read({ ...base, priorDates, byAge: [good] }), null);
  }
  for (const priorDates of [0.5, 10]) assert.equal((await read({ ...base, byAge: [{ ...good, priorDates }] })).byAge.length, 1);
  for (const byAge of [null, undefined, "x", 5, {}, { 0: good }]) assert.deepEqual(await read({ ...base, byAge }), { ...base, byAge: [] });
  assert.deepEqual(await read({ ...base, byAge: [null, 3, { ...good, from: null }, { ...good, age: null }, good] }), { ...base, byAge: [good] });
  for (const saved of [null, undefined, [], "x", { ...base, carryPerDate: 0 }]) assert.equal(validPersistence(saved), null);
});

// ── Batchen ────────────────────────────────────────────────────────────────────────

function fakeIo({ published = [] } = {}) {
  const store = new Map(published.map((row) => [row.rider_id, row]));
  const calls = { upserts: 0, removed: [] };
  return {
    store, calls,
    riders: async () => [
      { id: "a", team_id: "own", birthdate: "2004-06-15", primary_type: "climber", secondary_type: null, potentiale: 4 },
      { id: "b", team_id: "own", birthdate: "1988-02-01", primary_type: "sprinter", secondary_type: null, potentiale: 3 },
      { id: "gone-retired", team_id: "own", birthdate: "1985-01-01", is_retired: true },
    ],
    published: async () => [...store.values()].map((row) => ({ rider_id: row.rider_id, input_hash: row.input_hash, model_version: row.model_version })),
    abilities: async (ids) => ids.map((id) => ({ rider_id: id, ability_progress: {}, ...flat(id === "a" ? 50 : 70) })),
    ticks: async (ids) => ids.flatMap((id) => Array.from({ length: 12 }, (_, i) => ({
      rider_id: id, team_id: i < 6 ? "old" : "own", season_id: "s6", game_day: i, tick_date: isoMinus(12 - i), xp: id === "a" ? { climbing: 20, endurance: 10 } : { climbing: 1 },
    }))),
    audit: async () => [...store.values()].filter((row) => row.model_version === PROGNOSIS_TREND_VERSION),
    upsert: async (rows) => { calls.upserts += 1; for (const row of rows) store.set(row.rider_id, row); },
    remove: async (teamId, ids) => { calls.removed.push(...ids); for (const id of ids) store.delete(id); },
  };
}

const SEASON = { id: "s6", number: 6, race_days_completed: 40, race_days_total: 100 };
const SEASONS = [{ id: "s6", number: 6, status: "active", start_date: "2026-10-02", end_date: null }];

test("batchen publicerer idempotent pr. (rytter, hold), uden bånd, og fjerner rytterne, der er væk", async () => {
  const io = fakeIo({ published: [{ rider_id: "sold", input_hash: "x" }] });
  const now = new Date(`${TODAY}T08:00:00Z`);
  const summary = await summarizeTeam({ io, teamId: "own", season: SEASON, seasons: SEASONS, params, today: TODAY, since: "2026-11-01" });
  const first = await publishTeam({ io, summary, season: SEASON, params, factor: 1, today: TODAY, now });
  assert.equal(first.written, 2);
  assert.deepEqual(io.calls.removed, ["sold"]);
  const row = io.store.get("a");
  assert.equal(row.team_id, "own");
  assert.equal(row.learning, true);
  assert.equal(row.own_dates, 6);
  assert.equal(row.career_dates, 12, "også dagene på det gamle hold");
  assert.ok(["top", "year"].includes(row.horizon));
  assert.ok(!Object.keys(row).some((key) => key.startsWith("band")));
  assert.equal(row.value, Math.max(...Object.values(row.types)));
  assert.equal(trendRowContradicts(row), false);
  assert.equal(io.store.get("b").horizon, "year");
  const again = await publishTeam({
    io, summary: await summarizeTeam({ io, teamId: "own", season: SEASON, seasons: SEASONS, params, today: TODAY, since: "2026-11-01" }),
    season: SEASON, params, factor: 1, today: TODAY, now,
  });
  assert.equal(again.written, 0);
  assert.equal(again.unchanged, 2);
});

// ── Ejer 28/11: synligt skøn som startfart, kørslens hukommelse, fejlende hold alene ──

test("startfarten bruger det synlige skøn, aldrig det skjulte potentiale", async () => {
  const rider = { id: "x", abilities: flat(55), seasonAge: 20, primaryType: "climber", secondaryType: null };
  const low = priorPotentialFromEstimate(rider, 60, params);
  const high = priorPotentialFromEstimate(rider, 75, params);
  assert.ok(isFinite(low) && isFinite(high) && high > low, `${high} > ${low}`);
  assert.equal(priorPotentialFromEstimate(rider, null, params), null);
  // Samme synlige skøn, forskelligt skjult potentiale: samme startfart.
  const io = fakeIo();
  io.riders = async () => [
    { id: "p1", team_id: "own", birthdate: "2006-06-15", primary_type: "climber", secondary_type: null, potentiale: 1 },
    { id: "p2", team_id: "own", birthdate: "2006-06-15", primary_type: "climber", secondary_type: null, potentiale: 6 },
  ];
  io.estimates = async () => [{ rider_id: "p1", value: 70 }, { rider_id: "p2", value: 70 }];
  const summary = await summarizeTeam({ io, teamId: "own", season: SEASON, seasons: SEASONS, params, today: TODAY, since: "2026-11-01" });
  const [s1, s2] = summary.riders;
  assert.deepEqual(s1.standard, s2.standard);
  assert.equal(s1.rider.potentiale, s2.rider.potentiale);
});

test("Supabase-I/O læser aldrig det skjulte potentiale", async () => {
  const supabase = goldenSupabase({ riders: [] });
  await supabaseTrendIo(supabase).riders("own");
  const read = supabase.reads.find((r) => r.table === "riders");
  assert.ok(read && !/potentiale/.test(read.columns), read?.columns);
});

function onSupabase() {
  clearFlagStageCache();
  return goldenSupabase({ app_config: [{ key: "prognosis_trend_8604", value: "on" }] });
}
const batchIo = (failing = new Set()) => {
  const io = fakeIo();
  io.activeSeason = async () => SEASON;
  io.seasons = async () => SEASONS;
  io.xpFromDate = async () => "2026-11-01";
  io.teamIds = async () => ["own", "two"];
  const riders = io.riders;
  io.riders = async (teamId) => {
    if (failing.has(teamId)) throw new Error(`hold ${teamId} fejler`);
    return (await riders()).map((r) => ({ ...r, id: `${teamId}-${r.id}`, team_id: teamId }));
  };
  io.estimates = async () => [];
  // Rækkerne pr. hold, som tabellens nøgle (rytter, hold).
  io.published = async (teamId) => [...io.store.values()]
    .filter((row) => row.team_id === teamId).map((row) => ({ rider_id: row.rider_id, input_hash: row.input_hash, model_version: row.model_version }));
  return io;
};

test("den fulde kørsel huskes: et deploy samme dag starter ingen ny fuld kørsel", async () => {
  const memory = { fullRunDate: null, factor: null, failedTeamIds: [] };
  const morning = new Date("2026-11-28T06:00:00Z"); // 07:00 i København
  const first = await runPrognosisTrendBatch({ supabase: onSupabase(), io: batchIo(), state: memory, params, now: morning });
  assert.equal(first.full, true);
  assert.equal(memory.fullRunDate, "2026-11-28");
  // "Deploy": ny proces, samme hukommelse (databasen).
  const after = await runPrognosisTrendBatch({ supabase: onSupabase(), io: batchIo(), state: { ...memory }, params, now: new Date("2026-11-28T10:00:00Z") });
  assert.equal(after.full, false);
  const nextDay = await runPrognosisTrendBatch({ supabase: onSupabase(), io: batchIo(), state: { ...memory }, params, now: new Date("2026-11-29T06:00:00Z") });
  assert.equal(nextDay.full, true);
});

test("ny beregning: den fulde kørsel gentages samme dag, og gamle rækker regnes om med det samme", async () => {
  const io = batchIo();
  const memory = { fullRunDate: "2026-11-28", factor: 1, failedTeamIds: [], modelVersion: "8604-trend-v1" };
  const result = await runPrognosisTrendBatch({ supabase: onSupabase(), io, state: memory, params, now: new Date("2026-11-28T10:00:00Z") });
  assert.equal(result.full, true);
  assert.equal(result.contradictions, 0);
  assert.equal(memory.modelVersion, PROGNOSIS_TREND_VERSION);
  assert.ok(memory.persistence.priorDates > 0 && memory.persistence.carryPerDate > 0);
  // Om natten (før den daglige kørsel) regnes rækker fra den gamle beregning som manglende.
  const night = batchIo();
  night.store.set("own-a", { rider_id: "own-a", team_id: "own", input_hash: "x", model_version: "8604-trend-v1", value: 99 });
  await runPrognosisTrendBatch({ supabase: onSupabase(), io: night, state: { ...memory, modelVersion: "8604-trend-v1" }, params, now: new Date("2026-11-28T01:00:00Z") });
  assert.equal(night.store.get("own-a").model_version, PROGNOSIS_TREND_VERSION);
  assert.ok(night.store.get("own-a").types);
});

test("den fulde kørsel giver den gemte måling videre, når grupperne er for små", async () => {
  const persistence = { priorDates: 1.2, carryPerDate: 0.987, byAge: [{ from: 0, age: 17.4, priorDates: 3.1 }, { from: 18, age: 20.1, priorDates: 1.9 }] };
  const memory = { fullRunDate: "2026-11-27", factor: 1, failedTeamIds: [], modelVersion: PROGNOSIS_TREND_VERSION, persistence };
  const result = await runPrognosisTrendBatch({ supabase: onSupabase(), io: batchIo(), state: memory, params, now: new Date("2026-11-28T06:00:00Z") });
  assert.equal(result.full, true);
  assert.deepEqual(memory.persistence, persistence);
});

test("den fulde kørsel løfter skøn under bunden, før de læses, og en fejl der stopper ikke prognosen", async () => {
  const now = new Date("2026-11-28T06:00:00Z");
  const order = [];
  const io = batchIo();
  io.raiseEstimates = async ({ seasonNumber }) => { order.push(`løft ${seasonNumber}`); return { checked: 4, raised: 2 }; };
  io.estimates = async () => { order.push("læs"); return []; };
  const state = {};
  const result = await runPrognosisTrendBatch({ supabase: onSupabase(), io, state, params, now });
  assert.equal(order[0], "løft 6");
  assert.equal(result.raised, 2);
  order.length = 0;
  await runPrognosisTrendBatch({ supabase: onSupabase(), io, state, params, now: new Date("2026-11-28T10:00:00Z") });
  assert.ok(!order.includes("løft 6"), "kun én gang om dagen");
  const broken = batchIo();
  broken.raiseEstimates = async () => { throw new Error("nede"); };
  const after = await runPrognosisTrendBatch({ supabase: onSupabase(), io: broken, state: {}, params, now, log: null });
  assert.equal(after.raised, 0);
  assert.ok(after.written > 0);
});

test("sæsonens forløb når både skønnenes bund og prognosen, og en læsefejl skriver intet (#8810)", async () => {
  const now = new Date("2026-11-28T06:00:00Z");
  const aging = validateDevelopmentXpParams({
    ...params, price: { ...params.price, top: 120 },
    aging: { physical: [{ at: 30, value: 0 }, { at: 34, value: 0.15 }], mental: [{ at: 30, value: 0 }, { at: 34, value: 0.02 }] },
  });
  assert.ok(aging);
  const withCourse = (course) => {
    const io = batchIo();
    const seen = [];
    io.activeSeason = async () => ({ ...SEASON, race_days_completed: 95 });
    io.seasonCourse = async () => { if (!course) throw new Error("kontakten kan ikke læses"); return course; };
    io.raiseEstimates = async (args) => { seen.push(args.course); return { checked: 0, raised: 0 }; };
    return { io, seen };
  };
  const batch = (io) => runPrognosisTrendBatch({ supabase: onSupabase(), io, state: {}, params: aging, now, log: null });
  const lump = withCourse({ seasonProgress: 0.95, gradualAging: false });
  const gradual = withCourse({ seasonProgress: 0.95, gradualAging: true });
  await batch(lump.io);
  await batch(gradual.io);
  assert.deepEqual(gradual.seen, [{ seasonProgress: 0.95, gradualAging: true }]);
  const row = (io) => io.store.get("own-b");
  assert.notEqual(row(lump.io).input_hash, row(gradual.io).input_hash, "tallet regnes om, når forløbet skifter");
  assert.ok(row(gradual.io).value > row(lump.io).value, `intet fald trækkes på forhånd: ${row(lump.io).value} → ${row(gradual.io).value}`);
  const broken = withCourse(null);
  await assert.rejects(batch(broken.io));
  assert.equal(broken.io.store.size, 0);
});

test("vagten efter den fulde kørsel melder en modsigelse i de gemte data", async () => {
  const io = batchIo();
  const audit = io.audit;
  io.audit = async () => (await audit()).map((row, i) => (i === 0 ? { ...row, value: row.value + 5 } : row));
  const result = await runPrognosisTrendBatch({ supabase: onSupabase(), io, state: {}, params, now: new Date("2026-11-28T06:00:00Z") });
  assert.equal(result.contradictions, 1);
});

test("før databaseændringen springer kørslen over uden at fejle; andre fejl kastes", async () => {
  const store = (code) => ({ read: async () => { throw Object.assign(new Error("read"), { code }); }, write: async () => {} });
  const run = (code) => runPrognosisTrendBatch({ supabase: onSupabase(), io: batchIo(), store: store(code), params, now: new Date("2026-11-28T06:00:00Z") });
  assert.deepEqual(await run("42703"), { ran: false, skipped: "schema_pending" });
  await assert.rejects(run("57014"), /read/);
});

test("et fejlende hold prøves alene næste time, uden at de andre regnes om", async () => {
  const memory = { fullRunDate: null, factor: null, failedTeamIds: [] };
  const failing = new Set(["two"]);
  const io = batchIo(failing);
  const first = await runPrognosisTrendBatch({ supabase: onSupabase(), io, state: memory, params, now: new Date("2026-11-28T06:00:00Z") });
  assert.equal(first.full, true);
  assert.equal(first.failedTeams, 1);
  assert.equal(memory.fullRunDate, "2026-11-28", "den fulde kørsel huskes trods ét fejlende hold");
  assert.deepEqual(memory.failedTeamIds, ["two"]);
  failing.clear();
  const removedBefore = io.calls.removed.length;
  const retry = await runPrognosisTrendBatch({ supabase: onSupabase(), io, state: memory, params, now: new Date("2026-11-28T07:00:00Z") });
  assert.equal(retry.full, false);
  assert.equal(retry.retried, 1);
  assert.deepEqual(memory.failedTeamIds, []);
  // "two" regnes helt (begge ryttere skrevet); "own" har sine rækker og regnes ikke om.
  assert.equal(retry.written, 2);
  assert.equal(io.calls.removed.length, removedBefore, "kun en fuld kørsel fjerner rækker; 'own' blev ikke kørt fuldt");
});

test("fejler alle hold, huskes intet: den fulde kørsel prøves igen, og faktoren bliver ikke 1", async () => {
  const memory = { fullRunDate: "2026-11-27", factor: 1.2, failedTeamIds: [] };
  const result = await runPrognosisTrendBatch({ supabase: onSupabase(), io: batchIo(new Set(["own", "two"])), state: memory, params, now: new Date("2026-11-28T06:00:00Z") });
  assert.equal(result.full, true);
  assert.equal(result.failedTeams, 2);
  assert.equal(memory.fullRunDate, "2026-11-27");
  assert.equal(memory.factor, 1.2);
  assert.deepEqual(memory.failedTeamIds, ["own", "two"]);
});

test("målingen af normal træning bruger kun ryttere med synligt skøn (Fable 28/11)", async () => {
  const io = fakeIo();
  io.estimates = async () => [{ rider_id: "a", value: 70 }];
  const summary = await summarizeTeam({ io, teamId: "own", season: SEASON, seasons: SEASONS, params, today: TODAY, since: "2026-11-01" });
  const byId = new Map(summary.riders.map((s) => [s.rider.id, s]));
  assert.ok(byId.get("a").standard, "rytter med skøn har en standard-fart");
  assert.equal(byId.get("b").standard, null, "rytter uden skøn tæller ikke i målingen");
});

test("halveringen rammer midten af skønnets spænd, ikke den nedre kant (Fable 28/11)", () => {
  // flat(30), alder 20: toppen går fra 61 (P1) til 87 (P6), så 69-71 ligger inde i spændet.
  const rider = { id: "x", abilities: flat(30), seasonAge: 20, primaryType: "climber", secondaryType: null };
  const p = priorPotentialFromEstimate(rider, 70, params);
  const pLow = priorPotentialFromEstimate(rider, 69, params);
  const pHigh = priorPotentialFromEstimate(rider, 71, params);
  assert.ok(pLow < p && p < pHigh, `${pLow} < ${p} < ${pHigh}`);
});

test("#9006: et gemt skøn udledes til startfart på potentialets målestok", () => {
  const abilities = flat(15, { climbing: 50, time_trial: 50, recovery: 50, endurance: 50, tempo: 50, durability: 50 });
  const rider = { id: "gc-prior", abilities, age: 22, primaryType: "gc" };
  const minTalent = params.potentialXp[0].at;
  const estimate = expectedCareer({ ...rider, potentiale: minTalent }, params).rating;
  assert.equal(estimate > lowestPotentialTopRating(rider, params), forSwitch9006(false, true), "kun tændt dækker ratingen et højere tal ved samme talent");
  const inferred = priorPotentialFromEstimate({ ...rider, seasonAge: rider.age }, estimate, params);
  assert.equal(inferred > minTalent, forSwitch9006(false, true), "den tændte rating ville ellers fejlagtigt give minimumsfart");
  assert.equal(expectedPotentialTopRating({ ...rider, potentiale: inferred }, params), estimate);
});

test("batchen: slukket kontakt læser intet ud over kontakten", async () => {
  clearFlagStageCache();
  const supabase = goldenSupabase({ app_config: [{ key: "prognosis_trend_8604", value: "beta" }] });
  const io = new Proxy({}, { get: () => { throw new Error("io må ikke bruges, når kontakten er slukket"); } });
  const result = await runPrognosisTrendBatch({ supabase, io, state: { fullRunDate: null, factor: null }, now: new Date("2026-11-28T06:00:00Z") });
  assert.deepEqual(result, { ran: false, skipped: "flag_off" });
  assert.deepEqual(supabase.reads.map((read) => read.table), ["app_config"]);
});

test("springes kørslen over (ingen aktiv sæson, XP slukket), loves \"klar inden for en time\" ikke længere (#9511 P1)", async () => {
  const { trendRunsNow } = await import("./prognosisTrend8604.js");
  for (const stop of ["no_season", "xp_off"]) {
    const memory = { fullRunDate: "2026-11-27", factor: 1, failedTeamIds: [], modelVersion: PROGNOSIS_TREND_VERSION };
    const io = batchIo();
    if (stop === "no_season") io.activeSeason = async () => null;
    else io.xpFromDate = async () => null;
    const now = new Date("2026-11-28T10:00:00Z");
    const result = await runPrognosisTrendBatch({ supabase: onSupabase(), io, state: memory, params, now });
    assert.equal(result.skipped, stop);
    assert.equal(trendRunsNow({ full_run_date: memory.fullRunDate, model_version: memory.modelVersion }, now), false, stop);
  }
});

test("faldets første sæson: \"om et år\" aflæses præcis én sæson frem, aldrig færre datoer (#9511 P1)", () => {
  const per = TREND_CAREER.datesPerSeason;
  const wrong = [];
  for (const progress of [0, 0.04, 0.1, 0.25, 0.5, 0.75, 0.9, 0.96]) for (const age of [30, 31, 33]) {
    const sim = simulateTrend({ ...baseRider({ abilities: flat(65) }), seasonAge: age, seasonProgress: progress }, {}, params);
    const points = prognosisPoints(sim);
    if (points.horizon !== "year") continue;
    const at = Math.min(sim.ratings.length - 1, per);
    for (const [type, value] of Object.entries(points.types)) {
      if (value !== sim.byType[type].series[at]) { wrong.push(`${age}/${progress}`); break; }
    }
  }
  assert.deepEqual(wrong, []);
});
