import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import {
  BLOCKING_FK_BASELINE,
  RESET_DELETE_TARGETS,
  allocateLeaguePools,
  cancelBetaMarket,
  resetBetaAchievements,
  resetBetaBalances,
  resetBetaBoardProfiles,
  resetBetaLoans,
  resetBetaRaceCalendar,
  resetBetaRiderHistory,
  resetBetaRosters,
  resetBetaSeasons,
  resetBetaTrainingHistory,
  resetBetaWishlist,
  runFullBetaReset,
} from "./betaResetService.js";
import { classifyResetFkFindings } from "./resetFkAudit.js";
import { FOUNDER_BADGE_KEY } from "./founderBadge.js";
import { MANAGER_ENTRY_DIVISION, POOL_TARGET_SIZE } from "./economyConstants.js";

// #1608 Task 6: de 8 div-4-puljer som migration 2026-06-21-league-divisions-pyramid.sql
// seeder (tier 4 = bunden). id 8..15 spejler seed-rækkefølgen; kun "8 distinkte tier-4-
// puljer" betyder noget for testen.
function seedDiv4Pools() {
  return Array.from({ length: 8 }, (_, index) => ({
    id: 8 + index,
    tier: MANAGER_ENTRY_DIVISION,
    pool_index: index,
    label: `Division 4 — ${String.fromCharCode(65 + index)}`,
  }));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// fkConstraints: [{ child, column, parent }] — modellerer NO ACTION/RESTRICT-FK'er.
// Når enforcement er slået til, blokerer en DELETE på `parent` (præcis som Postgres)
// hvis en overlevende row i `child` stadig peger på en slettet parent-row via `column`.
// Dermed FEJLER en reset-funktion der sletter parent FØR den nuller/sletter child —
// det er præcis FK-crash-klassen fra relaunch 18/6 (#1471).
function createBetaResetSupabase(initialState, fkConstraints = []) {
  const state = Object.fromEntries(
    Object.entries(initialState).map(([table, rows]) => [table, clone(rows)])
  );

  function ensureTable(table) {
    if (!state[table]) state[table] = [];
    return state[table];
  }

  // Returnér en Postgres-lignende fejl-besked hvis et NO ACTION-FK ville blokere delete.
  function noActionFkViolation(parent, deletedRows) {
    if (!fkConstraints.length || !deletedRows.length) return null;
    const deletedIds = new Set(deletedRows.map((row) => row.id));
    for (const fk of fkConstraints) {
      if (fk.parent !== parent) continue;
      const childRows = state[fk.child] || [];
      const stillReferencing = childRows.some(
        (row) => row[fk.column] != null && deletedIds.has(row[fk.column])
      );
      if (stillReferencing) {
        return `update or delete on table "${parent}" violates foreign key constraint `
          + `"${fk.child}_${fk.column}_fkey" on table "${fk.child}"`;
      }
    }
    return null;
  }

  function createQuery(table, action, payload = null) {
    const filters = [];

    function matches(row) {
      return filters.every((filter) => {
        if (filter.type === "eq") return row[filter.column] === filter.value;
        if (filter.type === "neq") return row[filter.column] !== filter.value;
        if (filter.type === "in") return filter.values.includes(row[filter.column]);
        if (filter.type === "not-is-null") return row[filter.column] !== null && row[filter.column] !== undefined;
        if (filter.type === "senior") return row.squad == null || row.squad === "senior";
        return true;
      });
    }

    function execute() {
      const rows = ensureTable(table);

      if (action === "select") {
        return Promise.resolve({ data: clone(rows.filter(matches)), error: null });
      }

      if (action === "update") {
        const updated = [];
        for (const row of rows) {
          if (matches(row)) {
            Object.assign(row, clone(payload));
            updated.push(row);
          }
        }
        return Promise.resolve({ data: clone(updated), error: null });
      }

      if (action === "delete") {
        const deleted = rows.filter(matches);
        const violation = noActionFkViolation(table, deleted);
        if (violation) {
          return Promise.resolve({ data: null, error: { message: violation } });
        }
        state[table] = rows.filter((row) => !matches(row));
        return Promise.resolve({ data: clone(deleted), error: null });
      }

      if (action === "insert") {
        const inserted = Array.isArray(payload) ? clone(payload) : [clone(payload)];
        state[table].push(...inserted);
        return Promise.resolve({ data: clone(inserted), error: null });
      }

      return Promise.resolve({ data: null, error: null });
    }

    const query = {
      eq(column, value) {
        filters.push({ type: "eq", column, value });
        return query;
      },
      neq(column, value) {
        filters.push({ type: "neq", column, value });
        return query;
      },
      in(column, values) {
        filters.push({ type: "in", column, values });
        return query;
      },
      not(column, operator, value) {
        if (operator === "is" && value === null) {
          filters.push({ type: "not-is-null", column });
        }
        return query;
      },
      // #5536: withSeniorSquadScope's prædikat. Andre .or()-udtryk kendes ikke af mocken.
      or(expr) {
        assert.equal(expr, "squad.is.null,squad.eq.senior");
        filters.push({ type: "senior" });
        return query;
      },
      order() {
        return query;
      },
      select() {
        return query;
      },
      maybeSingle() {
        return execute().then((result) => ({ data: result.data[0] || null, error: result.error }));
      },
      single() {
        return execute().then((result) => ({ data: result.data[0] || null, error: result.error }));
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };

    return query;
  }

  return {
    state,
    rpcCalls: [],
    async rpc(name, params) {
      this.rpcCalls.push(name);
      // #9407: sletter seasons (med samme FK-tjek som et direkte delete) og giver antallet.
      if (name === "delete_seasons_for_beta_reset") {
        if (params?.p_check_only) return { data: state.seasons?.length ?? 0, error: null };
        const result = await this.from("seasons").delete().not("id", "is", null);
        return result.error ? result : { data: result.data.length, error: null };
      }
      return { data: {}, error: null };
    },
    from(table) {
      ensureTable(table);
      return {
        select() {
          return createQuery(table, "select");
        },
        update(payload) {
          return createQuery(table, "update", payload);
        },
        delete() {
          return createQuery(table, "delete");
        },
        insert(payload) {
          return createQuery(table, "insert", payload);
        },
      };
    },
  };
}

function createInitialState() {
  return {
    teams: [
      { id: "team-1", user_id: "user-1", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 1, league_division_id: 1, balance: 12, sponsor_income: 240000 },
      { id: "team-ai", user_id: null, is_ai: true, is_bank: false, is_frozen: false, is_test_account: false, division: 1, league_division_id: 1, balance: 999, sponsor_income: 0 },
      { id: "team-bank", user_id: null, is_ai: false, is_bank: true, is_frozen: false, is_test_account: false, division: 1, league_division_id: 1, balance: 999, sponsor_income: 0 },
      { id: "team-frozen", user_id: "user-frozen", is_ai: false, is_bank: false, is_frozen: true, is_test_account: false, division: 1, league_division_id: 1, balance: 999, sponsor_income: 0 },
    ],
    league_divisions: seedDiv4Pools(),
    riders: [
      { id: "rider-ai", team_id: "team-1", ai_team_id: "team-ai", pending_team_id: "team-2" },
      // #2264: is_academy=true her armerer guarden mod forældreløse akademi-frie-agenter.
      { id: "rider-free", team_id: "team-1", ai_team_id: null, pending_team_id: "team-2", is_academy: true },
      { id: "rider-ai-owned", team_id: "team-ai", ai_team_id: "team-ai", pending_team_id: null },
      // BUG 1 (#1481): parkeret indkommende handel — rytteren står stadig fysisk på
      // sælgeren (AI-holdet), men er købt af manager-holdet via pending_team_id.
      // team_id ligger uden for manager-sættet, så team_id-filteret fanger den ikke.
      { id: "rider-incoming", team_id: "team-ai", ai_team_id: "team-ai", pending_team_id: "team-1" },
      // Negativ kontrol: parkeret handel der peger på et ikke-manager-hold (team-2) —
      // dens pending_team_id må IKKE røres af reset.
      { id: "rider-incoming-nonmanager", team_id: "team-ai", ai_team_id: "team-ai", pending_team_id: "team-2" },
    ],
    auctions: [{ id: "auction-1", status: "active" }],
    transfer_listings: [{ id: "listing-1", status: "open" }],
    transfer_offers: [{ id: "transfer-1", status: "window_pending" }],
    swap_offers: [{ id: "swap-1", status: "accepted" }],
    finance_transactions: [
      { id: "tx-1", team_id: "team-1", season_id: "season-1" },
      { id: "tx-ai", team_id: "team-ai", season_id: "season-1" },
    ],
    seasons: [{ id: "season-1", status: "active", number: 1 }],
    races: [{ id: "race-1" }],
    pending_race_results: [{ id: "pending-1" }],
    race_results: [{ id: "result-1" }],
    season_standings: [{ id: "standing-1" }],
    users: [{ id: "user-1", xp: 200, level: 3 }, { id: "user-frozen", xp: 200, level: 3 }],
    xp_log: [{ id: "xp-1", user_id: "user-1" }, { id: "xp-frozen", user_id: "user-frozen" }],
    achievements: [{ id: "achievement-1" }, { id: "founder_badge" }],
    manager_achievements: [
      { id: "ma-1", user_id: "user-1", achievement_id: "auction_first_win" },
      { id: "ma-founder", user_id: "user-1", achievement_id: "founder_badge" },
      { id: "ma-frozen", user_id: "user-frozen", achievement_id: "auction_first_win" },
    ],
    board_profiles: [
      {
        id: "board-1",
        team_id: "team-1",
        plan_type: "1yr",
        satisfaction: 12,
        budget_modifier: 0.8,
        seasons_completed: 2,
        cumulative_stage_wins: 4,
        cumulative_gc_wins: 1,
      },
    ],
    board_plan_snapshots: [{ id: "snap-1", team_id: "team-1" }, { id: "snap-ai", team_id: "team-ai" }],
    board_request_log: [{ id: "request-1", team_id: "team-1" }, { id: "request-ai", team_id: "team-ai" }],
    training_day_runs: [
      { id: "train-1", team_id: "team-1", tick_date: "2026-06-20", executed_by: "manager" },
      { id: "train-ai", team_id: "team-ai", tick_date: "2026-06-20", executed_by: "assistant" },
    ],
    academy_intake: [
      { id: "intake-1", team_id: "team-1", rider_id: "rider-free", season_id: "season-1", status: "offered" },
      { id: "intake-ai", team_id: "team-ai", rider_id: "rider-ai-owned", season_id: "season-1", status: "offered" },
    ],
    scout_assignments: [
      { id: "scout-1", team_id: "team-1", season_id: "season-1", status: "completed" },
      { id: "scout-2", team_id: "team-1", season_id: null, status: "in_progress" },
    ],
  };
}

test("cancelBetaMarket cancels every non-terminal market artifact, including accepted swaps", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await cancelBetaMarket(supabase);

  assert.deepEqual(result, {
    auctions: 1,
    transfer_listings: 1,
    transfer_offers: 1,
    swap_offers: 1,
  });
  assert.equal(supabase.state.swap_offers[0].status, "rejected");
});

test("resetBetaRosters returns manager riders to ai_team_id or free agency and clears pending_team_id", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await resetBetaRosters(supabase);

  // moved/to_ai/to_null tæller kun ryttere der FYSISK står på et manager-hold (team-1):
  // rider-ai + rider-free. rider-incoming* står på team-ai → tælles ikke i moved.
  assert.equal(result.moved, 2);
  assert.equal(result.to_ai, 1);
  assert.equal(result.to_null, 1);
  assert.equal(supabase.state.riders.find((rider) => rider.id === "rider-ai").team_id, "team-ai");
  assert.equal(supabase.state.riders.find((rider) => rider.id === "rider-ai").pending_team_id, null);
  assert.equal(supabase.state.riders.find((rider) => rider.id === "rider-free").team_id, null);
  // #2264: frigivelse til fri agent skal nulstille is_academy — ellers strander
  // rytteren som "akademi-rytter uden hold" (markedet viser den, auktion afviser).
  assert.equal(supabase.state.riders.find((rider) => rider.id === "rider-free").is_academy, false);
});

