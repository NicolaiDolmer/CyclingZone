// #7684: de fire ruter kørt rigtigt (handler uddraget af api.js, samme greb som
// academyDisclosure.routes.test.ts) med det rigtige flag-modul og den rigtige læse-lib.
// Beviser begge veje: slukket når intet skøn-opslag, og svaret er dagens; tændt svarer
// ruten fra læse-lib'en, før den gamle model når at køre.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { REGISTRY_ABILITY_KEYS } from "./abilityRegistry.js";
import { CLUB_RIDER_CAP } from "./squads.js";
import { isPotentialEstimateDisplayEnabled } from "./potentialEstimateFlag.js";
import { riderForPlayer } from "./riderPlayerView.ts";
import {
  buildAcademyFromViews,
  buildEstimatesFromViews,
  buildProjectionFromView,
  buildScoutingReportFromView,
} from "./potentialEstimateRead.js";

const source = readFileSync(new URL("../routes/api.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const TEAM = "own";
const FORBIDDEN = /uncertainty|knowledge_key|ceiling_at_write/;
const ESTIMATE_TABLES = ["rider_potential_estimates", "training_rider_ticks"];
// AGENTS regel 16: vm-kontekstens Date når ikke det importerede flag-modul, så uret gives med.
const FIXED_NOW = Date.parse("2026-11-05T12:00:00Z");
const flagClock = () => { flagClock.calls += 1; return FIXED_NOW; };
flagClock.calls = 0;

function block(marker, closer) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `${marker} skal findes`);
  return source.slice(start, source.indexOf(closer, start) + closer.length);
}

function fakeSupabase(stage) {
  const tables = {
    app_config: [{ key: "potential_estimate_display", value: stage }],
    users: [{ id: "user", role: "manager", is_beta_tester: true }],
    riders: [
      { id: "scouted", team_id: "other", is_academy: false, best_role_rating: 60, birthdate: "2003-01-01", primary_type: "climber", secondary_type: "gc", potentiale: 5.5 },
      { id: "youth", team_id: TEAM, is_academy: true, best_role_rating: 20, birthdate: "2008-01-01", primary_type: "climber" },
    ],
    rider_potential_estimates: [{
      rider_id: "scouted", team_id: TEAM, value: 74, certainty: "fair", previous_value: null, previous_certainty: null,
      changed_at: null, uncertainty: 3.5, knowledge_key: "s2t3", ceiling_at_write: 77,
    }],
    training_rider_ticks: [{ rider_id: "youth", team_id: TEAM, tick_date: "2026-11-01", season_id: "s", game_day: 1 }],
    seasons: [{ number: 4, status: "active" }],
    rider_derived_abilities: [{ rider_id: "scouted", ...Object.fromEntries(REGISTRY_ABILITY_KEYS.map((key) => [key, 50])) }],
  };
  const reads = [];
  return {
    reads,
    // #8605: /api/academy counts the senior landing like the signing.
    async rpc(name) {
      if (name === "count_team_squad_members") return { data: 0, error: null };
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
    from(table) {
      reads.push(table);
      const filters = [];
      const rows = () => (tables[table] ?? []).filter((row) => filters.every((filter) => typeof filter === "function" ? filter(row) : filter[1].includes(row[filter[0]])));
      const query = {
        select() { return query; },
        eq(column, value) { filters.push([column, [value]]); return query; },
        in(column, values) { filters.push([column, values]); return query; },
        gt(column, value) { filters.push((row) => row[column] > value); return query; },
        gte(column, value) { filters.push((row) => row[column] >= value); return query; },
        order() { return query; },
        range: async () => ({ data: rows(), error: null }),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        single: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve) => resolve({ data: rows(), error: null }),
      };
      return query;
    },
  };
}

const legacy = (name) => () => { throw new Error(`${name} må ikke køre, når skønnet svarer`); };

const ROUTE_NOW = new Date("2026-11-05T12:00:00Z");

