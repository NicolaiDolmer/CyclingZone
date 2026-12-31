// #1187 · Tests for live-wiring af løbende bestyrelses-tilfredshed.
// =============================================================================
// Dækker:
//   - resolveCrossedCheckpoint (pure: mid-season-krydsning af race-days-midpoint)
//   - processBoardWeekendFinalization orchestrator:
//       · persisterer satisfaction + budget_modifier + sæson-anker på board_profiles
//       · anker genbruges fra weekend 2 (target-tracking, ingen dobbelt-drift)
//       · selv-healer anker ved sæson-skift (anchor-season-mismatch)
//       · ekskluderer AI-/bank-/test-/frosne hold (match-UI-filter-reglen)
//       · skipper baseline- og pending-planer
//       · hårde konsekvens-lag kun ved mid-season-checkpoint-krydsning
//       · board_test_mode: satisfaction bevæger sig stadig, men konsekvens-
//         motoren får boardTestMode=true (lag 4/5 suppress dér)
//       · ikke-aktiv sæson → no-op (historiske re-imports)
// Selve clamp-/target-mekanikken er dækket i boardWeekendUpdate.test.js.

import test from "node:test";
import assert from "node:assert/strict";

import {
  processBoardWeekendFinalization,
  resolveCrossedCheckpoint,
} from "./boardWeekendFinalization.js";
import { CHECKPOINT_KINDS } from "./boardWeekendUpdate.js";
import { loadGoalContextForBoard } from "./boardGoalContext.js";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";
import { SUPABASE_PAGE_SIZE } from "./supabasePagination.js";

// #2598 · Tynd wrapper om den delte, projektion-aware fake (backend/lib/
// testUtils/fakeSupabase.js). `opts.errorTables` (tabel → fejlbesked, ramte
// tidligere kun upsert) er oversat til den delte helpers `errors`-option.
function makeFakeSupabase(state, opts = {}) {
  const errors = {};
  for (const [table, message] of Object.entries(opts.errorTables ?? {})) {
    errors[table] = { upsert: message };
  }
  const supabase = createFakeSupabase(state, { errors });
  // #5893 · Tro kopi af apply_board_weekend_writes (database/2026-09-28-5893-
  // board-weekend-bulk-write.sql): patch pr. board-id + upsert af events på
  // (board_id, race_id). Én transaktion — en konfigureret event-fejl vælter
  // hele kaldet, præcis som i Postgres, så fallback-stien bliver testet.
  supabase.rpc = async (name, args = {}) => {
    if (name !== "apply_board_weekend_writes") {
      return { data: null, error: { code: "PGRST202", message: `unknown rpc ${name}` } };
    }
    if (opts.missingBulkRpc) {
      return { data: null, error: { code: "PGRST202", message: "function not found" } };
    }
    const eventError = errors.board_satisfaction_events?.upsert;
    state.board_profiles ??= [];
    state.board_satisfaction_events ??= [];
    let profiles = 0;
    for (const { id, ...patch } of args.p_profiles || []) {
      const row = state.board_profiles.find((r) => r.id === id);
      if (!row) continue;
      Object.assign(row, patch);
      profiles += 1;
    }
    // Undertransaktion: en event-fejl ruller IKKE satisfaction tilbage.
    if (eventError) return { data: { profiles, events: 0, events_error: eventError }, error: null };
    for (const ev of args.p_events || []) {
      const existing = state.board_satisfaction_events.find(
        (r) => r.board_id === ev.board_id && r.race_id === ev.race_id,
      );
      if (existing) Object.assign(existing, ev);
      else state.board_satisfaction_events.push({ ...ev });
    }
    return { data: { profiles, events: (args.p_events || []).length, events_error: null }, error: null };
  };
  return supabase;
}

// #2932 · Tæller faktiske .range()-kald pr. tabel på en createFakeSupabase-
// instans. Bruges til at bevise at en query rent faktisk løber igennem
// fetchAllRows (supabasePagination.js) og ikke bare rammer den nye
// .range()-metode på fake'en uden at koden under test reelt kalder den.
function trackRangeCalls(supabase, tables) {
  const counts = Object.fromEntries(tables.map((t) => [t, 0]));
  const originalFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const builder = originalFrom(table);
    if (!tables.includes(table)) return builder;
    return {
      ...builder,
      select(columns) {
        const query = builder.select(columns);
        const originalRange = query.range;
        query.range = (...args) => {
          counts[table] += 1;
          return originalRange(...args);
        };
        // #10080: ryttere læses med readAll, der henter en side med .limit().
        const originalLimit = query.limit;
        query.limit = (...args) => {
          counts[table] += 1;
          return originalLimit(...args);
        };
        return query;
      },
    };
  };
  return counts;
}

// ─── State-fixture ────────────────────────────────────────────────────────────

const SEASON = { id: "season-2", number: 2, status: "active", race_days_completed: 12, race_days_total: 60 };

function makeState(overrides = {}) {
  return {
    teams: [
      {
        id: "team-1", user_id: "user-1", name: "Human Hold", division: 1,
        sponsor_income: 2_500_000, season_1_identity_basis: null, team_dna_key: null,
        is_ai: false, is_bank: false, is_frozen: false, is_test_account: false,
      },
    ],
    board_profiles: [
      {
        id: "board-1", team_id: "team-1", plan_type: "1yr", focus: "balanced",
        satisfaction: 50, budget_modifier: 1.0, current_goals: [],
        negotiation_status: "completed", is_baseline: false,
        seasons_completed: 0, cumulative_stage_wins: 0, cumulative_gc_wins: 0,
        plan_start_season_number: 2, plan_start_sponsor_income: 2_500_000,
        season_start_satisfaction: null, season_start_anchor_season_id: null,
      },
    ],
    season_standings: [
      {
        team_id: "team-1", season_id: "season-2", division: 1, rank_in_division: 4,
        total_points: 120, stage_wins: 1, gc_wins: 0, team: { is_ai: false },
      },
    ],
    riders: [
      { id: "rider-1", team_id: "team-1", firstname: "Test", lastname: "Rytter", is_u25: false, popularity: 10, market_value: 100_000, salary: 10_000 },
    ],
    loans: [],
    board_plan_snapshots: [],
    ...overrides,
  };
}

