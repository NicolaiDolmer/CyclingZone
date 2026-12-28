import test from "node:test";
import assert from "node:assert/strict";

import {
  MANDATE_MIGRATION_WEIGHTS,
  MANDATE_CONSEQUENCE_BANDS,
  MANDATE_BONUS_OFFER_ABOVE,
  MILESTONE_MISS_MAX_PENALTY,
  adjustmentsAllowedFor,
  buildCategoryScores,
  buildMandateGoalOptions,
  buildMilestoneKey,
  computeMigratedConfidence,
  computeMilestoneHitReward,
  computeMilestoneMissPenalty,
  consequenceLayersFor,
  counterofferGenerosityFor,
  finalizeMandateGoals,
  getTrustTier,
  goalAdjustmentCost,
  isBonusBand,
  isHeadlineMilestone,
  isUnsignedLongPlan,
  MandateAdjustmentBudgetError,
  mergeCategoryScoresForMigration,
  planToMandate,
  planToMilestones,
  reconcileMandateGoalsWithLegacyBoard,
  isMandateGoalsAuthoritative,
  resolveMandateDisplayGoals,
} from "./boardMandate.js";
import { buildGoalKey } from "./boardGoals.js";
import { CONSEQUENCE_CONSTANTS } from "./boardConsequences.js";

// ── Migrations-vægte (ejer-beslutning 7) ─────────────────────────────────────

test("migrations-vægtene er præcis ejerens 50/30/20", () => {
  assert.deepEqual(MANDATE_MIGRATION_WEIGHTS, { "1yr": 0.50, "3yr": 0.30, "5yr": 0.20 });
});

test("confidence er det vægtede snit når alle tre planer findes", () => {
  const { confidence, source } = computeMigratedConfidence({ "1yr": 80, "3yr": 60, "5yr": 40 });
  // 80*0.5 + 60*0.3 + 40*0.2 = 40 + 18 + 8 = 66
  assert.equal(confidence, 66);
  assert.equal(source.renormalized, false);
  assert.deepEqual(source.inputs, { "1yr": 80, "3yr": 60, "5yr": 40 });
});

test("manglende plan renormaliserer vægtene i stedet for at tælle som 0", () => {
  const { confidence, source } = computeMigratedConfidence({ "1yr": 80 });
  assert.equal(confidence, 80, "et hold uden 3/5-års-plan må ikke straffes for det");
  assert.equal(source.renormalized, true);
  assert.deepEqual(source.effective_weights, { "1yr": 1 });
});

test("1yr+3yr uden 5yr renormaliserer til 0,625/0,375", () => {
  const { confidence } = computeMigratedConfidence({ "1yr": 80, "3yr": 40 });
  // (80*0.5 + 40*0.3) / 0.8 = 64 / 0.8 = 65
  assert.equal(confidence, 65);
});

test("hold helt uden planer får neutral 50 med kvittering for hvorfor", () => {
  const { confidence, source } = computeMigratedConfidence({});
  assert.equal(confidence, 50);
  assert.equal(source.fallback, "no_plans_neutral_50");
});

test("confidence kan aldrig ligge under den laveste af de gamle satisfactions", () => {
  // Et vægtet snit kan matematisk ikke gå under sit minimum. Testen er en
  // forward-guard: den fanger hvis nogen senere lægger en straf ind i formlen,
  // for det ville betyde at hold falder gennem konsekvens-tærskler uforskyldt.
  for (const [s1, s3, s5] of [[10, 90, 90], [45, 41, 40], [0, 0, 100], [77, 12, 33]]) {
    const { confidence } = computeMigratedConfidence({ "1yr": s1, "3yr": s3, "5yr": s5 });
    assert.ok(confidence >= Math.min(s1, s3, s5) - 1, `${confidence} < min(${s1},${s3},${s5})`);
    assert.ok(confidence <= Math.max(s1, s3, s5) + 1);
  }
});

