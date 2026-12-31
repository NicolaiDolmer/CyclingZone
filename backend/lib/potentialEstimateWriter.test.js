// #7685: skrivningen af gemte potentiale-skøn. Tallene i PARAMS er syntetiske
// testværdier, ikke kalibreringen (den er privat, hard rule 17).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { knowledgeLevel, planEstimateWrite } from "./potentialEstimate.js";
import { PRIVATE_CONFIG_KEYS, privateConfigHash, validatePrivateConfigValue } from "./privateConfig.ts";
import {
  POTENTIAL_ESTIMATE_PARAMS_KEY, POTENTIAL_ESTIMATES_TABLE, formerRiderKnowledgeSteps, knowledgeForOrigin,
  loadEstimateDevelopmentXp, loadEstimateTeamIds, loadEstimateWriteConfig, loadExpectedTops,
  planTeamEstimates, planTeamEstimatesFromDb, raiseEstimatesToLowest, recordScoutLooks, scoutKnowledgeForWrite, writeTeamEstimates,
} from "./potentialEstimateWriter.js";
import { validateDevelopmentXpParams } from "./developmentXp.ts";
import { expectedTopRating } from "./developmentXpExpectedTop.ts";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { bestRoleForAbilities } from "./riderBestRoleCache.js";
import { ageForSeason } from "./riderSeasonAge.js";
import { completeTargetAssignment, lazyCompleteDueTargetAssignments } from "./scoutTargetMaturation.js";
import { completeDueMissionAssignments } from "./scoutMissionMaturation.js";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";

const PARAMS = Object.freeze({
  salt: "test",
  weights: { shared: 0.6, pair: 0.6, level: 0.53 },
  clip: 2,
  minU: 1,
  words: { sureAtOrBelow: 3, fairAtOrBelow: 6 },
  scout: { maxLooks: 3, defaultTier: 1, uByLooks: [8, 5, 3], tierFactor: [1, 0.9, 0.8, 0.7, 0.6] },
  own: { firstEstimateDates: 5, staffSpeedWeight: 0.5, steps: [{ fromDates: 0, u: 7 }, { fromDates: 12, u: 4 }, { fromDates: 20, u: 2 }] },
});
const NOW = "2026-11-08T13:30:00.000Z";

const client = ({ flag = "on", params = PARAMS, ...tables } = {}) => createFakeSupabase({
  app_config: [{ key: "potential_estimate_writes", value: flag }],
  private_config: params ? [{ key: POTENTIAL_ESTIMATE_PARAMS_KEY, value: params }] : [],
  [POTENTIAL_ESTIMATES_TABLE]: [],
  team_staff: [],
  team_facilities: [],
  scout_actions: [],
  training_rider_ticks: [],
  rider_training_scores: [],
  training_day_runs: [],
  ...tables,
});

const planOne = ({ rider, stored = null, looks = 0, dates = 0, scoutTier = null, trigger, teamId = "t1", staffSpeed = 0 }) => planTeamEstimates({
  teamId,
  riders: [rider],
  storedByRider: new Map(stored ? [[rider.id, stored]] : []),
  looksByRider: new Map([[rider.id, looks]]),
  datesByRider: new Map([[rider.id, dates]]),
  staffSpeed,
  scoutTier,
  trigger,
  params: PARAMS,
  paramsVersion: "v1",
  now: NOW,
});

const foreign = { id: "r1", team_id: "t2", talent_ceiling: 70 };
const own = { id: "r1", team_id: "t1", talent_ceiling: 70 };

// ── Scout-viden ────────────────────────────────────────────────────────────

test("nøglen fra potentialEstimate.js kan læses tilbage til samme vidensniveau", () => {
  // Writeren læser scoutens niveau ud af nøglen. Ændres formatet i lib'en, skal det
  // falde her og ikke tavst gøre alle gemte niveauer ukendte.
  const level = knowledgeLevel({ own: false, looks: 2, bestScoutTier: 4 }, PARAMS);
  const back = scoutKnowledgeForWrite({ stored: { knowledge_key: level.key }, looks: 2, scoutTier: 1, maxLooks: 3 });
  assert.deepEqual(back, { looks: 2, bestScoutTier: 4 });
  assert.equal(knowledgeLevel({ own: false, ...back }, PARAMS).key, level.key);
});

test("et kig bruger holdets nuværende scout", () => {
  assert.deepEqual(scoutKnowledgeForWrite({ looks: 1, scoutTier: 4, freshLook: true, maxLooks: 3 }), { looks: 1, bestScoutTier: 4 });
});

test("et kig med en svagere scout sænker ikke det bedste niveau", () => {
  const stored = { knowledge_key: "s1t5" };
  assert.deepEqual(scoutKnowledgeForWrite({ stored, looks: 2, scoutTier: 2, freshLook: true, maxLooks: 3 }), { looks: 2, bestScoutTier: 5 });
});

test("uden scout er kigget et standardscout-kig", () => {
  assert.deepEqual(scoutKnowledgeForWrite({ looks: 1, scoutTier: null, freshLook: true, maxLooks: 3 }), { looks: 1, bestScoutTier: null });
});

test("uden nyt kig gælder den gemte nøgle, også når holdet har fået en bedre scout", () => {
  assert.deepEqual(scoutKnowledgeForWrite({ stored: { knowledge_key: "s2t2" }, looks: 2, scoutTier: 5, maxLooks: 3 }), { looks: 2, bestScoutTier: 2 });
});

test("flere kig end nøglen kender: den tabte skrivning indhentes", () => {
  assert.deepEqual(scoutKnowledgeForWrite({ stored: { knowledge_key: "s1t2" }, looks: 2, scoutTier: 3, maxLooks: 3 }), { looks: 2, bestScoutTier: 3 });
});

test("kig ud over loftet er ikke en tabt skrivning", () => {
  assert.deepEqual(scoutKnowledgeForWrite({ stored: { knowledge_key: "s3t2" }, looks: 7, scoutTier: 5, maxLooks: 3 }), { looks: 3, bestScoutTier: 2 });
});

test("egen viden der har overhalet kiggene, trækker ikke kiggene ind igen", () => {
  assert.deepEqual(scoutKnowledgeForWrite({ stored: { knowledge_key: "own1" }, looks: 2, scoutTier: 5, maxLooks: 3 }), { looks: 0, bestScoutTier: null });
});

// ── Planlægning ────────────────────────────────────────────────────────────

test("rytter uden talent_ceiling springes over", () => {
  const { rows, counts } = planOne({ rider: { ...own, talent_ceiling: null }, dates: 40, trigger: "sunday" });
  assert.deepEqual(rows, []);
  assert.equal(counts.noCeiling, 1);
});

test("fremmed rytter uden kig får intet skøn; egen rytter under grænsen får dag ét-skønnet (#8855)", () => {
  assert.equal(planOne({ rider: foreign, trigger: "sunday" }).counts.noKnowledge, 1);
  for (const dates of [0, 4]) {
    const { rows, counts } = planOne({ rider: own, dates, trigger: "sunday" });
    assert.equal(counts.noKnowledge, 0);
    assert.equal(rows[0].knowledge_key, `s1t${PARAMS.scout.defaultTier}`);
  }
});