// Stub-mekanik: deterministisk bevægelse uafhængig af mål-evaluering.
function stubComputeUpdate({ newSatisfaction = 45, newModifier = 1.0, goalsMet = 0, goalsTotal = 0 } = {}) {
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    return {
      previousSatisfaction: args.board.satisfaction,
      seasonStartSatisfaction: args.seasonStartSatisfaction,
      newSatisfaction,
      newModifier,
      goalsMet,
      goalsTotal,
      appliedDelta: newSatisfaction - args.board.satisfaction,
    };
  };
  fn.calls = calls;
  return fn;
}

function baseDeps(overrides = {}) {
  return {
    isBoardTestModeActive: async () => false,
    loadGoalContext: async () => ({ divisionManagerCount: 1 }),
    evaluateAndApplyConsequences: async () => ({ applied: [], skipped: [] }),
    notifyTeamOwner: async () => ({ delivered: true }),
    ...overrides,
  };
}

// ─── resolveCrossedCheckpoint (pure) ──────────────────────────────────────────

test("resolveCrossedCheckpoint: krydsning af midpoint → mid_season", () => {
  assert.equal(
    resolveCrossedCheckpoint({ previousRaceDaysCompleted: 24, raceDaysCompleted: 30, raceDaysTotal: 60 }),
    CHECKPOINT_KINDS.MID_SEASON,
  );
  // Spring HEN OVER midpoint tæller også som krydsning.
  assert.equal(
    resolveCrossedCheckpoint({ previousRaceDaysCompleted: 28, raceDaysCompleted: 36, raceDaysTotal: 60 }),
    CHECKPOINT_KINDS.MID_SEASON,
  );
});

test("resolveCrossedCheckpoint: ingen krydsning → null", () => {
  // Før midpoint
  assert.equal(resolveCrossedCheckpoint({ previousRaceDaysCompleted: 6, raceDaysCompleted: 12, raceDaysTotal: 60 }), null);
  // Allerede forbi midpoint (idempotens ved re-import: prev == new)
  assert.equal(resolveCrossedCheckpoint({ previousRaceDaysCompleted: 30, raceDaysCompleted: 30, raceDaysTotal: 60 }), null);
  assert.equal(resolveCrossedCheckpoint({ previousRaceDaysCompleted: 36, raceDaysCompleted: 42, raceDaysTotal: 60 }), null);
});

test("resolveCrossedCheckpoint: sæson-slut håndteres IKKE her (processSeasonEnd ejer det)", () => {
  assert.equal(resolveCrossedCheckpoint({ previousRaceDaysCompleted: 54, raceDaysCompleted: 60, raceDaysTotal: 60 }), null);
});

test("resolveCrossedCheckpoint: ukendt udgangspunkt (prev=null) → aldrig checkpoint", () => {
  assert.equal(resolveCrossedCheckpoint({ previousRaceDaysCompleted: null, raceDaysCompleted: 30, raceDaysTotal: 60 }), null);
});

// ─── Orchestrator ─────────────────────────────────────────────────────────────

test("weekend-finalization persisterer satisfaction + modifier + anker på board_profiles", async () => {
  const state = makeState();
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 45, newModifier: 1.0 });

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(summary.boards_updated, 1);
  assert.equal(summary.errors, 0);
  const board = state.board_profiles[0];
  assert.equal(board.satisfaction, 45);
  assert.equal(board.budget_modifier, 1.0);
  // Første weekend i sæsonen: anker = den uberørte start-værdi + sæson-id.
  assert.equal(board.season_start_satisfaction, 50);
  assert.equal(board.season_start_anchor_season_id, "season-2");
});

test("weekend 2+: gemt anker genbruges som target-anker (ingen dobbelt-drift)", async () => {
  const state = makeState();
  // Weekend 1 har allerede flyttet værdien og skrevet ankeret.
  state.board_profiles[0].satisfaction = 45;
  state.board_profiles[0].season_start_satisfaction = 50;
  state.board_profiles[0].season_start_anchor_season_id = "season-2";
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 40 });

  await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 12,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(compute.calls.length, 1);
  assert.equal(compute.calls[0].seasonStartSatisfaction, 50, "ankeret skal være sæson-START-værdien, ikke den løbende");
  assert.equal(state.board_profiles[0].season_start_satisfaction, 50, "ankeret må ikke re-ankres midt i sæsonen");
});

test("sæson-skift selv-healer ankeret (anchor-season-mismatch → re-anker)", async () => {
  const state = makeState();
  state.board_profiles[0].satisfaction = 38;
  state.board_profiles[0].season_start_satisfaction = 50;
  state.board_profiles[0].season_start_anchor_season_id = "season-1"; // GAMMEL sæson
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 40 });

  await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 0,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(compute.calls[0].seasonStartSatisfaction, 38, "ny sæson → anker = aktuel (uberørt) værdi");
  assert.equal(state.board_profiles[0].season_start_anchor_season_id, "season-2");
  assert.equal(state.board_profiles[0].season_start_satisfaction, 38);
});

test("AI-/bank-/test-/frosne hold ekskluderes (match-UI-filter)", async () => {
  const state = makeState();
  state.teams.push(
    { id: "team-ai", user_id: null, name: "AI", division: 1, sponsor_income: 0, is_ai: true, is_bank: false, is_frozen: false, is_test_account: false },
    { id: "team-test", user_id: "u-t", name: "Testkonto", division: 1, sponsor_income: 0, is_ai: false, is_bank: false, is_frozen: false, is_test_account: true },
    { id: "team-frozen", user_id: "u-f", name: "Frossen", division: 1, sponsor_income: 0, is_ai: false, is_bank: false, is_frozen: true, is_test_account: false },
  );
  for (const teamId of ["team-ai", "team-test", "team-frozen"]) {
    state.board_profiles.push({
      id: `board-${teamId}`, team_id: teamId, plan_type: "1yr", focus: "balanced",
      satisfaction: 50, budget_modifier: 1.0, current_goals: [],
      negotiation_status: "completed", is_baseline: false, seasons_completed: 0,
      cumulative_stage_wins: 0, cumulative_gc_wins: 0,
    });
    state.season_standings.push({
      team_id: teamId, season_id: "season-2", division: 1, rank_in_division: 9,
      total_points: 1, stage_wins: 0, gc_wins: 0, team: { is_ai: teamId === "team-ai" },
    });
  }
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 45 });

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(summary.boards_updated, 1, "kun det rigtige human-hold opdateres");
  assert.equal(state.board_profiles.find((b) => b.team_id === "team-ai").satisfaction, 50);
  assert.equal(state.board_profiles.find((b) => b.team_id === "team-test").satisfaction, 50);
  assert.equal(state.board_profiles.find((b) => b.team_id === "team-frozen").satisfaction, 50);
});