test("resetBetaRosters clears pending_team_id for incoming transfers parked on a manager team (BUG 1, #1481)", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await resetBetaRosters(supabase);

  // pending_cleared dækker ALLE ryttere hvis pending_team_id peger på et manager-hold:
  // rider-ai + rider-free (team_id=team-1, pending→team-2? nej — peger på team-2, ikke manager)
  // Manager-team i fixturen = team-1. pending→team-1: kun rider-incoming.
  // rider-ai/rider-free får pending nullet via team_id-stien (de står på team-1).
  const incoming = supabase.state.riders.find((rider) => rider.id === "rider-incoming");
  assert.equal(incoming.pending_team_id, null, "indkommende handel på manager-hold skal nulstilles");
  assert.equal(incoming.team_id, "team-ai", "rytterens fysiske team_id (sælger) skal IKKE flyttes");
  assert.equal(result.pending_cleared, 1, "kun rider-incoming peger på et manager-hold via pending_team_id");

  // Negativ kontrol: handel der peger på ikke-manager-hold (team-2) bevares.
  const nonManager = supabase.state.riders.find((rider) => rider.id === "rider-incoming-nonmanager");
  assert.equal(nonManager.pending_team_id, "team-2", "handel mod ikke-manager-hold må ikke røres");

  // 0 hængende pending-transfers mod manager-hold efter reset.
  const stillPendingToManager = supabase.state.riders.filter((rider) => rider.pending_team_id === "team-1");
  assert.equal(stillPendingToManager.length, 0);
});

