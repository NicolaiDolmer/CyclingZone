// #9173 · Et tryk på I dag hele vejen gennem den rigtige træningsrute: prognosen, som skærmen tegner,
// træthedsgrænsen (ID-30 og ID-31) og låsen efter Træn nu (ID-33 og ID-34). Motoren og databasen er
// #7982-harnesset. Scenarier: docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md.
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";

import {
  DATE1, DAYS1, PRESS_AT, TEAM, USER, createFake, press, rider, seedState,
} from "../lib/trainNowSameResult7982.harness.js";
import { createTrainNowPlanLock } from "../lib/trainNow.js";
import { createTrainingProgramsRouter } from "./trainingPrograms.js";

const RIDER = rider(0);
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

// Harnesset kan ikke PostgREST's join til races. Alle etaper i sættet hører til samme sæson.
const withScheduleJoin = (supabase) => new Proxy(supabase, {
  get(target, key) {
    if (key !== "from") return Reflect.get(target, key);
    return (table) => {
      const query = target.from(table);
      if (table !== "race_stage_schedule") return query;
      const { eq } = query;
      query.eq = (column, value) => (String(column).startsWith("races.") ? query : eq.call(query, column, value));
      return query;
    };
  },
});

/** Rytteren følger sit eget ugeprogram (tempo) og er over holdets træthedsgrænse (hvile). */
async function fixture(t, over = {}, flags = {}) {
  const state = seedState({
    count: 1, noPlan: [0],
    flags: { training_day_override_8592: "on", training_effort_levels: "on", training_train_now_instant: "on", ...flags },
  });
  state.training_day_overrides = [];
  state.training_week_plans.push({
    id: "week", team_id: TEAM, rider_id: RIDER, plan_kind: null,
    days: Object.fromEntries(WEEKDAYS.map((day) => [day, { session: "tempo", intensity: "normal" }])),
  });
  state.rider_condition[0].fatigue = 85;
  state.team_training_rules.push({ team_id: TEAM, rider_id: null, fatigue_threshold: 50, fallback: "rest", recovery_after_stage: false });
  const fake = createFake(state);
  const supabase = withScheduleJoin(fake.supabase);
  const app = express();
  app.use(express.json());
  app.use("/p", createTrainingProgramsRouter({
    supabase, isViewerBetaTester: async () => true, clock: () => PRESS_AT,
    requireAuth: (req, _res, next) => { req.user = { id: USER }; req.team = structuredClone(state.teams[0]); next(); },
    planLock: createTrainNowPlanLock({ supabase, now: () => PRESS_AT }),
    ...over,
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const call = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/p${path}`, {
      method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  const tap = (method, body) => call(method, "/day-overrides", { riderIds: [RIDER], date: DATE1, ...body });
  const forecast = async () => {
    const { body } = await call("GET", "/forecast");
    assert.equal(body.available, true, body.reason);
    return body.riders[RIDER];
  };
  const shown = async () => (await forecast()).dateOverride ?? null;
  const trained = () => DAYS1.map((day) => {
    const { report } = state.training_rider_ticks.find((row) => row.rider_id === RIDER && row.game_day === day);
    return `${report.focus} ${report.intensity}`;
  });
  return { state, fake, tap, forecast, shown, trained };
}

test("#9173 F3: uden et valg i dag siger prognosen, hvilke pas grænsen tager, og det er dem, motoren træner; slukket er svaret som før", async (t) => {
  const { state, fake, forecast, trained } = await fixture(t);
  const { limitSlots } = await forecast();
  assert.deepEqual(limitSlots, Object.fromEntries(DAYS1.map((_, slot) => [slot, { session: "rest", intensity: "rest" }])));
  await press(state, fake);
  assert.deepEqual(trained().map((day) => day.split(" ")[1]), DAYS1.map((_, slot) => limitSlots[slot].intensity));

  const off = await (await fixture(t, {}, { training_day_override_8592: "off" })).forecast();
  assert.equal("limitSlots" in off, false);
});

test("#9173 ID-31 og ID-30: grænsen tager det første tryk, og I dag siger det; trykket efter linjen går forud og trænes", async (t) => {
  const { state, fake, tap, shown, trained } = await fixture(t);
  assert.equal(await shown(), null);
  const first = await tap("PUT", { session: "threshold", effort: "hard" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.beatsRuleRiderIds, []);
  const limited = await shown();
  assert.deepEqual([limited.session, limited.effort, limited.outcome], ["threshold", "hard", "fatigue_rule"]);

  const again = await tap("PUT", { session: "threshold", effort: "hard" });
  assert.deepEqual(again.body.beatsRuleRiderIds, [RIDER]);
  const now = await shown();
  assert.deepEqual([now.outcome, now.beatsRule], ["trained", true]);

  await press(state, fake);
  assert.deepEqual(trained(), Array(5).fill("threshold hard"));
});

test("#9173 ID-34: efter Træn nu afvises et tryk for i dag gennem den rigtige rute, og valget i morgen kan stadig gemmes", async (t) => {
  const { state, fake, tap } = await fixture(t);
  await press(state, fake);
  for (const [method, body] of [["PUT", { session: "sprint" }], ["PUT", { levelOnly: true, effort: "easy" }], ["DELETE", {}]]) {
    const refused = await tap(method, body);
    assert.deepEqual([refused.status, refused.body.error], [409, "train_now_locked"], method);
  }
  assert.deepEqual(state.training_day_overrides, []);
  assert.equal((await tap("PUT", { date: "2026-11-10", session: "sprint" })).status, 200);
  assert.deepEqual(state.training_day_overrides.map((row) => [row.override_date, row.session]), [["2026-11-10", "sprint"]]);
});

test("#9173 ID-37 og ID-34: den rigtige rute spørger nattens vagt og Træn nus lås, og en afvisning ændrer intet", async (t) => {
  const refuse = (error) => (_req, res) => res.status(409).json({ error });
  for (const [error, over] of [
    ["previous_date_settling", { saveGuard: refuse("previous_date_settling") }], // kl. 00.01, mens gårsdagen gøres op
    ["train_now_locked", { planLock: () => refuse("train_now_locked") }],
  ]) {
    const { state, tap } = await fixture(t, over);
    const had = { team_id: TEAM, rider_id: RIDER, override_date: DATE1, session: "sprint", effort: "easy" };
    state.training_day_overrides.push(structuredClone(had));
    for (const [method, body] of [["PUT", { session: "rest" }], ["DELETE", {}]]) {
      const refused = await tap(method, body);
      assert.deepEqual([refused.status, refused.body.error], [409, error], method);
    }
    assert.deepEqual(state.training_day_overrides, [had], error);
  }
});
