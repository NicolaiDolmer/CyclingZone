// #9545 · Samme hold skal få samme holdtype på bestyrelsens side, årsmødet, ved
// holddannelsen og ved sæsonskiftet, når board_profile_abilities_9545 er tændt.
//
// Prøverne går gennem de offentlige indgange. Databasen er en lille kopi i hukommelsen,
// der kun giver evnerne med, når forespørgslen selv beder om dem (som PostgREST). Slukket
// skal forespørgsler, holdtype og mål være præcis som før. Uret er fast (AGENTS regel 16).

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import {
  BOARD_ABILITIES_ALIAS,
  BOARD_ABILITY_KEYS,
  BOARD_PROFILE_ABILITIES_FLAG_KEY,
  LEGACY_STAT_TO_ABILITY,
  resolveBoardIdentityRiderSelect,
} from "./boardProfileAbilities9545.js";
import { deriveTeamIdentityProfile } from "./boardIdentity.js";
import { generateBoardGoals } from "./boardGoals.js";
import { buildBoardRequestOptions, resolveBoardRequest } from "./boardRequests.js";
import { deriveAbilities } from "./abilityDerivation.js";
import { loadHumanSeasonEndTeams } from "./economyEngine.js";
import { buildBoardMeetingPayload, regenerateMandateFocus, signMandate } from "./boardMandateMeeting.js";
import { ensureMandateForTeamFormation } from "./boardMandateEngine.js";
import { PARKING_SWEEP_MARKER_KEY, runParkingSweep } from "./managerParking.js";
import { readBoardProfileAbilitiesForSeasonEnd } from "./boardProfileAbilitiesSeasonEnd9545.ts";

const FIXED_NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const STAT_KEYS = Object.keys(LEGACY_STAT_TO_ABILITY);
const TEAM_ID = "t1";
const TEAM = {
  id: TEAM_ID, name: "Hold", division: 2, balance: 500_000, sponsor_income: 240_000,
  team_dna_key: null, is_ai: false, is_bank: false, is_frozen: false,
};

// Den afsluttede sæson: årsmødet regner målene på samme stilling som sæsonskiftet (#9950).
const STANDING = { team_id: TEAM_ID, season_id: "s5", division: 2, rank_in_division: 4 };

const CLIMBER = { stat_fl: 62, stat_bj: 80, stat_kb: 76, stat_bk: 68, stat_tt: 80, stat_bro: 55, stat_sp: 55, stat_acc: 58, stat_udh: 72, stat_mod: 76, stat_res: 78, stat_ftr: 64 };
const SPRINTER = { stat_fl: 72, stat_bj: 55, stat_kb: 60, stat_bk: 64, stat_tt: 58, stat_bro: 60, stat_sp: 80, stat_acc: 78, stat_udh: 62, stat_mod: 62, stat_res: 68, stat_ftr: 60 };

/** Ryttere uden gamle tal: kun evnerne afslører holdtypen. */
const squad = (profiles) => profiles.map((stats, i) => {
  const id = `r${i}`;
  const derived = deriveAbilities({}, { id, ...stats });
  return {
    row: {
      id, team_id: TEAM_ID, firstname: "R", lastname: String(i), is_u25: i >= 7, nationality_code: "DK",
      popularity: 30, uci_points: 40, reputation: 0, salary: 1000,
      ...Object.fromEntries(STAT_KEYS.map((k) => [k, null])),
    },
    abilities: Object.fromEntries(BOARD_ABILITY_KEYS.map((k) => [k, derived[k]])),
  };
});
const RIDERS = squad([...Array(7).fill(CLIMBER), ...Array(3).fill(SPRINTER)]);
const SPRINT_RIDERS = squad(Array(10).fill(SPRINTER));

