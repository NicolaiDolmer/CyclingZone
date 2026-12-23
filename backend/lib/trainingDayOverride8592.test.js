// #8592 + #8819 · "Kun denne dag": dommer-scenarierne DO-1..DO-13 (docs/audits/8592-kun-denne-dag-dommer-scenarier.md),
// skrevet før koden. Motoren køres gennem #7982-harnesset (samme sweep og tryk som i prod-koden);
// ruterne som en rigtig express-app med en lille in-memory Supabase.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import express from "express";

import {
  DATE1, DATE2, DAYS1, DAYS2, SEASON, TEAM, createFake, press, rider, seedState, sweep,
} from "./trainNowSameResult7982.harness.js";
import { buildTeamFatigueForecast } from "./trainingWeekPlanForecast.js";
import { GOLDEN_SCENARIOS, goldenFingerprint } from "./trainingDayOverride8592.golden.mjs";
import {
  TRAINING_DAY_OVERRIDE_FLAG_KEY, addDaysYmd, attachDayOverrides, createDayOverrideRouter, fatigueRuleMarksAhead, isOverrideDate,
  overrideBeatsFatigueRule, overrideOutcome, overrideProgram, overrideWindow, parseOverrideWrite, summarizeOverrideOutcomes,
} from "./trainingDayOverride8592.js";
import { FRESH_FLAG_KEYS } from "./featureStage.js";

const RIDER = rider(0);
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const SESSIONS = ["sprint", "tempo", "threshold", "vo2max", "endurance"];
const ROTATION = { v: 1, rev: 1, passes: [{ session: "sprint" }, { session: "threshold" }, { session: "endurance" }], anchor: { rev: 1, index: 0 } };
const RULE = { team_id: TEAM, rider_id: null, fatigue_threshold: 50, fallback: "rest", recovery_after_stage: false };

function weekRow(riderId, { entry = { session: "tempo", intensity: "normal", slots: [...SESSIONS] }, planKind = null, rotation } = {}) {
  return {
    id: `week-${riderId}`, team_id: TEAM, rider_id: riderId, plan_kind: planKind,
    days: Object.fromEntries(WEEKDAYS.map((day) => [day, structuredClone(entry)])), ...(rotation ? { rotation } : {}),
  };
}

function engineState({ flag = "on", rows = [weekRow(RIDER)], overrides = [{ rider: RIDER, date: DATE1, session: "rest" }], seed = {} } = {}) {
  const state = seedState({ count: 1, noPlan: [0], ...seed, flags: { [TRAINING_DAY_OVERRIDE_FLAG_KEY]: flag, ...(seed.flags ?? {}) } });
  state.training_week_plans.push(...rows);
  state.training_day_overrides = overrides.map((o, i) => ({
    id: `o${i}`, team_id: TEAM, rider_id: o.rider, override_date: o.date, session: o.session, beats_fatigue_rule: o.beatsRule === true, effort: o.effort ?? null,
  }));
  return state;
}

const reportsOn = (state, days = DAYS1, riderId = RIDER) =>
  days.map((day) => state.training_rider_ticks.find((row) => row.rider_id === riderId && row.game_day === day)?.report);

async function runDate(state, fake = createFake(state), { tickDate = DATE1, now } = {}) {
  const out = await sweep(state, fake, { tickDate, ...(now ? { now } : {}) });
  assert.deepEqual(out.filter((r) => r.error), []);
  return fake;
}

const readsOf = (fake, table) => fake.log.filter((entry) => entry.kind === "read" && entry.target === table);

// ── Rene regler ───────────────────────────────────────────────────────────

