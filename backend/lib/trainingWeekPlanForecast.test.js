// #5933 · "Traethed i aften: ca. X". Invariant I5: prognosen er aftenopgoerelsens
// egen beregning, ikke en kopi. Testene beviser at en UAENDRET plan giver
// praecis det tal settleTrainingDateCondition (aftenopgoerelsen) skriver.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTeamFatigueForecast, forecastBand, forecastRiderFatigue, forecastSlotActivity,
  forecastBindingsFromEntryDays, forecastRaceStages,
} from "./trainingWeekPlanForecast.js";
import { settleTrainingDateCondition } from "./trainingDateCondition.js";
import { CONDITION_CONFIG, RACE_DAY_ENGINE_RECOVERY_CONFIG } from "./riderCondition.js";
import { raceConditionLoads } from "./raceFatigue.js";
import { programWeekDaysFor, setProgramCell, intensityForSession } from "./trainingPrograms.js";

const TICK_DATE = "2026-10-01"; // torsdag
const DAYS = [41, 42, 43, 44, 45];
const SEASON = "s4";

function base(overrides = {}) {
  return {
    tickDate: TICK_DATE, seasonId: SEASON, dateGameDays: DAYS,
    riders: [{ id: "r1", primary_type: "sprinter" }],
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50 }]]),
    recoveryByRider: new Map([["r1", 60]]),
    cellsOn: true,
    ...overrides,
  };
}

function settle(intensities, raceLoads = [0, 0, 0, 0, 0], opening = { fatigue: 55, form: 50 }) {
  return settleTrainingDateCondition({
    riderId: "r1", dateStr: TICK_DATE, condition: opening, intensities, raceLoads,
    recoveryAbility: 60, recoveryConfig: RACE_DAY_ENGINE_RECOVERY_CONFIG,
  }).fatigue;
}

test("I5: uaendret plan uden loeb == aftenopgoerelsens traethed", () => {
  const days = programWeekDaysFor("sprinter");
  const thu = intensityForSession(days.thu.session);
  const out = buildTeamFatigueForecast(base({ riderWeekDaysByRider: new Map([["r1", days]]) }));
  assert.equal(out.r1.fatigue, settle([thu, thu, thu, thu, thu]));
});

// #5932-integrationen (CodeRabbit-fund): motoren anvender spillerens
// traethedsgraense (#4854) efter planen; prognosen skal goere det samme.
function rulesFor(rule) {
  return { forRider: () => rule, anyAfterStage: () => rule.recoveryAfterStage === true };
}

test("I5 + #4854: holdregel over graensen giver aftenens pas, ikke planens", () => {
  const days = programWeekDaysFor("sprinter");
  const thu = intensityForSession(days.thu.session);
  const rule = { threshold: 40, fallback: "rest", recoveryAfterStage: false };
  const out = buildTeamFatigueForecast(base({
    riderWeekDaysByRider: new Map([["r1", days]]),
    fatigueRules: rulesFor(rule),
  }));
  assert.notEqual(thu, "rest");
  assert.equal(out.r1.fatigue, settle(["rest", "rest", "rest", "rest", "rest"]));
  // Under graensen: planen som foer.
  const under = buildTeamFatigueForecast(base({
    riderWeekDaysByRider: new Map([["r1", days]]),
    fatigueRules: rulesFor({ ...rule, threshold: 90 }),
  }));
  assert.equal(under.r1.fatigue, settle([thu, thu, thu, thu, thu]));
});

test("I5 + #4854: dagen efter en etape rammer kun foerste felt", () => {
  const days = programWeekDaysFor("sprinter");
  const thu = intensityForSession(days.thu.session);
  const rule = { threshold: null, fallback: null, recoveryAfterStage: true };
  const out = buildTeamFatigueForecast(base({
    riderWeekDaysByRider: new Map([["r1", days]]),
    fatigueRules: rulesFor(rule),
    stageYesterdayRiderIds: new Set(["r1"]),
  }));
  const expectedFirst = thu === "recovery" || thu === "rest" ? thu : "recovery";
  assert.equal(out.r1.fatigue, settle([expectedFirst, thu, thu, thu, thu]));
});

test("I5: afregnede felter + registreret etape + planlagt etape == aftenopgoerelsen", () => {
  const days = programWeekDaysFor("sprinter");
  const thu = intensityForSession(days.thu.session);
  const plannedLoad = raceConditionLoads(["r1"], "mountain")[0].load;
  const receipts = [
    { rider_id: "r1", game_day: 41, tick_date: TICK_DATE, report: { intensity: "easy", recovery_before_date: 60 } },
    { rider_id: "r1", game_day: 42, tick_date: TICK_DATE, report: { intensity: "race" } },
  ];
  const out = buildTeamFatigueForecast(base({
    riderWeekDaysByRider: new Map([["r1", days]]),
    receipts,
    recordedLoads: [{ rider_id: "r1", game_day: 42, load: 14, duplicate_of_race_id: null }],
    plannedStages: [{ rider_id: "r1", game_day: 44, profile_type: "mountain" }],
  }));
  assert.equal(out.r1.fatigue, settle(["easy", "race", thu, "race", thu], [0, 14, 0, plannedLoad, 0]));
});

