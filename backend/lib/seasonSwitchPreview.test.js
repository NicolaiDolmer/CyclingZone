import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateS2RealizedSources,
  buildRiderSalaryRows,
  buildSeasonSwitchPreview,
  summarizeRiderSalaryRows,
} from "./seasonSwitchPreview.js";
import { computeSeasonTransitionBoundary } from "./seasonTransitionBoundary.js";

const tx = (reason_code, amount) => ({ reason_code, amount });

test("aggregateS2RealizedSources — sponsor_season_start is ONE combined bucket (base+performance, single SEASON_START_SPONSOR tx)", () => {
  const result = aggregateS2RealizedSources([
    tx("season_start_sponsor", 250000),
    tx("midseason_sponsor_prorata", 10000),
  ]);
  assert.equal(result.sponsor_season_start, 260000);
});

test("aggregateS2RealizedSources — sponsor_in_season_bonus is a SEPARATE bucket from sponsor_season_start", () => {
  const result = aggregateS2RealizedSources([
    tx("season_start_sponsor", 250000),
    tx("sponsor_race_day", 5000),
    tx("sponsor_result_bonus", 2000),
    tx("sponsor_objective_bonus", 1000),
    tx("sponsor_signing_bonus", 3000),
  ]);
  assert.equal(result.sponsor_season_start, 250000);
  assert.equal(result.sponsor_in_season_bonus, 11000);
});

test("aggregateS2RealizedSources — groups the remaining reason_codes into their own buckets", () => {
  const result = aggregateS2RealizedSources([
    tx("race_prize_payout", 30000),
    tx("season_end_division_bonus", 4000),
    tx("season_start_upkeep", -140000),
    tx("season_start_facility_upkeep", -12000),
    tx("season_start_staff_salary", -19500),
    tx("season_start_academy_drift", -35000),
    // unrelated codes must be ignored, not lumped into any bucket
    tx("transfer_purchase", -50000),
    tx(null, 100),
  ]);
  assert.equal(result.prize, 34000);
  assert.equal(result.upkeep, -140000);
  assert.equal(result.facility_upkeep, -12000);
  assert.equal(result.staff_salary, -19500);
  assert.equal(result.academy_drift, -35000);
  // facility_upkeep and staff_salary are no longer folded into a combined
  // field anywhere (#4011 revision 20/8, split everywhere).
  assert.equal(result.staff_facilities, undefined);
});

test("aggregateS2RealizedSources — empty/undefined input returns all-zero buckets", () => {
  const result = aggregateS2RealizedSources([]);
  assert.equal(result.sponsor_season_start, 0);
  assert.equal(result.sponsor_in_season_bonus, 0);
  assert.deepEqual(aggregateS2RealizedSources(undefined), result);
});

test("buildRiderSalaryRows — computeFrozenSalary drives s3_salary_projection, riders.salary drives contract_salary", () => {
  const rows = buildRiderSalaryRows([
    { id: "r1", firstname: "A", lastname: "One", salary: 10000, current_production_value: 40000 },
    { id: "r2", firstname: "B", lastname: "Two", salary: 5000, current_production_value: 0 },
    { id: null, salary: 999 }, // must be filtered out (no id)
  ]);
  assert.equal(rows.length, 2);
  // SALARY_RATE_PRODUCTION = 0.35 (economyConstants.js)
  assert.equal(rows[0].contract_salary, 10000);
  assert.equal(rows[0].s3_salary_projection, Math.max(1, Math.round(40000 * 0.35)));
  assert.equal(rows[0].delta, rows[0].s3_salary_projection - 10000);
  // current_production_value=0 → falls back to CONTRACT.BASE_VALUE_FALLBACK inside computeFrozenSalary
  assert.ok(rows[1].s3_salary_projection > 0);
});

test("summarizeRiderSalaryRows — sums contract vs projection totals", () => {
  const rows = buildRiderSalaryRows([
    { id: "r1", salary: 10000, current_production_value: 40000 },
    { id: "r2", salary: 20000, current_production_value: 80000 },
  ]);
  const summary = summarizeRiderSalaryRows(rows);
  assert.equal(summary.rider_count, 2);
  assert.equal(summary.total_contract_salary, 30000);
  assert.equal(summary.total_s3_salary_projection, rows[0].s3_salary_projection + rows[1].s3_salary_projection);
  assert.equal(summary.total_delta, summary.total_s3_salary_projection - 30000);
});

test("#4385 aggregateS2RealizedSources — per-race-day travel & staff counts as upkeep", () => {
  const result = aggregateS2RealizedSources([
    tx("race_day_travel_staff", -1571),
    tx("race_day_travel_staff", -1571),
  ]);
  assert.equal(result.upkeep, -3142);
});

test("#4385 buildSeasonSwitchPreview — maps projected_upkeep_at_season_start", () => {
  const preview = buildSeasonSwitchPreview({
    transactions: [],
    riders: [],
    s3: { projected_upkeep: -219940, projected_upkeep_at_season_start: 0, inputs: { upkeep_model: "per_race_day" } },
  });
  assert.equal(preview.s3.upkeep, -219940);
  assert.equal(preview.s3.upkeep_at_season_start, 0);
  assert.equal(preview.s3.upkeep_model, "per_race_day");
});