test("DO-7: kun i morgen til og med om 7 dage kan vælges", () => {
  assert.deepEqual(overrideWindow("2026-11-26"), ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.equal(isOverrideDate("2026-11-26", "2026-11-26"), false); // i dag
  assert.equal(isOverrideDate("2026-11-25", "2026-11-26"), false); // fortiden
  assert.equal(isOverrideDate("2026-12-04", "2026-11-26"), false); // dag 8
  assert.equal(isOverrideDate("2026-12-03", "2026-11-26"), true);
  assert.equal(isOverrideDate("26-11-2026", "2026-11-26"), false);
  assert.deepEqual(parseOverrideWrite({ date: "2026-11-25", riderIds: ["a"], session: "rest" }, { today: "2026-11-26" }),
    { ok: false, status: 400, reason: "invalid_date" });
  assert.equal(parseOverrideWrite({ date: "2026-11-27", riderIds: ["a"], session: "nope" }, { today: "2026-11-26" }).reason, "invalid_session");
  assert.equal(parseOverrideWrite({ date: "2026-11-27", riderIds: [], session: "rest" }, { today: "2026-11-26" }).reason, "invalid_riders");
});

test("Markeringen: løb, binding og skade vinder over valget (DO-2, DO-2b, DO-2c, DO-10a)", () => {
  assert.equal(overrideOutcome({ raced: true }), "race");
  assert.equal(overrideOutcome({ boundRest: true }), "bound_rest");
  assert.equal(overrideOutcome({ injured: true }), "injured");
  assert.equal(overrideOutcome({ unknown: true, raced: true }), "unknown");
  assert.equal(overrideOutcome({ applied: false }), "unavailable");
  assert.equal(overrideOutcome({ fatigueRule: { kind: "fatigue" } }), "fatigue_rule");
  assert.equal(overrideOutcome({}), "trained");
  assert.equal(overrideProgram({ override: { session: "nope" } }), null);
  assert.equal(overrideProgram({ override: { session: "rest" }, previousFocus: "climbing" }).intensity, "rest");
});

test("DO-12: sammendraget siger, hvad der tog valget, og om det kun var nogle felter", () => {
  assert.equal(summarizeOverrideOutcomes([]), null);
  assert.deepEqual(summarizeOverrideOutcomes(["trained", "trained"]), { outcome: "trained", some: false });
  assert.deepEqual(summarizeOverrideOutcomes(["trained", "race", "trained"]), { outcome: "race", some: true });
  assert.deepEqual(summarizeOverrideOutcomes(["fatigue_rule", "fatigue_rule"]), { outcome: "fatigue_rule", some: false });
  assert.deepEqual(summarizeOverrideOutcomes(["fatigue_rule", "race", "race"]), { outcome: "race", some: false });
  assert.deepEqual(summarizeOverrideOutcomes([null, "unavailable"]), { outcome: "unavailable", some: false });
});

test("DO-10: valget går kun forud for grænsen, når det er truffet efter markeringen og kan køres", () => {
  assert.equal(overrideBeatsFatigueRule({ session: "threshold", beatsRule: true }, { focus: "threshold", intensity: "hard" }), true);
  assert.equal(overrideBeatsFatigueRule({ session: "threshold", beatsRule: false }, { focus: "threshold", intensity: "hard" }), false);
  assert.equal(overrideBeatsFatigueRule({ session: "threshold", beatsRule: true }, null), false); // løb eller pas ikke muligt
  assert.equal(overrideBeatsFatigueRule(null, null), false);
});

test("DO-10: grænsens markering for i morgen bygger på aftenens prognose og samme regel som motoren", () => {
  const rules = { forRider: (id) => (id === "r3" ? { threshold: null, fallback: null, recoveryAfterStage: true } : { threshold: 50, fallback: "rest", recoveryAfterStage: false }) };
  const today = { available: true, riders: { r1: { fatigue: 61, raceSlots: [] }, r2: { fatigue: 40, raceSlots: [] }, r3: { fatigue: 20, raceSlots: [2] }, r4: { fatigue: null } } };
  const marks = fatigueRuleMarksAhead({ today, rules });
  assert.deepEqual(Object.fromEntries(marks), { r1: { kind: "fatigue", fallback: "rest" }, r3: { kind: "after_stage", fallback: "recovery" } });
  assert.equal(fatigueRuleMarksAhead({ today, rules: null }).size, 0);
  assert.equal(fatigueRuleMarksAhead({ today: { available: false }, rules }).size, 0);
});

test("Kontakten er en motor-kontakt og læses altid friskt", () => {
  assert.equal(FRESH_FLAG_KEYS.has(TRAINING_DAY_OVERRIDE_FLAG_KEY), true);
});

// ── Motoren ───────────────────────────────────────────────────────────────

test("DO-1: valget erstatter en hviledag i alle felter, og dagen efter kører planen igen", async () => {
  const restDay = { session: "rest", intensity: "rest" };
  const state = engineState({ rows: [weekRow(RIDER, { entry: restDay })], overrides: [{ rider: RIDER, date: DATE1, session: "endurance" }], seed: { secondDate: true } });
  const daysBefore = structuredClone(state.training_week_plans[0].days);
  await runDate(state);
  const first = reportsOn(state);
  assert.equal(first.filter(Boolean).length, 5);
  assert.ok(first.every((r) => r.focus === "endurance" && r.intensity !== "rest"), JSON.stringify(first.map((r) => [r.focus, r.intensity])));
  assert.ok(first.every((r) => r.date_override?.outcome === "trained" && r.date_override.session === "endurance"));
  await runDate(state, createFake(state), { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") });
  const second = reportsOn(state, DAYS2);
  assert.equal(second.filter(Boolean).length, 5);
  assert.ok(second.every((r) => r.intensity === "rest" && !("date_override" in r)));
  assert.deepEqual(state.training_week_plans[0].days, daysBefore); // ugeplanen er urørt (punkt 3)
});

test("DO-2: løbet vinder i sit felt, valget gælder resten, og feltet er markeret", async () => {
  const state = engineState({ seed: { entered: [0], stageRun: true } });
  await runDate(state);
  const r = reportsOn(state);
  assert.equal(r[2].intensity, "race");
  assert.equal(r[2].date_override.outcome, "race");
  for (const i of [0, 1, 3, 4]) {
    assert.equal(r[i].intensity, "rest");
    assert.equal(r[i].date_override.outcome, "trained");
  }
});

test("DO-2b (motor-prøve, #8819 fund 3; #9204): en bundet hviledag i et etapeløb træner dagens valg i alle felter", async () => {
  const state = engineState({ overrides: [{ rider: RIDER, date: DATE1, session: "threshold" }] });
  const stageRace = state.races.find((race) => race.race_type === "stage_race");
  // Hviledag: rytteren er bundet til etapeløbet hele datoen, men løbet har ingen etape på datoen.
  state.race_stage_schedule = state.race_stage_schedule.filter((s) => !(s.race_id === stageRace.id && DAYS1.includes(s.game_day)));
  state.race_entries.push({ id: "entry-stage-race", race_id: stageRace.id, rider_id: RIDER, team_id: TEAM, race_role: "helper" });
  for (const day of DAYS1) state.race_entry_days.push({ race_id: stageRace.id, rider_id: RIDER, team_id: TEAM, season_id: SEASON.id, game_day: day });
  await runDate(state);
  const r = reportsOn(state);
  assert.equal(r.filter(Boolean).length, 5);
  // #9204 (ejer 5/12): en dato uden etape inde i etapeløbet er en almindelig træningsdag, så dagens valg kører.
  assert.ok(r.every((x) => x.intensity !== "rest" && x.focus === "threshold" && x.date_override.outcome === "trained"), JSON.stringify(r.map((x) => [x.intensity, x.focus, x.date_override])));
  assert.ok(r.every((x) => x.bound_race_day === true), "bindingen til loebet er uaendret");
});

test("DO-2c: en skadet rytter hviler; valget er markeret som erstattet af skaden", async () => {
  const state = engineState({ seed: { injured: [0] }, overrides: [{ rider: RIDER, date: DATE1, session: "threshold" }] });
  await runDate(state);
  const r = reportsOn(state);
  assert.ok(r.every((x) => x.date_override.outcome === "injured"));
  assert.ok(r.every((x) => x.focus !== "threshold" || x.status !== "trained"));
});

test("DO-3: rotationen venter på datoen og fortsætter dagen efter med passet, der stod for tur", async () => {
  const state = engineState({
    rows: [weekRow(RIDER, { planKind: "rotation", rotation: ROTATION })],
    seed: { secondDate: true, flags: { training_rotation: "on" } },
  });
  await runDate(state);
  const first = reportsOn(state);
  assert.ok(first.every((r) => r.intensity === "rest" && !("rotation" in r)), JSON.stringify(first));
  await runDate(state, createFake(state), { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") });
  const second = reportsOn(state, DAYS2);
  assert.equal(second[0].rotation?.index, 0);
  assert.equal(second[0].rotation?.advanced, true);
  assert.equal(second[0].focus, "sprint");
});

test("DO-4: på datoen gælder valget i alle felter, uden ugeblokkens lås og kildefelt", async () => {
  const lockEntry = { session: "tempo", intensity: "normal", slots: [...SESSIONS], lockSlot: 4 };
  const state = engineState({
    rows: [weekRow(RIDER, { entry: lockEntry, planKind: "week" })],
    overrides: [{ rider: RIDER, date: DATE1, session: "endurance" }],
    seed: { flags: { training_week_priority: "on" } },
  });
  await runDate(state);
  const r = reportsOn(state);
  assert.ok(r.every((x) => x.focus === "endurance" && !("source_slot" in x)), JSON.stringify(r.map((x) => [x.focus, x.source_slot])));
});

function tiredState({ beatsRule }) {
  const state = engineState({ overrides: [{ rider: RIDER, date: DATE1, session: "threshold", beatsRule }], seed: { flags: { training_fatigue_rules: "on" } } });
  state.rider_condition[0].fatigue = 85;
  state.team_training_rules.push({ ...RULE });
  return state;
}

test("DO-10a: valget truffet før grænsens markering: grænsen bestemmer, og feltet er markeret fatigue_rule", async () => {
  const state = tiredState({ beatsRule: false });
  await runDate(state);
  const r = reportsOn(state);
  assert.ok(r.every((x) => x.intensity === "rest" && x.fatigue_rule && x.date_override.outcome === "fatigue_rule"), JSON.stringify(r.map((x) => [x.intensity, x.date_override])));
  assert.ok(r.every((x) => !("beats_fatigue_rule" in x.date_override)));
});

test("DO-10b: valget truffet efter grænsens markering går forud for grænsen", async () => {
  const state = tiredState({ beatsRule: true });
  await runDate(state);
  const r = reportsOn(state);
  assert.ok(r.every((x) => x.focus === "threshold" && x.intensity !== "rest" && !x.fatigue_rule), JSON.stringify(r.map((x) => [x.focus, x.intensity, x.fatigue_rule])));
  assert.ok(r.every((x) => x.date_override.outcome === "trained" && x.date_override.beats_fatigue_rule === true));
});

test("DO-10b: et løb vinder stadig, også når valget går forud for grænsen", async () => {
  const state = engineState({
    overrides: [{ rider: RIDER, date: DATE1, session: "threshold", beatsRule: true }],
    seed: { entered: [0], stageRun: true, flags: { training_fatigue_rules: "on" } },
  });
  state.rider_condition[0].fatigue = 85;
  state.team_training_rules.push({ ...RULE });
  await runDate(state);
  const r = reportsOn(state);
  assert.equal(r[2].intensity, "race");
  assert.equal(r[2].date_override.outcome, "race");
  assert.ok([0, 1, 3, 4].every((i) => r[i].focus === "threshold" && r[i].date_override.outcome === "trained"), JSON.stringify(r.map((x) => [x.focus, x.intensity])));
});

test("DO-11 (#8819 svar 2): et hold uden program bruger valget på datoen, og dagen efter er det samme som i går", async () => {
  const seed = { secondDate: true, count: 2 };
  const withChoice = engineState({ rows: [], overrides: [{ rider: RIDER, date: DATE1, session: "endurance" }], seed: { ...seed, noPlan: [] } });
  const control = engineState({ rows: [], overrides: [], seed: { ...seed, noPlan: [] } });
  for (const state of [withChoice, control]) {
    assert.equal(state.training_week_plans.length, 0);
    await runDate(state);
    await runDate(state, createFake(state), { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") });
  }
  const first = reportsOn(withChoice);
  assert.ok(first.every((r) => r.focus === "endurance" && r.date_override?.outcome === "trained"), JSON.stringify(first.map((r) => [r.focus, r.date_override])));
  const plan = (state, days, id) => reportsOn(state, days, id).map((r) => [r.focus, r.intensity]);
  assert.deepEqual(plan(withChoice, DAYS2, RIDER), plan(control, DAYS2, RIDER)); // dagen efter: planen som i går
  assert.ok(reportsOn(withChoice, DAYS2).every((r) => !("date_override" in r)));
  assert.deepEqual(plan(withChoice, DAYS1, rider(1)), plan(control, DAYS1, rider(1))); // andre ryttere urørte
  assert.deepEqual(withChoice.training_plans, control.training_plans); // planen ændres aldrig
});

test("DO-8: kontakten off læser aldrig tabellen, også uden program", async () => {
  for (const rows of [[weekRow(RIDER)], []]) {
    const state = engineState({ flag: "off", rows });
    const fake = await runDate(state);
    assert.ok(fake.dayOverrideSwitchReads.length > 0, "kontakten læses");
    assert.equal(readsOf(fake, "training_day_overrides").length, 0);
    assert.ok(reportsOn(state).every((r) => !("date_override" in r)));
  }
});

test("DO-8 golden: kontakten off er bit-identisk med en frossen kopi af merge-basen", async () => {
  const golden = JSON.parse(readFileSync(new URL("./trainingDayOverride8592.golden.json", import.meta.url), "utf8"));
  assert.match(golden.source, /^[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(golden.fingerprints).sort(), Object.keys(GOLDEN_SCENARIOS).sort());
  for (const name of Object.keys(GOLDEN_SCENARIOS)) {
    assert.equal(await goldenFingerprint(name), golden.fingerprints[name], `${name} afviger fra merge-basen`);
  }
});

test("DO-9: motoren læser kun datoens egen dato (et valg fra en anden dato bruges aldrig)", async () => {
  const state = engineState({ overrides: [{ rider: RIDER, date: "2026-11-08", session: "endurance" }] });
  await runDate(state);
  assert.ok(reportsOn(state).every((r) => !("date_override" in r)));
});

// ── Prognosen (I5) ────────────────────────────────────────────────────────

const forecastFor = (extra) => buildTeamFatigueForecast({
  tickDate: DATE1, seasonId: SEASON.id, dateGameDays: DAYS1, riders: [{ id: RIDER, primary_type: "sprinter" }], conditionModelV2: true, ...extra,
})[RIDER];

test("Prognosen: valget for i dag stopper rotationen, vises pr. rytter og bevarer rotationens tur", () => {
  const out = forecastFor({ rotationByRider: new Map([[RIDER, ROTATION]]), dateOverrideByRider: new Map([[RIDER, { session: "rest" }]]) });
  assert.equal(out.dateOverride.session, "rest");
  assert.equal(out.dateOverride.outcome, "trained");
  assert.equal(out.rotationSlots, undefined);
  assert.equal(out.nextRotationIndex, 0); // Codex P2: ugens fremskrivning fortsætter med passet, der stod for tur
});

test("DO-12 (I dag): prognosen siger, når grænsen tager valget, og når valget går forud", () => {
  const tired = new Map([[RIDER, { fatigue: 85, form: 50 }]]);
  const fatigueRules = { forRider: () => ({ threshold: 50, fallback: "rest", recoveryAfterStage: false }) };
  const before = forecastFor({ openingByRider: tired, conditionByRider: tired, fatigueRules, dateOverrideByRider: new Map([[RIDER, { session: "threshold" }]]) });
  const rest = { session: "rest", intensity: "rest" }; // #9173 F3: det, der trænes i stedet
  assert.deepEqual(before.dateOverride, { session: "threshold", outcome: "fatigue_rule", some: false, limitSlots: { 0: rest, 1: rest, 2: rest, 3: rest, 4: rest } });
  const after = forecastFor({ openingByRider: tired, conditionByRider: tired, fatigueRules, dateOverrideByRider: new Map([[RIDER, { session: "threshold", beatsRule: true }]]) });
  assert.deepEqual(after.dateOverride, { session: "threshold", outcome: "trained", some: false, beatsRule: true });
});

test("DO-12 (I dag): et løb i et felt gør valget delvist", () => {
  const out = forecastFor({
    dateOverrideByRider: new Map([[RIDER, { session: "rest" }]]),
    plannedStages: [{ rider_id: RIDER, game_day: DAYS1[2], profile_type: "flat" }],
  });
  assert.deepEqual(out.dateOverride, { session: "rest", outcome: "race", some: true });
});

test("Ugens svar får datoens valg pr. dag og grænsens markering for i morgen", () => {
  const week = { available: true, days: [{ date: "2026-11-26" }, { date: "2026-11-27" }, { date: "2026-11-28" }] };
  attachDayOverrides(week, new Map([["2026-11-27", new Map([["r1", { session: "rest", beatsRule: false }], ["r2", { session: "tempo", beatsRule: true }]])]]),
    { ruleMarks: new Map([["r1", { kind: "fatigue", fallback: "rest" }]]) });
  assert.equal(week.days[0].dayOverrides, undefined);
  assert.deepEqual(week.days[1].dayOverrides, { r1: { session: "rest" }, r2: { session: "tempo", beatsRule: true } });
  assert.deepEqual(week.days[1].fatigueRuleAhead, { r1: { kind: "fatigue", fallback: "rest" } });
  assert.equal(week.days[2].fatigueRuleAhead, undefined);
  const off = { available: true, days: [{ date: "2026-11-26" }, { date: "2026-11-27" }] };
  assert.deepEqual(attachDayOverrides(structuredClone(off), null), off); // kontakten off: uændret
});

// ── Migrationen (DO-13) ───────────────────────────────────────────────────

test("DO-13 (#8819 fund 4): spilleren må kun læse; backend skriver med service-role", () => {
  const sql = readFileSync(new URL("../../database/2026-11-26-8592-training-day-overrides.sql", import.meta.url), "utf8");
  const live = sql.split(/\r?\n/).filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.match(live, /CREATE POLICY training_day_overrides_own_select ON public\.training_day_overrides\s+FOR SELECT TO authenticated/);
  assert.doesNotMatch(live, /CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE|ALL)/);
  assert.match(live, /REVOKE ALL ON TABLE public\.training_day_overrides FROM PUBLIC, anon, authenticated, service_role;/);
  assert.match(live, /GRANT SELECT ON TABLE public\.training_day_overrides TO authenticated;/);
  assert.doesNotMatch(live, /GRANT [^;]*(INSERT|UPDATE|DELETE)[^;]*TO authenticated/);
  assert.match(live, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.training_day_overrides TO service_role;/);
  const declared = JSON.parse(/-- data-api-access: (\{.*\})/.exec(sql)[1]);
  assert.deepEqual(declared.roles, { anon: [], authenticated: ["SELECT"], service_role: ["SELECT", "INSERT", "UPDATE", "DELETE"] });
  assert.match(live, /beats_fatigue_rule\s+boolean NOT NULL DEFAULT false/);
});

// ── Ruterne ───────────────────────────────────────────────────────────────

function fakeSupabase(state) {
  const pick = (row, cols) => {
    if (!cols || cols === "*") return structuredClone(row);
    const out = {};
    for (const part of cols.split(",").map((s) => s.trim())) {
      const alias = /^(\w+):(\w+)->(\w+)$/.exec(part);
      if (alias) out[alias[1]] = structuredClone(row[alias[2]]?.[alias[3]] ?? null);
      else out[part] = structuredClone(row[part]);
    }
    return out;
  };
  const valueAt = (row, col) => {
    const arrow = /^(\w+)->(\w+)$/.exec(col);
    return arrow ? row[arrow[1]]?.[arrow[2]] : row[col];
  };
  function builder(table, op = "select", filters = [], payload = null, options = null, cols = null) {
    const match = (row) => filters.every((f) => f(row));
    const run = () => {
      state[table] ??= [];
      if (op === "delete") { state[table] = state[table].filter((row) => !match(row)); return { data: null, error: null }; }
      if (op === "upsert") {
        const keys = options.onConflict.split(",");
        for (const row of [payload].flat()) {
          const hit = state[table].find((r) => keys.every((k) => r[k] === row[k]));
          if (hit) Object.assign(hit, structuredClone(row)); else state[table].push(structuredClone(row));
        }
        return { data: null, error: null };
      }
      return { data: state[table].filter(match).map((r) => pick(r, cols)), error: null };
    };
    const next = (f) => builder(table, op, [...filters, f], payload, options, cols);
    const obj = {
      select(c) { return builder(table, op === "delete" ? "delete" : "select", filters, payload, options, c ?? null); },
      eq(c, v) { return next((r) => valueAt(r, c) === v); },
      in(c, vs) { return next((r) => vs.includes(valueAt(r, c))); },
      gte(c, v) { return next((r) => valueAt(r, c) >= v); },
      lte(c, v) { return next((r) => valueAt(r, c) <= v); },
      lt(c, v) { return next((r) => valueAt(r, c) < v); },
      not(c, operator, v) { assert.equal(operator, "is"); return next((r) => (valueAt(r, c) ?? null) !== v); },
      order() { return obj; },
      limit() { return obj; },
      range(from, to) {
        return { then(resolve, reject) { const r = run(); return Promise.resolve({ data: r.data?.slice(from, to + 1) ?? null, error: r.error }).then(resolve, reject); } };
      },
      delete() { return builder(table, "delete", filters); },
      upsert(p, o) { return builder(table, "upsert", filters, p, o); },
      async maybeSingle() { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      // Som PostgREST: en select uden .range() giver højst 1000 rækker, uden fejl.
      then(resolve, reject) { const r = run(); return Promise.resolve(op === "select" && r.data ? { ...r, data: r.data.slice(0, 1000) } : r).then(resolve, reject); },
    };
    return obj;
  }
  return { from: (table) => builder(table) };
}

const PROGRAM_DAYS = Object.fromEntries(WEEKDAYS.map((d) => [d, { session: "tempo", intensity: "normal" }]));

function routeState({ flag = "beta", program = true } = {}) {
  return {
    app_config: [{ key: TRAINING_DAY_OVERRIDE_FLAG_KEY, value: flag }],
    riders: ["r1", "r2", "r3"].map((id) => ({ id, team_id: "team-a", is_retired: false })).concat([{ id: "x9", team_id: "team-b", is_retired: false }]),
    training_week_plans: program ? [{ team_id: "team-a", rider_id: "r1", days: PROGRAM_DAYS }] : [],
    training_group_members: [
      { group_id: "g1", team_id: "team-a", rider_id: "r1", follows_group: true },
      { group_id: "g1", team_id: "team-a", rider_id: "r2", follows_group: true },
    ],
    training_day_overrides: [
      { team_id: "team-a", rider_id: "r3", override_date: "2026-11-20", session: "rest" }, // udløbet, datoen er gjort op
      { team_id: "team-a", rider_id: "r2", override_date: "2026-11-25", session: "endurance" }, // i går, datoen er ikke gjort op
      { team_id: "team-b", rider_id: "x9", override_date: "2026-11-20", session: "rest" }, // andet hold
    ],
    training_date_work: [
      { team_id: "team-a", season_id: "s", tick_date: "2026-11-20", status: "complete" },
      { team_id: "team-a", season_id: "s", tick_date: "2026-11-25", status: "partial" },
    ],
    training_rider_ticks: [],
  };
}

async function routeFixture(t, state, { betaTester = true, marks = new Map(), limitedToday = new Set(), now = new Date("2026-11-26T10:00:00Z"), planLock, supabase = fakeSupabase(state) } = {}) {
  const app = express();
  app.use(express.json());
  const asked = [];
  const askedToday = [];
  // #8834 Fable 4: API'et afgør beta på holdets ejer som motoren; ejeren er viewer her.
  state.teams ??= [{ id: "team-a", user_id: "u-a" }];
  state.users ??= [{ id: "u-a", role: "manager", is_beta_tester: betaTester }];
  app.use("/o", createDayOverrideRouter({
    supabase,
    requireAuth: (req, _res, next) => { req.team = { id: "team-a" }; next(); },
    isViewerBetaTester: async () => betaTester,
    clock: () => now,
    fatigueRuleAhead: async () => { asked.push(true); return marks; },
    fatigueRuleToday: async () => { askedToday.push(true); return limitedToday; },
    ...(planLock ? { planLock } : {}),
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const { port } = server.address();
  const call = async (method, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/o`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  call.asked = asked;
  call.askedToday = askedToday;
  return call;
}

const own = (state) => state.training_day_overrides.filter((r) => r.team_id === "team-a");

test("DO-8 (API): kontakten off afviser skrivning, og GET siger enabled:false", async (t) => {
  const state = routeState({ flag: "off" });
  const call = await routeFixture(t, state);
  assert.deepEqual((await call("GET")).body, { enabled: false, overrides: [] });
  const put = await call("PUT", { riderIds: ["r1"], date: "2026-11-27", session: "rest" });
  assert.equal(put.status, 409);
  assert.equal(put.body.error, "feature_disabled");
  assert.equal(state.training_day_overrides.length, 3);
});

test("DO-8 (API): beta er kun for beta-testere", async (t) => {
  const call = await routeFixture(t, routeState({ flag: "beta" }), { betaTester: false });
  assert.equal((await call("PUT", { riderIds: ["r1"], date: "2026-11-27", session: "rest" })).status, 409);
});

test("DO-5b + DO-9: flere ryttere ad gangen; kun gjorte datoer ryddes; et andet holds rytter afvises", async (t) => {
  const state = routeState();
  const call = await routeFixture(t, state);
  const put = await call("PUT", { riderIds: ["r1", "r3"], date: "2026-11-28", session: "rest" });
  assert.equal(put.status, 200);
  assert.deepEqual(own(state).map((r) => [r.rider_id, r.override_date, r.session]).sort(),
    [["r1", "2026-11-28", "rest"], ["r2", "2026-11-25", "endurance"], ["r3", "2026-11-28", "rest"]]);
  assert.equal(state.training_day_overrides.filter((r) => r.team_id === "team-b").length, 1); // andre hold røres ikke
  const foreign = await call("PUT", { riderIds: ["r1", "x9"], date: "2026-11-28", session: "endurance" });
  assert.equal(foreign.status, 403);
  assert.ok(own(state).filter((r) => r.override_date === "2026-11-28").every((r) => r.session === "rest")); // intet skrevet
  // Samme dato igen = rettelse, ikke en ny række.
  await call("PUT", { riderIds: ["r1"], date: "2026-11-28", session: "endurance" });
  assert.equal(own(state).filter((r) => r.override_date === "2026-11-28").length, 2);
  assert.equal(own(state).find((r) => r.rider_id === "r1").session, "endurance");
  const list = await call("GET");
  assert.equal(list.body.enabled, true);
  assert.equal(list.body.window.length, 7);
  assert.equal(list.body.overrides.length, 2);
  assert.equal("programRequired" in list.body, false);
});

test("DO-9 (#8819 fund 2): et valg fra en dato, der ikke er gjort op, bevares; det slettes, når datoen er complete", async (t) => {
  const state = routeState();
  const call = await routeFixture(t, state);
  await call("GET");
  assert.equal(own(state).some((r) => r.override_date === "2026-11-20"), false); // complete: ryddet
  assert.equal(own(state).some((r) => r.override_date === "2026-11-25"), true); // partial: bevaret til genkørslen
  state.training_date_work.find((r) => r.tick_date === "2026-11-25").status = "complete";
  await call("GET");
  assert.equal(own(state).some((r) => r.override_date === "2026-11-25"), false);
  // Ingen række for datoen i training_date_work endnu: bevares (datoen kan stadig afregnes sent).
  state.training_day_overrides.push({ team_id: "team-a", rider_id: "r1", override_date: "2026-11-24", session: "rest" });
  await call("GET");
  assert.equal(own(state).some((r) => r.override_date === "2026-11-24"), true);
});

test("DO-5: en hel gruppe giver én række pr. medlem på skrivetidspunktet", async (t) => {
  const state = routeState();
  const call = await routeFixture(t, state);
  assert.equal((await call("PUT", { groupId: "g1", date: "2026-11-30", session: "recovery" })).status, 200);
  assert.deepEqual(own(state).filter((r) => r.override_date === "2026-11-30").map((r) => r.rider_id).sort(), ["r1", "r2"]);
  state.training_group_members.push({ group_id: "g1", team_id: "team-a", rider_id: "r3", follows_group: true });
  assert.equal(own(state).some((r) => r.rider_id === "r3" && r.override_date === "2026-11-30"), false);
});

test("DO-6: Tilbage til planen sletter valget", async (t) => {
  const state = routeState();
  const call = await routeFixture(t, state);
  await call("PUT", { riderIds: ["r1", "r2"], date: "2026-11-29", session: "rest" });
  const del = await call("DELETE", { riderIds: ["r1"], date: "2026-11-29" });
  assert.equal(del.status, 200);
  assert.deepEqual(own(state).filter((r) => r.override_date === "2026-11-29").map((r) => r.rider_id), ["r2"]);
});

test("DO-7 (API, #9173): fortiden og dag 8 afvises uden skrivning; i dag kan gemmes", async (t) => {
  const state = routeState();
  const call = await routeFixture(t, state);
  for (const date of ["2026-11-25", "2026-12-04"]) {
    const res = await call("PUT", { riderIds: ["r1"], date, session: "rest" });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "invalid_date");
  }
  assert.equal(state.training_day_overrides.length, 3);
  assert.equal((await call("PUT", { riderIds: ["r1"], date: "2026-11-26", session: "rest" })).status, 200);
});

test("DO-11 (#8819 svar 2): et hold uden program kan gemme et valg", async (t) => {
  const state = routeState({ program: false });
  const call = await routeFixture(t, state);
  const res = await call("PUT", { riderIds: ["r1"], date: "2026-11-27", session: "rest" });
  assert.equal(res.status, 200);
  assert.ok(own(state).some((r) => r.rider_id === "r1" && r.override_date === "2026-11-27"));
});

test("DO-10b + DO-10c (API): kun i morgen kan få markeringen, serveren afgør den, og body'en bestemmer intet", async (t) => {
  const state = routeState();
  const call = await routeFixture(t, state, { marks: new Map([["r1", { kind: "fatigue", fallback: "rest" }]]) });
  const tomorrow = await call("PUT", { riderIds: ["r1", "r2"], date: "2026-11-27", session: "threshold", beats_fatigue_rule: true, beatsRule: true });
  assert.equal(tomorrow.status, 200);
  assert.deepEqual(tomorrow.body.beatsRuleRiderIds, ["r1"]);
  const row = (id, date) => own(state).find((r) => r.rider_id === id && r.override_date === date);
  assert.equal(row("r1", "2026-11-27").beats_fatigue_rule, true);
  assert.equal(row("r2", "2026-11-27").beats_fatigue_rule, false); // ingen markering for ham
  assert.equal(call.asked.length, 1);
  const later = await call("PUT", { riderIds: ["r1"], date: "2026-11-29", session: "threshold", beats_fatigue_rule: true });
  assert.equal(later.status, 200);
  assert.equal(row("r1", "2026-11-29").beats_fatigue_rule, false); // længere ude: aldrig
  assert.equal(call.asked.length, 1); // serveren spørger ikke engang
  const list = await call("GET");
  assert.deepEqual(list.body.overrides.find((o) => o.riderId === "r1" && o.date === "2026-11-27"), { riderId: "r1", date: "2026-11-27", session: "threshold", beatsRule: true });
});

test("DO-12 (efter datoen): GET siger, hvordan valgene gik de seneste dage, fra kvitteringerne", async (t) => {
  const state = routeState();
  const tick = (riderId, date, day, stamp) => ({ team_id: "team-a", rider_id: riderId, tick_date: date, game_day: day, report: { intensity: "rest", ...(stamp ? { date_override: stamp } : {}) } });
  state.training_rider_ticks = [
    ...[1, 2, 3, 4, 5].map((d) => tick("r1", "2026-11-25", d, { session: "threshold", outcome: "fatigue_rule" })),
    ...[1, 2, 3, 4, 5].map((d) => tick("r2", "2026-11-24", d, { session: "rest", outcome: d === 3 ? "race" : "trained" })),
    ...[1, 2, 3, 4, 5].map((d) => tick("r3", "2026-11-23", d, { session: "tempo", outcome: "trained", beats_fatigue_rule: true })),
    tick("r1", "2026-11-26", 6, { session: "rest", outcome: "trained" }), // i dag: ikke "efter datoen"
    tick("r2", "2026-11-10", 1, { session: "rest", outcome: "trained" }), // for gammel
    tick("r3", "2026-11-25", 1, null), // uden valg
  ];
  const call = await routeFixture(t, state);
  const { body } = await call("GET");
  assert.deepEqual(body.recent, [
    { date: "2026-11-25", riderId: "r1", session: "threshold", beatsRule: false, outcome: "fatigue_rule", some: false },
    { date: "2026-11-24", riderId: "r2", session: "rest", beatsRule: false, outcome: "race", some: true },
    { date: "2026-11-23", riderId: "r3", session: "tempo", beatsRule: true, outcome: "trained", some: false },
  ]);
});

test("DO-12b (Codex P2 på #8834): over 1000 kvitteringer læses alle sider, og ingen rytters dato splittes", async (t) => {
  const state = routeState();
  const dates = Array.from({ length: 7 }, (_, i) => addDaysYmd("2026-11-26", -(i + 1)));
  const riders = Array.from({ length: 30 }, (_, i) => `s${String(i).padStart(2, "0")}`);
  state.training_rider_ticks = dates.flatMap((date) => riders.flatMap((riderId) => [1, 2, 3, 4, 5].map((field) => ({
    team_id: "team-a", rider_id: riderId, tick_date: date, game_day: field,
    // Den allersidste rytters sidste felt (efter række 1000) bærer løbet.
    report: { date_override: { session: "tempo", outcome: date === dates.at(-1) && riderId === riders.at(-1) && field === 5 ? "race" : "trained" } },
  }))));
  assert.ok(state.training_rider_ticks.length > 1000);
  const call = await routeFixture(t, state);
  const { body } = await call("GET");
  assert.equal(body.recent.length, dates.length * riders.length);
  const last = body.recent.find((e) => e.date === dates.at(-1) && e.riderId === riders.at(-1));
  assert.deepEqual({ outcome: last.outcome, some: last.some }, { outcome: "race", some: true });
  assert.equal(body.recent.filter((e) => e.outcome !== "trained").length, 1);
});

// ── #8834 Fable-punkter 1, 3 og 4 ─────────────────────────────────────────
function stubFlagClient({ flagError = false, flag = "on", tables = {} } = {}) {
  const rowsFor = (name) => (name === "app_config" ? [{ key: TRAINING_DAY_OVERRIDE_FLAG_KEY, value: flag }] : tables[name] ?? []);
  return {
    from(name) {
      const filters = [];
      const q = {
        select() { return q; },
        eq(k, v) { filters.push((r) => r[k] === v); return q; },
        in(k, vs) { filters.push((r) => vs.includes(r[k])); return q; },
        lt(k, v) { filters.push((r) => r[k] < v); return q; },
        delete() { q.deleting = true; return q; },
        order(k) { q.ord = k; return q; },
        limit(n) { q.lim = n; return q; },
        async maybeSingle() {
          if (name === "app_config" && flagError) return { data: null, error: { message: "boom" } };
          return { data: rowsFor(name).filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null };
        },
        then(resolve) {
          let rows = rowsFor(name).filter((r) => filters.every((f) => f(r)));
          if (q.ord) rows = [...rows].sort((a, b) => String(b[q.ord]).localeCompare(String(a[q.ord])));
          if (q.lim) rows = rows.slice(0, q.lim);
          if (q.deleting) { tables[name] = (tables[name] ?? []).filter((r) => !rows.includes(r)); resolve({ data: null, error: null }); return; }
          resolve({ data: rows, error: null });
        },
      };
      return q;
    },
  };
}

test("#8834 Fable 1: motorens kontakt-læsning kaster ved læsefejl (valget tabes aldrig i stilhed)", async () => {
  const { isDayOverrideEnabledForTeam } = await import("./trainingDayOverride8592.js");
  await assert.rejects(() => isDayOverrideEnabledForTeam(stubFlagClient({ flagError: true }), "team-a"), /read failed/);
  assert.equal(await isDayOverrideEnabledForTeam(stubFlagClient({ flag: "on" }), "team-a"), true);
  assert.equal(await isDayOverrideEnabledForTeam(stubFlagClient({ flag: "off" }), "team-a"), false);
});

test("#8834 Fable 3: valg på en dato uden arbejdsrække ryddes, når datoen er ældre end vinduet", async () => {
  const { deleteExpiredOverrides } = await import("./trainingDayOverride8592.js");
  const tables = {
    training_day_overrides: [
      { team_id: "team-a", rider_id: "r1", override_date: "2026-11-10" }, // ingen arbejdsrække, gammel
      { team_id: "team-a", rider_id: "r2", override_date: "2026-11-24" }, // ingen arbejdsrække, inden for vinduet
      { team_id: "team-a", rider_id: "r3", override_date: "2026-11-12" }, // partial, venter
    ],
    training_date_work: [{ team_id: "team-a", tick_date: "2026-11-12", status: "partial" }],
  };
  await deleteExpiredOverrides({ supabase: stubFlagClient({ tables }), teamId: "team-a", today: "2026-11-27" });
  assert.deepEqual(tables.training_day_overrides.map((r) => r.rider_id).sort(), ["r2", "r3"]);
  // Fable-gentjek: står motoren stille (ingen arbejdsrække efter datoen), bevares valget.
  const stalled = {
    training_day_overrides: [{ team_id: "team-a", rider_id: "r1", override_date: "2026-11-10" }],
    training_date_work: [{ team_id: "team-a", tick_date: "2026-11-05", status: "complete" }],
  };
  await deleteExpiredOverrides({ supabase: stubFlagClient({ tables: stalled }), teamId: "team-a", today: "2026-11-27" });
  assert.equal(stalled.training_day_overrides.length, 1);
});

test("#8834 Fable 4: API'et afgør beta på holdets ejer som motoren; fejl = off", async () => {
  const { isDayOverrideEnabledForRequest } = await import("./trainingDayOverride8592.js");
  const tables = { teams: [{ id: "team-a", user_id: "u-a" }], users: [{ id: "u-a", role: "manager", is_beta_tester: true }] };
  const req = { team: { id: "team-a" } };
  assert.equal(await isDayOverrideEnabledForRequest(stubFlagClient({ flag: "beta", tables }), req, async () => false), true);
  tables.users[0].is_beta_tester = false;
  assert.equal(await isDayOverrideEnabledForRequest(stubFlagClient({ flag: "beta", tables }), req, async () => true), false);
  assert.equal(await isDayOverrideEnabledForRequest(stubFlagClient({ flagError: true }), req, async () => true), false);
});

// ── #9173 + #8026: et tryk på "I dag" for en rytter med sit eget ugeprogram ───────────────
// Ejeren 16/12: "A: gælder kun i dag". Trykket gemmes som dagens valg, så det vinder over
// ugeprogrammet i dag, og i morgen følger rytteren programmet igen.

test("#9173: et tryk på I dag gemmes for i dag med sit niveau, trænes i alle fem pas, og i morgen kører programmet igen", async (t) => {
  const saved = routeState({ flag: "on" });
  saved.app_config.push({ key: "training_effort_levels", value: "on" });
  const call = await routeFixture(t, saved, { now: new Date(`${DATE1}T10:00:00Z`) });
  const put = await call("PUT", { riderIds: ["r1"], date: DATE1, session: "sprint", effort: "easy" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const row = own(saved).find((r) => r.rider_id === "r1" && r.override_date === DATE1);
  assert.deepEqual([row.session, row.effort], ["sprint", "easy"]);

  // Motoren får netop den række, API'et gemte. Rytteren har både ugeprogram og et gammelt fast valg.
  const state = engineState({ rows: [weekRow(RIDER, { entry: { session: "tempo", intensity: "normal" } })], overrides: [], seed: { noPlan: [], secondDate: true, flags: { training_effort_levels: "on" } } });
  state.training_day_overrides = [{ ...row, id: "o0", team_id: TEAM, rider_id: RIDER }];
  await runDate(state);
  assert.deepEqual(reportsOn(state).map((r) => [r.focus, r.intensity]), Array(5).fill(["sprint", "easy"]));
  await runDate(state, createFake(state), { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") });
  assert.deepEqual(reportsOn(state, DAYS2).map((r) => [r.focus, r.intensity]), Array(5).fill(["tempo", "normal"]));
});

// Scenarierne ID-1..ID-47: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.

const LEVELS_ON = { training_effort_levels: "on" };
const TODAY = "2026-11-26"; // routeFixture's ur
const plainPlan = (state, days = DAYS1) => reportsOn(state, days).map((r) => [r.focus, r.intensity]);

function todayState({ flag = "on", levels = "on", ...rest } = {}) {
  const state = routeState({ flag, ...rest });
  state.training_day_overrides = [];
  state.app_config.push({ key: "training_effort_levels", value: levels });
  return state;
}
const todayRow = (state, id = "r1", date = TODAY) => own(state).find((r) => r.rider_id === id && r.override_date === date);
const todayChoice = async (call, id = "r1", date = TODAY) => (await call("GET")).body.overrides.find((o) => o.riderId === id && o.date === date);

// ── Kun indsatsen: programmets egne pas på det valgte niveau (ID-3, ID-11c, ID-12b, ID-13) ──

test("#9173 (regel): kun indsats ændrer niveauet på et træningspas og rører aldrig hvile eller aktiv restitution", () => {
  const easy = { session: null, effort: "easy" };
  const onLevel = (previousFocus, previousIntensity, extra = {}) => overrideProgram({ override: easy, previousFocus, previousIntensity, effortLevels: true, ...extra });
  assert.deepEqual(onLevel("sprint", "hard"), { focus: "sprint", intensity: "easy" });
  assert.deepEqual(onLevel("sprint", "rest"), { focus: "sprint", intensity: "rest" });
  assert.deepEqual(onLevel("restitution", "recovery"), { focus: "restitution", intensity: "recovery" });
  assert.equal(onLevel("sprint", "hard", { effortLevels: false }), null); // indsatsen slukket: programmet gælder
  assert.deepEqual(overrideProgram({ override: { session: "sprint", effort: "easy" }, effortLevels: true }), { focus: "sprint", intensity: "easy" });
});

test("#9173 ID-3 (motoren): kun Let beholder programmets egne pas, også hvile, og i morgen er niveauet programmets", async () => {
  const mixed = { session: "sprint", intensity: "hard", slots: ["sprint", "rest", "tempo", "recovery", "endurance"] };
  const seed = { noPlan: [], secondDate: true, flags: LEVELS_ON };
  const control = engineState({ rows: [weekRow(RIDER, { entry: mixed })], overrides: [], seed });
  await runDate(control);
  const state = engineState({ rows: [weekRow(RIDER, { entry: mixed })], overrides: [{ rider: RIDER, date: DATE1, session: "program", effort: "easy" }], seed });
  await runDate(state);
  assert.deepEqual(plainPlan(state).map(([, intensity]) => intensity), ["easy", "rest", "easy", "recovery", "easy"]);
  assert.deepEqual(plainPlan(state).map(([focus]) => focus), plainPlan(control).map(([focus]) => focus));
  assert.ok(reportsOn(state).every((r) => r.date_override?.outcome === "trained" && r.date_override.effort === "easy"));
  const next = { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") };
  await runDate(control, createFake(control), next);
  await runDate(state, createFake(state), next);
  assert.deepEqual(plainPlan(state, DAYS2), plainPlan(control, DAYS2));
});

test("#9173 ID-11 (motoren): kun Let kører rotationens egne pas og rykker den; et valgt pas lader den vente", async () => {
  const rotation = { ...ROTATION, anchor: { rev: 1, index: 1 } }; // A sprint, B threshold, C endurance; B står for tur
  const run = async (override) => {
    const state = engineState({
      rows: [weekRow(RIDER, { planKind: "rotation", rotation })], overrides: override ? [{ rider: RIDER, date: DATE1, ...override }] : [],
      seed: { secondDate: true, flags: { training_rotation: "on", ...LEVELS_ON } },
    });
    await runDate(state);
    await runDate(state, createFake(state), { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") });
    return state;
  };
  const level = await run({ session: "program", effort: "easy" });
  assert.deepEqual(plainPlan(level), [["threshold", "easy"], ["endurance", "easy"], ["sprint", "easy"], ["threshold", "easy"], ["endurance", "easy"]]);
  assert.equal(reportsOn(level, DAYS2)[0].focus, "sprint"); // i morgen er pas 1 A
  assert.notEqual(reportsOn(level, DAYS2)[0].intensity, "easy");
  const chosen = await run({ session: "tempo" });
  assert.ok(plainPlan(chosen).every(([focus]) => focus === "tempo"));
  assert.equal(reportsOn(chosen, DAYS2)[0].focus, "threshold"); // B ventede
});

test("#9173 ID-12b (motoren): kun Let kører ugeblokkens egne pas i samme felter, med låsen stående", async () => {
  const lockEntry = { session: "tempo", intensity: "normal", slots: [...SESSIONS], lockSlot: 4 };
  const run = async (overrides) => {
    const state = engineState({ rows: [weekRow(RIDER, { entry: lockEntry, planKind: "week" })], overrides, seed: { flags: { training_week_priority: "on", ...LEVELS_ON } } });
    await runDate(state);
    return reportsOn(state);
  };
  const control = await run([]);
  const level = await run([{ rider: RIDER, date: DATE1, session: "program", effort: "easy" }]);
  assert.ok(control.every((r) => Number.isInteger(r.source_slot)));
  assert.deepEqual(level.map((r) => [r.focus, r.source_slot, r.intensity]), control.map((r) => [r.focus, r.source_slot, "easy"]));
});

test("#9173 ID-13 (motoren): den gamle ugerytme taber til dagens træning og til dagens indsats", async () => {
  const rhythm = { intensity: "hard" };
  const run = async (override) => {
    const state = engineState({ rows: [weekRow(RIDER, { entry: rhythm })], overrides: [{ rider: RIDER, date: DATE1, ...override }], seed: { noPlan: [], secondDate: true, flags: LEVELS_ON } });
    const focus = state.training_plans[0].focus;
    await runDate(state);
    await runDate(state, createFake(state), { tickDate: DATE2, now: new Date("2026-11-10T19:30:00Z") });
    return { focus, today: plainPlan(state), tomorrow: plainPlan(state, DAYS2) };
  };
  const level = await run({ session: "program", effort: "easy" });
  assert.deepEqual(level.today, Array(5).fill([level.focus, "easy"]));
  assert.deepEqual(level.tomorrow, Array(5).fill([level.focus, "hard"]));
  const chosen = await run({ session: "tempo", effort: "easy" });
  assert.deepEqual(chosen.today, Array(5).fill(["tempo", "easy"]));
  assert.deepEqual(chosen.tomorrow, Array(5).fill([chosen.focus, "hard"]));
});

test("#9173 ID-30 (motoren): kun Hård, valgt efter grænsens markering, kører programmets pas på Hård", async () => {
  const state = engineState({
    rows: [weekRow(RIDER, { entry: { session: "sprint", intensity: "hard" } })],
    overrides: [{ rider: RIDER, date: DATE1, session: "program", effort: "hard", beatsRule: true }], seed: { flags: { training_fatigue_rules: "on", ...LEVELS_ON } },
  });
  state.rider_condition[0].fatigue = 85;
  state.team_training_rules.push({ ...RULE });
  await runDate(state);
  assert.deepEqual(plainPlan(state), Array(5).fill(["sprint", "hard"]));
  assert.ok(reportsOn(state).every((r) => !r.fatigue_rule && r.date_override.outcome === "trained" && r.date_override.beats_fatigue_rule === true));
});

test("#9173 ID-33 (motoren): Træn nu kører dagens valg straks, og den automatiske træning rører det ikke bagefter", async () => {
  for (const [override, expected] of [
    [{ session: "sprint", effort: "easy" }, ["sprint", "easy"]],
    [{ session: "program", effort: "hard" }, ["tempo", "hard"]],
  ]) {
    const make = () => engineState({ rows: [weekRow(RIDER, { entry: { session: "tempo", intensity: "normal" } })], overrides: [{ rider: RIDER, date: DATE1, ...override }], seed: { noPlan: [], flags: LEVELS_ON } });
    const pressed = make();
    await press(pressed, createFake(pressed));
    assert.deepEqual(plainPlan(pressed), Array(5).fill(expected));
    const ticks = structuredClone(pressed.training_rider_ticks);
    await sweep(pressed, createFake(pressed));
    assert.deepEqual(pressed.training_rider_ticks.map((r) => [r.rider_id, r.game_day, r.report.focus, r.report.intensity]), ticks.map((r) => [r.rider_id, r.game_day, r.report.focus, r.report.intensity]));
    const evening = make();
    await runDate(evening);
    assert.deepEqual(plainPlan(evening), plainPlan(pressed));
  }
});

// ── Prognosen siger det samme som motoren (I5) ──

test("#9173 (prognosen): dagens indsats følger med, og kun indsats lader rotationen og dens felter stå", () => {
  const withLevel = (override, extra = {}) => forecastFor({ effortLevels: true, dateOverrideByRider: new Map([[RIDER, override]]), ...extra });
  assert.deepEqual(withLevel({ session: "sprint", effort: "easy" }).dateOverride, { session: "sprint", effort: "easy", outcome: "trained", some: false });
  const rotation = withLevel({ session: null, effort: "easy" }, { rotationByRider: new Map([[RIDER, ROTATION]]) });
  assert.deepEqual(rotation.dateOverride, { session: null, effort: "easy", outcome: "trained", some: false });
  assert.deepEqual(rotation.rotationSlots.map((slot) => [slot.session, slot.intensity]),
    [["sprint", "easy"], ["threshold", "easy"], ["endurance", "easy"], ["sprint", "easy"], ["threshold", "easy"]]);
  assert.equal(rotation.nextRotationIndex, 2);
});

test("#9173 (prognosen): trætheden i aften regnes af dagens valg, ikke af programmet", () => {
  const days = Object.fromEntries(WEEKDAYS.map((d) => [d, { session: "sprint", intensity: "hard" }]));
  const cells = { cellsOn: true, effortLevels: true, riderWeekDaysByRider: new Map([[RIDER, days]]) };
  const plan = forecastFor(cells).fatigue;
  const easy = forecastFor({ ...cells, dateOverrideByRider: new Map([[RIDER, { session: null, effort: "easy" }]]) }).fatigue;
  const same = forecastFor({ ...cells, dateOverrideByRider: new Map([[RIDER, { session: "sprint", effort: "easy" }]]) }).fatigue;
  assert.ok(easy < plan, `${easy} < ${plan}`);
  assert.equal(easy, same);
});

test("#9173 ID-29 (prognosen): grænsen siges, også når et løb tager et felt samme dag", () => {
  const tired = new Map([[RIDER, { fatigue: 85, form: 50 }]]);
  const out = forecastFor({
    openingByRider: tired, conditionByRider: tired, fatigueRules: { forRider: () => ({ threshold: 50, fallback: "rest", recoveryAfterStage: false }) },
    dateOverrideByRider: new Map([[RIDER, { session: "threshold" }]]), plannedStages: [{ rider_id: RIDER, game_day: DAYS1[2], profile_type: "flat" }],
  });
  assert.equal(out.dateOverride.outcome, "race");
  assert.equal(out.dateOverride.limited, true);
  // F3: I dag viser i alle fem pas det, han faktisk træner, altså grænsens pas i de felter, den tog.
  const rest = { session: "rest", intensity: "rest" };
  assert.deepEqual(out.dateOverride.limitSlots, { 0: rest, 1: rest, 3: rest, 4: rest });
});

test("#9173 F3 (prognosen): grænsens lette pas er valgets træning på Let; uden grænse siges intet", () => {
  const tired = new Map([[RIDER, { fatigue: 85, form: 50 }]]);
  const withRule = (fatigueRules, override) => forecastFor({ effortLevels: true, openingByRider: tired, conditionByRider: tired, fatigueRules, dateOverrideByRider: new Map([[RIDER, override]]) }).dateOverride;
  const rule = (fallback) => ({ forRider: () => ({ threshold: 50, fallback, recoveryAfterStage: false }) });
  assert.deepEqual(withRule(rule("light"), { session: "threshold", effort: "hard" }).limitSlots[0], { session: "threshold", intensity: "easy" });
  assert.deepEqual(withRule(rule("recovery"), { session: "threshold", effort: "hard" }).limitSlots[4], { session: "recovery", intensity: "recovery" });
  assert.equal("limitSlots" in withRule(rule("light"), { session: "threshold", effort: "easy" }), false, "Let er let nok: valget kører");
  assert.equal("limitSlots" in withRule(null, { session: "threshold", effort: "hard" }), false);
  assert.equal("limitSlots" in withRule(rule("rest"), { session: "threshold", effort: "hard", beatsRule: true }), false, "valget går forud (DO-10)");
});

test("#9173 F3 (prognosen): uden et valg i dag siges det også, hvilke felter grænsen tager, og med kontakten slukket er svaret som før", () => {
  const tired = new Map([[RIDER, { fatigue: 85, form: 50 }]]);
  const hardWeek = Object.fromEntries(WEEKDAYS.map((d) => [d, { session: "sprint", intensity: "hard" }]));
  const plain = (over = {}) => forecastFor({
    cellsOn: true, effortLevels: true, riderWeekDaysByRider: new Map([[RIDER, hardWeek]]), openingByRider: tired, conditionByRider: tired, dateOverrideByRider: new Map(), ...over,
  });
  const fatigueRules = { forRider: () => ({ threshold: 50, fallback: "rest", recoveryAfterStage: false }) };
  const rest = { session: "rest", intensity: "rest" };
  const limited = plain({ fatigueRules, plannedStages: [{ rider_id: RIDER, game_day: DAYS1[2], profile_type: "flat" }] });
  assert.deepEqual(limited.limitSlots, { 0: rest, 1: rest, 3: rest, 4: rest }, "etapens felt er etapens");
  assert.equal("dateOverride" in limited, false);
  assert.equal("limitSlots" in plain(), false, "uden en grænse siges intet");
  assert.equal("limitSlots" in plain({ fatigueRules, dateOverrideByRider: null }), false, "kontakten er slukket");
  const chosen = plain({ fatigueRules, dateOverrideByRider: new Map([[RIDER, { session: "threshold" }]]) });
  assert.equal("limitSlots" in chosen, false, "med et valg i dag står det ved valget");
});

test("#9173 ID-24 (efter datoen): et løb kørt før valget bærer det gamle valg; linjen siger dagens", async () => {
  const { loadRecentOverrideOutcomes } = await import("./trainingDayOverride8592.js");
  const tick = (game_day, date_override) => ({ team_id: "team-a", rider_id: "r1", season_id: "s", tick_date: "2026-11-25", game_day, date_override, report: { date_override } });
  const state = { training_rider_ticks: [
    tick(1, { session: "sprint", effort: "easy", outcome: "race" }),
    ...[2, 3, 4, 5].map((day) => tick(day, { session: null, effort: "hard", outcome: "trained" })),
  ] };
  assert.deepEqual(await loadRecentOverrideOutcomes({ supabase: fakeSupabase(state), teamId: "team-a", today: TODAY }),
    [{ date: "2026-11-25", riderId: "r1", session: null, effort: "hard", beatsRule: false, outcome: "race", some: true }]);
});

// ── API'et: i dag ──

test("#9173 ID-3 + ID-21 (API): kun indsats gemmes uden et pas, for flere ryttere på én gang", async (t) => {
  const state = todayState();
  const call = await routeFixture(t, state);
  const put = await call("PUT", { riderIds: ["r1", "r2"], date: TODAY, effort: "easy", levelOnly: true });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(own(state).map((r) => [r.rider_id, r.session, r.effort]), [["r1", "program", "easy"], ["r2", "program", "easy"]]);
  assert.deepEqual(await todayChoice(call), { riderId: "r1", date: TODAY, session: null, effort: "easy" });
});

test("#9173 ID-4 + ID-6 (API): træningen huskes hen over Hvile, og et nyt valg erstatter det gamle helt", async (t) => {
  const state = todayState();
  const call = await routeFixture(t, state);
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint", effort: "easy" });
  assert.deepEqual(await todayChoice(call), { riderId: "r1", date: TODAY, session: "sprint", effort: "easy" });
  await call("PUT", { riderIds: ["r1", "r2"], date: TODAY, session: "rest" });
  assert.deepEqual(await todayChoice(call), { riderId: "r1", date: TODAY, session: "rest", trainingBeforeRest: "sprint" });
  assert.deepEqual(await todayChoice(call, "r2"), { riderId: "r2", date: TODAY, session: "rest" });
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" }); // Hvile igen glemmer den ikke
  assert.equal((await todayChoice(call)).trainingBeforeRest, "sprint");
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint", effort: "hard" });
  assert.deepEqual(await todayChoice(call), { riderId: "r1", date: TODAY, session: "sprint", effort: "hard" });
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "recovery", effort: "hard" }); // aktiv restitution har intet niveau
  assert.deepEqual(await todayChoice(call), { riderId: "r1", date: TODAY, session: "recovery" });
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "tempo" });
  assert.deepEqual([todayRow(state).effort, todayRow(state).training_before_rest], [null, null]);
});

test("#9173 ID-4 + ID-6 + ID-21 (API): et tryk på indsatsen beholder dagens træning, og et tryk på træningen beholder dagens indsats", async (t) => {
  const state = todayState();
  const call = await routeFixture(t, state);
  const put = (riderIds, body) => call("PUT", { riderIds, date: TODAY, ...body });
  await put(["r1"], { session: "sprint" });
  await put(["r2"], { session: "tempo" });
  await put(["r2"], { session: "rest" });
  // Én linje for tre ryttere: Sprint, Tempo før Hvile og programmet, alle på Let.
  const all = await put(["r1", "r2", "r3"], { levelOnly: true, effort: "easy" });
  assert.deepEqual(all.body.overrides, [
    { riderId: "r1", date: TODAY, session: "sprint", effort: "easy" },
    { riderId: "r2", date: TODAY, session: "tempo", effort: "easy" },
    { riderId: "r3", date: TODAY, session: null, effort: "easy" },
  ]);
  assert.deepEqual(own(state).map((r) => [r.rider_id, r.session, r.effort]), [["r1", "sprint", "easy"], ["r2", "tempo", "easy"], ["r3", "program", "easy"]]);
  // Let først, så træningen: Let står. null er passets eget niveau.
  await put(["r3"], { session: "threshold" });
  assert.deepEqual(await todayChoice(call, "r3"), { riderId: "r3", date: TODAY, session: "threshold", effort: "easy" });
  await put(["r3"], { session: "threshold", effort: null });
  assert.deepEqual(await todayChoice(call, "r3"), { riderId: "r3", date: TODAY, session: "threshold" });
});

test("#9173 (API): indsats uden et gyldigt niveau, eller for en anden dato end i dag, afvises uden skrivning", async (t) => {
  const state = todayState();
  const call = await routeFixture(t, state);
  for (const body of [
    { date: TODAY, session: "sprint", effort: "max" }, { date: TODAY, levelOnly: true }, { date: TODAY, levelOnly: true, effort: null },
    { date: "2026-11-27", session: "sprint", effort: "easy" }, { date: "2026-11-27", levelOnly: true, effort: "easy" },
  ]) {
    const res = await call("PUT", { riderIds: ["r1"], ...body });
    assert.deepEqual([res.status, res.body.error], [400, "invalid_effort"], JSON.stringify(body));
  }
  assert.equal(own(state).length, 0);
});

test("#9173 (API): er Let, Mellem og Hård slukket, gemmes passet på sit eget niveau, og kun indsats afvises", async (t) => {
  const state = todayState({ levels: "off" });
  const call = await routeFixture(t, state);
  assert.equal((await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint", effort: "easy" })).status, 200);
  assert.equal(todayRow(state).effort, null);
  assert.equal((await call("PUT", { riderIds: ["r1"], date: TODAY, effort: "easy", levelOnly: true })).body.error, "invalid_effort");
  assert.equal(todayRow(state).session, "sprint");
});

test("#9173 ID-8 + ID-18 (API): Tilbage til programmet sletter kun i dag", async (t) => {
  const state = todayState();
  const call = await routeFixture(t, state);
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint" });
  await call("PUT", { riderIds: ["r1"], date: "2026-11-27", session: "rest" });
  const weekBefore = structuredClone(state.training_week_plans);
  assert.equal((await call("DELETE", { riderIds: ["r1"], date: TODAY })).status, 200);
  assert.deepEqual(own(state).map((r) => [r.override_date, r.session]), [["2026-11-27", "rest"]]);
  assert.deepEqual(state.training_week_plans, weekBefore);
});

test("#9173 ID-34 (API): efter Træn nu afvises et valg for i dag og fortrydelsen; i morgen kan stadig gemmes", async (t) => {
  const state = todayState();
  const kinds = [];
  const locked = (kind) => (_req, res) => { kinds.push(kind); res.status(409).json({ error: "train_now_locked" }); };
  const call = await routeFixture(t, state, { planLock: locked });
  for (const method of ["PUT", "DELETE"]) {
    const res = await call(method, { riderIds: ["r1"], date: TODAY, session: "rest" });
    assert.deepEqual([res.status, res.body.error], [409, "train_now_locked"], method);
  }
  assert.equal(own(state).length, 0);
  assert.equal((await call("PUT", { riderIds: ["r1"], date: "2026-11-27", session: "rest" })).status, 200);
  assert.deepEqual(kinds, ["plan", "plan"]); // i morgen spørger ikke låsen
});

test("#9173 ID-35 (API): er dagen gjort op, afvises et valg for i dag; i morgen kan stadig gemmes", async (t) => {
  for (const status of ["complete", "needs_reconciliation"]) {
    const state = todayState();
    state.training_date_work.push({ team_id: "team-a", season_id: "s", tick_date: TODAY, status });
    const call = await routeFixture(t, state);
    for (const method of ["PUT", "DELETE"]) {
      const res = await call(method, { riderIds: ["r1"], date: TODAY, session: "rest" });
      assert.deepEqual([res.status, res.body.error], [409, "train_now_locked"], `${status} ${method}`);
    }
    assert.equal(own(state).length, 0);
    assert.equal((await call("PUT", { riderIds: ["r1"], date: "2026-11-27", session: "rest" })).status, 200);
  }
  // Et løb er kørt og afregnet, men resten af dagen venter (ID-24): valget kan stadig gemmes.
  const open = todayState();
  open.training_date_work.push({ team_id: "team-a", season_id: "s", tick_date: TODAY, status: "partial" });
  assert.equal((await (await routeFixture(t, open))("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" })).status, 200);
});

test("#9173 ID-35 (API): er dagen allerede lukket, røres det gemte valg slet ikke, heller ikke for en stund", async (t) => {
  const state = todayState();
  const base = fakeSupabase(state);
  let writes = 0;
  const counted = { from: (table) => {
    const query = base.from(table);
    return table === "training_day_overrides" ? { ...query, upsert: (...args) => { writes += 1; return query.upsert(...args); } } : query;
  } };
  const call = await routeFixture(t, state, { supabase: counted });
  assert.equal((await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint", effort: "easy" })).status, 200);
  state.training_date_work.push({ team_id: "team-a", season_id: "s", tick_date: TODAY, status: "complete" });
  for (const method of ["PUT", "DELETE"]) assert.equal((await call(method, { riderIds: ["r1"], date: TODAY, session: "rest" })).status, 409, method);
  assert.equal(writes, 1, "kun det første valg er skrevet; intet er skrevet og sat tilbage");
});

test("#9173 ID-39 (API): bliver dagen gjort op, mens der gemmes, siges aldrig Gemt, og det gamle valg står", async (t) => {
  const state = todayState();
  const call = await routeFixture(t, state);
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint", effort: "easy" });
  const before = structuredClone(todayRow(state));
  const settling = todayState();
  settling.training_day_overrides = [structuredClone(before)];
  const base = fakeSupabase(settling);
  let writes = 0;
  const racing = { from: (table) => {
    const query = base.from(table);
    if (table !== "training_day_overrides") return query;
    return { ...query, upsert: (...args) => {
      writes += 1;
      if (writes === 1) settling.training_date_work.push({ team_id: "team-a", season_id: "s", tick_date: TODAY, status: "complete" });
      return query.upsert(...args);
    } };
  } };
  const late = await routeFixture(t, settling, { supabase: racing });
  const res = await late("PUT", { riderIds: ["r1", "r2"], date: TODAY, session: "rest" });
  assert.deepEqual([res.status, res.body.error], [409, "train_now_locked"]);
  assert.deepEqual(own(settling).map((r) => [r.rider_id, r.session, r.effort]), [["r1", "sprint", "easy"]]);
});

test("#9173 ID-35 og ID-39 (API): uden reglen om kl. 24 regnes dagen fra kl. 20 og er lukket fra da af; med den er dagen åben til kl. 24", async (t) => {
  const tap = async (time, midnightFrom) => {
    const state = todayState();
    if (midnightFrom) state.app_config.push({ key: "training_midnight_from", value: midnightFrom });
    const call = await routeFixture(t, state, { now: new Date(`${TODAY}T${time}+01:00`) });
    const res = await call("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" });
    return [res.status, res.body.error, own(state).length];
  };
  assert.deepEqual(await tap("19:59:59"), [200, undefined, 1]);
  assert.deepEqual(await tap("20:00:00"), [409, "train_now_locked", 0]);
  assert.deepEqual(await tap("20:00:00", "2026-11-27"), [409, "train_now_locked", 0], "reglen gælder først fra i morgen");
  assert.deepEqual(await tap("23:59:59", TODAY), [200, undefined, 1]);
});

test("#9173 ID-39 (API): bliver klokken 20, mens der gemmes, siges aldrig Gemt, og valget sættes tilbage", async (t) => {
  const state = todayState();
  const now = new Date(`${TODAY}T19:59:59+01:00`);
  const base = fakeSupabase(state);
  const slow = { from: (table) => {
    const query = base.from(table);
    if (table !== "training_day_overrides") return query;
    return { ...query, upsert: (...args) => { now.setTime(Date.parse(`${TODAY}T20:00:01+01:00`)); return query.upsert(...args); } };
  } };
  const call = await routeFixture(t, state, { supabase: slow, now });
  const res = await call("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" });
  assert.deepEqual([res.status, res.body.error], [409, "train_now_locked"]);
  assert.equal(own(state).length, 0);
});

test("#9173 ID-37 og ID-39 (API): bliver klokken 24, mens der gemmes, siges det, at gårsdagen tælles op, og valget sættes tilbage", async (t) => {
  const state = todayState();
  state.app_config.push({ key: "training_midnight_from", value: TODAY });
  const now = new Date(`${TODAY}T23:59:59+01:00`);
  const midnight = now.getTime() + 1000;
  const base = fakeSupabase(state);
  const slow = { from: (table) => {
    const query = base.from(table);
    if (table !== "training_day_overrides") return query;
    return { ...query, upsert: (...args) => { now.setTime(midnight); return query.upsert(...args); } };
  } };
  const planLock = () => (_req, res, next) => (now.getTime() < midnight ? next() : res.status(409).json({ error: "previous_date_settling" }));
  const call = await routeFixture(t, state, { supabase: slow, now, planLock });
  const res = await call("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" });
  assert.deepEqual([res.status, res.body.error], [409, "previous_date_settling"]);
  assert.equal(own(state).length, 0);
});

test("#9173 ID-30 til ID-32 (API): et valg for i dag går forud for grænsen, når rytterens linje viste den, og fortrydes med valget", async (t) => {
  const state = todayState();
  const limited = new Set();
  const call = await routeFixture(t, state, { limitedToday: limited });
  const beats = () => own(state).filter((r) => r.override_date === TODAY).map((r) => [r.rider_id, r.beats_fatigue_rule]);
  // Grænsen er overskredet, men rytteren har intet valg endnu, så intet er vist på ham (ID-31).
  await call("PUT", { riderIds: ["r1", "r2"], date: TODAY, session: "threshold", beatsRule: true, beats_fatigue_rule: true });
  assert.deepEqual(beats(), [["r1", false], ["r2", false]]);
  assert.equal(call.askedToday.length, 0); // uden et valg at vise linjen på spørges der ikke
  limited.add("r1"); // I dag viser nu linjen på r1
  const again = await call("PUT", { riderIds: ["r1", "r2"], date: TODAY, session: "threshold", effort: "hard" });
  assert.deepEqual(again.body.beatsRuleRiderIds, ["r1"]);
  assert.deepEqual(beats(), [["r1", true], ["r2", false]]);
  limited.clear(); // valget kører nu, så linjen er væk; et nyt valg går stadig forud (ID-32a)
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint" });
  assert.deepEqual(beats(), [["r1", true], ["r2", false]]);
  await call("DELETE", { riderIds: ["r1"], date: TODAY }); // ID-32b: grænsen bestemmer igen
  await call("PUT", { riderIds: ["r1"], date: TODAY, session: "sprint" });
  assert.deepEqual(beats().sort(), [["r1", false], ["r2", false]]);
});

test("#9173 ID-43 (API): er kontakten slukket, gemmes intet for i dag", async (t) => {
  const state = todayState({ flag: "off" });
  const call = await routeFixture(t, state);
  assert.deepEqual((await call("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" })).body, { error: "feature_disabled" });
  assert.equal(own(state).length, 0);
});

test("#9173 (udgivelsen): før kolonnerne findes, kan et valg uden indsats gemmes og læses; med indsats afvises det synligt", async (t) => {
  const state = todayState();
  const old = withoutNewColumns(fakeSupabase(state));
  const call = await routeFixture(t, state, { supabase: old });
  assert.equal((await call("PUT", { riderIds: ["r1"], date: TODAY, session: "rest" })).status, 200);
  assert.deepEqual(await todayChoice(call), { riderId: "r1", date: TODAY, session: "rest" });
  for (const body of [{ session: "sprint", effort: "easy" }, { levelOnly: true, effort: "easy" }]) {
    assert.equal((await call("PUT", { riderIds: ["r1"], date: TODAY, ...body })).status, 500);
  }
  assert.equal(todayRow(state).session, "rest"); // intet er halvt gemt
  const { loadDateOverrides } = await import("./trainingDayOverride8592.js");
  assert.deepEqual([...await loadDateOverrides({ supabase: old, teamId: "team-a", tickDate: TODAY })].map(([id, o]) => [id, o.session]), [["r1", "rest"]]);
});

test("#9173 (motorens læsning): en anden databasefejl end en manglende kolonne kaster stadig, så datoen prøves igen", async () => {
  const { loadDateOverrides } = await import("./trainingDayOverride8592.js");
  const broken = { from: () => ({ select() { return this; }, eq() { return this; }, then: (resolve) => resolve({ data: null, error: { code: "57014", message: "timeout" } }) }) };
  await assert.rejects(() => loadDateOverrides({ supabase: broken, teamId: "team-a", tickDate: TODAY }), /timeout/);
});

/** En database, hvor #9173's migration ikke er kørt endnu: PostgREST svarer 42703 på læsning og PGRST204 på skrivning. */
function withoutNewColumns(supabase) {
  const added = ["effort", "training_before_rest"];
  const failing = (error) => { const q = { eq: () => q, in: () => q, gte: () => q, lte: () => q, lt: () => q, then: (resolve) => resolve({ data: null, error }) }; return q; };
  return { from: (table) => {
    const query = supabase.from(table);
    if (table !== "training_day_overrides") return query;
    return {
      ...query,
      select: (cols) => (added.some((c) => (cols ?? "").includes(c)) ? failing({ code: "42703", message: "column does not exist" }) : query.select(cols)),
      upsert: (rows, options) => ([rows].flat().some((row) => added.some((c) => c in row)) ? failing({ code: "PGRST204", message: "column not found in the schema cache" }) : query.upsert(rows, options)),
    };
  } };
}