test("ugyldige input ignoreres frem for at forgifte snittet", () => {
  const { confidence } = computeMigratedConfidence({ "1yr": 80, "3yr": null, "5yr": "n/a" });
  assert.equal(confidence, 80);
});

// ── Aldrig-underskrevne lange planer ─────────────────────────────────────────

test("aldrig-underskrevet 3/5-års-forhandling udelades (22 rækker målt i prod 17/8)", () => {
  assert.equal(isUnsignedLongPlan({
    plan_type: "3yr", negotiation_status: "pending",
    plan_end_season_number: null, seasons_completed: 0,
  }), true);
});

test("en 1-års-plan udelades ALDRIG - pending er dens normale tilstand ved sæsonskifte", () => {
  assert.equal(isUnsignedLongPlan({
    plan_type: "1yr", negotiation_status: "pending",
    plan_end_season_number: null, seasons_completed: 0,
  }), false, "147 af 208 1yr-rækker stod pending 17/8 - de bærer stadig spillerens mandat");
});

test("en lang plan der ER underskrevet eller har kørt en sæson beholdes", () => {
  assert.equal(isUnsignedLongPlan({
    plan_type: "3yr", negotiation_status: "completed",
    plan_end_season_number: 4, seasons_completed: 1,
  }), false);
  assert.equal(isUnsignedLongPlan({
    plan_type: "5yr", negotiation_status: "pending",
    plan_end_season_number: null, seasons_completed: 2,
  }), false, "sæsoner kørt = en reel relation, uanset forhandlingsstatus");
});

// ── Tillids-trappen (ejer-beslutning 6) ──────────────────────────────────────

test("tillids-trappen rammer ejerens tærskler præcist", () => {
  assert.equal(adjustmentsAllowedFor(0), 1);
  assert.equal(adjustmentsAllowedFor(29), 1);
  assert.equal(adjustmentsAllowedFor(30), 2);
  assert.equal(adjustmentsAllowedFor(74), 2);
  assert.equal(adjustmentsAllowedFor(75), 3);
  assert.equal(adjustmentsAllowedFor(100), 3);
});

test("bestyrelsen strækker sig længere i modtilbud øverst på trappen", () => {
  assert.ok(counterofferGenerosityFor(80) > counterofferGenerosityFor(50));
  assert.ok(counterofferGenerosityFor(50) > counterofferGenerosityFor(20));
});

test("ugyldig confidence falder tilbage til standard-trinnet, ikke til det strengeste", () => {
  assert.equal(getTrustTier(undefined).key, "standard");
  assert.equal(getTrustTier("noget").key, "standard");
});

// ── Kategoriscorer ───────────────────────────────────────────────────────────

test("kategoriscorer klippes til 0-100 så intet metter kan vise over 100 %", () => {
  const scores = buildCategoryScores({
    results: { score: 1.15 },
    economy: { score: 0.4 },
    ranking: { score: 0 },
  });
  assert.deepEqual(scores, { results: 100, economy: 40, ranking: 0 });
});

test("kategori uden mål udelades helt frem for at blive gættet til 50", () => {
  const scores = buildCategoryScores({ results: { score: 0.8 }, identity: null });
  assert.deepEqual(Object.keys(scores), ["results"]);
});

test("kategoriscorer ved migration bruger samme 50/30/20-vægte som confidence", () => {
  const merged = mergeCategoryScoresForMigration({
    "1yr": { results: 80 },
    "3yr": { results: 60 },
    "5yr": { results: 40 },
  });
  assert.equal(merged.results, 66);
});

// ── Visions-milepæle ─────────────────────────────────────────────────────────

const stageWinGoal = {
  type: "stage_wins", target: 5, weight: 1, category: "results",
  importance: "required", satisfaction_bonus: 10, satisfaction_penalty: 4,
};

