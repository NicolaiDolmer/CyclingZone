// #5933 · "Traethed i aften: ca. X". Invariant I5: prognosen er aftenopgoerelsens
// egen beregning, ikke en kopi. Testene beviser at en UAENDRET plan giver
// praecis det tal settleTrainingDateCondition (aftenopgoerelsen) skriver.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTeamFatigueForecast, forecastBand, forecastRiderFatigue, forecastSlotActivity,
  forecastBindingsFromEntryDays,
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

test("#9339: skadens hvilefelter sendes altid, som motoren (slut-loebsdagen, ikke injury_race_days_left)", () => {
  // Skadet til og med loebsdag 42 = datoens felt 1 og 2. Ingen ugeblokke eller rotation.
  // A2 (prod 8/12): injury_race_days_left = slut - sidst afregnede loebsdag + 1, saa den
  // taeller den allerede koerte loebsdag 40 med (3). Prognosen maa ikke bruge den.
  const partial = buildTeamFatigueForecast(base({
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, injured_until: "2026-10-01", injury_end_game_day: 42, injury_season_id: SEASON, injury_race_days_left: 3 }]]),
  }));
  assert.deepEqual(partial.r1.injuredSlots, [0, 1]);
  assert.equal(partial.r1.restSlots, undefined, "restSlots beholder sin betydning (ugeblokke/rotation)");
  const whole = buildTeamFatigueForecast(base({
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, injured_until: "2026-10-03" }]]),
  }));
  assert.deepEqual(whole.r1.injuredSlots, [0, 1, 2, 3, 4], "uden loebsdags-akse: datoen afgoer");
  const healthy = buildTeamFatigueForecast(base());
  assert.equal(healthy.r1.injuredSlots, undefined);
  // En anden saesons slut-loebsdag gaelder ikke; datoen afgoer (som isInjuredOnRaceDay).
  const otherSeason = buildTeamFatigueForecast(base({
    conditionByRider: new Map([["r1", { fatigue: 55, form: 50, injured_until: "2026-09-30", injury_end_game_day: 44, injury_season_id: "s3" }]]),
  }));
  assert.equal(otherSeason.r1.injuredSlots, undefined);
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

test("forecastSlotActivity: kvittering > registreret belastning > planlagt etape > skade > plan", () => {
  assert.deepEqual(forecastSlotActivity({ riderId: "r1", receipt: { report: { intensity: "hard" } }, planIntensity: "easy" }), { intensity: "hard", raceLoad: 0 });
  assert.deepEqual(forecastSlotActivity({ riderId: "r1", recordedLoad: 9, injured: true, planIntensity: "easy" }), { intensity: "race", raceLoad: 9 });
  assert.equal(forecastSlotActivity({ riderId: "r1", plannedStageProfile: "flat", injured: true, planIntensity: "easy" }).intensity, "race");
  assert.equal(forecastSlotActivity({ riderId: "r1", injured: true, planIntensity: "hard" }).intensity, "rest");
  assert.equal(forecastSlotActivity({ riderId: "r1", planIntensity: "normal" }).intensity, "normal");
});
