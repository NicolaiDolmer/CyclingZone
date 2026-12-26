// #5574: "Hvis kaptajnen er sat" i ordre-API'et. Valget gemmes, overlever alle veje, og et loeb uden
// reglen afviser aldrig resten af taktikken.
import test from "node:test";
import assert from "node:assert/strict";
import { ifCaptainDropped5574Open, takeIfCaptainDropped5574 } from "./ifCaptainDropped5574Api.js";
import { helperIfCaptainDropped5574Rule } from "./helperIfCaptainDropped5574Flag.js";
import { normalizeTeamOrder, validateTeamOrder } from "./raceTeamOrdersApi.js";

const row = (extra = {}) => ({ rider_id: "h1", effort: "normal", try_break: false, leadout: false, ...extra });
const body = (...riders) => ({ breakaway_stance: "neutral", riders });
const validate = (order) => validateTeamOrder({ order, stageNumber: 1, stageCount: 1, teamRiderIds: new Set(["h1", "h2"]) });

test("#5574 valget tages imod uden en etapeplan, og kun med en kendt vaerdi", () => {
  for (const value of ["own_race", null]) assert.deepEqual(validate(body(row({ if_captain_dropped: value }))), { ok: true, errors: [] });
  for (const value of ["wait", true, 1, {}]) assert.deepEqual(validate(body(row({ if_captain_dropped: value }))).errors, ["team_orders_invalid_if_captain_dropped"]);
});

test("#5574 valget gemmes, med og uden plan, og standarden gemmes ikke", () => {
  const plan = [{ task: "shelter_leader" }, { task: "ride_in", from: { at: "dropped" } }];
  const saved = normalizeTeamOrder(body(row({ if_captain_dropped: "own_race" }), row({ rider_id: "h2", plan, if_captain_dropped: "own_race" }))).riders;
  assert.deepEqual(saved.map((r) => r.if_captain_dropped), ["own_race", "own_race"]);
  assert.deepEqual(saved[1].plan, plan);
  for (const value of [null, undefined]) assert.equal("if_captain_dropped" in normalizeTeamOrder(body(row({ if_captain_dropped: value }))).riders[0], false);
});

test("#5574 uden reglen i loebet gemmes resten, og svaret siger, hvem valget mangler for", () => {
  const order = body(row({ effort: "save", if_captain_dropped: "own_race" }), row({ rider_id: "h2", if_captain_dropped: null }), null);
  const closed = takeIfCaptainDropped5574(order, false);
  assert.deepEqual(closed.omitted, ["h1"]);
  assert.deepEqual(closed.order.riders, [row({ effort: "save" }), row({ rider_id: "h2" }), null]);
  assert.equal(order.riders[0].if_captain_dropped, "own_race", "kroppen aendres ikke");
  const open = takeIfCaptainDropped5574(order, true);
  assert.equal(open.order, order);
  assert.deepEqual(open.omitted, []);
  for (const odd of [undefined, null, "x", { riders: "x" }]) assert.deepEqual(takeIfCaptainDropped5574(odd, false), { order: odd, omitted: [] });
});

test("#5574 loebet spoerges kun, naar en rytter har valget, og kun under s5_profiles_v3", async () => {
  const asked = [];
  const openForRace = async ({ race }) => { asked.push(race.id); return true; };
  const v3 = { id: "a", engine_rules_revision: "s5_profiles_v3", stages_completed: 1 };
  const withChoice = body(row({ if_captain_dropped: "own_race" }));
  assert.equal(await ifCaptainDropped5574Open({ supabase: null, race: v3, orders: [body(row())], openForRace }), false);
  assert.equal(await ifCaptainDropped5574Open({ supabase: null, race: { ...v3, engine_rules_revision: "official_times_v5" }, orders: [withChoice], openForRace }), false);
  assert.deepEqual(asked, []);
  assert.equal(await ifCaptainDropped5574Open({ supabase: null, race: v3, orders: [undefined, withChoice], openForRace }), true);
  assert.deepEqual(asked, ["a"]);
});

test("#5574 kan reglen ikke slaas op, naar der gemmes, fejler gemmet: valget udelades aldrig paa en gaetning", async () => {
  const race = { id: "a", engine_rules_revision: "s5_profiles_v3", stages_completed: 1 };
  const failing = { from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: { message: "timeout" } }) }; return q; } };
  await assert.rejects(ifCaptainDropped5574Open({ supabase: failing, race, orders: [body(row({ if_captain_dropped: "own_race" }))] }));
  assert.equal(await helperIfCaptainDropped5574Rule.openForRace({ supabase: failing, race }), false, "naar siden kun laeses: dagens side");
});