test("resetBetaBalances touches only active manager teams and can clear only their finance rows", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await resetBetaBalances(supabase, { clearTransactions: true });

  assert.equal(result.reset, 1);
  assert.equal(supabase.state.teams.find((team) => team.id === "team-1").balance, 500000);
  assert.equal(supabase.state.teams.find((team) => team.id === "team-ai").balance, 999);
  assert.deepEqual(supabase.state.finance_transactions.map((row) => row.id), ["tx-ai"]);
});

test("resetBetaBoardProfiles deletes all manager board data and creates one baseline row per team (S-02a)", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await resetBetaBoardProfiles(supabase);

  // S-02a: full reset — eksisterende rows slettes, 1 baseline-row oprettes pr. manager-team.
  assert.equal(result.deleted, 1);
  assert.equal(result.created, 1);
  assert.equal(result.snapshots_deleted, 1);
  assert.equal(result.requests_deleted, 1);

  // Kun 1 manager-team i fixture → 1 baseline-row (gamle "board-1" er slettet).
  assert.equal(supabase.state.board_profiles.length, 1);
  const baseline = supabase.state.board_profiles[0];
  assert.equal(baseline.team_id, "team-1");
  assert.equal(baseline.plan_type, "baseline");
  assert.equal(baseline.is_baseline, true);
  assert.equal(baseline.budget_modifier, 1);
  assert.equal(baseline.satisfaction, 50);
  assert.deepEqual(baseline.current_goals, []);

  // AI-team's snapshot må ikke røres.
  assert.deepEqual(supabase.state.board_plan_snapshots.map((row) => row.id), ["snap-ai"]);
});

test("resetBetaRiderHistory wipes alle 5 historik-tabeller men bevarer rider_watchlist + riders + teams (#104)", async () => {
  const initialState = createInitialState();
  initialState.auction_bids = [
    { id: "bid-1", auction_id: "auction-1", team_id: "team-1", amount: 50000 },
    { id: "bid-2", auction_id: "auction-1", team_id: "team-ai", amount: 60000 },
  ];
  // Ekstra rows for at sikre alle statuses ryddes (ikke kun "active"/"accepted")
  initialState.auctions.push({ id: "auction-2", status: "completed" });
  initialState.transfer_offers.push({ id: "transfer-2", status: "rejected" });
  // Kritisk fixture: ønskelister må ALDRIG røres af denne reset
  initialState.rider_watchlist = [
    { id: "wl-1", user_id: "user-1", rider_id: "rider-ai", note: "Stjerne" },
    { id: "wl-2", user_id: "user-1", rider_id: "rider-free", note: null },
  ];

  const supabase = createBetaResetSupabase(initialState);
  const result = await resetBetaRiderHistory(supabase);

  assert.deepEqual(result, {
    auction_bids: 2,
    auctions: 2,
    transfer_offers: 2,
    transfer_listings: 1,
    swap_offers: 1,
  });

  // Alle 5 historik-tabeller skal være tomme efter reset
  assert.deepEqual(supabase.state.auctions, []);
  assert.deepEqual(supabase.state.auction_bids, []);
  assert.deepEqual(supabase.state.transfer_listings, []);
  assert.deepEqual(supabase.state.transfer_offers, []);
  assert.deepEqual(supabase.state.swap_offers, []);

  // KRITISK: rider-history rører IKKE ønskelister (det gør resetBetaWishlist separat),
  // ryttere, hold og økonomi bevares
  assert.equal(supabase.state.rider_watchlist.length, 2, "rider-history må ikke røre ønskelister");
  assert.equal(supabase.state.riders.length, 5, "ryttere bevares");
  assert.equal(supabase.state.teams.length, 4, "hold bevares");
  assert.equal(supabase.state.finance_transactions.length, 2, "finance-historik bevares");
  assert.equal(supabase.state.seasons.length, 1, "sæson bevares");
});

test("resetBetaSeasons nuller finance_transactions.season_id for ALLE hold (også AI/bank) før delete", async () => {
  // Regression: FK finance_transactions.season_id -> seasons har ON DELETE NO ACTION,
  // så AI/bank-rows blokerede DELETE FROM seasons indtil 2026-05-05-fix.
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await resetBetaSeasons(supabase);

  assert.equal(result.seasons, 1);
  assert.deepEqual(supabase.state.seasons, []);
  // Begge transactions (manager + AI) skal have season_id = null efter reset
  for (const tx of supabase.state.finance_transactions) {
    assert.equal(tx.season_id, null, `tx ${tx.id} har stadig season_id sat`);
  }
});

test("resetBetaSeasons nuller scout_assignments.season_id før season-delete (scout Fase 3 FK)", async () => {
  // Regression: scout_assignments.season_id -> seasons (NO ACTION, scout-migration 10/7)
  // blokerede season-delete og fik Reset-FK-audit'en til at fejle på alle database-PR'er.
  const supabase = createBetaResetSupabase(createInitialState(), [
    { child: "scout_assignments", column: "season_id", parent: "seasons" },
  ]);

  const result = await resetBetaSeasons(supabase);

  assert.equal(result.seasons, 1);
  assert.deepEqual(supabase.state.seasons, [], "sæsoner slettet");
  for (const row of supabase.state.scout_assignments) {
    assert.equal(row.season_id, null, `scout_assignment ${row.id} har stadig season_id sat`);
  }
  assert.equal(supabase.state.scout_assignments.length, 2, "opgaverne bevares (kun FK nulles)");
});

test("resetBetaSeasons sletter academy_intake før season-delete (NOT NULL FK, #1308)", async () => {
  // Regression: academy_intake.season_id -> seasons har ingen ON DELETE-klausul, så kuld-rows
  // blokerede DELETE FROM seasons efter academy-intake havde kørt. Fundet i relaunch-rehearsal 18/6
  // (founder-survival-sub-testen kører en betaReset EFTER intake-kuld var oprettet).
  const supabase = createBetaResetSupabase(createInitialState());
  assert.equal(supabase.state.academy_intake.length, 2, "precondition: kuld findes");

  const result = await resetBetaSeasons(supabase);

  assert.equal(result.seasons, 1);
  assert.deepEqual(supabase.state.seasons, [], "sæsoner slettet");
  assert.deepEqual(supabase.state.academy_intake, [], "academy_intake ryddet før season-delete");
});

