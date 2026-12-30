// #7884: "Bliv i feltet" i ordre-API'et. Valget gemmes, et loeb uden reglen afviser aldrig resten af
// taktikken, og et angreb fra et bestemt sted vinder altid over valget.
import test from "node:test";
import assert from "node:assert/strict";
import { anyStayInBunch7884, ownLateAttackStages7884, stayInBunch7884Open, takeStayInBunch7884 } from "./stayInBunch7884Api.js";
import { OWN_LATE_ATTACK_7884_ENGINE_READY, ownLateAttack7884OpenForRace, ownLateAttack7884Rule as rule } from "./ownLateAttack7884Flag.js";
import { findStageFlag } from "./stageFlagCatalog.js";
import { FRESH_FLAG_KEYS } from "./featureStage.js";
import { racesStub } from "./__fixtures__/raceStampStub.js";
import { normalizeTeamOrder, validateTeamOrder } from "./raceTeamOrdersApi.js";
import { stayForRoles7884 } from "./stayInBunch7884.js";

const row = (extra = {}) => ({ rider_id: "a", effort: "normal", try_break: false, leadout: false, ...extra });
const body = (...riders) => ({ breakaway_stance: "neutral", riders });
const validate = (order) => validateTeamOrder({ order, stageNumber: 1, stageCount: 1, teamRiderIds: new Set(["a", "b"]) });
const V3 = { id: "r", engine_rules_revision: "s5_profiles_v3", stages_completed: 0, race_type: "stage_race" };
const KEY = "own_late_attack_7884";

test("#7884 kontakten: kun 'on' taender, kun etapeloeb, laeses friskt, staar i kataloget, og laasen er paa", async () => {
  assert.equal(rule.key, KEY);
  for (const v of ["off", "beta", "stop", true, null]) assert.equal(rule.evaluate(v), false);
  assert.equal(findStageFlag(KEY).area, "race-engine");
  assert.ok(FRESH_FLAG_KEYS.has(KEY));
  const readStage = async () => "on";
  const open = (race, engineReady) => ownLateAttack7884OpenForRace({ supabase: racesStub(KEY), race, readStage, engineReady });
  assert.equal(OWN_LATE_ATTACK_7884_ENGINE_READY, false, "motorens del er ikke bygget endnu");
  assert.equal(await ownLateAttack7884OpenForRace({ supabase: null, race: V3, readStage }), false, "laast: ingen opslag");
  assert.equal(await open(V3, true), true);
  assert.equal(await open({ ...V3, race_type: "single" }, true), false, "endagsloeb kommer foerst senere (ejer 29/12)");
  assert.equal(await open({ ...V3, engine_rules_revision: "official_times_v5" }, true), false);
});

test("#7884 valget tages imod uden en etapeplan, kun som ja eller tomt, og standarden gemmes ikke", () => {
  for (const value of [true, null]) assert.deepEqual(validate(body(row({ stay_in_bunch_7884: value }))), { ok: true, errors: [] });
  for (const value of [false, "yes", 1, {}]) assert.deepEqual(validate(body(row({ stay_in_bunch_7884: value }))).errors, ["team_orders_invalid_stay_in_bunch"]);
  assert.equal(normalizeTeamOrder(body(row({ stay_in_bunch_7884: true }))).riders[0].stay_in_bunch_7884, true);
  assert.equal("stay_in_bunch_7884" in normalizeTeamOrder(body(row({ stay_in_bunch_7884: null }))).riders[0], false);
});

test("#7884 et angreb i planen vinder: de to valg gemmes aldrig sammen", () => {
  const plan = [{ task: "stay_sheltered" }, { task: "attack", from: { at: "climb_start", kom_index: 0 } }];
  const [withPlace, without] = normalizeTeamOrder(body(row({ plan, long_attack_route_7884: "f", stay_in_bunch_7884: true }), row({ rider_id: "b", plan: [{ task: "stay_sheltered" }], stay_in_bunch_7884: true }))).riders;
  assert.equal("stay_in_bunch_7884" in withPlace, false);
  const [last10] = normalizeTeamOrder(body(row({ plan: [{ task: "stay_sheltered" }, { task: "attack", from: { at: "final_km" } }], stay_in_bunch_7884: true }))).riders;
  assert.equal("stay_in_bunch_7884" in last10, false, "ogsaa et angreb paa de sidste 10 km");
  assert.equal(without.stay_in_bunch_7884, true);
});

