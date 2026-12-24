// #9329: GET /api/feature-flags læser det, der ikke afhænger af hinanden, på samme tid. Svaret er det
// samme som før. EXPECTED er reglerne skrevet ud én for én, så prøven ikke gentager koden.
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { createFeatureFlagsRouter, readPlayerFeatureFlags } from "./featureFlagsApi.js";
import { XP_TEST_PARAMS } from "../lib/__fixtures__/developmentXpOffScenarios.js";

const CURVE = "development_curve_b", XP = "development_xp_model", RACE_DATE = "condition_v2_race_date_training_day";
const FATIGUE = "fatigue_now_7801", MARKET = "auto_accept_enabled", MIDNIGHT = "training_midnight_settlement";
const DERIVED = [CURVE, XP, RACE_DATE, FATIGUE, MARKET];
const CHAIN = { training_tick_per_race_day: "on", training_condition_per_date: "on", condition_model_v2: "on" };
const TODAY = "2026-12-24";
const CLOCK = { today: () => TODAY, now: () => Date.parse("2026-12-24T12:00:00Z") };
const CURVE_B_TEST_PARAMS = Object.freeze({
  rate: 10, levelExponent: 2, capExponent: 0.5,
  load: { fromAge: 16, fullAge: 24, floor: 0.5 },
  potentialCeiling: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
});

/** Supabase med et trin pr. opslag: `release()` lader alle opslag, der er i gang, svare på én gang. */
function steppedSupabase(rows, { fail = [] } = {}) {
  const started = [];
  let pending = [];
  const answer = (key, value) => new Promise((resolve) => {
    started.push(key);
    pending.push(() => resolve(fail.includes(key) ? { data: null, error: { message: `boom ${key}` } } : { data: value, error: null }));
  });
  const one = (key) => (Object.hasOwn(rows, key) ? { value: rows[key] } : null);
  return {
    started,
    release() { const now = pending; pending = []; for (const go of now) go(); return now.length; },
    from: () => ({ select: () => ({
      in: (_c, keys) => answer("batch", keys.filter((k) => Object.hasOwn(rows, k)).map((key) => ({ key, value: rows[key] }))),
      eq: (_c, key) => ({ maybeSingle: () => answer(key, one(key)) }),
    }) }),
  };
}

/** Kører kaldet til ende og tæller, hvor mange gange det måtte vente på databasen. */
async function read(rows, { fail, ...options } = {}) {
  const supabase = steppedSupabase(rows, { fail });
  const reports = [];
  let done = false, waits = 0;
  const result = readPlayerFeatureFlags(supabase, {
    ...CLOCK, reportError: (error, context) => reports.push([error.message, context.tags.read]), ...options,
  }).finally(() => { done = true; });
  result.catch(() => {});
  while (!done) {
    await new Promise((resolve) => { setImmediate(resolve); });
    if (!done && supabase.release() > 0) waits += 1;
  }
  return { flags: await result, reports, waits, started: supabase.started };
}

const ON = Object.fromEntries(DERIVED.map((key) => [key, "on"]));
const READY = {
  ...CHAIN, market_commitment_6181: "on", training_midnight_from: TODAY, development_xp_from_date: TODAY,
  development_curve_b_params: CURVE_B_TEST_PARAMS, development_xp_params: XP_TEST_PARAMS,
};

test("alle kombinationer af de fem afledte kontakter og deres forudsætninger giver det rigtige svar", async () => {
  for (let on = 0; on < 32; on += 1) {
    for (let ready = 0; ready < 16; ready += 1) {
      const stage = Object.fromEntries(DERIVED.map((key, i) => [key, on & (1 << i) ? "on" : "off"]));
      const has = [0, 1, 2, 3].map((i) => Boolean(ready & (1 << i)));
      const rows = { ...READY, ...stage };
      if (!has[0]) delete rows.development_curve_b_params;
      if (!has[1]) delete rows.development_xp_from_date;
      if (!has[2]) rows.condition_model_v2 = "off";
      if (!has[3]) rows.market_commitment_6181 = "off";
      const { flags, reports } = await read(rows);
      const expected = {
        [CURVE]: stage[CURVE] === "on" && has[0], [XP]: stage[XP] === "on" && has[1],
        [RACE_DATE]: stage[RACE_DATE] === "on" && has[2], [FATIGUE]: stage[FATIGUE] === "on" && has[2],
        [MARKET]: stage[MARKET] === "on" && has[3], [MIDNIGHT]: true,
      };
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, flags[key]])), expected, JSON.stringify({ stage, has }));
      assert.deepEqual(reports, []);
    }
  }
});