test("3-års-planens mål bliver milepæle med planens EGEN slut-sæson (grandfathering)", () => {
  const { milestones, skipped } = planToMilestones(
    { plan_type: "3yr", plan_end_season_number: 3 },
    [stageWinGoal],
  );
  assert.equal(skipped.length, 0);
  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].target_season_number, 3);
  assert.equal(milestones[0].origin, "3yr");
  assert.equal(milestones[0].status, "pending");
});

test("plan uden slut-sæson springes over med grund frem for at få en gættet sæson", () => {
  const { milestones, skipped } = planToMilestones({ plan_type: "5yr" }, [stageWinGoal]);
  assert.equal(milestones.length, 0);
  assert.equal(skipped[0].reason, "missing_plan_end_season_number");
});

test("milepæls-nøglen er stabil på tværs af kørsler (idempotent migration)", () => {
  const a = buildMilestoneKey({ origin: "3yr", goal: stageWinGoal, targetSeasonNumber: 3, index: 0 });
  const b = buildMilestoneKey({ origin: "3yr", goal: stageWinGoal, targetSeasonNumber: 3, index: 0 });
  assert.equal(a, b);
  assert.notEqual(a, buildMilestoneKey({ origin: "5yr", goal: stageWinGoal, targetSeasonNumber: 3, index: 0 }));
});

test("løbende forpligtelser er ikke headline på visionstidslinjen", () => {
  assert.equal(isHeadlineMilestone({ type: "no_outstanding_debt", importance: "required" }), false);
  assert.equal(isHeadlineMilestone({ type: "min_riders", importance: "required" }), false);
  assert.equal(isHeadlineMilestone(stageWinGoal), true);
  assert.equal(isHeadlineMilestone({ type: "monument_podium", importance: "bonus" }), true);
});

test("løbende forpligtelser BEVARES som milepæle - de foldes kun sammen i UI'et", () => {
  const { milestones } = planToMilestones(
    { plan_type: "3yr", plan_end_season_number: 4 },
    [stageWinGoal, { type: "no_outstanding_debt", target: 0, weight: 1, importance: "required" }],
  );
  assert.equal(milestones.length, 2, "ingen spillerdata må forsvinde ved migrationen");
  assert.deepEqual(milestones.map((m) => m.is_headline), [true, false]);
});

// ── Milepæls-udfald (ejer-beslutning 3) ──────────────────────────────────────

test("misset milepæl bruger målets egen straf, skaleret efter vægt", () => {
  assert.equal(computeMilestoneMissPenalty({ satisfaction_penalty: 8 }, 1), 8);
  assert.equal(computeMilestoneMissPenalty({ satisfaction_penalty: 8 }, 0.5), 4);
});

test("et enkelt misset mål kan aldrig alene kaste et hold gennem to konsekvens-lag", () => {
  const worst = computeMilestoneMissPenalty({ satisfaction_penalty: 99 }, 2);
  assert.equal(worst, MILESTONE_MISS_MAX_PENALTY);
  // 40 (løncap) minus det værst tænkelige slag må stadig ligge over 10 (sponsor-exit).
  assert.ok(CONSEQUENCE_CONSTANTS.SATISFACTION_THRESHOLDS.SALARY_CAP - worst
    > CONSEQUENCE_CONSTANTS.SATISFACTION_THRESHOLDS.SPONSOR_PULLOUT);
});

test("mål uden eksplicit straf/bonus falder tilbage på en defineret standard", () => {
  assert.equal(computeMilestoneMissPenalty({}, 1), 6);
  assert.equal(computeMilestoneHitReward({}, 1), 6);
});

// ── Mandatet fra 1-års-planen ────────────────────────────────────────────────

test("1-års-planens mål overføres UÆNDRET - ingen genforhandling påtvinges", () => {
  const goals = [stageWinGoal, { type: "min_riders", target: 10 }];
  const mandate = planToMandate(
    { focus: "balanced", id: "board-1", negotiation_status: "completed" },
    goals,
    { confidence: 66 },
  );
  assert.deepEqual(mandate.goals, goals);
  assert.equal(mandate.focus, "balanced");
  assert.equal(mandate.status, "active");
  assert.equal(mandate.source.from_board_id, "board-1");
});