function makeClient({ abilitiesFlag, focus = "balanced", withMandate = true, goals = [], confidence = 60, riderError = null, squadRiders = RIDERS }) {
  /** @type {Record<string, any[]>} */
  const tables = {
    app_config: [
      { key: "board_mandate_model_enabled", value: "on" },
      ...(abilitiesFlag === undefined ? [] : [{ key: BOARD_PROFILE_ABILITIES_FLAG_KEY, value: abilitiesFlag }]),
    ],
    teams: [TEAM],
    season_standings: [STANDING],
    seasons: [{ id: "s5", number: 5, status: "completed" }, { id: "s6", number: 6, status: "active" }],
    team_board_members: [{ team_id: TEAM_ID, archetype_key: "pragmatikeren", selection_kind: "identity", alignment_score: 90, is_chairman: true }],
    board_relations: withMandate ? [{ id: "rel1", team_id: TEAM_ID, confidence, category_scores: {} }] : [],
    board_mandates: withMandate ? [{
      id: "m1", team_id: TEAM_ID, season_id: "s6", season_number: 6, status: "proposed", focus, goals,
      adjustments_allowed: 2, adjustments_used: 0, request_used: false, source: {}, proposed_at: "2026-12-20T00:00:00Z",
    }] : [],
    board_vision_milestones: withMandate ? [{
      id: "v1", team_id: TEAM_ID, slot_open: true, origin: "3yr", target_season_number: 9, milestone_key: "gammel", goal: null,
    }] : [],
  };
  const riderSelects = [];
  const riderRows = [];
  let seq = 0;

  function query(table, select) {
    const filters = [];
    const result = () => {
      if (table === "riders") {
        riderSelects.push(select);
        const rows = squadRiders.map(({ row, abilities }) => ({
          ...row,
          ...(select.includes(`${BOARD_ABILITIES_ALIAS}:rider_derived_abilities(`) ? { [BOARD_ABILITIES_ALIAS]: abilities } : {}),
        }));
        riderRows.push(rows);
        return rows;
      }
      const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (table !== "teams" || select === "*") return rows;
      // Kun de kolonner, forespørgslen beder om, som i drift.
      const columns = select.split(",").map((c) => c.trim());
      return rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null])));
    };
    const chain = {
      eq(col, value) { if (table !== "riders") filters.push((r) => r[col] === value); return chain; },
      in() { return chain; }, or() { return chain; }, is() { return chain; }, not() { return chain; },
      lt(col, value) { filters.push((r) => r[col] < value); return chain; },
      gte() { return chain; }, lte() { return chain; }, neq() { return chain; },
      order() { return chain; }, limit() { return chain; },
      range: async (from, to) => ({ data: result().slice(from, to + 1), error: null }),
      maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
      single: async () => ({ data: result()[0] ?? null, error: null }),
      then: (resolve) => {
        if (table === "riders" && riderError) { riderSelects.push(select); resolve({ data: null, error: riderError }); return; }
        const data = result();
        resolve({ data, count: data.length, error: null });
      },
    };
    return chain;
  }
  function write(table, payload, matchOf) {
    const filters = [];
    const run = () => {
      tables[table] ??= [];
      if (!matchOf) {
        const rows = [payload].flat().map((p) => ({ id: `${table}-${seq += 1}`, ...p }));
        tables[table].push(...rows);
        return rows;
      }
      const rows = tables[table].filter((r) => filters.every((f) => f(r)));
      rows.forEach((r) => Object.assign(r, payload));
      return rows;
    };
    const chain = {
      eq(col, value) { filters.push((r) => r[col] === value); return chain; },
      lte(col, value) { filters.push((r) => r[col] <= value); return chain; },
      not() { return chain; }, is() { return chain; },
      select() { return chain; },
      single: async () => ({ data: run()[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve) => resolve({ data: run(), error: null }),
    };
    return chain;
  }

  return {
    tables, riderSelects, riderRows,
    from: (table) => ({
      select: (select = "*") => query(table, select),
      insert: (payload) => write(table, payload, false),
      upsert: (payload) => write(table, payload, false),
      update: (payload) => write(table, payload, true),
    }),
  };
}

const typeOf = (riders) => {
  const p = deriveTeamIdentityProfile({ team: TEAM, riders, standing: STANDING });
  return [p.primary_specialization, p.secondary_specialization];
};
const goalsOf = (goals) => goals.map((g) => [g.type, g.target]);

/** Holdtypen, som hver vej ser den, ud fra de rækker vejen selv fik fra databasen. */
async function typesByPath(abilitiesFlag) {
  const board = makeClient({ abilitiesFlag });
  // pagination-safe: prøvens egen kopi i hukommelsen med 10 ryttere, ikke PostgREST.
  const page = await board.from("riders").select(await resolveBoardIdentityRiderSelect(board));

  const [seasonEndTeam] = await loadHumanSeasonEndTeams(makeClient({ abilitiesFlag }));

  const meeting = makeClient({ abilitiesFlag });
  await buildBoardMeetingPayload({ supabase: meeting, teamId: TEAM_ID });

  const formation = makeClient({ abilitiesFlag, withMandate: false });
  await ensureMandateForTeamFormation(formation, { teamId: TEAM_ID, seasonNumber: 6, now: new Date(FIXED_NOW) });

  return {
    bestyrelsens_side: typeOf(page.data),
    saesonskiftet: typeOf(seasonEndTeam.riders),
    aarsmoedet: typeOf(meeting.riderRows[0]),
    holddannelsen: typeOf(formation.riderRows[0]),
  };
}

test.beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: FIXED_NOW }); });
test.afterEach(() => { mock.timers.reset(); });