test("#8855: dag ét-skønnet afløses af de egne træninger, når de ved mere, og står ellers stille", () => {
  const first = planOne({ rider: own, dates: 0, trigger: "team_change" }).rows[0];
  const stored = { ...first };
  // Samme viden en søndag senere: tallet står (H2).
  assert.deepEqual(planOne({ rider: own, dates: 3, trigger: "sunday", stored }).rows, []);
  // Over grænsen ved holdet mere end ét kig med standardscouten: nyt niveau.
  const later = planOne({ rider: own, dates: 5, trigger: "sunday", stored }).rows[0];
  assert.equal(later.knowledge_key, "own0");
});

test("egen rytter får sit første skøn ved grænsen", () => {
  const { rows } = planOne({ rider: own, dates: 5, trigger: "sunday" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].write_reason, "sunday");
  assert.equal(rows[0].knowledge_key, "own0");
  assert.equal(rows[0].ceiling_at_write, 70);
  assert.equal(rows[0].team_id, "t1");
});

test("trænerstaben fremskynder viden om egne ryttere", () => {
  assert.equal(planOne({ rider: own, dates: 10, trigger: "sunday" }).rows[0].knowledge_key, "own0");
  assert.equal(planOne({ rider: own, dates: 10, staffSpeed: 1, trigger: "sunday" }).rows[0].knowledge_key, "own1");
});

test("søndag: et kig uden række er en indhentning, ikke en søndagsopdatering", () => {
  const { rows } = planOne({ rider: foreign, looks: 1, scoutTier: 3, trigger: "sunday" });
  assert.equal(rows[0].write_reason, "backfill");
  assert.equal(rows[0].knowledge_key, "s1t3");
});

const storedFor = (args) => planOne(args).rows[0];

test("søndag: en bedre scout flytter ikke tallet på en rytter han aldrig har set (H2)", () => {
  const stored = storedFor({ rider: foreign, looks: 2, scoutTier: 1, trigger: "new_knowledge" });
  const { rows, counts } = planOne({ rider: foreign, stored, looks: 2, scoutTier: 5, trigger: "sunday" });
  assert.deepEqual(rows, []);
  assert.equal(counts.kept, 1);
});

test("søndag: fremmed rytter skrives kun, når loftet har flyttet sig", () => {
  const stored = storedFor({ rider: foreign, looks: 1, scoutTier: 2, trigger: "new_knowledge" });
  assert.equal(planOne({ rider: foreign, stored, looks: 1, scoutTier: 2, trigger: "sunday" }).counts.kept, 1);
  const moved = planOne({ rider: { ...foreign, talent_ceiling: 80 }, stored, looks: 1, scoutTier: 2, trigger: "sunday" }).rows[0];
  assert.equal(moved.ceiling_at_write, 80);
  assert.equal(moved.knowledge_key, stored.knowledge_key);
  assert.equal(moved.previous_value, stored.value);
});

test("søndag: flere afregnede datoer gør skønnet mere sikkert, og mindre viden flytter intet (H3)", () => {
  const stored = storedFor({ rider: own, dates: 12, trigger: "sunday" });
  assert.equal(stored.knowledge_key, "own1");
  assert.equal(planOne({ rider: own, stored, dates: 20, trigger: "sunday" }).rows[0].knowledge_key, "own2");
  assert.equal(planOne({ rider: own, stored, dates: 6, trigger: "sunday" }).counts.kept, 1);
});

test("rytter der forlod holdet, beholder holdets viden og følger loftet", () => {
  const stored = storedFor({ rider: own, dates: 12, trigger: "sunday" });
  const moved = planOne({ rider: { ...foreign, talent_ceiling: 64 }, stored, trigger: "sunday" }).rows[0];
  assert.equal(moved.knowledge_key, stored.knowledge_key);
  assert.equal(moved.ceiling_at_write, 64);
});

test("nyt kig: skrives ved nyt niveau og står stille uden", () => {
  const first = storedFor({ rider: foreign, looks: 1, scoutTier: 3, trigger: "new_knowledge" });
  assert.equal(first.write_reason, "new_knowledge");
  assert.equal(planOne({ rider: foreign, stored: first, looks: 1, scoutTier: 3, trigger: "new_knowledge" }).counts.kept, 1);
  assert.equal(planOne({ rider: foreign, stored: first, looks: 2, scoutTier: 3, trigger: "new_knowledge" }).rows[0].knowledge_key, "s2t3");
});

test("holdskifte: viden fra før skiftet følger med, og egen træning overtager (spec 3.3)", () => {
  const stored = storedFor({ rider: foreign, looks: 2, scoutTier: 3, trigger: "new_knowledge" });
  assert.equal(planOne({ rider: own, stored, looks: 2, scoutTier: 5, dates: 0, trigger: "team_change" }).counts.kept, 1);
  assert.equal(planOne({ rider: own, stored, looks: 2, dates: 25, trigger: "sunday" }).rows[0].knowledge_key, "own2");
});

test("rækken er præcis det planEstimateWrite giver", () => {
  const { rows } = planOne({ rider: foreign, looks: 1, scoutTier: 3, trigger: "new_knowledge" });
  const plan = planEstimateWrite({
    stored: null, truePot: 70, riderId: "r1", teamId: "t1",
    knowledge: { own: false, trainingDates: 0, staffSpeed: 0, looks: 1, bestScoutTier: 3 },
    trigger: "new_knowledge", paramsVersion: "v1", now: NOW,
  }, PARAMS);
  assert.deepEqual(rows[0], plan.row);
});

// ── Kalibreringen ──────────────────────────────────────────────────────────

test("private_config-nøglen validerer med validateParams og er privat", () => {
  const spec = PRIVATE_CONFIG_KEYS.potential_estimate_params;
  assert.equal(spec.private, true);
  assert.equal(validatePrivateConfigValue(spec.parse, PARAMS).ok, true);
  assert.equal(validatePrivateConfigValue(spec.parse, { ...PARAMS, minU: 0 }).ok, false);
  assert.equal(validatePrivateConfigValue(spec.parse, "x").ok, false);
});

test("konfigurationen: flag slukket, kalibrering mangler eller er ugyldig = ingen skrivning", async () => {
  assert.deepEqual(await loadEstimateWriteConfig(client({ flag: "off" })), { enabled: false, reason: "flag_off" });
  assert.deepEqual(await loadEstimateWriteConfig(client({ params: null })), { enabled: false, reason: "params_missing" });
  const warned = [];
  const original = console.warn;
  console.warn = (msg) => warned.push(msg);
  try {
    assert.deepEqual(await loadEstimateWriteConfig(client({ params: { salt: "x" } })), { enabled: false, reason: "params_missing" });
  } finally {
    console.warn = original;
  }
  assert.equal(warned.some((msg) => msg.includes("0.6")), false, "advarslen må ikke indeholde værdier");
});

test("konfigurationen: versionen er en hash, ikke tallene", async () => {
  const config = await loadEstimateWriteConfig(client());
  assert.equal(config.enabled, true);
  assert.equal(config.paramsVersion, privateConfigHash(PARAMS));
});

test("kun menneskehold får skøn", async () => {
  const sb = client({ teams: [{ id: "t1", is_ai: false, is_bank: false }, { id: "t2", is_ai: true, is_bank: false }, { id: "t3", is_ai: false, is_bank: true }] });
  assert.deepEqual(await loadEstimateTeamIds(sb), ["t1"]);
});

