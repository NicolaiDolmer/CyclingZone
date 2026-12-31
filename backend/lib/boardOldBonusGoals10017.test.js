import test from "node:test";
import assert from "node:assert/strict";

import { alignSignedBonusGoals, applyAcceptedBonusGoal, hasBonusGoalForOffer, loadPlanBonusGoals } from "./boardBonusGoal.js";
import { buildMandateMirrorForOneYear } from "./boardAutoAccept.js";
import { calculateBoardPerformance } from "./boardEvaluation.js";
import { isExpiredSeasonBoundGoal, preserveExternalGoals, withoutExpiredBonusGoals } from "./boardGoals.js";
import { resolveBoardRequest } from "./boardRequests.js";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";

// #10017 · Bonusmål fra før sæsonstemplet (#8118) fulgte med ind i hver ny plan,
// så samme mål stod flere gange og trak i bestyrelsens dom. Et mål uden sæson
// gælder aldrig; ved underskriften slås sæsonen op på tilbuddet.

const TEAM = "team-a";
const PLAN = [{ type: "top_n_finish", target: 6 }, { type: "min_riders", target: 9 }];
const bonus = (offerId, extra = {}) => ({
  type: "signature_rider", target: 1, source: "bonus_offer", baseline: 0,
  ...(offerId ? { bonus_offer_id: offerId } : {}), ...extra,
});
const OLD = [bonus("offer-3"), bonus("offer-4"), bonus("offer-no-season"), bonus("offer-gone"), bonus(null)];
const CURRENT = bonus("offer-7", { season_number: 7 });
const ids = (goals) => goals.filter((g) => g.source === "bonus_offer").map((g) => g.bonus_offer_id ?? null);

function world({ planGoals, mandateGoals = PLAN }) {
  return createFakeSupabase({
    seasons: [3, 4, 7].map((number) => ({ id: `s${number}`, number, status: number === 7 ? "active" : "completed" })),
    board_consequences: [
      { id: "offer-3", team_id: TEAM, layer: 6, expires_at_season_id: "s3" },
      { id: "offer-4", team_id: TEAM, layer: 6, expires_at_season_id: "s4" },
      { id: "offer-no-season", team_id: TEAM, layer: 6, expires_at_season_id: null },
      { id: "offer-7", team_id: TEAM, layer: 6, expires_at_season_id: "s7" },
      { id: "offer-7b", team_id: TEAM, layer: 6, expires_at_season_id: "s7" },
    ],
    board_profiles: [{ id: "b1", team_id: TEAM, plan_type: "1yr", negotiation_status: "completed", plan_start_season_number: 7, current_goals: planGoals }],
    board_mandates: [{ id: "m7", team_id: TEAM, season_number: 7, status: "active", signed_at: "2026-12-26T12:00:00Z", updated_at: "2026-12-26T12:00:00Z", goals: mandateGoals }],
    riders: [],
    app_config: [],
  });
}

test("#10017 et bonusmål uden sæson er udløbet, også når sæsonen ikke er kendt", () => {
  for (const season of [7, null, undefined]) for (const goal of OLD) assert.equal(isExpiredSeasonBoundGoal(goal, season), true);
  assert.equal(isExpiredSeasonBoundGoal(CURRENT, 7), false);
  assert.equal(isExpiredSeasonBoundGoal(bonus("x", { season_number: 6 }), 7), true);
  for (const goal of PLAN) assert.equal(isExpiredSeasonBoundGoal(goal, 7), false, "planens egne mål berøres ikke");
});

test("#10017 bestyrelsens dom, en ny plan og en anmodning ser kun sæsonens eget bonusmål", () => {
  const board = { plan_type: "1yr", focus: "balanced", satisfaction: 60, negotiation_status: "completed" };
  const context = { seasonNumber: 7 };
  const dirty = { ...board, current_goals: [...PLAN, ...OLD, CURRENT] };
  const clean = { ...board, current_goals: [...PLAN, CURRENT] };
  const args = { standing: { rank_in_division: 3 }, team: { riders: [] }, context };
  assert.deepEqual(calculateBoardPerformance({ ...args, board: dirty }), calculateBoardPerformance({ ...args, board: clean }));

  assert.deepEqual(ids(preserveExternalGoals({ rebuiltGoals: PLAN, previousGoals: dirty.current_goals, seasonNumber: 7 })), ["offer-7"]);
  assert.deepEqual(ids(preserveExternalGoals({ rebuiltGoals: PLAN, previousGoals: JSON.stringify(dirty.current_goals) })), ["offer-7"]);

  assert.deepEqual(withoutExpiredBonusGoals(dirty.current_goals, 7), clean.current_goals);
  assert.deepEqual(withoutExpiredBonusGoals(JSON.stringify(dirty.current_goals), 7), clean.current_goals);
  assert.equal(withoutExpiredBonusGoals(clean.current_goals, 7), clean.current_goals);

  const request = { ...args, requestType: "lower_results_pressure" };
  assert.deepEqual(resolveBoardRequest({ ...request, board: dirty }), resolveBoardRequest({ ...request, board: clean }));
});