function context(supabase, extra = {}) {
  return {
    supabase,
    router: {},
    requireAuth() {}, presencePulseLimiter() {}, pageLimiter() {},
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : ["2026-11-05T12:00:00Z"])); } },
    isPotentialEstimateDisplayEnabled: (client, opts) => isPotentialEstimateDisplayEnabled(client, { ...opts, now: flagClock }),
    // regel 16: builderne får rutetestens faste ur, ikke vægur-tiden
    buildAcademyFromViews: (c, o) => buildAcademyFromViews(c, { ...o, clock: ROUTE_NOW }),
    buildEstimatesFromViews: (c, o) => buildEstimatesFromViews(c, { ...o, clock: ROUTE_NOW }),
    buildProjectionFromView: (c, o) => buildProjectionFromView(c, { ...o, clock: ROUTE_NOW }),
    buildScoutingReportFromView: (c, o) => buildScoutingReportFromView(c, { ...o, clock: ROUTE_NOW }),
    SCOUTING_CONFIG: { maxLevel: 3 },
    PEAK_AGE: 28,
    loadScoutState: async () => ({ state: { maxLevel: 3, levels: { scouted: 2 }, looks: { scouted: 2 } } }),
    loadScout: async () => ({ isDefault: false, name: "Scout A", tier: 3, overall: 70, hiredAt: null }),
    // #3854 A2: kontakten slukket i disse tests → holdets stærkeste for alle ryttere.
    loadReportScoutsForRiders: async () => {
      const fallback = { isDefault: false, name: "Scout A", tier: 3, overall: 70, hiredAt: null };
      return { fallback, scoutFor: () => fallback };
    },
    getActiveSeasonNumber: async () => 4,
    resolveScoutBandSeasonNumber: async () => 4,
    riderForPlayer,
    ageForSeason: () => 23,
    scoutBandAge: () => 23,
    fetchAllRowsChunkedIn: legacy("fetchAllRowsChunkedIn"),
    loadAcademyPrognoses: legacy("loadAcademyPrognoses"),
    isAcademyKnowledgeEnabled: legacy("isAcademyKnowledgeEnabled"),
    buildScoutEstimate: legacy("buildScoutEstimate"),
    buildTypePrognosisBands: legacy("buildTypePrognosisBands"),
    buildTypeCeilingBands: legacy("buildTypeCeilingBands"),
    projectCeilingBand: legacy("projectCeilingBand"),
    loadEstimateDevelopmentXp: legacy("loadEstimateDevelopmentXp"), // #6110 F1
    // #7455: faldet for tidligere ryttere testes i formerRiderKnowledge.test.js; her ingen afgange.
    loadFormerRiderSteps: async () => new Map(),
    applyFormerRiderStepsToEstimates: (estimates) => estimates,
    withFormerRiderDecay: async (_supabase, _teamId, _rider, _own, report) => report,
    ...extra,
  };
}

function route(method, path, supabase, extra) {
  let handler;
  const ctx = context(supabase, extra);
  ctx.router[method] = (...args) => { handler = args.at(-1); };
  const helpers = block("async function isViewerBetaTester(req", "\n}\n") + block("function isPotentialEstimateOn(req)", "\n}\n");
  vm.runInNewContext(helpers + block(`router.${method}("${path}"`, "\n});"), ctx);
  return async (req = {}) => {
    let status = 200;
    let body;
    const res = { status(code) { status = code; return res; }, json(value) { body = value; return res; } };
    await handler({ team: { id: TEAM }, user: { id: "user" }, params: { id: "scouted" }, body: { riderIds: ["scouted", "youth"] }, ...req }, res);
    assert.equal(status, 200, JSON.stringify(body));
    return JSON.parse(JSON.stringify(body));
  };
}

const legacyEstimates = {
  fetchAllRowsChunkedIn: async (ids, query) => (await query(ids)).data,
  loadAcademyPrognoses: async () => new Map(),
  isAcademyKnowledgeEnabled: async () => false,
  buildScoutEstimate: () => ({ lo: 3, hi: 4, level: 2 }),
  buildTypePrognosisBands: () => [],
  displayPotentialBand: () => null,
  loadEstimateDevelopmentXp: async () => null, // #6110 F1: XP-modellen slukket
};

const touchedEstimates = (supabase) => supabase.reads.filter((table) => ESTIMATE_TABLES.includes(table));

test("estimates slukket: dagens svar, intet skøn-opslag og intet beta-opslag", async () => {
  const supabase = fakeSupabase("off");
  const out = await route("post", "/scouting/estimates", supabase, legacyEstimates)();
  assert.deepEqual(out.estimates.scouted, { lo: 3, hi: 4, level: 2 });
  assert.ok(!JSON.stringify(out).includes("potentialView"));
  assert.deepEqual(touchedEstimates(supabase), []);
  assert.ok(!supabase.reads.includes("users"));
});