test("live: et felt sat til restitution saenker prognosen, kun for den rytter", () => {
  const days = programWeekDaysFor("hard_block");
  const before = buildTeamFatigueForecast(base({ riderWeekDaysByRider: new Map([["r1", days]]) })).r1.fatigue;
  // torsdagens felt 2 og 4 = restitution (spillerens "2 felter restitution").
  let edited = setProgramCell(days, { weekday: "thu", slotIndex: 1, session: "recovery" });
  edited = setProgramCell(edited, { weekday: "thu", slotIndex: 3, session: "recovery" });
  const after = buildTeamFatigueForecast(base({ riderWeekDaysByRider: new Map([["r1", edited]]) })).r1.fatigue;
  assert.ok(after < before, `${after} < ${before}`);
});

test("#9204: bundet rytter traener alle felter uden etape, ogsaa en hel dato uden etape", () => {
  const days = programWeekDaysFor("sprinter");
  const thu = intensityForSession(days.thu.session);
  const plannedLoad = raceConditionLoads(["r1"], "flat")[0].load;
  // Bundet hele datoen (race_entry_days baerer loebets spaend); etaperne ligger foer og efter.
  const entryDays = [38, ...DAYS, 46].map((game_day) => ({ rider_id: "r1", race_id: "tour", game_day }));
  const stageOn = (dayList) => dayList.map((game_day, i) => ({ race_id: "tour", stage_number: i + 1, game_day }));
  const profiles = [1, 2, 3].map((stage_number) => ({ race_id: "tour", stage_number, profile_type: "flat" }));
  const withStage = buildTeamFatigueForecast(base({
    riderWeekDaysByRider: new Map([["r1", days]]),
    ...forecastBindingsFromEntryDays({ entryDays, schedule: stageOn([38, 43, 46]), profiles }),
  }));
  assert.equal(withStage.r1.fatigue, settle([thu, thu, "race", thu, thu], [0, 0, plannedLoad, 0, 0]));
  const noStageOnDate = buildTeamFatigueForecast(base({
    riderWeekDaysByRider: new Map([["r1", days]]),
    ...forecastBindingsFromEntryDays({ entryDays, schedule: stageOn([38, 46]), profiles }),
  }));
  assert.equal(noStageOnDate.r1.fatigue, settle([thu, thu, thu, thu, thu]), "ingen tvungen hvile paa en dato uden etape");
});

test("skadet rytter hviler; ufuldstaendig dato giver ingen prognose", () => {
  const injured = buildTeamFatigueForecast(base({
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, injured_until: "2026-10-03" }]]),
  }));
  assert.equal(injured.r1.fatigue, settle(["rest", "rest", "rest", "rest", "rest"]));
  assert.deepEqual(buildTeamFatigueForecast(base({ dateGameDays: [41, 42] })), {});
  assert.equal(forecastRiderFatigue({ riderId: "r1", dateStr: TICK_DATE, opening: {}, slots: [] }), null);
});

// #5949: et 8-etapers loeb paa loebsdag 40..47 (etape n paa loebsdag 39+n).
// Rytteren udgaar paa etape 2 (loebsdag 41 = datoens foerste felt).
function tourBindings(exits) {
  const entryDays = DAYS.map((game_day) => ({ rider_id: "r1", race_id: "tour", game_day }));
  const schedule = DAYS.map((game_day) => ({ race_id: "tour", stage_number: game_day - 39, game_day }));
  const profiles = schedule.map((row) => ({ race_id: "tour", stage_number: row.stage_number, profile_type: "flat" }));
  return forecastBindingsFromEntryDays({ entryDays, schedule, profiles, exits });
}

test("#5949: udgaaet rytter koerer udgangsdagen og foelger planen resten af datoen", () => {
  const days = programWeekDaysFor("sprinter");
  const thu = intensityForSession(days.thu.session);
  const flatLoad = raceConditionLoads(["r1"], "flat")[0].load;

  const stillRacing = tourBindings(new Map());
  assert.equal(stillRacing.plannedStages.length, 5, "uden udgang: en etape i hvert felt");

  const exited = tourBindings(new Map([["r1:tour", 41]]));
  assert.deepEqual(exited.plannedStages.map((row) => row.game_day), [41], "ingen etaper planlagt efter udgangen");

  const out = buildTeamFatigueForecast(base({ riderWeekDaysByRider: new Map([["r1", days]]), ...exited }));
  assert.equal(out.r1.fatigue, settle(["race", thu, thu, thu, thu], [flatLoad, 0, 0, 0, 0]));
});

test("#5949: skadet udgaaet rytter hviler stadig efter udgangen", () => {
  const flatLoad = raceConditionLoads(["r1"], "flat")[0].load;
  const exited = tourBindings(new Map([["r1:tour", 41]]));
  const out = buildTeamFatigueForecast(base({
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, injured_until: "2026-10-03" }]]),
    ...exited,
  }));
  assert.equal(out.r1.fatigue, settle(["race", "rest", "rest", "rest", "rest"], [flatLoad, 0, 0, 0, 0]));
});