test("#7884 uden reglen i loebet gemmes resten, og svaret siger, hvem valget mangler for", () => {
  const order = body(row({ effort: "save", stay_in_bunch_7884: true }), row({ rider_id: "b", stay_in_bunch_7884: null }), null);
  const closed = takeStayInBunch7884(order, false);
  assert.deepEqual(closed, { order: body(row({ effort: "save" }), row({ rider_id: "b" }), null), omitted: ["a"] });
  assert.equal(order.riders[0].stay_in_bunch_7884, true, "kroppen aendres ikke");
  assert.deepEqual(takeStayInBunch7884(order, true), { order, omitted: [] });
  for (const odd of [undefined, null, "x", { riders: "x" }]) assert.deepEqual(takeStayInBunch7884(odd, false), { order: odd, omitted: [] });
});

test("#7884 valget foelger rollen: det, siden skjuler, gemmes ikke, og resten af ordren er uroert", () => {
  const plan = [{ task: "stay_sheltered" }], stay = (rider_id, extra = {}) => row({ rider_id, stay_in_bunch_7884: true, ...extra });
  const roles = { cap: "captain", hunter: "hunter", free: "helper", busy: "helper", luxury: "luxury_helper" };
  const order = body(stay("cap", { plan }), stay("hunter", { plan }), stay("free"), stay("busy", { plan }), stay("luxury", { plan: [] }), stay("unknown"));
  const next = stayForRoles7884(order, (id) => roles[id]);
  assert.deepEqual(next.riders.filter((r) => r.stay_in_bunch_7884 === true).map((r) => r.rider_id), ["cap", "free", "luxury"]);
  assert.deepEqual(next.riders[1], row({ rider_id: "hunter", plan }));
  assert.equal(order.riders[1].stay_in_bunch_7884, true, "kroppen aendres ikke");
  assert.equal(stayForRoles7884(next, (id) => roles[id]), next);
  for (const odd of [undefined, null, "x", { riders: "x" }, { riders: [null] }]) assert.equal(stayForRoles7884(odd, () => "hunter"), odd);
  assert.deepEqual(validate(stayForRoles7884(body(stay("a", { stay_in_bunch_7884: "yes" })), () => "hunter")).errors, ["team_orders_invalid_stay_in_bunch"], "en ugyldig vaerdi afvises stadig");
});

test("#7884 loebet spoerges kun, naar en rytter har valget, og en opslagsfejl faar gemmet til at fejle", async () => {
  const asked = [];
  const openForRace = async ({ race, strict }) => { asked.push([race.id, strict]); return true; };
  const chosen = body(row({ stay_in_bunch_7884: true }));
  assert.equal(anyStayInBunch7884([body(row()), undefined]), false);
  assert.equal(await stayInBunch7884Open({ supabase: null, race: V3, orders: [body(row())], openForRace }), false);
  assert.deepEqual(asked, []);
  assert.equal(await stayInBunch7884Open({ supabase: null, race: V3, orders: [undefined, chosen], openForRace }), true);
  assert.deepEqual(asked, [["r", true]]);
  const failing = racesStub(KEY, { readError: { code: "57014", message: "timeout" } });
  await assert.rejects(ownLateAttack7884OpenForRace({ supabase: failing, race: V3, strict: true, engineReady: true, readStage: async () => "on" }));
});

test("#7884 etaperne, hvor en rytter kan angribe selv: en sen sidste stigning og ikke maal paa en lang stigning", () => {
  const stage = (stage_number, over = {}) => ({ stage_number, distance_km: 150, profile_type: "hilly", finale_type: "punch", climbs: [{ category: "3", crest_km: 140, length_km: 5 }], ...over });
  assert.deepEqual(ownLateAttackStages7884([
    stage(1),
    stage(2, { climbs: [] }),
    stage(3, { climbs: [{ category: "1", crest_km: 80, length_km: 10 }] }),
    stage(4, { finale_type: "long_climb" }),
    stage(5, { profile_type: "itt_hilly" }),
    stage(6, { climbs: [{ category: "1", crest_km: 60, length_km: 10 }, { category: "2", crest_km: 128, length_km: 3 }] }),
    stage(7, { climbs: [{ category: "2", crest_km: 128, length_km: 3.1 }] }),
  ]), [1, 6]);
  assert.deepEqual(ownLateAttackStages7884(null), []);
});