test("runFullBetaReset completes the full test reset suite without touching AI or frozen manager data", async () => {
  const initialState = createInitialState();
  // #1481: ønskeliste + parkeret indkommende handel skal begge ryddes af full-reset.
  initialState.rider_watchlist = [
    { id: "wl-1", user_id: "user-1", rider_id: "rider-ai" },
    { id: "wl-frozen", user_id: "user-frozen", rider_id: "rider-ai" },
  ];
  const supabase = createBetaResetSupabase(initialState);

  const result = await runFullBetaReset(supabase, { clearTransactions: true, resetMode: "test" });

  assert.equal(result.reset_mode, "test");
  // #1608 Task 6: divisions-trinet er nu pulje-spredende allokering (allocateLeaguePools).
  assert.equal(result.divisions.allocated, 1, "1 manager-hold pulje-allokeret");
  assert.equal(result.race_calendar.races, 1);
  assert.equal(result.seasons.seasons, 1);
  assert.equal(result.manager_progress.users, 1);
  assert.equal(result.achievements.manager_achievements, 1);
  assert.ok(result.rider_history, "rider_history skal være med i full-reset");
  // #1481: nye felter i summary.
  assert.equal(result.wishlist.rider_watchlist, 1, "manager-ønskeliste ryddet i full-reset");
  assert.equal(result.rosters.pending_cleared, 1, "indkommende manager-handel ryddet i full-reset");
  // #1716: træningshistorik ryddet i full-reset.
  assert.equal(result.training_history.training_day_runs, 2, "træningshistorik ryddet i full-reset");
  assert.deepEqual(supabase.state.training_day_runs, [], "ingen training_day_runs tilbage efter full-reset");
  assert.deepEqual(supabase.state.auctions, []);
  // #1608 Task 6: ægte managere placeres i bunden (tier 4) + en div-4-pulje; frosne
  // hold er urørt (bevarer division 1 + sin gamle pulje).
  const resetTeam1 = supabase.state.teams.find((team) => team.id === "team-1");
  assert.equal(resetTeam1.division, MANAGER_ENTRY_DIVISION, "manager-hold flyttet til bunden (tier 4)");
  assert.ok(
    supabase.state.league_divisions.some((pool) => pool.id === resetTeam1.league_division_id && pool.tier === MANAGER_ENTRY_DIVISION),
    "manager-hold placeret i en faktisk div-4-pulje",
  );
  assert.equal(supabase.state.teams.find((team) => team.id === "team-frozen").division, 1);
  assert.equal(supabase.state.users.find((user) => user.id === "user-1").level, 1);
  assert.equal(supabase.state.users.find((user) => user.id === "user-frozen").level, 3);
  assert.deepEqual(supabase.state.races, []);
  assert.deepEqual(supabase.state.seasons, []);
  // founder_badge overlever (ma-founder); ma-1 slettet; frozen-bruger urørt.
  assert.deepEqual(supabase.state.manager_achievements.map((row) => row.id).sort(), ["ma-founder", "ma-frozen"]);
  // #1481: 0 hængende manager-ønskelister + 0 hængende indkommende handler mod manager.
  assert.deepEqual(supabase.state.rider_watchlist.map((row) => row.id), ["wl-frozen"], "kun frozen-bruger ønskeliste tilbage");
  assert.equal(supabase.state.riders.filter((r) => r.pending_team_id === "team-1").length, 0);
});

test("resetBetaAchievements sletter alle manager-achievements UNDTAGEN founder_badge", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  const result = await resetBetaAchievements(supabase);

  // user-1 er eneste beta-manager (frozen ekskluderet): ma-1 slettes, ma-founder overlever.
  assert.equal(result.manager_achievements, 1);
  assert.deepEqual(supabase.state.manager_achievements.map((row) => row.id).sort(), ["ma-founder", "ma-frozen"]);
  assert.equal(FOUNDER_BADGE_KEY, "founder_badge");
});

test("resetBetaWishlist sletter manager-brugeres rider_watchlist men ikke AI/frozen/ingen-bruger-rows (BUG 2, #1481)", async () => {
  const initialState = createInitialState();
  initialState.rider_watchlist = [
    { id: "wl-1", user_id: "user-1", rider_id: "rider-ai" },        // manager → slettes
    { id: "wl-2", user_id: "user-1", rider_id: "rider-free" },      // manager → slettes
    { id: "wl-frozen", user_id: "user-frozen", rider_id: "rider-ai" }, // frozen-manager ekskluderet → bevares
    { id: "wl-none", user_id: null, rider_id: "rider-ai" },         // ingen bruger → bevares
  ];
  const supabase = createBetaResetSupabase(initialState);

  const result = await resetBetaWishlist(supabase);

  // Kun user-1 er aktiv beta-manager (frozen ekskluderet i managerTeamQuery).
  assert.equal(result.rider_watchlist, 2);
  assert.deepEqual(
    supabase.state.rider_watchlist.map((row) => row.id).sort(),
    ["wl-frozen", "wl-none"],
    "kun manager-brugeres ønskelister slettes",
  );
});

test("resetBetaTrainingHistory wipes alle training_day_runs men bevarer riders + teams (#1716)", async () => {
  const supabase = createBetaResetSupabase(createInitialState());
  assert.equal(supabase.state.training_day_runs.length, 2, "precondition: træningsrapporter findes");

  const result = await resetBetaTrainingHistory(supabase);

  // Sletter ALLE rækker (også AI), så ingen gammel træningshistorik overlever en relaunch.
  assert.equal(result.training_day_runs, 2);
  assert.deepEqual(supabase.state.training_day_runs, [], "training_day_runs ryddet");
  assert.deepEqual(supabase.rpcCalls, ["rebuild_rider_training_seen"], "#6490: historiktabellen genberegnes efter sletning");
  // Rører ikke ryttere eller hold.
  assert.equal(supabase.state.riders.length, 5, "ryttere bevares");
  assert.equal(supabase.state.teams.length, 4, "hold bevares");
});

// --- #1608 Task 6 · pulje-spredende reset-allokering (allocateLeaguePools) ----------------

