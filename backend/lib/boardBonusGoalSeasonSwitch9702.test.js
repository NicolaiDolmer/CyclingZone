import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

import { appendBonusGoalToBoardProfile, applyAcceptedBonusGoal, loadPendingOneYearBoard } from "./boardBonusGoal.js";
import { resolveNegotiationOpenedAt } from "./boardAutoAccept.js";
import {
  evaluateAndApplyConsequences,
  expireSeasonScopedConsequences,
  finalizeBonusOfferAccept,
  loadActiveBonusOffer,
  stampUnscopedBonusOffers,
} from "./boardConsequences.js";
import { BOARD_IDENTITY_RIDER_SELECT } from "./boardConstants.js";
import { calculateBoardPerformance } from "./boardEvaluation.js";
import { parseBoardGoals } from "./boardGoals.js";
import { writeLegacyOneYearBoard } from "./boardMandateMeeting.js";
import { processSeasonEnd } from "./economyEngine.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";

// #9702 · Et bonusmål skal følge den sæson, TILBUDDET gjaldt, ikke den sæson der
// tilfældigvis er aktiv, når spilleren trykker accept. Prøven går gennem de ægte
// funktioner: sæsonslut (som udløber 1yr-planen og giver tilbuddet), hookene ved
// skiftet, accept-rutens tre trin, årsmødets underskrift og sæson-dommen.

const TEAM_ID = "team-a";
const BOARD_ID = "board-a";
const S6 = "season-6";
const S7 = "season-7";
const NOW = new Date("2026-01-02T12:00:00Z");
const PLAN_GOALS = [
  { type: "top_n_finish", target: 6 },
  { type: "min_riders", target: 9 },
];

function world({ division = 3 } = {}) {
  const team = {
    id: TEAM_ID, name: "Hold A", user_id: null, division, league_division_id: null, balance: 0,
    sponsor_income: 100, is_ai: false, is_bank: false, is_frozen: false,
  };
  const supabase = createFakeSupabase({
    seasons: [
      { id: S6, number: 6, status: "active" },
      { id: S7, number: 7, status: "upcoming" },
    ],
    teams: [team],
    riders: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, team_id: TEAM_ID, popularity: 10, salary: 0 })),
    season_standings: [{
      id: "st-6", season_id: S6, team_id: TEAM_ID, team, division, rank_in_division: 1,
      total_points: 10, stage_wins: 3, gc_wins: 1,
    }],
    board_profiles: [{
      id: BOARD_ID, team_id: TEAM_ID, plan_type: "1yr", focus: "balanced", satisfaction: 95,
      budget_modifier: 1, negotiation_status: "completed", is_baseline: false, seasons_completed: 0,
      plan_start_season_number: 6, plan_end_season_number: 6, current_goals: PLAN_GOALS,
    }],
  });
  // Divisionsbonus bogføres via rpc og er uden betydning for målet.
  return Object.assign(supabase, { rpc: async () => ({ data: null, error: null }) });
}

// Holdet hentes af motoren med board_profiles som embed; fake'en laver ikke joins.
async function endSeasonSix(supabase) {
  supabase.state.teams[0].board_profiles = supabase.state.board_profiles.map((row) => ({ ...row }));
  await processSeasonEnd(S6, {
    supabase,
    now: NOW,
    boardTestMode: false,
    isSeasonEndDivisionMovementSkipped: async () => true,
    isSeasonSignupEnabled: async () => false,
  });
  const board = supabase.state.board_profiles[0];
  assert.equal(board.negotiation_status, "pending", "sæsonslut udløber 1yr-planen");
  assert.equal(board.plan_start_season_number, 7, "planen er rullet frem til næste sæson");
  // I skiftet 6 til 7 lukkes sæson 6 først, når sæson 7 åbner (publish-trinnet);
  // sæsonslut kan ligge længe før, og i det vindue er sæson 6 stadig den aktive.
  setSeasonStatus(supabase, "active", "upcoming");
  return offerIn(supabase);
}

function offerIn(supabase) {
  const offers = supabase.state.board_consequences.filter((row) => row.layer === 6);
  assert.equal(offers.length, 1, "præcis ét tilbud");
  return offers[0];
}