// ── recordScoutLooks ───────────────────────────────────────────────────────

const lookState = () => ({
  riders: [{ id: "r1", team_id: "t2", talent_ceiling: 70, is_retired: false }],
  scout_actions: [{ id: "a1", team_id: "t1", rider_id: "r1" }],
  team_staff: [{ team_id: "t1", role: "scouting", status: "active", tier: 2 }, { team_id: "t1", role: "scouting", status: "active", tier: 4 }, { team_id: "t1", role: "training", status: "active", tier: 5 }],
});

test("kig med flaget slukket læser ingen rytter og skriver intet", async () => {
  const sb = client({ ...lookState(), flag: "off" });
  const tables = [];
  const from = sb.from;
  sb.from = (table) => { tables.push(table); return from(table); };
  assert.deepEqual(await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) }), { skipped: "flag_off" });
  assert.deepEqual([...new Set(tables)], ["app_config"]);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("kig uden kalibrering skriver intet", async () => {
  const sb = client({ ...lookState(), params: null });
  assert.deepEqual(await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) }), { skipped: "params_missing" });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("kig skriver skønnet med holdets bedste aktive scout, og gentagelse står stille", async () => {
  const sb = client(lookState());
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  const [row] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  assert.equal(row.knowledge_key, "s1t4");
  assert.equal(row.write_reason, "new_knowledge");
  assert.equal(row.params_version, privateConfigHash(PARAMS));

  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date("2026-11-09T10:00:00.000Z") });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 1);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].computed_at, NOW);
});

test("#3854 A2: kigget bruger niveauet hos spejderen, der lavede det, ikke holdets bedste", async () => {
  const sb = client(lookState());
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW), scoutTier: 2 });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].knowledge_key, "s1t2");
});

test("kig på rytter uden talent_ceiling skriver intet", async () => {
  const state = lookState();
  state.riders[0].talent_ceiling = null;
  const sb = client(state);
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("pensioneret rytter skrives ikke", async () => {
  const state = lookState();
  state.riders[0].is_retired = true;
  const sb = client(state);
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("en fejl i skrivningen kaster aldrig: kigget er allerede betalt", async () => {
  const sb = createFakeSupabase({
    app_config: [{ key: "potential_estimate_writes", value: "on" }],
    private_config: [{ key: POTENTIAL_ESTIMATE_PARAMS_KEY, value: PARAMS }],
    ...lookState(),
  }, { errors: { [POTENTIAL_ESTIMATES_TABLE]: { upsert: "boom" } } });
  const original = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) }), { failed: true });
  } finally {
    console.error = original;
  }
});

// ── To skrivninger om samme par ────────────────────────────────────────────

const CONFIG = { params: PARAMS, paramsVersion: "v1" };
const FOREIGN_RIDER = { id: "r1", team_id: "t2", talent_ceiling: 70, is_retired: false };
const storedRow = (knowledgeKey, overrides = {}) => ({
  rider_id: "r1", team_id: "t1", value: 66, certainty: "unsure", uncertainty: 5.6, knowledge_key: knowledgeKey,
  ceiling_at_write: 70, params_version: "v1", write_reason: "new_knowledge",
  previous_value: null, previous_certainty: null, changed_at: null, computed_at: "2026-11-01T10:00:00.000Z", ...overrides,
});

// Lader en anden skrivning lande lige før denne kørsels første skrivning.
function beforeFirstWrite(sb, action, otherWrite) {
  const from = sb.from;
  let done = false;
  sb.from = (table) => {
    const api = from(table);
    if (table !== POTENTIAL_ESTIMATES_TABLE) return api;
    return { ...api, [action]: (...args) => {
      if (!done) { done = true; otherWrite(); }
      return api[action](...args);
    } };
  };
}

const twoLooks = () => [{ id: "a1", team_id: "t1", rider_id: "r1" }, { id: "a2", team_id: "t1", rider_id: "r1" }];
const writeLook = (sb) => writeTeamEstimates({
  supabase: sb, teamId: "t1", riders: [FOREIGN_RIDER], trigger: "new_knowledge", config: CONFIG, now: new Date(NOW),
});

test("en stærkere viden, der lander undervejs, overskrives ikke", async () => {
  const sb = client({ ...lookState(), scout_actions: twoLooks(), [POTENTIAL_ESTIMATES_TABLE]: [storedRow("s1t4")] });
  beforeFirstWrite(sb, "update", () => Object.assign(sb.state[POTENTIAL_ESTIMATES_TABLE][0], { knowledge_key: "s3t4", uncertainty: 2.1, value: 71 }));
  const counts = await writeLook(sb);
  const [row] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  assert.equal(row.knowledge_key, "s3t4");
  assert.equal(row.value, 71);
  assert.equal(row.previous_value, null);
  assert.equal(counts.written, 0);
  assert.equal(counts.kept, 1);
});

test("et kig, der taber kapløbet, læses igen og skrives oven på den nye række", async () => {
  const sb = client({ ...lookState(), scout_actions: twoLooks(), [POTENTIAL_ESTIMATES_TABLE]: [storedRow("s1t4")] });
  beforeFirstWrite(sb, "update", () => Object.assign(sb.state[POTENTIAL_ESTIMATES_TABLE][0], { ceiling_at_write: 69 }));
  const counts = await writeLook(sb);
  const [row] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  assert.equal(row.knowledge_key, "s2t4");
  assert.equal(row.ceiling_at_write, 70);
  assert.equal(counts.written, 1);
});

test("to første skrivninger: den første række står, og taberen læser den igen", async () => {
  const sb = client(lookState());
  beforeFirstWrite(sb, "upsert", () => sb.state[POTENTIAL_ESTIMATES_TABLE].push(storedRow("s2t4", { uncertainty: 3.5 })));
  const counts = await writeLook(sb);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 1);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].knowledge_key, "s2t4");
  assert.equal(counts.written, 0);
  assert.equal(counts.kept, 1);
});

// ── De tre steder der indsætter scout_actions ──────────────────────────────

test("target: lazy-stien skriver skønnet med det injicerede ur", async () => {
  const sb = client({
    ...lookState(),
    scout_actions: [],
    scout_assignments: [{
      id: "as1", team_id: "t1", rider_id: "r1", kind: "target", status: "active", target_level: 1, season_id: null,
      created_at: "2026-11-01T00:00:00.000Z",
    }],
  });
  const result = await lazyCompleteDueTargetAssignments({ supabase: sb, teamId: "t1", now: new Date(NOW), notify: async () => {} });
  assert.equal(result.completed, 1);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].computed_at, NOW);
});

test("target: sweep-stien skriver skønnet med det injicerede ur", async () => {
  const sb = client({ ...lookState(), scout_actions: [], scout_assignments: [{ id: "as1", status: "active" }] });
  const assignment = { id: "as1", team_id: "t1", rider_id: "r1", target_level: 1, season_id: null };
  await completeTargetAssignment({ supabase: sb, assignment, notify: async () => {}, now: new Date(NOW) });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].computed_at, NOW);
  assert.equal(sb.state.scout_assignments[0].completed_at, NOW);
});