test("pending-planer skippes fortsat; baseline-boards deltager nu (#2521)", async () => {
  const state = makeState();
  state.teams[0].balance = 100_000;
  state.board_profiles.push(
    { id: "board-baseline", team_id: "team-1", plan_type: "baseline", is_baseline: true, negotiation_status: "completed", satisfaction: 50, budget_modifier: 1.0, current_goals: [] },
    { id: "board-pending", team_id: "team-1", plan_type: "3yr", is_baseline: false, negotiation_status: "pending", satisfaction: 50, current_goals: [] },
  );
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 45 });

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  // team-1's negotiated 1yr-board + dens baseline-søster-row opdateres begge.
  // Den PENDING 3yr-forhandling ("ikke-signeret endnu") skippes fortsat.
  assert.equal(summary.boards_updated, 2);
  assert.equal(summary.baseline_boards_updated, 1);
  assert.notEqual(state.board_profiles.find((b) => b.id === "board-baseline").satisfaction, 50,
    "baseline-satisfaction skal bevæge sig — den er ikke længere låst på 50");
  assert.equal(state.board_profiles.find((b) => b.id === "board-baseline").budget_modifier, 1.0,
    "budget_modifier ændres ALDRIG for baseline");
  assert.equal(state.board_profiles.find((b) => b.id === "board-pending").satisfaction, 50);
});

// ─── #2521 · Baseline-bestyrelsen lever ────────────────────────────────────────

test("#2521 · baseline-boards bevæger sig mod percentil+økonomi-target, ALDRIG budget_modifier eller hårde konsekvenser", async () => {
  const state = makeState(); // team-1: negotiated 1yr-board, uændret sti
  state.teams.push(
    { id: "team-base-a", user_id: "u-a", name: "Baseline A", division: 1, sponsor_income: 100, balance: 100_000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false },
    { id: "team-base-b", user_id: "u-b", name: "Baseline B", division: 1, sponsor_income: 100, balance: 100_000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false },
  );
  state.board_profiles.push(
    { id: "board-base-a", team_id: "team-base-a", plan_type: "baseline", is_baseline: true, negotiation_status: "completed", satisfaction: 50, budget_modifier: 1.0, current_goals: [] },
    { id: "board-base-b", team_id: "team-base-b", plan_type: "baseline", is_baseline: true, negotiation_status: "completed", satisfaction: 50, budget_modifier: 1.0, current_goals: [] },
  );
  state.season_standings.push(
    { team_id: "team-base-a", season_id: "season-2", division: 1, league_division_id: 9, rank_in_division: 1, stage_wins: 0, gc_wins: 0, team: { is_ai: false, is_bank: false, is_frozen: false, is_test_account: false } },
    { team_id: "team-base-b", season_id: "season-2", division: 1, league_division_id: 9, rank_in_division: 2, stage_wins: 0, gc_wins: 0, team: { is_ai: false, is_bank: false, is_frozen: false, is_test_account: false } },
  );
  const supabase = makeFakeSupabase(state);
  const consequenceCalls = [];

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON, race_days_completed: 30 }, // krydser midpoint (60/2=30) fra 24
    previousRaceDaysCompleted: 24,
    deps: baseDeps({
      computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 45 }),
      evaluateAndApplyConsequences: async (args) => { consequenceCalls.push(args); return { applied: [{ layer: 2 }] }; },
    }),
  });

  assert.equal(summary.checkpoint, CHECKPOINT_KINDS.MID_SEASON);
  const boardA = state.board_profiles.find((b) => b.id === "board-base-a"); // rank 1 → percentil 1
  const boardB = state.board_profiles.find((b) => b.id === "board-base-b"); // rank 2 → percentil 0
  // target A = 50 + 18 (percentil 1) + 5 (sund saldo) = 73 → op-clamp 8 → 58.
  // target B = 50 − 18 (percentil 0) + 5 (sund saldo) = 37 → ned-clamp 5 → 45.
  assert.equal(boardA.satisfaction, 58);
  assert.equal(boardB.satisfaction, 45);
  assert.equal(boardA.budget_modifier, 1.0, "budget_modifier RØRES ikke af baseline-mekanikken");
  assert.equal(boardB.budget_modifier, 1.0);

  // Kun team-1's NEGOTIEREDE board må ramme evaluateAndApplyConsequences ved
  // checkpointet — baseline-boards springes eksplicit over (design-krav #2521 pkt 3).
  assert.equal(consequenceCalls.length, 1);
  assert.equal(consequenceCalls[0].board.id, "board-1");
  assert.ok(!consequenceCalls.some((call) => call.board.is_baseline), "baseline-boards får ALDRIG hårde konsekvens-lag");
  assert.equal(summary.baseline_boards_updated, 2);
  assert.equal(summary.boards_updated, 3); // 1 negotieret + 2 baseline
});

test("#2521 · baseline-boards skriver board_satisfaction_events uden goals (0/0, reason_category null)", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Baseline-hold", balance: 5000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "baseline", is_baseline: true, negotiation_status: "completed", satisfaction: 50, budget_modifier: 1.0, current_goals: [] }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, rank_in_division: 1, stage_wins: 0, gc_wins: 0, team: { is_ai: false } }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);

  const summary = await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r9", name: "Baseline-testløb" },
    deps: { isBoardTestModeActive: async () => false, notifyTeamOwner: async () => ({}) },
  });

  assert.equal(summary.baseline_boards_updated, 1);
  assert.equal(state.board_satisfaction_events.length, 1);
  const ev = state.board_satisfaction_events[0];
  assert.equal(ev.board_id, "b1");
  assert.equal(ev.goals_met, 0);
  assert.equal(ev.goals_total, 0);
  assert.equal(ev.reason_category, null);
  assert.equal(state.board_profiles[0].budget_modifier, 1.0);
});