test("aabningstilstanden fra datoens registrering vinder over den aktuelle", () => {
  const out = buildTeamFatigueForecast(base({
    openingByRider: new Map([["r1", { fatigue: 30, form: 50 }]]),
    riderWeekDaysByRider: new Map([["r1", programWeekDaysFor("recovery_week")]]),
  }));
  const thu = intensityForSession(programWeekDaysFor("recovery_week").thu.session);
  assert.equal(out.r1.fatigue, settle([thu, thu, thu, thu, thu], undefined, { fatigue: 30, form: 50 }));
});

test("felt-gate off: programfelter ignoreres, den gamle intensitet bruges (som motoren)", () => {
  const days = programWeekDaysFor("hard_block");
  const off = buildTeamFatigueForecast(base({ cellsOn: false, riderWeekDaysByRider: new Map([["r1", days]]) }));
  const intensity = days.thu.intensity; // raekken baerer ogsaa sin afledte intensitet
  assert.equal(off.r1.fatigue, settle([intensity, intensity, intensity, intensity, intensity]));
});

test("farvebaand foelger de eksisterende graenser (formzonens top, skadegraensen)", () => {
  assert.equal(forecastBand(CONDITION_CONFIG.formSweetHi), "ok");
  assert.equal(forecastBand(CONDITION_CONFIG.formSweetHi + 1), "warn");
  assert.equal(forecastBand(CONDITION_CONFIG.injuryFatigueFloor), "risk");
  assert.equal(forecastBand(null), null);
});

test("forecastSlotActivity: kvittering > registreret belastning > skade > planlagt etape > plan", () => {
  assert.deepEqual(forecastSlotActivity({ riderId: "r1", receipt: { report: { intensity: "hard" } }, planIntensity: "easy" }), { intensity: "hard", raceLoad: 0 });
  assert.deepEqual(forecastSlotActivity({ riderId: "r1", recordedLoad: 9, injured: true, planIntensity: "easy" }), { intensity: "race", raceLoad: 9 });
  assert.equal(forecastSlotActivity({ riderId: "r1", plannedStageProfile: "flat", injured: true, planIntensity: "easy" }).intensity, "rest");
  assert.equal(forecastSlotActivity({ riderId: "r1", injured: true, planIntensity: "hard" }).intensity, "rest");
  assert.equal(forecastSlotActivity({ riderId: "r1", planIntensity: "normal" }).intensity, "normal");
});

test("#9248: stage links follow the game's slot and actual race evidence takes precedence", () => {
  const planned = [
    { rider_id: "junior", game_day: 41, race_id: "youth-tour", stage_number: 2 },
    { rider_id: "senior", game_day: 43, race_id: "old-selection", stage_number: 1 },
    { rider_id: "free-today", game_day: 46, race_id: "tomorrow", stage_number: 4 },
  ];
  const actual = { rider_id: "senior", game_day: 43, race_id: "tour", stage_number: 3 };
  assert.deepEqual(forecastRaceStages({ dateGameDays: DAYS, plannedStages: planned, recordedLoads: [actual] }), {
    junior: { 0: { raceId: "youth-tour", stageNumber: 2 } },
    senior: { 2: { raceId: "tour", stageNumber: 3 } },
  });
  assert.deepEqual(forecastRaceStages({ dateGameDays: DAYS, recordedLoads: [actual] }), {
    senior: { 2: { raceId: "tour", stageNumber: 3 } },
  });
});

test("#9339: current injury covers only unrecorded slots, and recorded injury stays after recovery", () => {
  const injury = { injury_end_game_day: 44, injury_season_id: SEASON, injured_until: TICK_DATE };
  const receipts = [
    { rider_id: "r1", game_day: 41, report: { injured: false, intensity: "normal" } },
    { rider_id: "r1", game_day: 42, report: { injured: true, intensity: "rest" } },
  ];
  const forecast = (condition) => buildTeamFatigueForecast(base({
    includeGameDayStrip: true,
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, ...condition }]]),
    receipts,
    recordedLoads: [{ rider_id: "r1", game_day: 43, load: 8, duplicate_of_race_id: null }],
  })).r1;
  assert.deepEqual(forecast(injury).injuredSlots, [1, 3]);
  assert.deepEqual(forecast(null).injuredSlots, [1]);

  const result = buildTeamFatigueForecast(base({
    includeGameDayStrip: true,
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, injury_season_id: SEASON, injury_end_game_day: 41 }]]),
    plannedStages: [{ rider_id: "r1", game_day: 41, profile_type: "flat" }],
    dateOverrideByRider: new Map([["r1", { session: "rest" }]]),
  }));
  assert.deepEqual(result.r1.raceSlots, []);
  assert.deepEqual(result.r1.injuredSlots, [0]);
  assert.equal(result.r1.dateOverride.outcome, "injured");
  assert.equal(result.r1.dateOverride.some, true);
});