test("allocateLeaguePools placerer ægte managere i tier 4 + spreder dem på div-4-puljerne", async () => {
  const initialState = createInitialState();
  // 3 ekstra manager-hold (alle på et ikke-tier-4-sted) så vi kan se spredning.
  initialState.teams.push(
    { id: "team-2", user_id: "user-2", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 2, league_division_id: 1 },
    { id: "team-3", user_id: "user-3", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 2, league_division_id: 1 },
    { id: "team-4", user_id: "user-4", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 3, league_division_id: 1 },
  );
  const supabase = createBetaResetSupabase(initialState);

  const result = await allocateLeaguePools(supabase);

  // 4 manager-hold (team-1..team-4); AI/bank/frozen ekskluderet.
  assert.equal(result.allocated, 4, "alle 4 ægte managere allokeret");

  const managerIds = ["team-1", "team-2", "team-3", "team-4"];
  const pools = supabase.state.league_divisions.filter((p) => p.tier === MANAGER_ENTRY_DIVISION).map((p) => p.id);
  const usedPools = new Set();
  for (const id of managerIds) {
    const team = supabase.state.teams.find((t) => t.id === id);
    assert.equal(team.division, MANAGER_ENTRY_DIVISION, `${id} flyttet til tier 4`);
    assert.ok(pools.includes(team.league_division_id), `${id} placeret i en div-4-pulje`);
    usedPools.add(team.league_division_id);
  }
  // Spredning: 4 hold mod 8 tomme puljer (mindst-fyldte-først) → 4 distinkte puljer.
  assert.equal(usedPools.size, 4, "holdene spredes på distinkte div-4-puljer for race-levedygtighed");

  // Ingen NULL league_division_id på manager-hold efter kørsel.
  for (const id of managerIds) {
    assert.notEqual(supabase.state.teams.find((t) => t.id === id).league_division_id, null);
  }
});

test("#6650 allocateLeaguePools placerer aldrig et managerhold i en pensioneret D4-pulje (E-H)", async () => {
  const initialState = createInitialState();
  initialState.league_divisions = initialState.league_divisions.map((pool) => (
    pool.tier === MANAGER_ENTRY_DIVISION && pool.pool_index >= 4 ? { ...pool, retired_at: "2026-09-27T20:00:00Z" } : pool));
  for (let i = 2; i <= 6; i += 1) {
    initialState.teams.push({ id: `team-${i}`, user_id: `user-${i}`, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 2, league_division_id: 1 });
  }
  const supabase = createBetaResetSupabase(initialState);

  await allocateLeaguePools(supabase);

  const retired = new Set(supabase.state.league_divisions.filter((p) => p.retired_at).map((p) => p.id));
  assert.equal(retired.size, 4, "testen har 4 pensionerede puljer");
  for (let i = 1; i <= 6; i += 1) {
    const team = supabase.state.teams.find((t) => t.id === `team-${i}`);
    assert.ok(!retired.has(team.league_division_id), `team-${i} landede i pensioneret pulje ${team.league_division_id}`);
  }
});

test("#5536 allocateLeaguePools placerer aldrig et managerhold i en ungdomspulje (senior bit-identisk)", async () => {
  const withTeams = (state) => {
    state.teams.push(
      { id: "team-2", user_id: "user-2", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 2, league_division_id: 1 },
      { id: "team-3", user_id: "user-3", is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 2, league_division_id: 1 },
    );
    return state;
  };
  const plain = createBetaResetSupabase(withTeams(createInitialState()));
  const plainResult = await allocateLeaguePools(plain);

  // Ungdomspuljer med samme tier, FØRST i tabellen: uden scope ville mindst-fyldte-først
  // (første pulje ved lige fyldning) vælge dem. Negative id'er gør dem lette at genkende.
  const mixedState = withTeams(createInitialState());
  const youthPools = seedDiv4Pools().map((p, i) => ({ ...p, id: -1 - i, squad: "u23", label: `U23 ${p.label}` }));
  mixedState.league_divisions = [...youthPools, ...mixedState.league_divisions];
  const mixed = createBetaResetSupabase(mixedState);
  const mixedResult = await allocateLeaguePools(mixed);

  assert.deepEqual(mixedResult, plainResult);
  const placement = (supabase) => supabase.state.teams.map((t) => [t.id, t.division, t.league_division_id]);
  assert.deepEqual(placement(mixed), placement(plain));
  for (const team of mixed.state.teams.filter((t) => ["team-1", "team-2", "team-3"].includes(t.id))) {
    assert.ok(team.league_division_id > 0, `${team.id} i en seniorpulje, ikke ungdomspulje ${team.league_division_id}`);
  }
});

test("allocateLeaguePools rører ikke AI-, bank- eller frosne hold", async () => {
  const supabase = createBetaResetSupabase(createInitialState());

  await allocateLeaguePools(supabase);

  const ai = supabase.state.teams.find((t) => t.id === "team-ai");
  const bank = supabase.state.teams.find((t) => t.id === "team-bank");
  const frozen = supabase.state.teams.find((t) => t.id === "team-frozen");
  assert.equal(ai.division, 1, "AI-hold urørt");
  assert.equal(bank.division, 1, "bank urørt");
  assert.equal(frozen.division, 1, "frosset hold urørt");
});

test("allocateLeaguePools no-op uden manager-hold", async () => {
  const initialState = createInitialState();
  initialState.teams = initialState.teams.filter((t) => t.id !== "team-1"); // fjern eneste manager
  const supabase = createBetaResetSupabase(initialState);

  const result = await allocateLeaguePools(supabase);

  assert.equal(result.allocated, 0);
});

test("allocateLeaguePools blød cap — mange managere fordeles jævnt forbi POOL_TARGET_SIZE", async () => {
  const initialState = createInitialState();
  initialState.teams = [
    { id: "team-bank", user_id: null, is_ai: false, is_bank: true, is_frozen: false, is_test_account: false, division: 1, league_division_id: 1 },
  ];
  // Flere managere end 8 puljer × 1 → mindst én pulje får 2+, men ingen fejl/NULL.
  const managerCount = 8 * 2 + 3; // 19 managere
  for (let i = 0; i < managerCount; i++) {
    initialState.teams.push({
      id: `m-${i}`, user_id: `u-${i}`, is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, division: 1, league_division_id: 1,
    });
  }
  const supabase = createBetaResetSupabase(initialState);

  const result = await allocateLeaguePools(supabase);

  assert.equal(result.allocated, managerCount);
  const pools = supabase.state.league_divisions.filter((p) => p.tier === MANAGER_ENTRY_DIVISION).map((p) => p.id);
  const counts = new Map(pools.map((id) => [id, 0]));
  for (let i = 0; i < managerCount; i++) {
    const team = supabase.state.teams.find((t) => t.id === `m-${i}`);
    assert.equal(team.division, MANAGER_ENTRY_DIVISION);
    assert.ok(pools.includes(team.league_division_id), `m-${i} i en div-4-pulje`);
    counts.set(team.league_division_id, counts.get(team.league_division_id) + 1);
  }
  // Mindst-fyldte-først → jævn fordeling: max-min ≤ 1 over de 8 puljer.
  const values = [...counts.values()];
  assert.ok(Math.max(...values) - Math.min(...values) <= 1, "jævn spredning (mindst-fyldte-først)");
  void POOL_TARGET_SIZE; // blød cap: tallet er kun en sigtelinje, ikke en hård grænse her.
});