async function midSeasonOffer(supabase) {
  await evaluateAndApplyConsequences({
    supabase,
    team: { id: TEAM_ID, name: "Hold A", division: 3, riders: [] },
    board: { id: BOARD_ID, focus: "balanced" },
    newSatisfaction: 95,
    goalsMet: 2,
    goalsTotal: 2,
    planIsComplete: false,
    seasonId: S6,
    seasonNumber: 6,
    now: NOW,
  });
  const offer = offerIn(supabase);
  assert.equal(offer.expires_at_season_id, S6);
  return offer;
}

function setSeasonStatus(supabase, six, seven) {
  supabase.state.seasons.find((s) => s.id === S6).status = six;
  supabase.state.seasons.find((s) => s.id === S7).status = seven;
}

// Samme rækkefølge som runSeasonStartHooks.
async function runOfferHooks(supabase) {
  await expireSeasonScopedConsequences(supabase, S6);
  await stampUnscopedBonusOffers(supabase, S7);
}

// Accept-rutens trin (POST /board/bonus-offer/accept) uden selve krediteringen.
async function accept(supabase, offer) {
  const loaded = await loadActiveBonusOffer({ supabase, teamId: TEAM_ID, offerId: offer.id });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.bonus_amount, offer.severity, "beløbet er tilbuddets eget");
  assert.equal((await finalizeBonusOfferAccept({ supabase, offerId: offer.id })).ok, true);
  return applyAcceptedBonusGoal({
    supabase, teamId: TEAM_ID, offerId: offer.id, extraGoal: loaded.extra_goal,
    isMandateModelEnabled: async () => false,
  });
}

async function signPlan(supabase, seasonNumber) {
  await writeLegacyOneYearBoard(supabase, {
    teamId: TEAM_ID, seasonId: `season-${seasonNumber}`, seasonNumber, focus: "balanced", goals: PLAN_GOALS,
  });
}

function bonusGoalsOnBoard(supabase) {
  return parseBoardGoals(supabase.state.board_profiles[0].current_goals).filter((g) => g.source === "bonus_offer");
}

function judgedBonusGoals(supabase, seasonNumber) {
  return calculateBoardPerformance({
    board: supabase.state.board_profiles[0],
    standing: { rank_in_division: 1, division: 3, stage_wins: 0, gc_wins: 0 },
    team: { division: 3, riders: supabase.state.riders },
    context: { seasonNumber },
  }).goals.filter((g) => g.source === "bonus_offer");
}

async function assertGoalBelongsToSeasonSeven(supabase, goal) {
  assert.equal(goal.season_number, 7, "målet er stemplet med tilbuddets sæson");
  await signPlan(supabase, 7);
  assert.equal(bonusGoalsOnBoard(supabase).length, 1, "målet overlever årsmødet i sæson 7, præcis én gang");
  assert.equal(judgedBonusGoals(supabase, 7).length, 1, "målet dømmes i sæson 7");
  assert.equal(judgedBonusGoals(supabase, 8).length, 0, "målet dømmes ikke igen i sæson 8");
}

test("#9702 FØR skiftet: tilbud fra sæsonslut 6 accepteres, mens sæson 6 stadig er aktiv", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  assert.equal(offer.expires_at_season_id, null, "sæsonslut-tilbud gælder næste sæson");
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true, "målet må ikke gå tabt, når beløbet er udbetalt");
  await assertGoalBelongsToSeasonSeven(supabase, goal);
});

test("#9702 FØR skiftet: sæson 6 er lukket, og ingen sæson er aktiv", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  setSeasonStatus(supabase, "completed", "upcoming");
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true);
  await assertGoalBelongsToSeasonSeven(supabase, goal);
});

test("#9702 UNDER skiftet: tilbuddet er stemplet til sæson 7, men sæson 6 er stadig aktiv", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  await runOfferHooks(supabase);
  assert.equal(offer.expires_at_season_id, S7);
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true);
  await assertGoalBelongsToSeasonSeven(supabase, goal);
});

test("#9702 UNDER skiftet: sæson 7 er aktiv, men tilbuddet er endnu ikke stemplet", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  setSeasonStatus(supabase, "completed", "active");
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true);
  await assertGoalBelongsToSeasonSeven(supabase, goal);
});

test("#9702 EFTER skiftet: accept før årsmødet for sæson 7 er underskrevet", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  await runOfferHooks(supabase);
  setSeasonStatus(supabase, "completed", "active");
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true);
  await assertGoalBelongsToSeasonSeven(supabase, goal);
});

test("#9702 EFTER skiftet: accept efter årsmødet for sæson 7", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  await runOfferHooks(supabase);
  setSeasonStatus(supabase, "completed", "active");
  await signPlan(supabase, 7);
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true);
  await assertGoalBelongsToSeasonSeven(supabase, goal);
});