test("buildSeasonSwitchPreview — combines s2/s3/settlement/riders into one payload; s3 salary matches the rider table total (#4011 cross-check requirement)", () => {
  const result = buildSeasonSwitchPreview({
    transactions: [
      tx("season_start_sponsor", 250000),
      tx("sponsor_race_day", 4000),
      tx("season_start_upkeep", -140000),
    ],
    riders: [
      { id: "r1", firstname: "A", lastname: "One", salary: 10000, current_production_value: 264600 }, // s3 -> 92610
      { id: "r2", firstname: "B", lastname: "Two", salary: 8000, current_production_value: 239400 }, // s3 -> 83790
    ],
    settlement: { starting_balance: 200000, ending_balance: 150000, complete: true, steps: [] },
    s3: {
      projected_sponsor_base: 180000,
      projected_sponsor_variable: 0,
      prize_low: 1000,
      prize_high: 5000,
      // Must match the rider table total exactly — same formula call.
      projected_salary: -(92610 + 83790),
      projected_loan_interest: -1000,
      projected_upkeep: -140000,
      projected_facility_upkeep: -12000,
      projected_staff_salary: -19500,
      projected_academy_drift: 0,
      projected_net: 12345,
    },
  });

  // S2 salary is the CONTRACT sum, not a finance_transactions aggregate.
  assert.equal(result.s2.salary, -18000);
  assert.equal(result.s2.salary_is_contract, true);
  // S2 sponsor: base and in-season-bonus are SEPARATE, honest buckets.
  assert.equal(result.s2.sponsor_season_start, 250000);
  assert.equal(result.s2.sponsor_in_season_bonus, 4000);
  assert.equal(result.s2.upkeep, -140000);

  assert.equal(result.s3.sponsor_base, 180000);
  assert.equal(result.s3.loan_interest, -1000);
  assert.equal(result.s3.net, 12345);

  assert.equal(-result.s3.salary, result.riders.summary.total_s3_salary_projection);

  // #8966: settlement regnes af seasonStartCash og sendes uændret videre.
  assert.deepEqual(result.settlement, {
    transition_at: null, starting_balance: 200000, ending_balance: 150000, complete: true, steps: [],
  });

  assert.equal(result.riders.rows.length, 2);
  assert.equal(result.riders.summary.total_contract_salary, 18000);
  assert.equal(result.riders.summary.total_s3_salary_projection, 92610 + 83790);
});

// ─── #4025 · trin 1: bogført løn og summen til i dag ──────────────────────────

const previewWith = (transactions, riders = [{ id: "r1", salary: 18000, current_production_value: 40000 }]) =>
  buildSeasonSwitchPreview({ transactions, riders, s3: {} });

test("#4025 s2.salary_booked is the wage the ledger holds, never the current contracts", () => {
  const { s2 } = previewWith([tx("season_start_sponsor", 100000), tx("season_end_salary", -25000)]);
  assert.equal(s2.salary_booked, -25000);
  assert.equal(s2.salary_is_booked, true);
  // Det gamle felt står uændret for ældre klienter.
  assert.equal(s2.salary, -18000);
});

test("#4025 s2.salary_booked sums several wage rows (daily wages)", () => {
  const { s2 } = previewWith([tx("season_end_salary", -1000), tx("season_end_salary", -1500)]);
  assert.equal(s2.salary_booked, -2500);
});

test("#4025 no booked wage is said out loud: null, never 0 and never the contracts", () => {
  const { s2 } = previewWith([tx("season_start_sponsor", 100000)]);
  assert.equal(s2.salary_booked, null);
  assert.equal(s2.salary_is_booked, false);
  assert.equal(s2.net_to_date, 100000);
});

test("#4025 s2.net_to_date is the sum of the booked operating lines, loans and transfers excluded", () => {
  const { s2 } = previewWith([
    tx("season_start_sponsor", 100000),
    tx("season_start_division_adjustment", -8000),
    tx("sponsor_race_day", 5000),
    tx("race_prize_payout", 30000),
    tx("season_end_salary", -25000),
    tx("season_start_staff_salary", -4000),
    tx("transfer_purchase", -50000),
    tx("loan_principal_received", 60000),
  ]);
  assert.equal(s2.division_adjustment, -8000);
  assert.equal(s2.net_to_date, 100000 - 8000 + 5000 + 30000 - 25000 - 4000);
});

test("#4025 settlement.transition_at er ISO-tidspunktet, null når det ikke er kendt", () => {
  const base = { transactions: [], riders: [], s3: {} };
  const transitionAt = computeSeasonTransitionBoundary({ upcomingSeasonStartDate: "2026-08-24" });
  assert.equal(buildSeasonSwitchPreview({ ...base, transitionAt }).settlement.transition_at, "2026-08-23T15:00:00.000Z"); // kl. 17 dansk sommertid (#9436)
  assert.equal(buildSeasonSwitchPreview({ ...base, transitionAt: null }).settlement.transition_at, null);
  assert.equal(buildSeasonSwitchPreview(base).settlement.transition_at, null);
});

test("#8966 en ukendt sponsor bliver til null, aldrig til 0", () => {
  const { s3 } = buildSeasonSwitchPreview({
    transactions: [], riders: [],
    s3: { projected_sponsor_base: null, projected_sponsor_variable: null, projected_net: null },
  });
  assert.deepEqual([s3.sponsor_base, s3.sponsor_variable, s3.net], [null, null, null]);
});

test("#8966: null i prognosens løn eller drift bliver ikke til 0 i visningen", () => {
  const preview = buildSeasonSwitchPreview({
    transactions: [], riders: [], settlement: {},
    s3: { projected_salary: null, projected_upkeep: null, projected_academy_drift: null, projected_net: null },
  });
  assert.equal(preview.s3.salary, null);
  assert.equal(preview.s3.upkeep, null);
  assert.equal(preview.s3.academy_drift, null);
  assert.equal(preview.s3.net, null);
});