test("target: et fuldført kig skriver skønnet, flere niveauer i ét hug giver én række", async () => {
  const sb = client({ ...lookState(), scout_actions: [], scout_assignments: [{ id: "as1", status: "active" }] });
  const assignment = { id: "as1", team_id: "t1", rider_id: "r1", target_level: 2, season_id: null };
  await completeTargetAssignment({ supabase: sb, assignment, notify: async () => {}, now: new Date(NOW) });
  assert.equal(sb.state.scout_actions.length, 2);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 1);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].knowledge_key, "s2t4");
});

test("target: uden nyt kig skrives intet", async () => {
  const sb = client({ ...lookState(), scout_assignments: [{ id: "as1", status: "active" }] });
  const assignment = { id: "as1", team_id: "t1", rider_id: "r1", target_level: 1, season_id: null };
  await completeTargetAssignment({ supabase: sb, assignment, notify: async () => {}, now: new Date(NOW) });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("mission: hele shortlisten får et skøn", async () => {
  const candidates = ["r1", "r2", "r3"].map((id) => ({
    id, potentiale: 4, divisionId: "div-1", country: "DK", age: 22, isNmEligible: true, primaryType: null, ownerTeamId: null,
  }));
  const sb = client({
    ...lookState(),
    scout_actions: [],
    riders: candidates.map(({ id }) => ({ id, team_id: null, talent_ceiling: 70, is_retired: false })),
    seasons: [{ id: "s1", number: 5, status: "active" }],
    scout_assignments: [{
      id: "m1", team_id: "t1", kind: "mission", status: "active", season_id: "s1",
      created_at: "2026-11-01T00:00:00.000Z", mission_criteria: { scope: "division", value: "div-1" },
    }],
  });
  await completeDueMissionAssignments({
    supabase: sb,
    now: new Date(NOW),
    loadCandidates: async () => candidates,
    getScout: async () => ({ overall: 60, roleSkills: { evaluation: 60, reach: 60 } }),
    loadAlreadyScoutedRiderIds: async () => new Set(),
    notify: async () => {},
    hydrateVisibility: async (_sb, list) => list,
  });
  const shortlisted = sb.state.scout_actions.map((a) => a.rider_id).sort();
  assert.ok(shortlisted.length > 0, "testen skal ramme en shortlist");
  assert.deepEqual(sb.state[POTENTIAL_ESTIMATES_TABLE].map((r) => r.rider_id).sort(), shortlisted);
});

// ── XP-modellen: det sande tal er forventet topniveau (#7684) ─────────────
// Syntetiske XP-tal, ikke kalibreringen (privat, hard rule 17).

const XP_RAW = Object.freeze({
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
const XP = validateDevelopmentXpParams(XP_RAW);
const TODAY = "2026-11-08"; // NOW i dansk tid
const XP_ABILITIES = Object.fromEntries(VISIBLE_ABILITIES.map((a) => [a, 45]));
const XP_RIDER = { id: "r1", team_id: "t2", talent_ceiling: null, is_retired: false, potentiale: 5, birthdate: "2006-03-01", primary_type: "climber", secondary_type: "puncheur" };
const XP_SEASON = 1; // sæson-alder 20 for XP_RIDER
const xpTruth = () => expectedTopRating({
  id: "r1", abilities: XP_ABILITIES, age: ageForSeason(XP_RIDER.birthdate, XP_SEASON),
  potentiale: XP_RIDER.potentiale, primaryType: XP_RIDER.primary_type, secondaryType: XP_RIDER.secondary_type,
}, XP);

const xpClient = ({ xpFlag = "on", fromDate = TODAY, xpParams = XP_RAW, seasons = [{ id: "s1", number: XP_SEASON, status: "active" }], ...rest } = {}) => client({
  app_config: [
    { key: "potential_estimate_writes", value: "on" },
    ...(xpFlag == null ? [] : [{ key: "development_xp_model", value: xpFlag }]),
    ...(fromDate == null ? [] : [{ key: "development_xp_from_date", value: fromDate }]),
  ],
  private_config: [
    { key: POTENTIAL_ESTIMATE_PARAMS_KEY, value: PARAMS },
    ...(xpParams == null ? [] : [{ key: "development_xp_params", value: xpParams }]),
  ],
  riders: [XP_RIDER],
  rider_derived_abilities: [{ rider_id: "r1", ...XP_ABILITIES }],
  seasons,
  scout_actions: [{ id: "a1", team_id: "t1", rider_id: "r1" }],
  team_staff: [{ team_id: "t1", role: "scouting", status: "active", tier: 4 }],
  ...rest,
});

const quiet = async (fn) => {
  const warned = [];
  const original = console.warn;
  console.warn = (msg) => warned.push(String(msg));
  try { return { result: await fn(), warned }; } finally { console.warn = original; }
};

test("XP: syntetiske params er gyldige, og det sande tal ligger over nuværende rating", () => {
  assert.ok(XP);
  const now = bestRoleForAbilities(XP_ABILITIES, { primaryType: "climber", secondaryType: "puncheur" }).best_role_rating;
  assert.ok(xpTruth() > now);
});

test("XP: kun on, på eller efter startdatoen og med gyldige params gælder for datoen", async () => {
  const at = { now: new Date(NOW) };
  assert.ok(await loadEstimateDevelopmentXp(xpClient(), at));
  for (const [label, sb] of [
    ["slukket", xpClient({ xpFlag: "off" })],
    ["beta", xpClient({ xpFlag: "beta" })],
    ["ingen kontakt", xpClient({ xpFlag: null })],
    ["ingen startdato", xpClient({ fromDate: null })],
    ["startdato i morgen", xpClient({ fromDate: "2026-11-09" })],
    ["ingen params", xpClient({ xpParams: null })],
    ["ugyldige params", xpClient({ xpParams: { ...XP_RAW, offFocusShare: 2 } })],
  ]) {
    const { result, warned } = await quiet(() => loadEstimateDevelopmentXp(sb, at));
    assert.equal(result, null, label);
    assert.equal(warned.some((msg) => msg.includes("0.1") || msg.includes("90")), false, `${label}: advarslen må ikke indeholde tal`);
  }
});

test("XP slukket: konfigurationen er præcis som før", async () => {
  const { result } = await quiet(() => loadEstimateWriteConfig(xpClient({ xpFlag: "off" }), { now: new Date(NOW) }));
  assert.deepEqual(result, { enabled: true, params: PARAMS, paramsVersion: privateConfigHash(PARAMS) });
});

test("XP tændt: konfigurationen bærer XP-params", async () => {
  const config = await loadEstimateWriteConfig(xpClient(), { now: new Date(NOW) });
  assert.equal(config.enabled, true);
  assert.deepEqual(config.developmentXp, XP);
});

test("#9322 en manglende, ukendt eller ulæselig XP-talfil lader skønnet stå og alarmerer", async () => {
  const initial = xpClient();
  const look = (supabase) => recordScoutLooks({ supabase, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  await look(initial);
  const stored = initial.state[POTENTIAL_ESTIMATES_TABLE];
  assert.equal(stored.length, 1);
  for (const [label, xpParams] of [
    ["missing", null], ["unknown field", { ...XP_RAW, inventedField: true }],
    ["unknown curve field", { ...XP_RAW, potentialXp: XP_RAW.potentialXp.map((point) => ({ ...point, inventedField: 7 })) }],
    ["unreadable", XP_RAW],
  ]) {
    for (const estimates of [[], stored]) {
      const db = xpClient({
        xpParams, riders: [{ ...XP_RIDER, talent_ceiling: 67 }],
        [POTENTIAL_ESTIMATES_TABLE]: structuredClone(estimates),
      });
      const supabase = label !== "unreadable" ? db : {
        ...db,
        from(table) {
          if (table !== "private_config") return db.from(table);
          const query = db.from(table).select("value");
          return { select: () => ({ eq: (column, key) => key === "development_xp_params"
            ? { maybeSingle: async () => ({ error: { message: "synthetic private detail" } }) }
            : query.eq(column, key) }) };
        },
      };
      db.state.scout_actions.push({ id: "a2", team_id: "t1", rider_id: "r1" });
      const { result, warned } = await quiet(() => look(supabase));
      assert.deepEqual(result, { skipped: "xp_config_unavailable" }, label);
      assert.deepEqual(db.state[POTENTIAL_ESTIMATES_TABLE], estimates, label);
      assert.equal(warned.length, 1, label);
      assert.match(warned[0], /skipping estimate writes/);
      assert.doesNotMatch(warned[0], /synthetic private detail|inventedField/);
    }
  }
});

test("plan: det sande tal pr. rytter afløser talent_ceiling, og uden tal springes rytteren over", () => {
  const base = { teamId: "t1", storedByRider: new Map(), looksByRider: new Map([["r1", 1]]), datesByRider: new Map(), scoutTier: 3, trigger: "new_knowledge", params: PARAMS, paramsVersion: "v1", now: NOW };
  const withTruth = planTeamEstimates({ ...base, riders: [{ ...foreign, talent_ceiling: null }], truthByRider: new Map([["r1", 74]]) });
  assert.equal(withTruth.rows[0].ceiling_at_write, 74);
  const ignoresCeiling = planTeamEstimates({ ...base, riders: [foreign], truthByRider: new Map([["r1", 74]]) });
  assert.equal(ignoresCeiling.rows[0].ceiling_at_write, 74);
  const noTruth = planTeamEstimates({ ...base, riders: [foreign], truthByRider: new Map([["r1", null]]) });
  assert.deepEqual(noTruth.rows, []);
  assert.equal(noTruth.counts.noCeiling, 1);
});

test("XP tændt: et kig skriver skønnet over forventet topniveau, også uden talent_ceiling", async () => {
  const sb = xpClient();
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  const [{ id: _fakeId, ...row }] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  assert.equal(row.ceiling_at_write, xpTruth());
  const plan = planEstimateWrite({
    stored: null, truePot: xpTruth(), riderId: "r1", teamId: "t1",
    knowledge: { own: false, trainingDates: 0, staffSpeed: 0, looks: 1, bestScoutTier: 4 },
    trigger: "new_knowledge", paramsVersion: privateConfigHash(PARAMS), now: NOW,
  }, PARAMS);
  assert.deepEqual(row, plan.row);
});

test("XP tændt uden aktiv sæson eller evner: intet gættet skøn", async () => {
  const noSeason = xpClient({ seasons: [] });
  await recordScoutLooks({ supabase: noSeason, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  assert.equal(noSeason.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
  const noAbilities = xpClient({ rider_derived_abilities: [] });
  await recordScoutLooks({ supabase: noAbilities, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  assert.equal(noAbilities.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("XP tændt med lutter NULL-evner: intet opdigtet skøn gemmes (Codex-fund PR #8044)", async () => {
  const nulls = Object.fromEntries(VISIBLE_ABILITIES.map((a) => [a, null]));
  const sb = xpClient({ rider_derived_abilities: [{ rider_id: "r1", ...nulls }] });
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
});

test("XP tændt med delvist NULL: skønnet bygger kun på de rigtige evner", async () => {
  const missing = VISIBLE_ABILITIES.filter((_, i) => i % 3 === 0);
  const present = Object.fromEntries(VISIBLE_ABILITIES.filter((a) => !missing.includes(a)).map((a) => [a, 45]));
  const sb = xpClient({ rider_derived_abilities: [{ rider_id: "r1", ...present, ...Object.fromEntries(missing.map((a) => [a, null])) }] });
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  const [row] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  const expected = expectedTopRating({
    id: "r1", abilities: present, age: ageForSeason(XP_RIDER.birthdate, XP_SEASON),
    potentiale: XP_RIDER.potentiale, primaryType: XP_RIDER.primary_type, secondaryType: XP_RIDER.secondary_type,
  }, XP);
  assert.ok(expected != null);
  assert.equal(row.ceiling_at_write, expected);
});

test("XP slukket: ingen evner, sæsoner eller XP-params læses, og rytter uden talent_ceiling skrives ikke", async () => {
  const sb = xpClient({ xpFlag: "off" });
  const tables = [];
  const from = sb.from;
  sb.from = (table) => { tables.push(table); return from(table); };
  await recordScoutLooks({ supabase: sb, teamId: "t1", riderIds: ["r1"], now: new Date(NOW) });
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
  assert.equal(tables.includes("rider_derived_abilities"), false);
  assert.equal(tables.includes("seasons"), false);
});

// Frossen golden (#7587): hashen er regnet på merge-base-koden (9ad395c7c) før XP-
// grenen kom ind. Uden truthByRider skal planen være bit-identisk med den.
const FROZEN_PLAN_HASH = "ba0458c1ef3ecc6224b9dd605d527b822ae93d9da0a6adb098e6dd23f8a55883";

test("uden XP er planen bit-identisk med merge-base (frossen golden)", () => {
  const out = [];
  for (const trigger of ["new_knowledge", "sunday", "team_change", "backfill"]) {
    const riders = [];
    const looks = new Map(), dates = new Map(), stored = new Map();
    for (let i = 0; i < 30; i++) {
      const id = `r${i}`;
      riders.push({ id, team_id: i % 2 ? "t1" : "t2", talent_ceiling: i % 7 === 0 ? null : 40 + (i * 3) % 55, is_retired: false });
      looks.set(id, i % 4);
      dates.set(id, (i * 5) % 30);
      if (i % 5 === 0) stored.set(id, { rider_id: id, value: 60, certainty: "unsure", uncertainty: 7, knowledge_key: "own0", ceiling_at_write: 61, previous_value: null, previous_certainty: null, changed_at: null });
    }
    out.push(planTeamEstimates({ teamId: "t1", riders, storedByRider: stored, looksByRider: looks, datesByRider: dates, staffSpeed: 0.4, scoutTier: 3, trigger, params: PARAMS, paramsVersion: "v1", now: NOW }));
  }
  assert.equal(createHash("sha256").update(JSON.stringify(out)).digest("hex"), FROZEN_PLAN_HASH);
});

// ── Krogpunkter: købt rytter (#8024, ejer 7/12) og tidligere rytter (12/11) ──

test("#8024 krog: kun en købt egen rytter ændres; alle andre er samme objekt", () => {
  const k = { own: true, trainingDates: 3, staffSpeed: 0, looks: 0, bestScoutTier: null };
  assert.equal(knowledgeForOrigin(k), k);
  assert.equal(knowledgeForOrigin(k, null), k);
  assert.equal(knowledgeForOrigin(k, { origin: "academy" }), k);
  const foreignK = { ...k, own: false };
  assert.equal(knowledgeForOrigin(foreignK, { origin: "bought" }), foreignK, "andres ryttere er aldrig købt af holdet");
  assert.equal(formerRiderKnowledgeSteps({ seasonsSinceLeft: 3 }, null), 0);
});

test("#8024 krog: et køb giver mindst ét kigs viden, og højere viden fra før købet beholdes", () => {
  const k = { own: true, trainingDates: 3, staffSpeed: 0, looks: 0, bestScoutTier: null };
  const bought = knowledgeForOrigin(k, { origin: "bought" });
  assert.equal(bought.looks, 1);
  assert.equal(knowledgeLevel(bought, PARAMS).key, "s1t1", "ét kig, som om holdet kort havde scoutet ham");
  for (const looks of [1, 2, 3]) {
    const scouted = { ...k, looks, bestScoutTier: 4 };
    assert.equal(knowledgeForOrigin(scouted, { origin: "bought" }), scouted, "aldrig færre kig end holdet har, og samme scout");
  }
});

test("#8024 krog: ingen hurtigere læring, de afregnede datoer røres aldrig", () => {
  for (const trainingDates of [0, 3, 12, 40]) {
    const k = { own: true, trainingDates, staffSpeed: 0.4, looks: 0, bestScoutTier: null };
    const bought = knowledgeForOrigin(k, { origin: "bought" });
    assert.equal(bought.trainingDates, trainingDates);
    assert.equal(bought.staffSpeed, 0.4);
  }
  // Samme træning, samme viden: en købt rytter med et kig og en egen rytter med et kig
  // står på præcis samme niveau hele vejen.
  for (const dates of [0, 5, 12, 20, 30]) {
    const base = { own: true, trainingDates: dates, staffSpeed: 0, looks: 1, bestScoutTier: null };
    assert.deepEqual(knowledgeLevel(knowledgeForOrigin(base, { origin: "bought" }), PARAMS), knowledgeLevel(base, PARAMS));
  }
});

test("#8024 krog: en gammel fart-faktor i kalibreringen har ingen virkning", () => {
  const params = { ...PARAMS, origin: { bought: { firstLooks: 3, learnSpeed: 4 } } };
  const args = {
    teamId: "t1", riders: [own], storedByRider: new Map(), looksByRider: new Map([["r1", 0]]), datesByRider: new Map([["r1", 6]]),
    staffSpeed: 0, scoutTier: null, trigger: "sunday", paramsVersion: "v1", now: NOW,
    originByRider: new Map([["r1", { origin: "bought" }]]),
  };
  assert.deepEqual(planTeamEstimates({ ...args, params }), planTeamEstimates({ ...args, params: PARAMS }));
});

test("krog: viden om en tidligere rytter står resten af sæsonen og falder ét trin pr. sæson", () => {
  const hooks = { former: {} };
  assert.equal(formerRiderKnowledgeSteps({ seasonsSinceLeft: 0 }, hooks), 0);
  assert.equal(formerRiderKnowledgeSteps({ seasonsSinceLeft: 1 }, hooks), 1);
  assert.equal(formerRiderKnowledgeSteps({ seasonsSinceLeft: 3 }, hooks), 3);
  assert.equal(formerRiderKnowledgeSteps({ seasonsSinceLeft: -2 }, hooks), 0);
});

test("#8024 plan: uden originByRider er planen bit-identisk, også for en rytter der ER købt", () => {
  const args = {
    teamId: "t1", riders: [own], storedByRider: new Map(), looksByRider: new Map([["r1", 0]]), datesByRider: new Map([["r1", 3]]),
    staffSpeed: 0, scoutTier: 3, trigger: "team_change", params: PARAMS, paramsVersion: "v1", now: NOW,
  };
  assert.deepEqual(planTeamEstimates({ ...args, originByRider: null }), planOne({ rider: own, dates: 3, scoutTier: 3, trigger: "team_change" }));
  // #8855 giver allerede en egen rytter ét kig med holdets scout fra dag ét. Købet
  // lander derfor på samme niveau og samme tal: ingen synlig viden flytter sig ved tænding.
  const bought = planTeamEstimates({ ...args, originByRider: new Map([["r1", { origin: "bought" }]]) });
  assert.deepEqual(bought, planTeamEstimates(args));
  assert.equal(bought.rows[0].knowledge_key, "s1t3");
});

test("#8024 plan: købt rytter scoutet til Confident før købet er Confident dagen efter", () => {
  const stored = {
    rider_id: "r1", team_id: "t1", value: 71, certainty: "sure", uncertainty: 2.4, knowledge_key: "s3t3",
    ceiling_at_write: 70, previous_value: null, previous_certainty: null, changed_at: null,
  };
  const { rows, counts } = planTeamEstimates({
    teamId: "t1", riders: [own], storedByRider: new Map([["r1", stored]]), looksByRider: new Map([["r1", 3]]), datesByRider: new Map([["r1", 0]]),
    staffSpeed: 0, scoutTier: 1, trigger: "team_change", params: PARAMS, paramsVersion: "v1", now: NOW,
    originByRider: new Map([["r1", { origin: "bought", basis: "bought_scouted" }]]),
  });
  assert.deepEqual(rows, [], "tal og ord står stille");
  assert.equal(counts.kept, 1);
});

test("#8024 plan: købets ene kig holder, når de første egne træninger ved mindre", () => {
  // En købt rytter uden gemt skøn, der allerede har trænet over grænsen: de egne
  // træninger alene giver own0 (u 7). Holdets scout på niveau 5 giver ét kig med u 4,8.
  const base = {
    teamId: "t1", riders: [own], storedByRider: new Map(), looksByRider: new Map([["r1", 0]]), datesByRider: new Map([["r1", 6]]),
    staffSpeed: 0, scoutTier: 5, trigger: "sunday", params: PARAMS, paramsVersion: "v1", now: NOW,
  };
  assert.equal(planTeamEstimates(base).rows[0].knowledge_key, "own0");
  const bought = planTeamEstimates({ ...base, originByRider: new Map([["r1", { origin: "bought" }]]) });
  assert.equal(bought.rows[0].knowledge_key, "s1t5");
  assert.ok(bought.rows[0].uncertainty < planTeamEstimates(base).rows[0].uncertainty);
  // Og træningen afløser kigget i præcis samme takt som for alle andre egne ryttere.
  const later = planTeamEstimates({ ...base, datesByRider: new Map([["r1", 20]]), originByRider: new Map([["r1", { origin: "bought" }]]) });
  assert.equal(later.rows[0].knowledge_key, "own2");
});

// ── #8024 mod databasen (fake): kontakten, købene og målekolonnen ───────────

const SWITCH_ON = { key: "bought_keeps_knowledge_8024", value: { mode: "on", from: "2026-11-01T00:00:00.000Z" } };
const boughtClient = ({ switchRow = SWITCH_ON, events = [], looks = [], estimates = [] } = {}) => {
  const sb = client({ scout_actions: looks, [POTENTIAL_ESTIMATES_TABLE]: estimates, rider_ownership_events: events });
  if (switchRow) sb.state.app_config.push(switchRow);
  return sb;
};
const tableReads = (sb, table) => {
  const seen = { reads: 0, updates: [] };
  const from = sb.from;
  sb.from = (name) => {
    const query = from(name);
    if (name !== table) return query;
    seen.reads += 1;
    const update = query.update;
    query.update = (payload) => { seen.updates.push(payload); return update(payload); };
    return query;
  };
  return seen;
};
const purchase = (overrides = {}) => ({
  id: "e1", rider_id: "r1", from_team_id: "t2", to_team_id: "t1", reason: "auction_win", occurred_at: "2026-11-05T10:00:00.000Z", ...overrides,
});
const ownRow = { id: "r1", team_id: "t1", talent_ceiling: 70, is_retired: false };

test("#8024 kontakt slukket: konfigurationen er som før, og ejerskabsloggen læses aldrig", async () => {
  for (const switchRow of [null, { key: SWITCH_ON.key, value: { mode: "off", from: null } }, { key: SWITCH_ON.key, value: { mode: "on", from: null } }, { key: SWITCH_ON.key, value: "on" }]) {
    const sb = boughtClient({ switchRow, events: [purchase()] });
    const ownership = tableReads(sb, "rider_ownership_events");
    const estimates = tableReads(sb, POTENTIAL_ESTIMATES_TABLE);
    const config = await loadEstimateWriteConfig(sb, { now: new Date(NOW) });
    assert.deepEqual(Object.keys(config).sort(), ["enabled", "params", "paramsVersion"]);
    const plan = await planTeamEstimatesFromDb({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
    assert.equal("originByRider" in plan.context, false);
    await writeTeamEstimates({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
    assert.equal(ownership.reads, 0);
    assert.deepEqual(estimates.updates, [], "målekolonnen skrives aldrig med kontakten slukket");
    assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].some((row) => "acquired_basis" in row), false);
  }
});

test("#8024 kontakt tændt: et køb efter tændingen giver ét kig og mærkes som uscoutet køb", async () => {
  const sb = boughtClient({ events: [purchase()] });
  const estimates = tableReads(sb, POTENTIAL_ESTIMATES_TABLE);
  const config = await loadEstimateWriteConfig(sb, { now: new Date(NOW) });
  assert.deepEqual(config.boughtKnowledge, { from: "2026-11-01T00:00:00.000Z" });
  const plan = await planTeamEstimatesFromDb({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
  assert.deepEqual([...plan.context.originByRider], [["r1", { origin: "bought", acquiredAt: "2026-11-05T10:00:00.000Z", basis: "bought_unscouted" }]]);
  const counts = await writeTeamEstimates({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
  assert.equal(counts.written, 1);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE][0].knowledge_key, "s1t1");
  assert.deepEqual(estimates.updates, [{ acquired_basis: "bought_unscouted" }]);
});

test("#8024 kontakt tændt: kig før købet giver 'bought_scouted', kig efter købet tæller ikke", async () => {
  const before = boughtClient({ events: [purchase()], looks: [{ id: "a1", team_id: "t1", rider_id: "r1", created_at: "2026-11-02T08:00:00.000Z" }] });
  const cfgBefore = await loadEstimateWriteConfig(before, { now: new Date(NOW) });
  const planBefore = await planTeamEstimatesFromDb({ supabase: before, teamId: "t1", riders: [ownRow], trigger: "team_change", config: cfgBefore, now: new Date(NOW) });
  assert.equal(planBefore.context.originByRider.get("r1").basis, "bought_scouted");
  const after = boughtClient({ events: [purchase()], looks: [{ id: "a1", team_id: "t1", rider_id: "r1", created_at: "2026-11-06T08:00:00.000Z" }] });
  const cfgAfter = await loadEstimateWriteConfig(after, { now: new Date(NOW) });
  const planAfter = await planTeamEstimatesFromDb({ supabase: after, teamId: "t1", riders: [ownRow], trigger: "team_change", config: cfgAfter, now: new Date(NOW) });
  assert.equal(planAfter.context.originByRider.get("r1").basis, "bought_unscouted");
});

test("#8024 ingen bagudvirkning: køb før tændingen, admin-flyt, oprykning og sæsonskifte er ikke køb", async () => {
  const cases = [
    purchase({ occurred_at: "2026-10-31T23:59:59.000Z" }),
    purchase({ reason: "admin" }),
    purchase({ reason: "academy_promotion", from_team_id: null }),
    purchase({ reason: "season_transition" }),
  ];
  for (const event of cases) {
    const sb = boughtClient({ events: [event] });
    const estimates = tableReads(sb, POTENTIAL_ESTIMATES_TABLE);
    const config = await loadEstimateWriteConfig(sb, { now: new Date(NOW) });
    const plan = await planTeamEstimatesFromDb({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
    assert.equal("originByRider" in plan.context, false, event.reason);
    await writeTeamEstimates({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
    assert.deepEqual(estimates.updates, []);
  }
});

test("#8024: alle fem købsveje tæller, også signering af en kontraktfri rytter", async () => {
  for (const [reason, from] of [["auction_win", "t2"], ["auction_win", null], ["trade", "t2"], ["swap", "t2"], ["free_agent_signing", null], ["stage_race_deferred_flush", "t2"]]) {
    const sb = boughtClient({ events: [purchase({ reason, from_team_id: from })] });
    const config = await loadEstimateWriteConfig(sb, { now: new Date(NOW) });
    const plan = await planTeamEstimatesFromDb({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
    assert.equal(plan.context.originByRider?.get("r1")?.origin, "bought", `${reason} fra ${from}`);
  }
});

test("#8024: kan købene eller målekolonnen ikke læses/skrives, skrives skønnet alligevel", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const noEvents = createFakeSupabase({
    app_config: [{ key: "potential_estimate_writes", value: "on" }, SWITCH_ON],
    private_config: [{ key: POTENTIAL_ESTIMATE_PARAMS_KEY, value: PARAMS }],
    [POTENTIAL_ESTIMATES_TABLE]: [], team_staff: [], team_facilities: [], scout_actions: [],
    training_rider_ticks: [], rider_training_scores: [], training_day_runs: [], rider_ownership_events: [],
  }, { errors: { rider_ownership_events: { select: "boom" } } });
  const cfg = await loadEstimateWriteConfig(noEvents, { now: new Date(NOW) });
  assert.equal((await writeTeamEstimates({ supabase: noEvents, teamId: "t1", riders: [ownRow], trigger: "team_change", config: cfg, now: new Date(NOW) })).written, 1);

  // Kolonnen findes ikke endnu (kontakten tændt før migrationen): UPDATE fejler, skønnet står.
  const sb = boughtClient({ events: [purchase()] });
  const from = sb.from;
  sb.from = (name) => {
    const query = from(name);
    if (name !== POTENTIAL_ESTIMATES_TABLE) return query;
    const update = query.update;
    query.update = (payload) => ("acquired_basis" in payload
      ? { eq: () => ({ in: () => ({ is: () => ({ select: async () => ({ data: null, error: { code: "PGRST204", message: "Could not find the 'acquired_basis' column" } }) }) }) }) }
      : update(payload));
    return query;
  };
  const config = await loadEstimateWriteConfig(sb, { now: new Date(NOW) });
  const counts = await writeTeamEstimates({ supabase: sb, teamId: "t1", riders: [ownRow], trigger: "team_change", config, now: new Date(NOW) });
  assert.equal(counts.written, 1);
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 1);
});

test("slots-ruten skriver skønnet efter indsættelsen", () => {
  const src = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8");
  const insert = src.indexOf('.insert({ team_id: req.team.id, rider_id: riderId, season_id: activeSeasonId })');
  assert.ok(insert > 0);
  const hook = src.indexOf("await recordScoutLooks({ supabase, teamId: req.team.id, riderIds: [riderId] })", insert);
  assert.ok(hook > insert && hook - insert < 300, "recordScoutLooks skal stå lige efter scout_actions-indsættelsen");
});

// ── Kørsels-cachen (#7685 tændingens backfill + søndagskørslen) ──────────────

const counting = (sb) => {
  const reads = { riders: 0, rider_derived_abilities: 0 };
  const from = sb.from;
  sb.from = (table) => {
    if (table in reads) reads[table] += 1;
    return from(table);
  };
  return reads;
};

test("XP: cachen regner og læser en rytter én gang på tværs af hold, med samme tal", async () => {
  const sb = xpClient();
  const reads = counting(sb);
  const cache = new Map();
  const first = await loadExpectedTops(sb, ["r1"], XP, { cache, now: new Date(NOW) });
  const second = await loadExpectedTops(sb, ["r1", "r1"], XP, { cache, now: new Date(NOW) });
  const { lowest } = first.get("r1");
  assert.ok(lowest < xpTruth(), "bunden er lavere end det sande tal");
  assert.deepEqual([...second], [["r1", { top: xpTruth(), lowest }]]);
  assert.deepEqual(reads, { riders: 1, rider_derived_abilities: 1 });
  const uncached = await loadExpectedTops(sb, ["r1"], XP, { now: new Date(NOW) });
  assert.deepEqual(uncached.get("r1"), { top: xpTruth(), lowest });
  assert.equal(reads.riders, 2, "uden cache læses der som før");
});

test("planTeamEstimatesFromDb planlægger uden at skrive, og writeTeamEstimates skriver præcis planen", async () => {
  const sb = xpClient();
  const config = await loadEstimateWriteConfig(sb, { now: new Date(NOW) });
  const plan = await planTeamEstimatesFromDb({ supabase: sb, teamId: "t1", riders: [XP_RIDER], trigger: "backfill", config, now: new Date(NOW) });
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].ceiling_at_write, xpTruth());
  assert.equal(sb.state[POTENTIAL_ESTIMATES_TABLE].length, 0);
  assert.equal(plan.context.teamId, "t1");
  const counts = await writeTeamEstimates({ supabase: sb, teamId: "t1", riders: [XP_RIDER], trigger: "backfill", config, now: new Date(NOW) });
  assert.equal(counts.written, 1);
  assert.deepEqual(sb.state[POTENTIAL_ESTIMATES_TABLE].map(({ id: _id, ...row }) => row), plan.rows);
  const empty = await planTeamEstimatesFromDb({ supabase: sb, teamId: "t1", riders: [], trigger: "backfill", config });
  assert.deepEqual(empty, { rows: [], counts: { written: 0, changed: 0, kept: 0, noKnowledge: 0, noCeiling: 0 }, context: null });
});

// ── Bunden (#9230) ─────────────────────────────────────────────────────────

const estimateRow = (team_id, value, patch = {}) => ({
  rider_id: "r1", team_id, value, certainty: "unsure", uncertainty: 8, knowledge_key: "s1t1", ceiling_at_write: 70, previous_value: null, previous_certainty: null, changed_at: null, ...patch,
});

test("bunden: det daglige løft retter kun skøn under rytterens lavest mulige top, og kun tallet", async () => {
  const probe = (await loadExpectedTops(xpClient(), ["r1"], XP, { now: new Date(NOW) })).get("r1").lowest;
  const sb = xpClient({ [POTENTIAL_ESTIMATES_TABLE]: [estimateRow("t1", probe - 9), estimateRow("t2", probe), estimateRow("t3", probe + 4)] });
  const run = () => raiseEstimatesToLowest({ supabase: sb, developmentXp: XP, seasonNumber: XP_SEASON, now: new Date(NOW) });
  assert.deepEqual(await run(), { checked: 3, raised: 1 });
  const [low, at, over] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  assert.deepEqual(low, estimateRow("t1", probe, { previous_value: probe - 9, previous_certainty: "unsure", changed_at: NOW }));
  assert.deepEqual(at, estimateRow("t2", probe));
  assert.deepEqual(over, estimateRow("t3", probe + 4));
  assert.deepEqual(await run(), { checked: 3, raised: 0 }, "anden kørsel retter intet");
});

test("bunden afhænger ikke af det skjulte potentiale, og løftet læser det aldrig", async () => {
  const lowest = async (potentiale) => (await loadExpectedTops(xpClient({ riders: [{ ...XP_RIDER, potentiale }] }), ["r1"], XP, { now: new Date(NOW) })).get("r1").lowest;
  assert.equal(await lowest(1), await lowest(6));
  const src = readFileSync(new URL("./potentialEstimateWriter.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export async function raiseEstimatesToLowest"), src.indexOf("/** Hold der kan se et skøn"));
  assert.ok(body.length > 500 && !/potentiale|talent_ceiling/.test(body));
});

test("bunden: slukket skrivning eller ingen XP-model retter intet", async () => {
  const rows = { [POTENTIAL_ESTIMATES_TABLE]: [estimateRow("t1", 1)] };
  const off = xpClient({ ...rows, app_config: [{ key: "potential_estimate_writes", value: "off" }] });
  assert.deepEqual(await raiseEstimatesToLowest({ supabase: off, developmentXp: XP, seasonNumber: XP_SEASON, now: new Date(NOW) }), { checked: 0, raised: 0 });
  assert.deepEqual(await raiseEstimatesToLowest({ supabase: xpClient(rows), developmentXp: null, seasonNumber: XP_SEASON, now: new Date(NOW) }), { checked: 0, raised: 0 });
});

test("bunden: et samtidigt kig, der ændrer ordet og beholder tallet, får ikke historikken overskrevet (#9511 P1)", async () => {
  const probe = (await loadExpectedTops(xpClient(), ["r1"], XP, { now: new Date(NOW) })).get("r1").lowest;
  const sb = xpClient({ [POTENTIAL_ESTIMATES_TABLE]: [estimateRow("t1", probe - 9)] });
  // Kigget lander mellem løftets læsning og dets skrivning: nyt ord, samme tal.
  const from = sb.from.bind(sb);
  sb.from = (table) => {
    const query = from(table);
    if (table !== POTENTIAL_ESTIMATES_TABLE) return query;
    const update = query.update.bind(query);
    query.update = (patch) => {
      Object.assign(sb.state[POTENTIAL_ESTIMATES_TABLE][0], { certainty: "fair", previous_certainty: "unsure", changed_at: "2026-11-08T13:00:00.000Z" });
      return update(patch);
    };
    return query;
  };
  await raiseEstimatesToLowest({ supabase: sb, developmentXp: XP, seasonNumber: XP_SEASON, now: new Date(NOW) });
  const [row] = sb.state[POTENTIAL_ESTIMATES_TABLE];
  assert.equal(row.certainty, "fair");
  assert.notEqual(row.previous_certainty === "unsure" && row.changed_at === NOW, true, "historikken siger, at ordet skiftede ved løftet, men det var kigget");
});