test("#9702 tilbud midt i sæson 6: målet hører til sæson 6 og følger ikke med ind i sæson 7", async () => {
  const supabase = world();
  const offer = await midSeasonOffer(supabase);
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(profile.written, true);
  assert.equal(goal.season_number, 6);
  assert.equal(judgedBonusGoals(supabase, 6).length, 1);
  await signPlan(supabase, 7);
  assert.equal(bonusGoalsOnBoard(supabase).length, 0);
});

test("#9702 tilbud for sæson 6 accepteret i vinduet, hvor sæson 7 er åbnet: lander ikke i sæson 7's plan", async () => {
  const supabase = world();
  const offer = await midSeasonOffer(supabase);
  await endSeasonSix(supabase);
  setSeasonStatus(supabase, "completed", "active");
  const { goal, profile } = await accept(supabase, offer);
  assert.equal(goal.season_number, 6);
  assert.equal(profile.written, false);
  await signPlan(supabase, 7);
  assert.equal(judgedBonusGoals(supabase, 7).length, 0);
});

test("#9702 podier fra den afsluttede sæson trækkes ikke fra målet for den næste", async () => {
  const supabase = world({ division: 1 });
  const offer = await endSeasonSix(supabase);
  assert.equal(offer.payload.extra_goal_type, "monument_podium");
  supabase.state.race_results = [{
    id: "podium-6", team_id: TEAM_ID, result_type: "gc", rank: 2,
    "races.race_class": "Monuments", "races.season_id": S6,
    races: { race_class: "Monuments", race_type: "single", season_id: S6, squad: "senior" },
  }];
  const { goal } = await accept(supabase, offer);
  assert.equal(goal.season_number, 7);
  assert.equal(goal.baseline, 0);
});

test("#9702 accept på en ventende plan flytter ikke fristen for bestyrelsens egen underskrift", async () => {
  const supabase = world();
  const offer = await endSeasonSix(supabase);
  const board = supabase.state.board_profiles[0];
  const openedAt = resolveNegotiationOpenedAt({ team: {}, pendingBoard: board, realBoards: [board] });
  const updatedAt = board.updated_at;
  await accept(supabase, offer);
  assert.equal(board.updated_at, updatedAt);
  assert.deepEqual(resolveNegotiationOpenedAt({ team: {}, pendingBoard: board, realBoards: [board] }), openedAt);
});

test("#9702 underskrives planen, mens accept regner, overskrives de nye mål ikke", async () => {
  const supabase = world();
  await endSeasonSix(supabase);
  const staleBoard = await loadPendingOneYearBoard({ supabase, teamId: TEAM_ID, seasonNumber: 7 });
  const negotiated = [{ type: "top_n_finish", target: 4 }, { type: "min_riders", target: 11 }];
  await writeLegacyOneYearBoard(supabase, {
    teamId: TEAM_ID, seasonId: S7, seasonNumber: 7, focus: "balanced", goals: negotiated,
  });
  const goal = { type: "signature_rider", target: 1, source: "bonus_offer", bonus_offer_id: "offer-a", season_number: 7 };
  const result = await appendBonusGoalToBoardProfile({
    supabase, teamId: TEAM_ID, goal, offerId: "offer-a", board: staleBoard,
  });
  assert.equal(result.written, true);
  const targets = parseBoardGoals(supabase.state.board_profiles[0].current_goals).map((g) => g.target);
  assert.deepEqual(targets, [4, 11, 1]);
});

test("#10017 gamle mål uden sæson følger ikke med i en ny plan og tæller ikke", async () => {
  const supabase = world();
  const old = { type: "signature_rider", target: 1, source: "bonus_offer", bonus_offer_id: "offer-old" };
  supabase.state.board_profiles[0].current_goals = [...PLAN_GOALS, old];
  await signPlan(supabase, 7);
  assert.deepEqual(bonusGoalsOnBoard(supabase), []);
  supabase.state.board_profiles[0].current_goals = [...PLAN_GOALS, old];
  assert.equal(judgedBonusGoals(supabase, 7).length, 0);
});

test("#9702 kan tilbuddets sæson ikke slås op, bruges den aktive sæson som før", async () => {
  const supabase = world();
  const { goal } = await applyAcceptedBonusGoal({
    supabase, teamId: TEAM_ID, offerId: "missing", extraGoal: { type: "signature_rider", target: 1 },
    isMandateModelEnabled: async () => false,
  });
  assert.equal(goal.season_number, 6);
});