test("hårde konsekvens-lag kører KUN ved mid-season-krydsning", async () => {
  // 1) Ingen krydsning → ingen konsekvens-evaluering
  {
    const state = makeState();
    const supabase = makeFakeSupabase(state);
    const consequenceCalls = [];
    await processBoardWeekendFinalization({
      supabase,
      season: { ...SEASON, race_days_completed: 12 },
      previousRaceDaysCompleted: 6,
      deps: baseDeps({
        computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 10 }), // langt under alle tærskler
        evaluateAndApplyConsequences: async (args) => { consequenceCalls.push(args); return { applied: [] }; },
      }),
    });
    assert.equal(consequenceCalls.length, 0, "satisfaction under tærskel mellem checkpoints må IKKE udløse hårde lag");
  }

  // 2) Krydsning af midpoint → konsekvens-evaluering med den nye satisfaction
  {
    const state = makeState();
    const supabase = makeFakeSupabase(state);
    const consequenceCalls = [];
    const summary = await processBoardWeekendFinalization({
      supabase,
      season: { ...SEASON, race_days_completed: 30 },
      previousRaceDaysCompleted: 24,
      deps: baseDeps({
        computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 35, goalsMet: 1, goalsTotal: 4 }),
        evaluateAndApplyConsequences: async (args) => { consequenceCalls.push(args); return { applied: [{ layer: 2 }] }; },
      }),
    });
    assert.equal(summary.checkpoint, CHECKPOINT_KINDS.MID_SEASON);
    assert.equal(consequenceCalls.length, 1);
    assert.equal(consequenceCalls[0].newSatisfaction, 35);
    assert.equal(consequenceCalls[0].planIsComplete, false);
    assert.equal(consequenceCalls[0].boardTestMode, false);
    assert.equal(summary.consequences_applied, 1);
  }
});

test("board_test_mode: satisfaction bevæger sig stadig, men konsekvens-motoren får boardTestMode=true", async () => {
  const state = makeState();
  const supabase = makeFakeSupabase(state);
  const consequenceCalls = [];

  await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON, race_days_completed: 30 },
    previousRaceDaysCompleted: 24,
    deps: baseDeps({
      isBoardTestModeActive: async () => true,
      computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 14, newModifier: 0.8 }),
      evaluateAndApplyConsequences: async (args) => { consequenceCalls.push(args); return { applied: [] }; },
    }),
  });

  // Satisfaction + modifier persisteres synligt — test-mode fryser kun
  // ØKONOMI-effekten (processSeasonStart tvinger 1.0; lag 4/5 suppress nedenfor).
  assert.equal(state.board_profiles[0].satisfaction, 14);
  assert.equal(state.board_profiles[0].budget_modifier, 0.8);
  assert.equal(consequenceCalls.length, 1);
  assert.equal(consequenceCalls[0].boardTestMode, true, "lag 4/5-suppress styres af flaget i boardConsequences");
});

test("ikke-aktiv sæson → no-op (historiske re-imports flytter ikke satisfaction)", async () => {
  const state = makeState();
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 45 });

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON, status: "completed" },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(summary.skipped_reason, "season_not_active");
  assert.equal(summary.boards_updated, 0);
  assert.equal(state.board_profiles[0].satisfaction, 50);
});

test("hold uden standing endnu skippes (ingen løbsdata → intet target)", async () => {
  const state = makeState({ season_standings: [] });
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 45 });

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(summary.boards_updated, 0);
  assert.equal(state.board_profiles[0].satisfaction, 50);
});

test("integrationssti: ægte mekanik (uden stub) flytter højst ±5 og persisterer modifier konsistent", async () => {
  const state = makeState();
  // Mål der tydeligt missess → negativt target, clamped til -5 pr. weekend.
  state.board_profiles[0].current_goals = [
    { type: "stage_wins", target: 30, label: "30 etapesejre", category: "results", weight: 1 },
  ];
  const supabase = makeFakeSupabase(state);

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps(), // ingen computeWeekendUpdate-stub → ægte boardWeekendUpdate
  });

  assert.equal(summary.boards_updated, 1);
  const board = state.board_profiles[0];
  assert.ok(Math.abs(board.satisfaction - 50) <= 5, `bevægelse clamped ±5, fik ${board.satisfaction}`);
  assert.ok(board.budget_modifier >= 0.8 && board.budget_modifier <= 1.2, "modifier i lag-1-båndet");
});

// ─── #1451 · board_satisfaction_events-logging (visnings-only) ─────────────────

test("skriver board_satisfaction_events pr. board når race medsendes", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, stage_wins: 1, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r9", name: "Critérium du Dauphiné" },
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3,
        evaluation: { feedback: { strongest_category: "results", weakest_category: "identity" } },
      }),
    },
  });
  assert.equal(state.board_satisfaction_events.length, 1);
  const ev = state.board_satisfaction_events[0];
  assert.equal(ev.board_id, "b1");
  assert.equal(ev.race_id, "r9");
  assert.equal(ev.race_name, "Critérium du Dauphiné");
  assert.equal(ev.satisfaction_delta, 3);
  assert.equal(ev.reason_category, "results");
});

// ── #3514 fase 1-rest: skyggemodellens weekend-sync ─────────────────────────

test("#3514: kalder mandat-motorens weekend-sync for 1yr-boardet med den GENBRUGTE evaluering", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, stage_wins: 1, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  const evaluation = { feedback: { satisfaction_delta: 3, strongest_category: "results" } };
  const calls = [];
  await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r9", name: "Critérium du Dauphiné" },
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3, evaluation,
      }),
      applyMandateWeekendSync: async (sb, args) => { calls.push(args); return { confidence: 61 }; },
    },
  });
  assert.equal(calls.length, 1, "kaldes for det ikke-baseline 1yr-board");
  assert.equal(calls[0].teamId, "t1");
  assert.equal(calls[0].seasonId, "s2");
  assert.equal(calls[0].evaluation, evaluation, "genbruger evalueringen 1:1, regner intet nyt");
  assert.equal(calls[0].raceId, "r9");
  assert.equal(calls[0].raceName, "Critérium du Dauphiné");
});

test("#3514: en fejlende mandat-sync vælter ALDRIG den spillervendte weekend-opdatering", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, stage_wins: 1, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  const summary = await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3, evaluation: { feedback: {} },
      }),
      applyMandateWeekendSync: async () => { throw new Error("boom"); },
    },
  });
  assert.equal(state.board_profiles[0].satisfaction, 53, "board_profiles er stadig opdateret");
  assert.equal(summary.mandate_relations_synced, 0);
  assert.equal(summary.errors, 1);
});

test("skriver IKKE event når race mangler", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, stage_wins: 0, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3, evaluation: { feedback: {} },
      }),
    },
  });
  assert.equal(state.board_satisfaction_events.length, 0);
});