// ── #3514 S-M2a · Stabilt mål-ejerskab i mandatets goals-JSON ────────────────

test("planToMandate stempler owner_archetype_key naar assignedMembers sendes med", () => {
  const goals = [{ type: "no_outstanding_debt", category: "economy", target: 0 }];
  const assignedMembers = [
    { archetype_key: "sponsoraten", is_chairman: true },
    { archetype_key: "ungdomsidealisten", is_chairman: false },
  ];
  const mandate = planToMandate({ focus: "balanced" }, goals, { confidence: 66, assignedMembers });
  assert.equal(mandate.goals[0].owner_archetype_key, "sponsoraten");
});

test("planToMandate er bagudkompatibel: ingen assignedMembers giver samme goals-reference", () => {
  const goals = [stageWinGoal];
  const mandate = planToMandate({ focus: "balanced" }, goals, { confidence: 66 });
  assert.deepEqual(mandate.goals, goals);
  assert.ok(!("owner_archetype_key" in mandate.goals[0]));
});

test("planToMandate roerer aldrig et allerede stemplet owner_archetype_key", () => {
  const goals = [{ type: "no_outstanding_debt", category: "economy", target: 0, owner_archetype_key: "traditionalisten" }];
  const assignedMembers = [{ archetype_key: "sponsoraten", is_chairman: true }];
  const mandate = planToMandate({ focus: "balanced" }, goals, { confidence: 66, assignedMembers });
  assert.equal(mandate.goals[0].owner_archetype_key, "traditionalisten");
});

test("mandatet får tillids-trappens justeringer ved migrationen", () => {
  assert.equal(planToMandate({}, [], { confidence: 20 }).adjustments_allowed, 1);
  assert.equal(planToMandate({}, [], { confidence: 66 }).adjustments_allowed, 2);
  assert.equal(planToMandate({}, [], { confidence: 90 }).adjustments_allowed, 3);
});

test("mål-antal uden for 3-5 rapporteres i stedet for at blive stiltiende rettet", () => {
  assert.equal(planToMandate({}, [stageWinGoal], {}).goal_count_outside_range, true);
  assert.equal(planToMandate({}, new Array(4).fill(stageWinGoal), {}).goal_count_outside_range, false);
});

// ── Konsekvens-bånd ──────────────────────────────────────────────────────────

test("konsekvens-tærsklerne er UÆNDREDE - samme tal som boardConsequences", () => {
  const live = CONSEQUENCE_CONSTANTS.SATISFACTION_THRESHOLDS;
  const byLayer = Object.fromEntries(MANDATE_CONSEQUENCE_BANDS.map((b) => [b.layer, b.below]));
  assert.equal(byLayer[2], live.SALARY_CAP);
  assert.equal(byLayer[3], live.SIGNING_RESTRICTION);
  assert.equal(4 in byLayer, false, "lag 4 (tvangssalg) er fjernet (#9930)");
  assert.equal(byLayer[5], live.SPONSOR_PULLOUT);
  assert.equal(MANDATE_BONUS_OFFER_ABOVE, live.BONUS_OFFER);
});

test("konsekvens-lag aflæses korrekt af et tillidstal", () => {
  assert.deepEqual(consequenceLayersFor(80), []);
  assert.deepEqual(consequenceLayersFor(39), [2]);
  assert.deepEqual(consequenceLayersFor(29).sort(), [2, 3]);
  assert.deepEqual(consequenceLayersFor(14).sort(), [2, 3]);
  assert.deepEqual(consequenceLayersFor(9).sort(), [2, 3, 5]);
  assert.equal(isBonusBand(76), true);
  assert.equal(isBonusBand(75), false, "lag 6 kræver STRENGT over 75, som i dag");
});