// ── Ægte Postgres (AGENTS regel 43) ─────────────────────────────────────────
// Samme forløb mod PGlite med den rigtige SQL for sæsonslut og tilbudstabellen,
// inklusive et afbrudt første forsøg og en genoptagelse efter accept.

const PG = {
  team: "00000000-0000-4000-8000-000000000101",
  board: "00000000-0000-4000-8000-000000000201",
  s6: "00000000-0000-4000-8000-000000000006",
  s7: "00000000-0000-4000-8000-000000000007",
};
const BEFORE = "2026-01-01T12:00:00.000Z";
const migration = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

async function pgWorld(t) {
  // Holdet har ingen ryttere her; kolonnerne skal blot findes.
  const riderColumns = BOARD_IDENTITY_RIDER_SELECT.split(",").map((c) => c.trim()).filter((c) => c !== "team_id");
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer UNIQUE NOT NULL, status text NOT NULL);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb);
    CREATE TABLE teams (id uuid PRIMARY KEY, user_id uuid, consecutive_low_satisfaction_expirations integer DEFAULT 0);
    CREATE TABLE riders (team_id uuid, ${riderColumns.map((c) => `${c} text`).join(", ")});
    CREATE TABLE team_board_members (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, archetype_key text,
      selection_kind text, alignment_score integer, is_chairman boolean
    );
    CREATE TABLE board_profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL REFERENCES teams, plan_type text, focus text,
      satisfaction integer CHECK (satisfaction BETWEEN 0 AND 100), budget_modifier double precision,
      current_goals jsonb, season_id uuid, negotiation_status text, negotiated_at timestamptz,
      plan_start_season_number integer, plan_end_season_number integer, seasons_completed integer,
      cumulative_stage_wins integer, cumulative_gc_wins integer, plan_start_balance integer,
      plan_start_sponsor_income integer, tradeoff_active_until_season_id uuid, tradeoff_payload jsonb,
      major_pivot_used_at timestamptz, updated_at timestamptz NOT NULL, UNIQUE (team_id, plan_type)
    );
    CREATE TABLE board_plan_snapshots (
      team_id uuid, board_id uuid, season_id uuid, season_number integer, season_within_plan integer,
      stage_wins integer, gc_wins integer, division_rank integer, satisfaction_delta integer,
      goals_met integer, goals_total integer, u25_stat_sum integer, u25_count integer, UNIQUE (board_id, season_id)
    );
    INSERT INTO seasons VALUES ('${PG.s6}', 6, 'active'), ('${PG.s7}', 7, 'upcoming');
    INSERT INTO teams (id) VALUES ('${PG.team}');
  `);
  await db.query(
    `INSERT INTO board_profiles (id, team_id, plan_type, focus, satisfaction, budget_modifier, current_goals,
       negotiation_status, plan_start_season_number, plan_end_season_number, seasons_completed,
       cumulative_stage_wins, cumulative_gc_wins, updated_at)
     VALUES ($1, $2, '1yr', 'balanced', 90, 1, $3, 'completed', 6, 6, 0, 0, 0, $4)`,
    [PG.board, PG.team, JSON.stringify(PLAN_GOALS), BEFORE],
  );
  await db.exec(await migration("2026-05-05-board-consequences.sql"));
  await db.exec(await migration("2026-12-08-9302-board-season-end.sql"));

  const client = createPgFixtureClient(db);
  const supabase = {
    ...client,
    from(table) {
      const query = client.from(table);
      // Årsmødets underskrift er en upsert, som den fælles klient ikke kender.
      query.upsert = (row, { onConflict }) => ({
        select: () => ({
          single: async () => {
            const keys = Object.keys(row);
            const { rows } = await db.query(
              `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})
               ON CONFLICT (${onConflict}) DO UPDATE SET ${keys.map((k) => `${k} = EXCLUDED.${k}`).join(", ")} RETURNING id`,
              keys.map((k) => (Array.isArray(row[k]) ? JSON.stringify(row[k]) : row[k])),
            );
            return { data: rows[0], error: null };
          },
        }),
      });
      return query;
    },
  };
  const readBoard = async () => (await db.query("SELECT * FROM board_profiles")).rows[0];
  const commitSeasonEnd = async () => (await db.query(
    "SELECT public.commit_cutover_board_season_end($1, $2, $3, $4) AS result",
    [PG.s6, BEFORE, JSON.stringify({
      team_id: PG.team, board_id: PG.board, season_id: PG.s6, season_number: 6, season_within_plan: 1,
      stage_wins: 1, gc_wins: 0, division_rank: 1, satisfaction_delta: 5, goals_met: 2, goals_total: 2,
      u25_stat_sum: 0, u25_count: 0,
    }), JSON.stringify({
      satisfaction: 95, budget_modifier: 1, negotiation_status: "pending", seasons_completed: 0,
      cumulative_stage_wins: 0, cumulative_gc_wins: 0, plan_start_season_number: 7, plan_end_season_number: 7,
      updated_at: NOW.toISOString(),
    })],
  )).rows[0].result;
  return { db, supabase, readBoard, commitSeasonEnd };
}

async function pgSeasonEndOffer({ db, supabase, commitSeasonEnd }) {
  // Første forsøg afbrydes, før det er skrevet; intet må være halvt gjort.
  await db.exec(`
    CREATE FUNCTION interrupt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'interrupted'; END $$;
    CREATE TRIGGER interrupt BEFORE UPDATE ON board_profiles FOR EACH ROW EXECUTE FUNCTION interrupt();
  `);
  await assert.rejects(commitSeasonEnd, /interrupted/);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM board_plan_snapshots")).rows[0].n, 0);
  await db.exec("DROP TRIGGER interrupt ON board_profiles");
  assert.equal(await commitSeasonEnd(), "applied");
  await evaluateAndApplyConsequences({
    supabase, team: { id: PG.team, name: "Hold A", division: 3, riders: [] },
    board: { id: PG.board, focus: "balanced" }, newSatisfaction: 95, goalsMet: 2, goalsTotal: 2,
    planIsComplete: true, seasonId: PG.s6, seasonNumber: 6, bonusOfferRedeemableNextSeason: true, now: NOW,
  });
  const { rows } = await db.query("SELECT * FROM board_consequences WHERE layer = 6");
  assert.equal(rows.length, 1);
  return rows[0];
}

const pgHooks = async ({ supabase }) => {
  await expireSeasonScopedConsequences(supabase, PG.s6);
  await stampUnscopedBonusOffers(supabase, PG.s7);
};
const pgPublish = async ({ db }) => {
  await db.query("UPDATE seasons SET status = CASE number WHEN 6 THEN 'completed' ELSE 'active' END");
};
const pgSign = ({ supabase }) => writeLegacyOneYearBoard(supabase, {
  teamId: PG.team, seasonId: PG.s7, seasonNumber: 7, focus: "balanced", goals: PLAN_GOALS,
});

for (const [name, steps] of [
  ["før skiftet", ["accept", "resume", "hooks", "publish", "sign"]],
  ["under skiftet", ["hooks", "accept", "resume", "publish", "sign"]],
  ["efter skiftet, før underskrift", ["hooks", "publish", "accept", "sign"]],
  ["efter underskrift", ["hooks", "publish", "sign", "accept"]],
]) {
  test(`#9702 Postgres: accept ${name} giver præcis ét mål i sæson 7`, async (t) => {
    const world = await pgWorld(t);
    const offer = await pgSeasonEndOffer(world);
    const run = {
      hooks: () => pgHooks(world),
      publish: () => pgPublish(world),
      sign: () => pgSign(world),
      resume: async () => assert.equal(await world.commitSeasonEnd(), "already_applied"),
      accept: async () => {
        const { supabase } = world;
        const loaded = await loadActiveBonusOffer({ supabase, teamId: PG.team, offerId: offer.id });
        assert.equal(loaded.bonus_amount, offer.severity);
        assert.equal((await finalizeBonusOfferAccept({ supabase, offerId: offer.id })).ok, true);
        const { goal, profile } = await applyAcceptedBonusGoal({
          supabase, teamId: PG.team, offerId: offer.id, extraGoal: loaded.extra_goal,
          isMandateModelEnabled: async () => false,
        });
        assert.equal(goal.season_number, 7);
        assert.equal(profile.written, true);
      },
    };
    for (const step of steps) await run[step]();
    const board = await world.readBoard();
    assert.equal(board.negotiation_status, "completed");
    const bonus = parseBoardGoals(board.current_goals).filter((g) => g.source === "bonus_offer");
    assert.deepEqual(bonus.map((g) => [g.bonus_offer_id, g.season_number]), [[offer.id, 7]]);
  });
}