test("én fejlende læsning slukker kun det, der bygger på den, og meldes med samme mærke", async () => {
  const all = (await read({ ...READY, ...ON })).flags;
  for (const key of DERIVED) assert.equal(all[key], true, key);
  for (const [failing, off, tags] of [
    ["market_commitment_6181", [MARKET], ["market_commitment_6181"]],
    ["condition_model_v2", [RACE_DATE, FATIGUE], ["condition_model_v2", "condition_model_v2"]],
    ["training_condition_per_date", [RACE_DATE, FATIGUE], ["condition_model_v2", "condition_model_v2"]],
    ["development_curve_b_params", [CURVE], []],
    ["development_xp_from_date", [XP], []],
    ["development_xp_params", [XP], []],
  ]) {
    const { flags, reports } = await read({ ...READY, ...ON }, { fail: [failing] });
    assert.deepEqual(Object.keys(all).filter((key) => flags[key] !== all[key]).sort(), [...off].sort(), failing);
    assert.deepEqual(reports.map(([, tag]) => tag), tags, failing);
  }
});

test("en fejl i flere læsninger meldes i samme rækkefølge som før", async () => {
  const { reports } = await read({ ...READY, ...ON, training_midnight_from: "ikke en dato" }, { fail: ["market_commitment_6181", "condition_model_v2"] });
  assert.deepEqual(reports.map(([, tag]) => tag), ["condition_model_v2", "condition_model_v2", "training_midnight_from", "market_commitment_6181"]);
});

test("endpointet læser beta-status og kontakterne samtidig efter login-tjekket", async (t) => {
  const order = [];
  const supabase = { from: () => ({ select: () => ({ in: async () => { order.push("kontakter"); return { data: [{ key: "tactics_ready_7864", value: "beta" }], error: null }; } }) }) };
  let sawFlags;
  const flagsStarted = new Promise((resolve) => { sawFlags = resolve; });
  const app = express();
  const clock = { today: t.mock.fn(CLOCK.today), now: CLOCK.now };
  app.use(createFeatureFlagsRouter({
    ...clock,
    supabase: { from: (table) => { sawFlags(); return supabase.from(table); } },
    requireAuth: async (_req, _res, next) => { order.push("login"); await next(); },
    // Svarer først, når kontakterne er i gang. Kørte de efter hinanden, ville kaldet hænge.
    isViewerBetaTester: async () => { await flagsStarted; return true; },
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  await once(server, "listening");
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`, { headers: { authorization: "Bearer x" }, signal: AbortSignal.timeout(5000) });
  assert.equal((await response.json()).flags.tactics_ready_7864, true);
  assert.deepEqual(order, ["login", "kontakter"]);
  assert.ok(clock.today.mock.callCount() > 0, "ruten bruger det ur, den får");
});

test("beta-status bestemmer stadig, hvad en tester ser", async () => {
  const rows = { tactics_ready_7864: "beta" };
  assert.equal((await read(rows, { isBetaTester: Promise.resolve(true) })).flags.tactics_ready_7864, true);
  assert.equal((await read(rows, { isBetaTester: Promise.resolve(false) })).flags.tactics_ready_7864, false);
});

test("fejler beta-status, kastes den fejl, og en samtidig fejl i kontakterne meldes ikke oveni", async () => {
  const reports = [];
  const degraded = [];
  const supabase = steppedSupabase({}, { fail: ["batch"] });
  const result = readPlayerFeatureFlags(supabase, {
    ...CLOCK, isBetaTester: Promise.reject(new Error("beta nede")), reportError: (error) => reports.push(error), onDegraded: () => degraded.push(1),
  });
  supabase.release();
  await assert.rejects(result, /beta nede/);
  assert.deepEqual([reports, degraded], [[], []]);
});

test("de afledte læsninger starter samtidig, og condition_model_v2 læses kun én gang", async () => {
  const { started, waits } = await read({ ...READY, ...ON });
  assert.deepEqual(started.slice(0, 5).sort(), ["batch", "condition_model_v2", "development_curve_b_params", "development_xp_model", "market_commitment_6181"].sort());
  assert.equal(started.filter((key) => key === "condition_model_v2").length, 1);
  assert.equal(waits, 4, "batch og de tre led i condition_model_v2; alt andet ligger samtidig");
});

test("en slukket kontakt koster intet opslag", async () => {
  assert.deepEqual((await read({ ...READY, ...Object.fromEntries(DERIVED.map((key) => [key, "off"])) })).started, ["batch"]);
});