// ── #4557 S-M2c · Årsmødets Easier/Keep/Stretch-budget ──────────────────────

const topNGoal = { type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 };
const binaryGoal = { type: "no_outstanding_debt", target: 0, satisfaction_bonus: 12, satisfaction_penalty: 8 };

test("goalAdjustmentCost: Easier/Stretch koster 1, Keep koster 0", () => {
  assert.equal(goalAdjustmentCost("easier"), 1);
  assert.equal(goalAdjustmentCost("stretch"), 1);
  assert.equal(goalAdjustmentCost("keep"), 0);
  assert.equal(goalAdjustmentCost(undefined), 0);
});

test("buildMandateGoalOptions: standard generosity (1.0) — Stretch strammer target ét trin, bonus+straf ×1,5", () => {
  const options = buildMandateGoalOptions(topNGoal, { generosity: 1.0 });
  assert.equal(options.keep.target, 4);
  assert.equal(options.easier.target, 6, "Easier = spejl af relax (target+2 for top_n_finish)");
  assert.equal(options.easier.satisfaction_penalty, 3, "Easier halverer straffen");
  assert.equal(options.stretch.target, 2, "Stretch = target-2 for top_n_finish");
  assert.equal(options.stretch.satisfaction_bonus, 15, "10 × 1,5 × generosity(1.0)");
  assert.equal(options.stretch.satisfaction_penalty, 9, "6 × 1,5 — straffen skaleres IKKE af generosity");
});

test("buildMandateGoalOptions: tillids-trappens generosity (0,80/1,25) skalerer KUN Stretch-bonussen", () => {
  const trusted = buildMandateGoalOptions(topNGoal, { generosity: 1.25 });
  assert.equal(trusted.stretch.satisfaction_bonus, 19, "round(10 × 1,5 × 1,25) = round(18,75) = 19");
  assert.equal(trusted.stretch.satisfaction_penalty, 9, "straffen er den SAMME uanset generosity");

  const strained = buildMandateGoalOptions(topNGoal, { generosity: 0.80 });
  assert.equal(strained.stretch.satisfaction_bonus, 12, "round(10 × 1,5 × 0,80) = round(12) = 12");
  assert.equal(strained.stretch.satisfaction_penalty, 9);
});

test("buildMandateGoalOptions: binært mål kan hverken lempes eller strammes — begge knapper deaktiveret (#3012-klassen)", () => {
  const options = buildMandateGoalOptions(binaryGoal, { generosity: 1.0 });
  assert.equal(options.easier, null);
  assert.equal(options.stretch, null);
  assert.equal(options.keep.target, 0);
});

test("finalizeMandateGoals: ingen adjustments → alle mål uændrede, 0 justeringer brugt", () => {
  const { goals, adjustments_used } = finalizeMandateGoals({
    goals: [topNGoal, binaryGoal],
    adjustments: [],
    adjustmentsAllowed: 2,
  });
  assert.equal(adjustments_used, 0);
  assert.equal(goals[0].target, 4);
  assert.equal(goals[1].target, 0);
});

test("finalizeMandateGoals: Easier + Stretch inden for budget anvendes begge, budget håndhæves", () => {
  const { goals, adjustments_used } = finalizeMandateGoals({
    goals: [topNGoal, binaryGoal],
    adjustments: [
      { goalKey: buildGoalKey(topNGoal), choice: "stretch" },
      { goalKey: buildGoalKey(binaryGoal), choice: "easier" }, // binært mål — no-op, koster intet
    ],
    generosity: 1.0,
    adjustmentsAllowed: 1,
  });
  assert.equal(adjustments_used, 1, "binært måls no-op-forsøg tæller ikke mod budgettet");
  assert.equal(goals[0].target, 2, "top_n_finish er strammet til Stretch-target");
  assert.equal(goals[0].stretch, true);
  assert.equal(goals[1].target, 0, "binært mål forbliver uændret (ingen reel lempelse mulig)");
});