test("tændt: samme hold får samme holdtype på alle fire veje", async () => {
  const types = await typesByPath("on");
  assert.equal(types.bestyrelsens_side[0], "gc", "prøveholdet skal være et klassementshold");
  for (const [path, type] of Object.entries(types)) assert.deepEqual(type, types.bestyrelsens_side, path);
});

test("slukket, beta og manglende række: alle veje ser den gamle holdtype", async () => {
  for (const flag of ["off", "beta", undefined]) {
    const types = await typesByPath(flag);
    for (const [path, type] of Object.entries(types)) assert.equal(type[0], "youth", `${flag} ${path}`);
  }
});

test("slukket: årsmødet og holddannelsen spørger præcis som før", async () => {
  const meeting = makeClient({ abilitiesFlag: "off" });
  await buildBoardMeetingPayload({ supabase: meeting, teamId: TEAM_ID });
  assert.deepEqual(meeting.riderSelects, ["*"]);

  const formation = makeClient({ abilitiesFlag: "off", withMandate: false });
  await ensureMandateForTeamFormation(formation, { teamId: TEAM_ID, seasonNumber: 6, now: new Date(FIXED_NOW) });
  assert.deepEqual(formation.riderSelects, ["*"]);
});

/** Målene, som sæsonskiftet ville sætte dem for samme hold og fokus. */
async function seasonEndGoals(abilitiesFlag, focus, planType = "1yr") {
  const [team] = await loadHumanSeasonEndTeams(makeClient({ abilitiesFlag }));
  return goalsOf(generateBoardGoals({ focus, planType, team, riders: team.riders, standing: STANDING }));
}

test("prøveholdets mål afhænger af holdtypen (ellers beviser prøverne nedenfor intet)", async () => {
  assert.notDeepEqual(await seasonEndGoals("on", "star_signing"), await seasonEndGoals("off", "star_signing"));
});

for (const flag of ["on", "off"]) {
  test(`${flag}: nyt fokus på årsmødet giver samme mål som sæsonskiftet`, async () => {
    const client = makeClient({ abilitiesFlag: flag });
    await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" });
    assert.deepEqual(goalsOf(client.tables.board_mandates[0].goals), await seasonEndGoals(flag, "star_signing"));
  });

  test(`${flag}: nyt fokus direkte i underskriften giver samme mål som sæsonskiftet`, async () => {
    const client = makeClient({ abilitiesFlag: flag });
    await signMandate(client, { teamId: TEAM_ID, mandateId: "m1", focus: "star_signing" });
    const mandate = client.tables.board_mandates[0];
    assert.equal(mandate.status, "active");
    assert.deepEqual(goalsOf(mandate.goals), await seasonEndGoals(flag, "star_signing"));
  });
}

// ── Anmodninger på årsmødet ────────────────────────────────────────────────

const REQUESTS = ["lower_results_pressure", "more_youth_focus", "more_results_focus", "ease_identity_requirements"];

/** Svaret, som bestyrelsens side (POST /board/request) giver på samme anmodning. */
async function pageRequest(abilitiesFlag, requestType, { goals, confidence }) {
  const client = makeClient({ abilitiesFlag });
  // pagination-safe: prøvens egen kopi i hukommelsen med 10 ryttere, ikke PostgREST.
  const { data: riders } = await client.from("riders").select(await resolveBoardIdentityRiderSelect(client));
  const team = { ...TEAM, riders };
  const board = { current_goals: goals, satisfaction: confidence, plan_type: "1yr", focus: "balanced", negotiation_status: "completed", major_pivot_used_at: null };
  const context = { team, standing: STANDING, requestUsedThisSeason: false, reputationEnabled: false };
  return {
    outcome: resolveBoardRequest({ board, requestType, team, standing: STANDING, context }),
    options: buildBoardRequestOptions({ board, context }).map((o) => [o.type, o.disabled, o.disabled_reason_key]),
  };
}