test("estimates tændt: potentialView pr. rytter, den gamle model kører ikke", async () => {
  const out = await route("post", "/scouting/estimates", fakeSupabase("on"))();
  assert.equal(out.teamId, TEAM);
  assert.deepEqual(out.estimates.scouted, {
    potentialView: { hidden: false, value: 74, certainty: "fair", previousValue: null, previousCertainty: null, changedAt: null },
  });
  assert.deepEqual(out.estimates.youth, {
    potentialView: { hidden: true, reason: "unscouted" } /* #8855: aldrig Læres; skrivning slukket her, så intet dag ét-skøn */,
    prognosisView: { hidden: true, reason: "noEstimate" }, // #8523: egen rytter, intet skøn endnu
  });
  assert.doesNotMatch(JSON.stringify(out), FORBIDDEN);
});

test("flaget læses med testens faste ur, ikke vægur", async () => {
  flagClock.calls = 0;
  await route("post", "/scouting/estimates", fakeSupabase("on"))();
  assert.ok(flagClock.calls > 0);
});

test("beta: kun beta-seeren får skønnet", async () => {
  const on = await route("post", "/scouting/estimates", fakeSupabase("beta"))();
  assert.equal(on.estimates.scouted.potentialView.value, 74);
  const supabase = fakeSupabase("beta");
  const off = await route("post", "/scouting/estimates", supabase, legacyEstimates)({ user: { id: "someone-else" } });
  assert.deepEqual(off.estimates.scouted, { lo: 3, hi: 4, level: 2 });
  assert.deepEqual(touchedEstimates(supabase), []);
});

// #3854 (ejer 4/12, valg A): begge flader sender own=true for egne ryttere og false for andres,
// så tabel og rapport vælger samme spejder for samme rytter.
function recordingScouts() {
  const calls = [];
  const fallback = { isDefault: false, name: "Scout A", tier: 3, overall: 70, hiredAt: null };
  return {
    calls,
    loadReportScoutsForRiders: async () => ({ fallback, scoutFor: (riderId, opts) => { calls.push([riderId, opts?.own]); return fallback; } }),
  };
}

test("#3854 estimates: own sendes til scoutFor (egen rytter true, andres false)", async () => {
  const rec = recordingScouts();
  await route("post", "/scouting/estimates", fakeSupabase("off"), { ...legacyEstimates, loadReportScoutsForRiders: rec.loadReportScoutsForRiders })();
  assert.deepEqual(rec.calls.find(([id]) => id === "scouted"), ["scouted", false]);
  for (const [id, own] of rec.calls) assert.equal(own, id === "youth", id);
});

test("#3854 scouting-rapport: own sendes til scoutFor (andres rytter → false)", async () => {
  const rec = recordingScouts();
  await route("get", "/riders/:id/scouting-report", fakeSupabase("on"), {
    loadReportScoutsForRiders: rec.loadReportScoutsForRiders,
    loadEstimateDevelopmentXp: async () => null,
  })();
  assert.deepEqual(rec.calls, [["scouted", false]]);
});

test("scouting-rapport slukket: uscoutet rytter er dagens skjulte svar uden opslag", async () => {
  const supabase = fakeSupabase("off");
  const out = await route("get", "/riders/:id/scouting-report", supabase, {
    loadScoutState: async () => ({ state: { maxLevel: 3, levels: {}, looks: {} } }),
  })();
  assert.deepEqual(out, { hidden: true, level: 0, maxLevel: 3, own: false });
  assert.deepEqual(touchedEstimates(supabase), []);
});

test("scouting-rapport tændt: et gemt skøn vinder, også uden kig i scout_actions", async () => {
  const out = await route("get", "/riders/:id/scouting-report", fakeSupabase("on"), {
    loadScoutState: async () => ({ state: { maxLevel: 3, levels: {}, looks: {} } }),
  })();
  assert.equal(Object.keys(out)[0], "potentialView");
  assert.equal(out.potentialView.value, 74);
  assert.equal(out.looks, 0);
  assert.equal(out.scout.name, "Scout A");
  assert.equal(out.generatedAt, "2026-11-05T12:00:00.000Z");
  assert.ok(!("hidden" in out) && !("types" in out) && !("stars" in out));
  assert.doesNotMatch(JSON.stringify(out), FORBIDDEN);
});

