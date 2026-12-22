import test from "node:test";
import assert from "node:assert/strict";

import { applyAcceptedBonusGoal } from "./boardBonusGoal.js";
import {
  evaluateAndApplyConsequences,
  expireSeasonScopedConsequences,
  finalizeBonusOfferAccept,
  loadActiveBonusOffer,
  stampUnscopedBonusOffers,
} from "./boardConsequences.js";
import { calculateBoardPerformance } from "./boardEvaluation.js";
import { parseBoardGoals } from "./boardGoals.js";
import { writeLegacyOneYearBoard } from "./boardMandateMeeting.js";
import { processSeasonEnd } from "./economyEngine.js";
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

test("#9702 gamle mål uden sæson opfører sig som før", async () => {
  const supabase = world();
  const old = { type: "signature_rider", target: 1, source: "bonus_offer", bonus_offer_id: "offer-old" };
  supabase.state.board_profiles[0].current_goals = [...PLAN_GOALS, old];
  await signPlan(supabase, 7);
  assert.deepEqual(bonusGoalsOnBoard(supabase).map((g) => g.bonus_offer_id), ["offer-old"]);
  assert.equal(judgedBonusGoals(supabase, 8).length, 1);
});

test("#9702 kan tilbuddets sæson ikke slås op, bruges den aktive sæson som før", async () => {
  const supabase = world();
  const { goal } = await applyAcceptedBonusGoal({
    supabase, teamId: TEAM_ID, offerId: "missing", extraGoal: { type: "signature_rider", target: 1 },
    isMandateModelEnabled: async () => false,
  });
  assert.equal(goal.season_number, 6);
});