test("event-skrive-fejl tæller i errors uden at vælte mekanikken", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, stage_wins: 1, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state, { errorTables: { board_satisfaction_events: "boom" } });
  const summary = await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r9", name: "Critérium du Dauphiné" },
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3,
        evaluation: { feedback: { strongest_category: "results" } },
      }),
    },
  });
  // Sikkerheds-egenskaben: en event-skrive-fejl må aldrig vælte eller ændre mekanikken.
  assert.ok(summary.errors >= 1, "event-fejl tælles i summary.errors");
  assert.equal(summary.boards_updated, 1, "satisfaction-opdateringen lykkedes stadig");
  assert.equal(state.board_profiles[0].satisfaction, 53, "satisfaction blev persisteret trods event-fejl");
  assert.equal(state.board_satisfaction_events.length, 0, "intet event-row blev skrevet på fejl");
});

// ─── #3144 · board reagerer IKKE på løb fra en pulje holdet ikke er i ────────

test("#3144 · skriver IKKE event når løbets pulje afviger fra holdets pulje", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha (Division 2)", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    // Holdet sidder i pulje 10 (Division 2) — løbet der finaliserer er pulje 20 (Division 3).
    season_standings: [{ team_id: "t1", season_id: "s2", division: 2, league_division_id: 10, stage_wins: 0, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  const summary = await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r-div3", name: "Division 3-løb holdet ikke kørte", league_division_id: 20 },
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3,
        evaluation: { feedback: { strongest_category: "results" } },
      }),
    },
  });

  // Satisfaction-mekanikken (målt på holdets EGEN standing) kører stadig —
  // kun det race-mærkede event, der driver den viste "reaktion", udelades.
  assert.equal(summary.boards_updated, 1);
  assert.equal(state.board_profiles[0].satisfaction, 53);
  assert.equal(state.board_satisfaction_events.length, 0, "intet event for et løb udenfor holdets pulje");
});

test("#3144 · skriver event når løbets pulje MATCHER holdets pulje", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha (Division 2)", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 2, league_division_id: 10, stage_wins: 1, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r-div2", name: "Eget Division 2-løb", league_division_id: 10 },
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3,
        evaluation: { feedback: { strongest_category: "results" } },
      }),
    },
  });

  assert.equal(state.board_satisfaction_events.length, 1);
  assert.equal(state.board_satisfaction_events[0].race_id, "r-div2");
});

test("#3144 · løb UDEN pulje-id filtrerer ikke (bagudkompatibel default)", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Alpha", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "1yr", is_baseline: false, negotiation_status: "completed", satisfaction: 50, seasons_completed: 0 }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 2, league_division_id: 10, stage_wins: 1, gc_wins: 0 }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const supabase = makeFakeSupabase(state);
  await processBoardWeekendFinalization({
    supabase, season, previousRaceDaysCompleted: 8,
    race: { id: "r-legacy", name: "Legacy-løb uden pulje-felt" },
    deps: {
      isBoardTestModeActive: async () => false,
      loadGoalContext: async () => ({}),
      computeWeekendUpdate: () => ({
        previousSatisfaction: 50, newSatisfaction: 53, appliedDelta: 3,
        newModifier: 1.0, goalsMet: 2, goalsTotal: 3,
        evaluation: { feedback: { strongest_category: "results" } },
      }),
    },
  });

  assert.equal(state.board_satisfaction_events.length, 1, "ukendt pulje på løbet → ingen filtrering (matcher adfærd før #3144)");
});

// ─── #2308 · Kontekst-paritet: leagueDivisionId skal med i weekend-stien ──────

test("#2308 · weekend-stien sender leagueDivisionId (pulje-id) videre til loadGoalContext", async () => {
  // Før fixen kaldte weekend-stien loadGoalContextFn UDEN leagueDivisionId, så
  // divisionManagerCount faldt tilbage til tier-bred tælling mens /board/status
  // + season-end er pulje-baseret (#1608) → relative_rank-målet konvergerede
  // mod et target season-end ikke reproducerede.
  const state = makeState();
  state.season_standings[0].league_division_id = 42;
  const supabase = makeFakeSupabase(state);
  const compute = stubComputeUpdate({ newSatisfaction: 45, newModifier: 1.0 });

  const loadGoalContextCalls = [];
  const loadGoalContext = async (args) => {
    loadGoalContextCalls.push(args);
    return { divisionManagerCount: 1 };
  };

  await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute, loadGoalContext }),
  });

  assert.equal(loadGoalContextCalls.length, 1);
  assert.equal(loadGoalContextCalls[0].leagueDivisionId, 42,
    "weekend-stien skal sende standing.league_division_id som leagueDivisionId");
});

// ─── #2932 · riders/board_profiles/loans pagineres forbi 1000-rows-loftet ─────