test("scouting-rapport tændt: en scoutet rytter får prognosen pr. ryttertype, uden rå potentiale (#6110)", async () => {
  let xpLoads = 0;
  const out = await route("get", "/riders/:id/scouting-report", fakeSupabase("on"), {
    loadEstimateDevelopmentXp: async () => { xpLoads += 1; return null; },
  })();
  assert.equal(out.potentialView.value, 74);
  assert.equal(out.types.length, 8);
  assert.ok(out.types.every((row) => Number.isInteger(row.prog) && !("progLo" in row)), "ét tal pr. type, intet bånd");
  assert.equal(xpLoads, 1);
  assert.doesNotMatch(JSON.stringify(out), FORBIDDEN);
  assert.doesNotMatch(JSON.stringify(out), /potentiale"|ability_caps|hidden_potential/);
});

test("scouting-rapport tændt: uden kig er der ingen liste og intet XP-opslag (#6110)", async () => {
  const out = await route("get", "/riders/:id/scouting-report", fakeSupabase("on"), {
    loadScoutState: async () => ({ state: { maxLevel: 3, levels: {}, looks: {} } }),
  })();
  assert.ok(!("types" in out));
});

test("development-projection slukket: uscoutet rytter er dagens skjulte svar uden opslag", async () => {
  const supabase = fakeSupabase("off");
  const out = await route("get", "/riders/:id/development-projection", supabase, {
    loadScoutState: async () => ({ state: { maxLevel: 3, levels: {}, looks: {} } }),
  })();
  assert.deepEqual(out, { hidden: true, level: 0, maxLevel: 3, own: false });
  assert.deepEqual(touchedEstimates(supabase), []);
});

test("development-projection tændt: potentialView, ingen band/ceil/timing og ingen gammel kurve (#8523)", async () => {
  const out = await route("get", "/riders/:id/development-projection", fakeSupabase("on"))();
  assert.equal(out.potentialView.value, 74);
  for (const key of ["band", "ceil", "timing", "estimateLine"]) assert.ok(!(key in out));
  assert.doesNotMatch(JSON.stringify(out), FORBIDDEN);
});

test("development-projection tændt: akademiets gamle tomme svar er væk for egne ungdomsryttere", async () => {
  const out = await route("get", "/riders/:id/development-projection", fakeSupabase("on"))({ params: { id: "youth" } });
  assert.deepEqual(out.potentialView, { hidden: true, reason: "unscouted" } /* #8855: aldrig Læres; skrivning slukket her, så intet dag ét-skøn */);
  assert.deepEqual(out.prognosisView, { hidden: true, reason: "noEstimate" });
});

const academyContext = (buildIntake2View) => ({
  isAcademyEnabled: async () => true,
  youthSquadRooms: async () => ({ junior: { used: 0 }, u23: { used: 0 } }),
  getTeamMarketState: async () => ({ future_count: 10, club_count: 10, squad_limits: { max: 30 } }),
  CLUB_RIDER_CAP,
  isMissingIntakeSourceSchema: () => false,
  REGISTRY_ABILITY_KEYS: ["climbing"],
  SQUAD_CAPS: {},
  isAcademyIntakePullEnabled: async () => true,
  hasPulledThisWeek: async () => false,
  buildIntake2View,
  captureException(err) { throw err; },
});

const intake2 = async () => ({
  roster: [{ id: "youth", prognosis: { stage: "broad", band: { lo: 1, hi: 2 } } }],
  intake: [{ riderId: "scouted", is_serious: true, potentialEstimate: { lo: 3, hi: 4 }, potentialBand: { prog: { lo: 60, hi: 80 } } }],
  profile: { tier: 1 },
});

test("akademi slukket: dagens svar uden skøn-opslag", async () => {
  const supabase = fakeSupabase("off");
  const out = await route("get", "/academy/me", supabase, academyContext(intake2))();
  assert.deepEqual(out.roster, [{ id: "youth", prognosis: { stage: "broad", band: { lo: 1, hi: 2 } } }]);
  assert.equal(out.intake[0].potentialEstimate.lo, 3);
  assert.deepEqual(touchedEstimates(supabase), []);
});

test("akademi tændt: trup og kandidater svarer fra skønnet", async () => {
  const out = await route("get", "/academy/me", fakeSupabase("on"), academyContext(intake2))();
  assert.deepEqual(out.roster, [{
    id: "youth",
    potentialView: { hidden: true, reason: "unscouted" } /* #8855: aldrig Læres; skrivning slukket her, så intet dag ét-skøn */,
    prognosisView: { hidden: true, reason: "noEstimate" },
  }]);
  assert.equal(out.intake[0].potentialView.value, 74);
  assert.equal(out.intake[0].potentialBand, null);
  assert.equal(out.intake[0].is_serious, false);
  assert.equal(out.academyProfile.tier, 1);
});