// --- Forward-guard: NO ACTION FK-crashes i beta-reset (#1471, relaunch 18/6) -------------
//
// Den oprindelige relaunch-apply crashede fordi reset slettede en parent-row (loans/races/
// seasons) mens en finance_transactions/board_profiles/academy-row stadig pegede på den via
// en ON DELETE NO ACTION-FK. Mock'en herunder håndhæver netop de FK'er, så enhver fremtidig
// ændring der genindfører parent-delete-FØR-child-håndtering fejler her i stedet for midt i
// en uigenkaldelig prod-apply. Sættet spejler de FK'er FK-auditen fandt 18/6.
const RESET_NO_ACTION_FKS = [
  { child: "finance_transactions", column: "related_loan_id", parent: "loans" },
  { child: "finance_transactions", column: "race_id", parent: "races" },
  { child: "finance_transactions", column: "season_id", parent: "seasons" },
  { child: "board_profiles", column: "season_id", parent: "seasons" },
  { child: "board_profiles", column: "season_start_anchor_season_id", parent: "seasons" },
  { child: "board_plan_snapshots", column: "season_id", parent: "seasons" },
  { child: "academy_intake", column: "season_id", parent: "seasons" },
  { child: "academy_graduation", column: "season_id", parent: "seasons" },
];

// Udvider createInitialState med faktiske child→parent-referencer, så NO ACTION-FK'erne
// faktisk er "armerede" (uden referencer ville en parent-delete aldrig blokere).
function createLinkedState() {
  const state = createInitialState();
  state.loans = [
    { id: "loan-team1", team_id: "team-1" },
    { id: "loan-ai", team_id: "team-ai" },
  ];
  state.finance_transactions = [
    { id: "tx-1", team_id: "team-1", season_id: "season-1", race_id: "race-1", related_loan_id: "loan-team1" },
    { id: "tx-ai", team_id: "team-ai", season_id: "season-1", race_id: "race-1", related_loan_id: "loan-ai" },
  ];
  state.board_profiles = [
    { id: "board-1", team_id: "team-1", season_id: "season-1", season_start_anchor_season_id: "season-1", plan_type: "1yr" },
  ];
  state.board_plan_snapshots = [{ id: "snap-1", team_id: "team-1", season_id: "season-1" }];
  state.academy_intake = [
    { id: "intake-1", team_id: "team-1", rider_id: "rider-free", season_id: "season-1", status: "offered" },
  ];
  // Latent 18/6: 0 rækker i prod nu, men FK'en er der — én row her armerer guarden.
  state.academy_graduation = [{ id: "grad-1", team_id: "team-1", rider_id: "rider-free", season_id: "season-1" }];
  return state;
}

test("resetBetaLoans nuller finance_transactions.related_loan_id FØR loans slettes (NO ACTION FK, #1471)", async () => {
  const supabase = createBetaResetSupabase(createLinkedState(), RESET_NO_ACTION_FKS);

  // Må IKKE kaste: en delete-før-null ville udløse FK-violation i mock'en (som i prod 18/6).
  const result = await resetBetaLoans(supabase);

  assert.equal(result.loans, 1, "kun manager-loan slettes (AI-loan urørt)");
  assert.deepEqual(supabase.state.loans.map((row) => row.id), ["loan-ai"]);
  // Manager-rytterens fin_tx skal være afkoblet fra den slettede loan.
  const tx1 = supabase.state.finance_transactions.find((row) => row.id === "tx-1");
  assert.equal(tx1.related_loan_id, null, "related_loan_id nullet før loan-delete");
});

test("resetBetaRaceCalendar nuller finance_transactions.race_id FØR races slettes (NO ACTION FK, #1471)", async () => {
  const supabase = createBetaResetSupabase(createLinkedState(), RESET_NO_ACTION_FKS);

  const result = await resetBetaRaceCalendar(supabase);

  assert.equal(result.races, 1);
  assert.deepEqual(supabase.state.races, []);
  // ALLE fin_tx (også AI/bank) skal være afkoblet fra races før delete.
  for (const tx of supabase.state.finance_transactions) {
    assert.equal(tx.race_id, null, `tx ${tx.id} har stadig race_id sat`);
  }
});

test("resetBetaSeasons håndterer ALLE NO ACTION season-FK'er (board-anchor + academy_graduation) før delete (#1471)", async () => {
  const supabase = createBetaResetSupabase(createLinkedState(), RESET_NO_ACTION_FKS);
  // Preconditions: alle fire latente FK-stier er armerede.
  assert.equal(supabase.state.academy_graduation.length, 1, "precondition: graduation-row findes");
  assert.equal(supabase.state.board_profiles[0].season_start_anchor_season_id, "season-1");

  const result = await resetBetaSeasons(supabase);

  assert.equal(result.seasons, 1);
  assert.deepEqual(supabase.state.seasons, [], "sæsoner slettet uden FK-crash");
  // board_profiles.season_id + anchor nullet (board_profiles selv bevares til baseline-reset).
  assert.equal(supabase.state.board_profiles[0].season_id, null);
  assert.equal(supabase.state.board_profiles[0].season_start_anchor_season_id, null);
  // finance_transactions.season_id nullet for alle hold.
  for (const tx of supabase.state.finance_transactions) {
    assert.equal(tx.season_id, null, `tx ${tx.id} har stadig season_id sat`);
  }
  // academy_graduation + academy_intake + board_plan_snapshots slettet før season-delete.
  assert.deepEqual(supabase.state.academy_graduation, [], "academy_graduation ryddet før season-delete");
  assert.deepEqual(supabase.state.academy_intake, [], "academy_intake ryddet før season-delete");
  assert.deepEqual(supabase.state.board_plan_snapshots, [], "board_plan_snapshots ryddet før season-delete");
});

// --- #9407: sæsonskiftets kvitteringstabeller mod en rigtig Postgres (PGlite) -------------
//
// Tabellerne oprettes med den rigtige DDL fra migrationerne, så både fremmednøglerne og de
// lukkede rettigheder er dem fra prod. Nulstillingen kører som service_role, præcis som
// backenden gør.
const CUTOVER_MIGRATIONS = [
  "2026-12-08-9302-global-rank-rollover-claim.sql",
  "2026-12-08-9302-season-cutover.sql",
  "2026-12-08-9302-board-season-end.sql",
  "2026-12-08-9302-season-resume.sql",
  "2026-12-23-8931-youth-season-groups.sql",
];
// I den rækkefølge, de er kørt i driften. Den nyeste udgave af funktionen gælder.
const RESET_RPC_MIGRATIONS = ["2026-12-16-9407-beta-reset-cutover-receipts.sql", "2026-12-23-9407-beta-reset-youth-season-runs.sql"];
const SEASONS_RPC = "delete_seasons_for_beta_reset";
const FIXED_TIME = "2026-12-01T12:00:00Z";
const CUTOVER_TABLES = ["global_rank_rollover_claims", "season_cutover_board_replay", "season_cutover_readiness", "youth_season_runs"];
const uuid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const OUTGOING = uuid(6);
const INCOMING = uuid(7);
const BOARD = uuid(31);
const migrationSql = (name) => readFileSync(new URL(`../../database/${name}`, import.meta.url), "utf8");
// Alt før filens første funktion: tabel, kolonner, RLS og REVOKE. Funktionerne kræver resten
// af skemaet og er uden betydning her.
function tableDdl(name) {
  const sql = migrationSql(name);
  const end = sql.search(/^(CREATE OR REPLACE FUNCTION|DO \$\$)/m);
  assert.ok(end > 0, `${name}: fandt ikke tabel-delen`);
  return `${sql.slice(0, end)}\nCOMMIT;`;
}