test("finalizeMandateGoals: budget-overskridelse kaster MandateAdjustmentBudgetError (409-klassen)", () => {
  const secondGoal = { type: "stage_wins", target: 3, satisfaction_bonus: 8, satisfaction_penalty: 5 };
  assert.throws(
    () => finalizeMandateGoals({
      goals: [topNGoal, secondGoal],
      adjustments: [
        { goalKey: buildGoalKey(topNGoal), choice: "stretch" },
        { goalKey: buildGoalKey(secondGoal), choice: "easier" },
      ],
      adjustmentsAllowed: 1,
    }),
    (err) => {
      assert.ok(err instanceof MandateAdjustmentBudgetError);
      assert.equal(err.used, 2);
      assert.equal(err.allowed, 1);
      assert.equal(err.status, 409);
      return true;
    }
  );
});

test("finalizeMandateGoals: ukendt goalKey i adjustments påvirker intet (Keep-default)", () => {
  const { goals, adjustments_used } = finalizeMandateGoals({
    goals: [topNGoal],
    adjustments: [{ goalKey: "ukendt-noegle", choice: "stretch" }],
    adjustmentsAllowed: 2,
  });
  assert.equal(adjustments_used, 0);
  assert.equal(goals[0].target, 4);
});

// ── #5618 / #5751 · reconcileMandateGoalsWithLegacyBoard ────────────────────
// Rodårsag (#5618): en legacy 1yr-forhandling (POST /board/sign,
// board_profiles.current_goals) skriver aldrig til board_mandates.goals.
// Spillerrapport: forhandlet top_n_finish target=7, mandatet viste stadig
// target=5 efter beta-skift.
//
// #5751: #5618's første rettelse krævede at legacy-forhandlingen var NYERE end
// mandatet (negotiated_at > mandatets updated_at). I prod er negotiated_at
// null på næsten alle 1yr-rækker (forhandlet før tidsstemplet blev sat, eller
// auto-accepteret), så rettelsen ramte ingen. Ny regel: en AFSLUTTET legacy
// 1yr-forhandling (negotiation_status 'completed') vinder UANSET tidsstempel,
// fordi den gamle side stadig er forhandlingsfladen og det sæsonafslutningen
// regner på (årsmødet dual-writer til legacy, så de to kan ikke drive fra
// hinanden den anden vej).

test("#5751 reconcile: negotiated_at null + afvigende target -> legacy-target vinder", () => {
  const mandateGoals = [{ type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" }];
  const legacyGoals = [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results", satisfaction_bonus: 12 }];

  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals,
    legacyGoals,
    legacyNegotiationStatus: "completed",
    legacyNegotiatedAt: null,
  });

  assert.equal(reconciled[0].target, 7);
  assert.equal(reconciled[0].label, "Slut i top 7");
  assert.equal(reconciled[0].satisfaction_bonus, 12);
  assert.equal(reconciled[0].category, "results", "felter legacy ikke ejer bevares fra mandatet");
  // Mandatets EGET goal-objekt må ikke muteres (rene funktioner, delt reference-hygiejne).
  assert.equal(mandateGoals[0].target, 5);
});

test("#5751 reconcile: auto-accepteret legacy (completed, negotiated_at null, legacy ÆLDRE end mandatet) -> legacy vinder", () => {
  // Auto-accept (boardAutoAccept.js + årsmødets auto_accept-sti) sætter
  // negotiated_at = null med vilje (#5103). Mandatets updated_at må ikke
  // længere kunne "slå" en afsluttet legacy-forhandling.
  const mandateGoals = [{ type: "top_n_finish", target: 5, label: "Slut i top 5" }];
  const legacyGoals = [{ type: "top_n_finish", target: 7, label: "Slut i top 7" }];

  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals,
    legacyGoals,
    legacyNegotiationStatus: "completed",
    legacyNegotiatedAt: null,
    // Bagudkompatibelt: parameteren accepteres stadig, men påvirker intet.
    mandateUpdatedAt: "2026-09-11T10:26:00Z",
  });

  assert.equal(reconciled[0].target, 7);
});