test("#10017 underskriften slår sæsonen op på tilbuddet: gamle mål bliver væk, et mål for sæsonen får sit stempel", async () => {
  for (const planGoals of [[...PLAN, ...OLD, CURRENT, bonus("offer-7b")], JSON.stringify([...PLAN, ...OLD, CURRENT, bonus("offer-7b")])]) {
    const supabase = world({ planGoals });
    const goals = await loadPlanBonusGoals({ supabase, teamId: TEAM, seasonNumber: 7 });
    assert.deepEqual(goals.map((g) => [g.bonus_offer_id, g.season_number]), [["offer-7", 7], ["offer-7b", 7]]);
    await alignSignedBonusGoals({ supabase, teamId: TEAM, mandateId: "m7", seasonNumber: 7 });
    const written = supabase.state.board_mandates[0].goals;
    assert.deepEqual(ids(written), ["offer-7", "offer-7b"]);
    assert.ok(written.filter((g) => g.source === "bonus_offer").every((g) => g.season_number === 7));
  }
});

test("#10017 gamle mål på mandatet kopieres ikke tilbage til planen", async () => {
  const supabase = world({ planGoals: PLAN, mandateGoals: [...PLAN, ...OLD, CURRENT] });
  await alignSignedBonusGoals({ supabase, teamId: TEAM, mandateId: "m7", seasonNumber: 7 });
  const raw = supabase.state.board_profiles[0].current_goals;
  assert.deepEqual(ids(typeof raw === "string" ? JSON.parse(raw) : raw), ["offer-7"]);
});

test("#10017 et gammelt mål uden tilbud spærrer ikke for sæsonens nye", async () => {
  const supabase = world({ planGoals: [...PLAN, bonus(null)], mandateGoals: [...PLAN, bonus(null)] });
  const result = await applyAcceptedBonusGoal({
    supabase, teamId: TEAM, offerId: "offer-7", extraGoal: { type: "signature_rider", target: 1 },
    isMandateModelEnabled: async () => true,
  });
  assert.deepEqual([result.profile.written, result.mandate.written], [true, true]);
  // Uden kendt sæson på det nye mål gælder den gamle regel for gentagelser.
  assert.equal(hasBonusGoalForOffer([bonus(null)], { offerId: "offer-7", extraGoal: bonus("offer-7") }), true);
  assert.equal(hasBonusGoalForOffer([bonus("offer-7")], { offerId: "offer-7", extraGoal: CURRENT }), true);
});

test("#10017 bestyrelsens egen underskrift spejler ikke gamle mål fra mandatet ind i planen", () => {
  const signedMandate = { signed_at: "2026-12-26T12:00:00Z", season_number: 7, goals: [...PLAN, ...OLD, CURRENT] };
  assert.deepEqual(buildMandateMirrorForOneYear({ planType: "1yr", signedMandate }).goals, [...PLAN, CURRENT]);
});

for (const status of ["completed", "pending"]) test(`#10017 et nyt bonusmål får planens sæson, når tilbuddets ikke kan slås op (${status})`, async () => {
  const supabase = world({ planGoals: PLAN });
  supabase.state.board_profiles[0].negotiation_status = status;
  const { goal } = await applyAcceptedBonusGoal({
    supabase, teamId: TEAM, offerId: "offer-7", extraGoal: { type: "signature_rider", target: 1 },
    isMandateModelEnabled: async () => false, loadSeasonNumber: async () => null,
  });
  assert.equal(goal.season_number, 7);
  assert.deepEqual(ids(JSON.parse(supabase.state.board_profiles[0].current_goals)), ["offer-7"]);
});