async function meetingRequest(abilitiesFlag, requestType, { goals, confidence }) {
  const client = makeClient({ abilitiesFlag, goals, confidence });
  const { request } = await buildBoardMeetingPayload({ supabase: client, teamId: TEAM_ID });
  await signMandate(client, { teamId: TEAM_ID, mandateId: "m1", request: { type: requestType } });
  return { goals: client.tables.board_mandates[0].goals, options: request.options.map((o) => [o.type, o.disabled, o.disabled_reason_key]) };
}

for (const confidence of [40, 60]) {
  test(`tændt: anmodninger på årsmødet får samme svar som på bestyrelsens side (tillid ${confidence})`, async () => {
    const goals = generateBoardGoals({ focus: "balanced", planType: "1yr", team: TEAM, riders: [], standing: STANDING });
    for (const type of REQUESTS) {
      const input = { goals, confidence };
      const page = await pageRequest("on", type, input);
      const meeting = await meetingRequest("on", type, input);
      assert.deepEqual(meeting.options, page.options, `valgmuligheder, ${type}`);
      const expected = page.outcome.outcome === "rejected" ? goals : page.outcome.updated_board.current_goals;
      assert.deepEqual(goalsOf(meeting.goals), goalsOf(expected), type);
    }
  });
}

test("slukket: anmodninger på årsmødet regnes som før, uden rytterne på holdet", async () => {
  const goals = generateBoardGoals({ focus: "balanced", planType: "1yr", team: TEAM, riders: [], standing: STANDING });
  const { riders: _none, ...bare } = TEAM;
  const context = { team: bare, standing: STANDING, requestUsedThisSeason: false, reputationEnabled: false };
  for (const confidence of [40, 60]) {
    const board = { current_goals: goals, satisfaction: confidence, plan_type: "1yr", focus: "balanced", negotiation_status: "completed", major_pivot_used_at: null };
    const options = buildBoardRequestOptions({ board, context }).map((o) => [o.type, o.disabled, o.disabled_reason_key]);
    for (const type of REQUESTS) {
      const before = resolveBoardRequest({ board, requestType: type, team: bare, standing: STANDING, context });
      const meeting = await meetingRequest("off", type, { goals, confidence });
      assert.deepEqual(meeting.options, options, `valgmuligheder, tillid ${confidence}`);
      assert.deepEqual(goalsOf(meeting.goals), goalsOf(before.outcome === "rejected" ? goals : before.updated_board.current_goals), `${type}, tillid ${confidence}`);
    }
  }
});