test("#5751 reconcile: legacy-række mangler / tom liste / status pending -> mandatet uændret", () => {
  const mandateGoals = [{ type: "top_n_finish", target: 5 }];
  const legacyGoals = [{ type: "top_n_finish", target: 7 }];

  for (const [name, args] of [
    ["ingen legacy-række", { legacyGoals: null, legacyNegotiationStatus: null }],
    ["tom liste", { legacyGoals: [], legacyNegotiationStatus: "completed" }],
    ["forhandling i gang (pending)", { legacyGoals, legacyNegotiationStatus: "pending" }],
    ["pending selv med tidsstempel", { legacyGoals, legacyNegotiationStatus: "pending", legacyNegotiatedAt: "2026-09-24T09:00:00Z" }],
    ["ingen status og intet tidsstempel", { legacyGoals, legacyNegotiationStatus: null, legacyNegotiatedAt: null }],
  ]) {
    const reconciled = reconcileMandateGoalsWithLegacyBoard({ mandateGoals, ...args });
    assert.equal(reconciled, mandateGoals, name);
  }
});

test("#5751 reconcile: bagudkompatibel - uden status tæller et negotiated_at-stempel som afsluttet forhandling", () => {
  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals: [{ type: "top_n_finish", target: 5 }],
    legacyGoals: [{ type: "top_n_finish", target: 7 }],
    legacyNegotiatedAt: "2026-09-24T09:00:00Z",
  });
  assert.equal(reconciled[0].target, 7);
});

test("#5751 reconcile: identisk mål (samme target/label/bonus) returnerer samme objekt-reference", () => {
  const goal = { type: "top_n_finish", target: 7, label: "Slut i top 7", satisfaction_bonus: 12 };
  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals: [goal],
    legacyGoals: [{ ...goal }],
    legacyNegotiationStatus: "completed",
  });
  assert.equal(reconciled[0], goal);
});

test("#5618/#5751 reconcile: mål kun i mandatet (fx bonustilbud, #4856) bevares; mål kun i legacy tilføjes IKKE", () => {
  const mandateGoals = [
    { type: "top_n_finish", target: 5, label: "Slut i top 5" },
    { type: "monument_podium", target: 1, source: "bonus_offer" },
  ];
  const legacyGoals = [
    { type: "top_n_finish", target: 7, label: "Slut i top 7" },
    { type: "stage_wins", target: 3, label: "Vind 3 etaper" },
  ];

  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals,
    legacyGoals,
    legacyNegotiationStatus: "completed",
  });

  assert.equal(reconciled.length, 2, "legacy-only mål (stage_wins) må ikke tilføjes");
  assert.equal(reconciled[0].target, 7);
  assert.equal(reconciled[1].target, 1);
  assert.equal(reconciled[1].source, "bonus_offer");
});

test("#5618 reconcile: bonustilbuds-mål (source: bonus_offer) overskrives ALDRIG, selv ved identitets-kollision (CodeRabbit-fund)", () => {
  // Mandatets NATIVE top_n_finish-mål (target=5) OG et bonustilbuds ekstra-mål
  // af SAMME type (target=1, source: bonus_offer, tilføjet direkte i
  // board_mandates af #4856-stien) deler identitet (type+nationality+
  // race_scope+cumulative — buildGoalIdentityKey inkluderer bevidst hverken
  // target eller source). Uden bonus_offer-undtagelsen ville BEGGE matche
  // samme legacy-mål og få target overskrevet.
  const mandateGoals = [
    { type: "top_n_finish", target: 5, label: "Slut i top 5" },
    { type: "top_n_finish", target: 1, label: "Bonus: slut i top 1", source: "bonus_offer" },
  ];
  const legacyGoals = [{ type: "top_n_finish", target: 7, label: "Slut i top 7" }];

  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals,
    legacyGoals,
    legacyNegotiationStatus: "completed",
  });

  assert.equal(reconciled[0].target, 7, "det native mål overtager stadig legacy-targetet");
  assert.equal(reconciled[1].target, 1, "bonusmålet må ALDRIG overskrives");
  assert.equal(reconciled[1].source, "bonus_offer");
});