test("#2932: riders/board_profiles/loans pagineres forbi 1000-row-loftet (samme klasse som #2907)", async () => {
  // Reproducerer prod-fundet 25/7 (issue #2932): boardWeekendFinalization hentede
  // riders/board_profiles/loans med .in() UDEN .range() — PostgREST returnerer
  // stille kun første side (SUPABASE_PAGE_SIZE rækker), ingen fejl, ingen tom
  // række, bare fravær. Prod havde 2.652 ryttere på 156 menneskehold — langt over
  // loftet — og denne funktion kører efter HVER løbsweekend hele sæsonen.
  //
  // team-b herunder ligger UDELUKKENDE på side 2 (zero-padded id'er, så
  // string-sortering == numerisk rækkefølge), for at reproducere netop det
  // scenarie: et hold hvis ryttere falder uden for side 1.
  const pageSize = SUPABASE_PAGE_SIZE;
  const teamBRiderCount = 50;

  const state = makeState({ riders: [] });
  state.teams.push({
    id: "team-b", user_id: "user-b", name: "Team B", division: 1,
    sponsor_income: 2_500_000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false,
  });
  state.board_profiles.push({
    id: "board-b", team_id: "team-b", plan_type: "1yr", focus: "balanced",
    satisfaction: 50, budget_modifier: 1.0, current_goals: [],
    negotiation_status: "completed", is_baseline: false,
    seasons_completed: 0, cumulative_stage_wins: 0, cumulative_gc_wins: 0,
    plan_start_season_number: 2, plan_start_sponsor_income: 2_500_000,
    season_start_satisfaction: null, season_start_anchor_season_id: null,
  });
  state.season_standings.push({
    team_id: "team-b", season_id: "season-2", division: 1, rank_in_division: 5,
    total_points: 80, stage_wins: 0, gc_wins: 0, team: { is_ai: false },
  });
  state.loans.push({ id: "loan-b", team_id: "team-b", status: "active" });

  for (let i = 1; i <= pageSize; i += 1) {
    state.riders.push({
      id: `r${String(i).padStart(5, "0")}`, team_id: "team-1",
      firstname: "A", lastname: `${i}`, is_u25: false, popularity: 10, market_value: 100_000, salary: 10_000,
    });
  }
  for (let i = 1; i <= teamBRiderCount; i += 1) {
    state.riders.push({
      id: `r${String(pageSize + i).padStart(5, "0")}`, team_id: "team-b",
      firstname: "B", lastname: `${i}`, is_u25: false, popularity: 10, market_value: 100_000, salary: 10_000,
    });
  }

  const supabase = makeFakeSupabase(state);
  // #2951 · teams/season_standings var deferred i #2932-PR-bodyen ("under
  // loftet i dag, samme udskydelse") — nu også pagineret. Tracket sammen med
  // de tre allerede-pagineret tabeller for at bevise klassen er tom i denne fil.
  const rangeCallsByTable = trackRangeCalls(supabase, ["teams", "season_standings", "board_profiles", "riders", "loans"]);
  const compute = stubComputeUpdate({ newSatisfaction: 45, newModifier: 1.0 });

  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({ computeWeekendUpdate: compute }),
  });

  assert.equal(summary.errors, 0);
  assert.equal(summary.boards_updated, 2, "begge hold (team-1 + team-b) skal opdateres");

  assert.ok(rangeCallsByTable.riders >= 2, "riders-loadet skal hente mindst 2 sider (1050 ryttere > page-size)");

  const teamBCall = compute.calls.find((call) => call.team.id === "team-b");
  assert.ok(teamBCall, "team-b skal evalueres");
  assert.equal(
    teamBCall.team.riders.length,
    teamBRiderCount,
    "team-b (UDELUKKENDE side 2) må IKKE fremstå tom — dette var #2932-bugget (delvist datagrundlag for board-evaluering)"
  );
  const teamACall = compute.calls.find((call) => call.team.id === "team-1");
  assert.equal(teamACall.team.riders.length, pageSize, "team-1 (side 1) skal have alle sine ryttere");

  // board_profiles og loans er lavere-kardinalitet i prod (435/≤367 rækker 25/7),
  // men skal GENNEM samme fetchAllRows-sti (mindst 1 range()-kald hver) — ikke et
  // rå .select().in() der stille kunne trunkere ved en fremtidig vækst.
  assert.ok(rangeCallsByTable.board_profiles >= 1, "board_profiles skal hentes via fetchAllRows (range())");
  assert.ok(rangeCallsByTable.loans >= 1, "loans skal hentes via fetchAllRows (range())");
  // #2951 · teams (153/1000 25/7) og season_standings (367/1000 25/7) var
  // BEVIDST udskudt i #2932-PR-bodyen — nu pagineret via samme fetchAllRows-sti.
  assert.ok(rangeCallsByTable.teams >= 1, "teams skal hentes via fetchAllRows (range())");
  assert.ok(rangeCallsByTable.season_standings >= 1, "season_standings skal hentes via fetchAllRows (range())");
});

// ─── #5182 · Kald-budget: board-trinnet må ikke skalere med antal hold ────────

// Tæller hvert query-build (`supabase.from(...)`) = én round-trip. fetchAllRows
// kalder buildQuery() pr. side, så paginering tælles ærligt med.
function countSupabaseCalls(supabase) {
  const counts = { total: 0, byTable: new Map() };
  const originalFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    counts.total += 1;
    counts.byTable.set(table, (counts.byTable.get(table) || 0) + 1);
    return originalFrom(table);
  };
  return counts;
}

// Population med `teamCount` menneskehold, ét completed 1yr-board hver, standing,
// rytter og et plan-snapshot — samme form som prod-stien der måltes 12/9.
function makePopulationState(teamCount) {
  const state = {
    teams: [], board_profiles: [], season_standings: [], riders: [], loans: [],
    board_plan_snapshots: [], board_satisfaction_events: [], app_config: [],
    race_results: [], finance_transactions: [],
  };
  for (let i = 0; i < teamCount; i += 1) {
    const teamId = `team-${String(i).padStart(3, "0")}`;
    state.teams.push({
      id: teamId, user_id: `user-${i}`, name: `Hold ${i}`, division: 1,
      sponsor_income: 2_500_000, balance: 100_000,
      is_ai: false, is_bank: false, is_frozen: false, is_test_account: false,
    });
    state.board_profiles.push({
      id: `board-${String(i).padStart(3, "0")}`, team_id: teamId, plan_type: "1yr",
      focus: "balanced", satisfaction: 50, budget_modifier: 1.0, current_goals: [],
      negotiation_status: "completed", is_baseline: false, seasons_completed: 0,
      cumulative_stage_wins: 0, cumulative_gc_wins: 0,
      plan_start_season_number: 1, plan_start_sponsor_income: 2_500_000,
    });
    state.season_standings.push({
      id: `standing-${i}`, team_id: teamId, season_id: "season-2", division: 1,
      league_division_id: 1, rank_in_division: (i % 20) + 1, total_points: 100,
      stage_wins: 0, gc_wins: 0, team: { is_ai: false, is_bank: false, is_frozen: false, is_test_account: false },
    });
    state.riders.push({
      id: `rider-${i}`, team_id: teamId, firstname: "A", lastname: `${i}`,
      is_u25: false, popularity: 10, market_value: 100_000, salary: 10_000,
    });
    state.board_plan_snapshots.push({
      id: `snap-${String(i).padStart(3, "0")}`, team_id: teamId,
      board_id: `board-${String(i).padStart(3, "0")}`, season_id: "season-1",
      season_number: 1, season_within_plan: 1, created_at: "2026-01-01T00:00:00.000Z",
      goals_met: 1, goals_total: 3, satisfaction_delta: -2, u25_stat_sum: 100, u25_count: 4,
    });
  }
  return state;
}

// Bevidst UDEN loadGoalContext-stub: det er netop den rigtige loader (og dens
// fem sæson-brede opslag) målingen 12/9 fandt i per-hold-løkken.
function realGoalContextDeps() {
  return {
    isBoardTestModeActive: async () => false,
    notifyTeamOwner: async () => ({ delivered: true }),
    computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 45, newModifier: 1.0 }),
  };
}