test("tændt: kan rytterne ikke hentes, gemmes intet nyt mål", async () => {
  const client = makeClient({ abilitiesFlag: "on", riderError: { message: "timeout" } });
  await assert.rejects(regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" }), /riders lookup failed/);
  assert.equal(client.tables.board_mandates[0].focus, "balanced");
  assert.deepEqual(client.tables.board_mandates[0].goals, []);
});

test("slukket: kan rytterne ikke hentes, svarer årsmødet som før i stedet for at fejle", async () => {
  for (const flag of ["off", undefined]) {
    const client = makeClient({ abilitiesFlag: flag, riderError: { message: "timeout" } });
    await regenerateMandateFocus(client, { teamId: TEAM_ID, focus: "star_signing" });
    assert.equal(client.tables.board_mandates[0].focus, "star_signing");
  }
});

/** Genindplacér holdet ved skiftet. `failReads`: så mange opslag af kontakten fejler først. */
async function sweepReturningTeam(abilitiesFlag, { failReads = 0, ...sweep } = {}) {
  const client = makeClient({ abilitiesFlag, withMandate: false, squadRiders: SPRINT_RIDERS });
  const parked = { ...TEAM, user_id: "u1", parked_at: "2026-11-01T00:00:00Z", next_season_signup_at: "2026-12-01T00:00:00Z" };
  const inactive = { ...TEAM, id: "t2", user_id: "u2", parked_at: null };
  client.tables.teams = [parked, inactive];
  const seen = { reads: 0 };
  const from = client.from;
  client.from = (table) => {
    if (table !== "app_config") return from(table);
    return { ...from(table), select: (columns) => ({
      eq(col, key) {
        const query = from(table).select(columns).eq(col, key);
        if (key !== BOARD_PROFILE_ABILITIES_FLAG_KEY) return query;
        return { maybeSingle: async () => {
          seen.reads += 1;
          return seen.reads <= failReads ? { data: null, error: { message: "timeout" } } : query.maybeSingle();
        } };
      },
    }) };
  };
  const run = (extra = {}) => runParkingSweep({
    supabase: client, seasonId: "s5", now: new Date(FIXED_NOW), mandateSeasonNumber: null,
    teams: [parked, inactive], subscriptions: [],
    users: [{ id: "u1", last_seen: "2026-12-21T00:00:00Z" }, { id: "u2", last_seen: "2026-06-01T00:00:00Z" }],
    pickDivision: async () => ({ division: 2, leagueDivisionId: null }), ...sweep, ...extra,
  });
  return { client, seen, run, goals: () => client.tables.board_mandates.map((m) => goalsOf(m.goals)) };
}

test("genindplaceret hold: skiftets svar bruges, og et fejlende opslag kan ikke give gamle mål", async () => {
  const healthy = await sweepReturningTeam("on", { abilitiesOn: true });
  await healthy.run();
  const old = await sweepReturningTeam("on", { abilitiesOn: false });
  await old.run();
  assert.equal(healthy.goals().length, 1);
  assert.notDeepEqual(healthy.goals(), old.goals(), "prøveholdet skal få andre mål med den gamle holdtype");

  const outage = await sweepReturningTeam("on", { abilitiesOn: true, failReads: Infinity });
  await outage.run();
  assert.equal(outage.seen.reads, 0);
  assert.deepEqual(outage.goals(), healthy.goals());
});

test("genindplacering uden for skiftet: vedvarende fejl stopper før første skrivning, og næste kørsel retter det", async () => {
  const expected = await sweepReturningTeam("on", { abilitiesOn: true });
  await expected.run();
  // Kontakten fejler i alle fire forsøg af første kørsel.
  const sweep = await sweepReturningTeam("on", { failReads: 4 });
  const realSetTimeout = mock.method(globalThis, "setTimeout", (callback) => setImmediate(callback));
  try {
    await assert.rejects(sweep.run(), /4 forsøg \(timeout\)/);
    assert.equal(sweep.goals().length, 0);
    assert.ok(sweep.client.tables.teams[0].parked_at);
    assert.equal(sweep.client.tables.teams[1].parked_at, null, "det inaktive hold må ikke være parkeret før stoppet");
    await sweep.run();
  } finally { realSetTimeout.mock.restore(); }
  assert.equal(sweep.client.tables.teams[0].parked_at, null);
  assert.ok(sweep.client.tables.teams[1].parked_at);
  assert.deepEqual(sweep.goals(), expected.goals());
});

test("genindplacering: er sæsonen allerede kørt, læses kontakten slet ikke", async () => {
  const sweep = await sweepReturningTeam("on", { failReads: Infinity });
  sweep.client.tables.app_config.push({ key: PARKING_SWEEP_MARKER_KEY, value: "s5" });
  assert.equal((await sweep.run()).alreadySwept, true);
  assert.equal(sweep.seen.reads, 0);
});

test("stopbeskeden: en HTML-fejlside giver samme korte tekst hver gang, og en fejl uden tekst viser koden", async () => {
  const messageFor = async (error) => {
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: null, error }) };
    const failure = await readBoardProfileAbilitiesForSeasonEnd({ from: () => chain }, { flagRetrySleep: async () => {} })
      .then(() => null, (e) => e.message);
    assert.ok(failure);
    return failure;
  };
  const page = (ray) => ({ message: `<!DOCTYPE html><html><head><title>x.supabase.co | 522: Connection timed out</title></head><body>Ray ID: ${ray}</body></html>` });
  const first = await messageFor(page("aaa"));
  assert.equal(first, await messageFor(page("bbb")));
  assert.doesNotMatch(first, /<|Ray ID/);
  assert.match(await messageFor({ message: "", code: "57014" }), /\(57014\)/);
});

test("vagt: ingen bestyrelseskode henter ryttere med select(\"*\") uden om kontakten", () => {
  const dir = new URL("./", import.meta.url);
  const files = readdirSync(dir).filter((f) => /^(board|teamProfile|economyEngine)/.test(f) && /\.(js|ts)$/.test(f) && !/\.test\./.test(f));
  assert.ok(files.length > 10);
  const plainStar = /from\(\s*["'`]riders["'`]\s*\)\s*(?:\/\/[^\n]*\n\s*)*\.select\(\s*(?:\)|["'`]\s*\*)/;
  for (const sample of ['from("riders").select("*")', "from('riders')\n  // note\n  .select(`*, team:teams(id)`)", 'from("riders").select()']) assert.match(sample, plainStar);
  const offenders = files.filter((f) => plainStar.test(readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(offenders, []);
});