test("#5751 reconcile: et bonusmål i LEGACY-listen kan aldrig blive kilde for et nativt mandat-mål", () => {
  // preserveExternalGoals (#4865) bevarer bonusmål i board_profiles.current_goals.
  // Står et bonusmål af samme identitet EFTER det native mål i legacy-listen,
  // måtte det ikke overskrive opslaget, så det native mandat-mål fik bonus-targetet.
  const mandateGoals = [{ type: "top_n_finish", target: 5, label: "Slut i top 5" }];
  const legacyGoals = [
    { type: "top_n_finish", target: 7, label: "Slut i top 7" },
    { type: "top_n_finish", target: 1, label: "Bonus: slut i top 1", source: "bonus_offer" },
  ];

  const reconciled = reconcileMandateGoalsWithLegacyBoard({
    mandateGoals,
    legacyGoals,
    legacyNegotiationStatus: "completed",
  });

  assert.equal(reconciled[0].target, 7);
  assert.equal(reconciled[0].label, "Slut i top 7");
});

// ── #5946 · underskrevet mandat er autoritativt under 'on' ──

test("#5946 isMandateGoalsAuthoritative: kun stadie 'on' (eller true) OG signed_at", () => {
  const signedAt = "2026-09-27T19:03:00Z";
  assert.equal(isMandateGoalsAuthoritative({ mandateModelStage: "on", mandateSignedAt: signedAt }), true);
  assert.equal(isMandateGoalsAuthoritative({ mandateModelStage: true, mandateSignedAt: signedAt }), true);
  assert.equal(isMandateGoalsAuthoritative({ mandateModelStage: "beta", mandateSignedAt: signedAt }), false);
  assert.equal(isMandateGoalsAuthoritative({ mandateModelStage: "off", mandateSignedAt: signedAt }), false);
  assert.equal(isMandateGoalsAuthoritative({ mandateModelStage: null, mandateSignedAt: signedAt }), false);
  assert.equal(isMandateGoalsAuthoritative({ mandateModelStage: "on", mandateSignedAt: null }), false);
  assert.equal(isMandateGoalsAuthoritative(), false);
});

test("#5946 resolveMandateDisplayGoals: 'on' + underskrevet → mandatets mål ordret; ellers #5751-reconcile", () => {
  const mandateGoals = [{ type: "top_n_finish", target: 7, label: "Slut i top 7", category: "results" }];
  const legacy = {
    legacyGoals: [{ type: "top_n_finish", target: 5, label: "Slut i top 5", category: "results" }],
    legacyNegotiationStatus: "completed",
  };
  const on = resolveMandateDisplayGoals({ mandateGoals, mandateSignedAt: "2026-09-27T19:03:00Z", mandateModelStage: "on", ...legacy });
  assert.equal(on, mandateGoals, "samme array, ingen kopi");
  assert.equal(on[0].target, 7);

  const beta = resolveMandateDisplayGoals({ mandateGoals, mandateSignedAt: "2026-09-27T19:03:00Z", mandateModelStage: "beta", ...legacy });
  assert.deepEqual(beta, reconcileMandateGoalsWithLegacyBoard({ mandateGoals, ...legacy }));
  assert.equal(beta[0].target, 5);

  const unsigned = resolveMandateDisplayGoals({ mandateGoals, mandateSignedAt: null, mandateModelStage: "on", ...legacy });
  assert.equal(unsigned[0].target, 5);

  assert.deepEqual(resolveMandateDisplayGoals({ mandateGoals: null, mandateModelStage: "on", mandateSignedAt: "x" }), []);
});