async function measureCallsForPopulation(teamCount) {
  const state = makePopulationState(teamCount);
  const supabase = makeFakeSupabase(state);
  const counts = countSupabaseCalls(supabase);
  const summary = await processBoardWeekendFinalization({
    supabase,
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    race: { id: "race-1", name: "Målt løb" },
    deps: realGoalContextDeps(),
  });
  return { counts, summary };
}

test("#5182: board-finalization bruger <=5 DB-kald pr. hold (var ~10 i denne harness, ~26 i prod 12/9)", async () => {
  const teamCount = 24;
  const { counts, summary } = await measureCallsForPopulation(teamCount);

  assert.equal(summary.errors, 0);
  assert.equal(summary.boards_updated, teamCount, "alle hold skal stadig opdateres");
  assert.equal(summary.events_written, teamCount);

  const perTeam = counts.total / teamCount;
  assert.ok(
    perTeam <= 5,
    `board-trinnet skal bruge <=5 kald pr. hold, brugte ${perTeam.toFixed(2)} (${counts.total} kald / ${teamCount} hold)`
  );

  // De sæson-brede kilder må IKKE længere læses pr. hold. Med 24 hold i ÉN
  // .in()-chunk og under 1000 rækker pr. tabel er ét opslag pr. kilde nok.
  assert.ok(
    (counts.byTable.get("race_results") || 0) <= 3,
    `race_results skal læses som prefetch (<=3 opslag), blev læst ${counts.byTable.get("race_results")} gange`
  );
  assert.ok(
    (counts.byTable.get("finance_transactions") || 0) <= 2,
    `finance_transactions skal læses som prefetch (<=2 opslag), blev læst ${counts.byTable.get("finance_transactions")} gange`
  );
  assert.ok(
    (counts.byTable.get("board_plan_snapshots") || 0) <= 2,
    `board_plan_snapshots må kun læses én gang for hele populationen (dobbelt-læsningen pr. hold er væk), blev læst ${counts.byTable.get("board_plan_snapshots")} gange`
  );
});

// #5182 · Regressionsvagt for 2b-prefetchens SELECT-liste. Den tidligere
// ækvivalens-test i boardGoalContext.test.js byggede prefetched.snapshots
// direkte fra den rå fixture (alle kolonner) og kunne derfor ikke se at
// select-strengen her manglede u25_stat_sum/u25_count. Denne test går gennem
// den FAKTISKE select i boardWeekendFinalization.js; fake'en projicerer som
// PostgREST, så en kolonne der ikke står i select'en bliver undefined — præcis
// som i prod. Uden kolonnerne bliver plan-start-U25-baselinen permanent null
// og u25_development_delta scorer awaiting_data i stedet for en rigtig værdi.
test("#5182: 2b-prefetchen bærer U25-baseline-kolonnerne videre til goal-context", async () => {
  const state = makeState({
    board_plan_snapshots: [
      {
        id: "snap-1", team_id: "team-1", board_id: "board-1", season_id: "season-1",
        season_number: 2, season_within_plan: 1, created_at: "2026-01-01T00:00:00.000Z",
        goals_met: 1, goals_total: 3, satisfaction_delta: -2,
        u25_stat_sum: 100, u25_count: 5,
      },
    ],
  });
  const seenSnapshots = [];
  const summary = await processBoardWeekendFinalization({
    supabase: makeFakeSupabase(state),
    season: { ...SEASON },
    previousRaceDaysCompleted: 6,
    deps: baseDeps({
      computeWeekendUpdate: stubComputeUpdate(),
      loadGoalContext: async (args) => {
        seenSnapshots.push(...(args.prefetched?.snapshots || []));
        return loadGoalContextForBoard(args);
      },
    }),
  });

  assert.equal(summary.errors, 0);
  assert.equal(seenSnapshots.length, 1, "boardets snapshot skal nå frem via prefetchen");
  assert.equal(seenSnapshots[0].u25_stat_sum, 100, "u25_stat_sum må ikke være projiceret væk af 2b-select'en");
  assert.equal(seenSnapshots[0].u25_count, 5, "u25_count må ikke være projiceret væk af 2b-select'en");
});

test("#5182: marginalprisen pr. ekstra hold er kun holdets EGNE skrivninger", async () => {
  // Den strukturelle egenskab: prefetchen er fast overhead, så forskellen
  // mellem to populationsstørrelser må kun være de pr.-hold-kald der ER
  // hold-specifikke (board_profiles-update, event-upsert, mandat-flag).
  const small = await measureCallsForPopulation(8);
  const large = await measureCallsForPopulation(32);

  const marginal = (large.counts.total - small.counts.total) / (32 - 8);
  assert.ok(
    marginal <= 3,
    `marginalprisen pr. hold skal være <=3 kald, var ${marginal.toFixed(2)}`
  );
});

test("#2932: fejl i pagineret riders-load kaster med samme besked-format som før", async () => {
  const state = makeState();
  // errorTables i makeFakeSupabase rammer kun upsert; simulér i stedet en
  // select-fejl direkte på riders-tabellen via den lave-niveau errors-option.
  const supabaseWithReadError = createFakeSupabase(state, {
    errors: { riders: { select: "connection reset" } },
  });

  await assert.rejects(
    () => processBoardWeekendFinalization({
      supabase: supabaseWithReadError,
      season: { ...SEASON },
      previousRaceDaysCompleted: 6,
      deps: baseDeps(),
    }),
    (error) => {
      assert.match(error.message, /Could not load riders for weekend board update: connection reset/);
      return true;
    },
    "fejlbeskeden skal bevare det oprindelige 'Could not load riders for weekend board update: ...'-format"
  );
});