async function cutoverDatabase(t, { withReceiptsRpc = true } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL);
    CREATE TABLE board_profiles (id uuid PRIMARY KEY, season_id uuid REFERENCES seasons(id),
      season_start_anchor_season_id uuid REFERENCES seasons(id));
    CREATE TABLE board_plan_snapshots (id uuid PRIMARY KEY, team_id uuid, board_id uuid REFERENCES board_profiles(id),
      season_id uuid NOT NULL REFERENCES seasons(id));
    CREATE TABLE academy_intake (id uuid PRIMARY KEY, season_id uuid NOT NULL REFERENCES seasons(id));
    CREATE TABLE academy_graduation (id uuid PRIMARY KEY, season_id uuid NOT NULL REFERENCES seasons(id));
    CREATE TABLE finance_transactions (id uuid PRIMARY KEY, season_id uuid REFERENCES seasons(id));
    CREATE TABLE loans (id uuid PRIMARY KEY, season_id uuid REFERENCES seasons(id),
      last_interest_season_id uuid REFERENCES seasons(id));
    CREATE TABLE scout_assignments (id uuid PRIMARY KEY, season_id uuid REFERENCES seasons(id));
    CREATE TABLE season_end_claims (season_id uuid PRIMARY KEY REFERENCES seasons(id), claimed_at timestamptz);
  `);
  for (const name of CUTOVER_MIGRATIONS) await db.exec(tableDdl(name));
  if (withReceiptsRpc) {
    // Hver to gange: en migration skal kunne genafspilles.
    for (const name of RESET_RPC_MIGRATIONS) for (let i = 0; i < 2; i += 1) await db.exec(migrationSql(name));
  }
  return db;
}

// Sæsonskiftets spor: to sæsoner, en række i hver af de fire lukkede tabeller og de
// øvrige sæson-rækker, der også skal ryddes eller nulles.
async function seedCutover(db) {
  await db.exec(`
    INSERT INTO seasons VALUES ('${OUTGOING}', 6, 'completed'), ('${INCOMING}', 7, 'active');
    INSERT INTO board_profiles VALUES ('${BOARD}', '${INCOMING}', '${INCOMING}') ON CONFLICT (id) DO UPDATE
      SET season_id = EXCLUDED.season_id, season_start_anchor_season_id = EXCLUDED.season_start_anchor_season_id;
    INSERT INTO board_plan_snapshots (id, board_id, season_id) VALUES ('${uuid(41)}', '${BOARD}', '${OUTGOING}');
    INSERT INTO season_end_claims VALUES ('${OUTGOING}', '${FIXED_TIME}');
    INSERT INTO global_rank_rollover_claims VALUES ('${OUTGOING}');
    INSERT INTO season_cutover_board_replay (board_id, season_id, basis) VALUES ('${BOARD}', '${OUTGOING}', '{}');
    INSERT INTO season_cutover_readiness (from_season_id, to_season_id, opened_at)
      VALUES ('${OUTGOING}', '${INCOMING}', '${FIXED_TIME}');
    INSERT INTO youth_season_runs (id, season_id, status, plan, before_state)
      VALUES ('${uuid(51)}', '${INCOMING}', 'applied', '{}', '{}');
  `);
}

// En udgivet sæson har en kvittering med opened_at; uden den lukker træningen.
const publishedReceipts = async (db) => (await db.query(
  `SELECT count(*)::int AS n FROM season_cutover_readiness WHERE to_season_id = $1 AND opened_at IS NOT NULL`, [INCOMING],
)).rows[0].n;

async function asServiceRole(db, sql, params = []) {
  await db.exec("SET ROLE service_role");
  try {
    const result = await db.query(sql, params);
    return { data: result.rows, error: null };
  } catch (error) {
    return { data: null, error: { code: error.code, message: error.message } };
  } finally {
    await db.exec("RESET ROLE");
  }
}

// Kun de kald resetBetaSeasons laver. `log` viser den faktiske rækkefølge.
function serviceRoleClient(db) {
  const log = [];
  const run = (label, sql, params) => {
    log.push(label);
    return asServiceRole(db, sql, params);
  };
  const filtered = (label, sql, params = []) => ({
    not(column, operator, value) {
      assert.deepEqual([operator, value], ["is", null]);
      const pending = run(label, `${sql} WHERE ${column} IS NOT NULL RETURNING *`, params);
      return { select: () => pending, then: (resolve, reject) => pending.then(resolve, reject) };
    },
  });
  return {
    log,
    // Som PostgREST: en skalar-funktion giver værdien som data.
    rpc: async (name, params = {}) => {
      const checkOnly = params.p_check_only === true;
      const result = await run(`rpc ${name}${checkOnly ? " check" : ""}`,
        `SELECT public.${name}(${checkOnly ? "p_check_only => true" : ""}) AS value`);
      return result.error ? result : { data: result.data[0].value, error: null };
    },
    from: (table) => ({
      delete: () => filtered(`delete ${table}`, `DELETE FROM public.${table}`),
      update: (patch) => {
        const [[column, value]] = Object.entries(patch);
        return filtered(`update ${table}.${column}`, `UPDATE public.${table} SET ${column} = $1`, [value]);
      },
    }),
  };
}

const rowCount = async (db, table) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

test("#9407 resetBetaSeasons sletter sæsonskiftets kvitteringer sammen med seasons, og kørsel nr. 2 går igennem", async (t) => {
  const db = await cutoverDatabase(t);
  await seedCutover(db);

  const first = serviceRoleClient(db);
  assert.deepEqual(await resetBetaSeasons(first), { seasons: 2 });
  assert.equal(first.log[0], `rpc ${SEASONS_RPC} check`, "funktionen tjekkes, før noget røres");
  assert.equal(first.log.at(-1), `rpc ${SEASONS_RPC}`, "kvitteringer og seasons slettes sidst, i ét kald");
  assert.equal(first.log.filter((label) => label === `rpc ${SEASONS_RPC}`).length, 1);
  for (const table of [...CUTOVER_TABLES, "season_end_claims", "board_plan_snapshots", "seasons"]) {
    assert.equal(await rowCount(db, table), 0, `${table} er tom`);
  }
  assert.equal(await rowCount(db, "board_profiles"), 1, "bestyrelsen selv bevares");

  // Kørsel nr. 2 på tomme tabeller.
  assert.deepEqual(await resetBetaSeasons(serviceRoleClient(db)), { seasons: 0 });

  // Og igen efter et nyt sæsonskifte.
  await seedCutover(db);
  assert.deepEqual(await resetBetaSeasons(serviceRoleClient(db)), { seasons: 2 });
  for (const table of CUTOVER_TABLES) assert.equal(await rowCount(db, table), 0, `${table} er tom igen`);
});

test("#9407 hver af de fire tabeller blokerer sletning af seasons, hvis den ikke ryddes", async (t) => {
  for (const table of CUTOVER_TABLES) {
    const db = await cutoverDatabase(t, { withReceiptsRpc: false });
    await seedCutover(db);
    // En nulstilling, der glemmer netop denne tabel.
    const others = CUTOVER_TABLES.filter((name) => name !== table);
    await db.exec(`CREATE FUNCTION public.${SEASONS_RPC}(p_check_only boolean DEFAULT false) RETURNS integer
      LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        IF p_check_only THEN RETURN 0; END IF;
        ${others.map((name) => `DELETE FROM public.${name};`).join(" ")}
        DELETE FROM public.seasons;
        RETURN 0;
      END $$`);
    await assert.rejects(resetBetaSeasons(serviceRoleClient(db)), new RegExp(`foreign key constraint.*on table "${table}"`));
    assert.equal(await rowCount(db, "seasons"), 2, "sæsonerne står urørt");
    // Samme transaktion: de tre andre er rullet tilbage, ikke slettet.
    for (const name of CUTOVER_TABLES) assert.equal(await rowCount(db, name), 1, `${name} er rullet tilbage`);
  }
});

test("#9407 fejler sletningen af seasons, overlever kvitteringen, så træningen ikke lukker", async (t) => {
  const db = await cutoverDatabase(t);
  await seedCutover(db);
  // En ukendt nøgle til seasons, som nulstillingen ikke kender, får den sidste sletning til at fejle.
  await db.exec(`CREATE TABLE unknown_season_child (season_id uuid NOT NULL REFERENCES seasons(id));
    GRANT ALL ON unknown_season_child TO service_role;
    INSERT INTO unknown_season_child VALUES ('${INCOMING}');`);

  await assert.rejects(resetBetaSeasons(serviceRoleClient(db)), /foreign key constraint.*on table "unknown_season_child"/);
  assert.equal(await rowCount(db, "seasons"), 2, "sæsonerne står");
  assert.equal(await publishedReceipts(db), 1, "den udgivne sæson har stadig sin kvittering");
  for (const table of CUTOVER_TABLES) assert.equal(await rowCount(db, table), 1, `${table} er urørt`);

  // Når blokeringen er væk, går en ny kørsel igennem.
  await db.exec("DELETE FROM unknown_season_child");
  assert.deepEqual(await resetBetaSeasons(serviceRoleClient(db)), { seasons: 2 });
  for (const table of [...CUTOVER_TABLES, "seasons"]) assert.equal(await rowCount(db, table), 0, `${table} er tom`);
});

test("#9407 tabellerne er lukket for service_role, og kun backenden må kalde funktionen", async (t) => {
  const db = await cutoverDatabase(t);
  for (const table of CUTOVER_TABLES) {
    const direct = await asServiceRole(db, `DELETE FROM public.${table}`);
    assert.equal(direct.error?.code, "42501", `${table}: direkte sletning afvises, også når den er tom`);
  }
  const { rows } = await db.query(`SELECT role, has_function_privilege(role, 'public.${SEASONS_RPC}(boolean)', 'EXECUTE') AS allowed
    FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS role`);
  assert.deepEqual(rows, [
    { role: "anon", allowed: false },
    { role: "authenticated", allowed: false },
    { role: "service_role", allowed: true },
  ]);
});

test("#9407 tjekket læser kun: p_check_only sletter intet", async (t) => {
  const db = await cutoverDatabase(t);
  await seedCutover(db);
  const result = await serviceRoleClient(db).rpc(SEASONS_RPC, { p_check_only: true });
  assert.deepEqual(result, { data: 2, error: null });
  for (const table of [...CUTOVER_TABLES, "seasons"]) assert.ok(await rowCount(db, table) > 0, `${table} er urørt`);
});

test("#9407 mangler funktionen, stopper resetBetaSeasons før sæsondata er rørt", async (t) => {
  const db = await cutoverDatabase(t, { withReceiptsRpc: false });
  await seedCutover(db);
  const client = serviceRoleClient(db);
  await assert.rejects(resetBetaSeasons(client), new RegExp(SEASONS_RPC));
  assert.deepEqual(client.log, [`rpc ${SEASONS_RPC} check`]);
  assert.equal(await rowCount(db, "board_plan_snapshots"), 1);
  assert.equal(await rowCount(db, "seasons"), 2);
});

test("#9407 mangler funktionen, stopper runFullBetaReset før marked, saldoer og kalender røres", async () => {
  const supabase = createBetaResetSupabase(createInitialState());
  supabase.rpc = async (name) => {
    supabase.rpcCalls.push(name);
    return { data: null, error: { message: `Could not find the function public.${name}` } };
  };
  const before = structuredClone(supabase.state);
  await assert.rejects(runFullBetaReset(supabase, { clearTransactions: true }), new RegExp(SEASONS_RPC));
  assert.deepEqual(supabase.rpcCalls, [SEASONS_RPC]);
  // Mocken opretter tomme tabeller ved opslag; kun indholdet tæller.
  for (const [table, rows] of Object.entries(supabase.state)) {
    assert.deepEqual(rows, before[table] ?? [], `${table} er uændret`);
  }
});

test("#9407 de lukkede tabellers fem nøgler findes i den rigtige DDL og står i BLOCKING_FK_BASELINE", async (t) => {
  const db = await cutoverDatabase(t);
  const { rows: fkRows } = await db.query(`
    SELECT c.conname AS constraint_name, c.conrelid::regclass::text AS child_table, a.attname AS child_column,
      c.confrelid::regclass::text AS parent_table,
      CASE c.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' ELSE 'OTHER' END AS delete_action
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'seasons'::regclass`);
  const { blocking, critical } = classifyResetFkFindings({
    fkRows, deleteTargets: RESET_DELETE_TARGETS, baseline: BLOCKING_FK_BASELINE,
  });
  assert.equal(blocking.filter((row) => CUTOVER_TABLES.includes(row.child_table)).length, 5);
  assert.deepEqual(critical, []);
});