test("S4 28/9: et U23-/juniorløb flytter ALDRIG en bestyrelse (skip før al I/O)", async () => {
  for (const squad of ["u23", "junior"]) {
    const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
    const state = {
      teams: [{ id: "t1", user_id: "u1", name: "Hold", balance: 5000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
      board_profiles: [{ id: "b1", team_id: "t1", plan_type: "baseline", is_baseline: true, negotiation_status: "completed", satisfaction: 50, budget_modifier: 1.0, current_goals: [] }],
      season_standings: [{ team_id: "t1", season_id: "s2", division: 1, rank_in_division: 1, stage_wins: 0, gc_wins: 0, team: { is_ai: false } }],
      riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
    };
    let reads = 0;
    const base = makeFakeSupabase(state);
    const supabase = { ...base, from: (t) => { reads++; return base.from(t); } };
    const summary = await processBoardWeekendFinalization({
      supabase, season, previousRaceDaysCompleted: 8,
      race: { id: "r-youth", name: "Ungdomsløb", league_division_id: 16, squad },
      deps: { isBoardTestModeActive: async () => false, notifyTeamOwner: async () => ({}) },
    });
    assert.equal(summary.skipped_reason, "youth_race", squad);
    assert.equal(summary.boards_updated, 0);
    assert.equal(reads, 0, "ingen DB-kald for et ungdomsløb");
    assert.equal(state.board_profiles[0].satisfaction, 50);
    assert.equal(state.board_satisfaction_events.length, 0);
  }
});

test("seniorløb (squad senior) opdaterer stadig bestyrelsen (kontrol)", async () => {
  const season = { id: "s2", number: 2, status: "active", race_days_completed: 10, race_days_total: 40 };
  const state = {
    teams: [{ id: "t1", user_id: "u1", name: "Hold", balance: 5000, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false }],
    board_profiles: [{ id: "b1", team_id: "t1", plan_type: "baseline", is_baseline: true, negotiation_status: "completed", satisfaction: 50, budget_modifier: 1.0, current_goals: [] }],
    season_standings: [{ team_id: "t1", season_id: "s2", division: 1, rank_in_division: 1, stage_wins: 0, gc_wins: 0, team: { is_ai: false } }],
    riders: [], loans: [], board_plan_snapshots: [], board_satisfaction_events: [],
  };
  const summary = await processBoardWeekendFinalization({
    supabase: makeFakeSupabase(state), season, previousRaceDaysCompleted: 8,
    race: { id: "r-sen", name: "Seniorløb", squad: "senior" },
    deps: { isBoardTestModeActive: async () => false, notifyTeamOwner: async () => ({}) },
  });
  assert.equal(summary.skipped_reason, null);
  assert.equal(summary.baseline_boards_updated, 1);
});

// ── #5893 · samlet skrivning ─────────────────────────────────────────────────

function countWrites(supabase) {
  const counts = { rpc: 0, profilePatch: 0, eventUpsert: 0 };
  const origRpc = supabase.rpc;
  supabase.rpc = async (...args) => { counts.rpc += 1; return origRpc(...args); };
  const origFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const b = origFrom(table);
    if (table === "board_profiles") {
      const orig = b.update.bind(b);
      b.update = (...a) => { counts.profilePatch += 1; return orig(...a); };
    }
    if (table === "board_satisfaction_events") {
      const orig = b.upsert.bind(b);
      b.upsert = (...a) => { counts.eventUpsert += 1; return orig(...a); };
    }
    return b;
  };
  return counts;
}

test("#5893: normal weekend skriver ALLE boards + events i ÉT rpc-kald (0 række-skrivninger)", async () => {
  const state = makeState();
  const supabase = makeFakeSupabase(state);
  const counts = countWrites(supabase);
  const summary = await processBoardWeekendFinalization({
    supabase, season: { ...SEASON }, previousRaceDaysCompleted: 6,
    race: { id: "race-1", name: "Testløb", squad: "senior" },
    deps: baseDeps({ computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 45 }) }),
  });
  assert.deepEqual(counts, { rpc: 1, profilePatch: 0, eventUpsert: 0 });
  assert.equal(summary.boards_updated, 1);
  assert.equal(summary.events_written, 1);
  assert.equal(state.board_profiles[0].satisfaction, 45);
  assert.equal(state.board_satisfaction_events.length, 1);
});

test("#5893: mangler funktionen (deploy før migration) → samme resultat via række-for-række", async () => {
  const state = makeState();
  const supabase = makeFakeSupabase(state, { missingBulkRpc: true });
  const counts = countWrites(supabase);
  const summary = await processBoardWeekendFinalization({
    supabase, season: { ...SEASON }, previousRaceDaysCompleted: 6,
    race: { id: "race-1", name: "Testløb", squad: "senior" },
    deps: baseDeps({ computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 45 }) }),
  });
  assert.equal(counts.rpc, 1);
  assert.equal(counts.profilePatch, 1);
  assert.equal(summary.boards_updated, 1);
  assert.equal(summary.errors, 0);
  assert.equal(state.board_profiles[0].satisfaction, 45);
  assert.equal(state.board_profiles[0].season_start_anchor_season_id, "season-2");
});

test("#5893: migrationen findes og matcher JS-kontrakten (navn, konflikt-nøgle, kun service_role)", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const sql = readFileSync(resolve(import.meta.dirname, "../../database/2026-09-28-5893-board-weekend-bulk-write.sql"), "utf8");
  assert.match(sql, /FUNCTION public\.apply_board_weekend_writes\(\s*p_profiles jsonb,\s*p_events jsonb/);
  assert.match(sql, /ON CONFLICT \(board_id, race_id\) DO UPDATE/);
  assert.match(sql, /EXCEPTION WHEN OTHERS THEN[\s\S]*v_events_error := SQLERRM/, "event-fejl isoleret fra satisfaction");
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION public\.apply_board_weekend_writes\(jsonb, jsonb\) FROM anon/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.apply_board_weekend_writes\(jsonb, jsonb\) TO service_role/);
});

test("#5893: RPC-fejl under pres (timeout) → INGEN række-for-række-storm, fejlen tælles + captures", async () => {
  const state = makeState();
  const supabase = makeFakeSupabase(state);
  supabase.rpc = async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
  const counts = countWrites(supabase);
  const captured = [];
  const summary = await processBoardWeekendFinalization({
    supabase, season: { ...SEASON }, previousRaceDaysCompleted: 6,
    race: { id: "race-1", name: "Testløb", squad: "senior" },
    captureExceptionFn: (err) => captured.push(err),
    deps: baseDeps({ computeWeekendUpdate: stubComputeUpdate({ newSatisfaction: 45 }) }),
  });
  assert.equal(counts.profilePatch, 0, "ingen enkelt-PATCH mod en presset database");
  assert.equal(counts.eventUpsert, 0);
  assert.equal(summary.boards_updated, 0);
  assert.equal(summary.errors, 1);
  assert.equal(captured.length, 1);
  assert.equal(state.board_profiles[0].satisfaction, 50, "atomar: intet halvt skrevet");
});
