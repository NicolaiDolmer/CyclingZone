import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateLoanGate, loadLoanGate, loanGateConfig } from "./loanGate.js";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

test("#9479 loanGateConfig: manglende, negative og tekst-tærskler er 0", () => {
  assert.deepEqual(loanGateConfig([]), { minRaceDays: 0, minAccountAgeDays: 0 });
  assert.deepEqual(
    loanGateConfig([{ key: "loan_gate_min_race_days", value: "3" }, { key: "loan_gate_min_account_age_days", value: -2 }]),
    { minRaceDays: 3, minAccountAgeDays: 0 },
  );
});

test("#9479 evaluateLoanGate spejler serverens regel", () => {
  // Begge 0: ingen spærre.
  assert.equal(evaluateLoanGate({ minRaceDays: 0, minAccountAgeDays: 0, raceDaysRun: null, teamCreatedAt: daysAgo(0), now: NOW }).status, "allowed");
  // Kun alder: for ungt hold afvises, gammelt slipper.
  const young = evaluateLoanGate({ minRaceDays: 0, minAccountAgeDays: 3, raceDaysRun: null, teamCreatedAt: daysAgo(1), now: NOW });
  assert.equal(young.status, "blocked");
  assert.equal(young.reason, "accountAgeOnly");
  assert.equal(young.params.accountAgeDays, 1);
  assert.equal(evaluateLoanGate({ minRaceDays: 0, minAccountAgeDays: 3, raceDaysRun: null, teamCreatedAt: daysAgo(3), now: NOW }).status, "allowed");
  // Kun løbsdage: ukendt antal = ukendt, for få = afvist, nok = tilladt.
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 0, raceDaysRun: null, teamCreatedAt: daysAgo(30), now: NOW }).status, "unknown");
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 0, raceDaysRun: 1, teamCreatedAt: daysAgo(30), now: NOW }).reason, "raceDaysOnly");
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 0, raceDaysRun: 2, teamCreatedAt: daysAgo(0), now: NOW }).status, "allowed");
  // Begge: én af dem er nok (ELLER).
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 3, raceDaysRun: null, teamCreatedAt: daysAgo(4), now: NOW }).status, "allowed");
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 3, raceDaysRun: 2, teamCreatedAt: daysAgo(0), now: NOW }).status, "allowed");
  const either = evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 3, raceDaysRun: 1, teamCreatedAt: daysAgo(1), now: NOW });
  assert.equal(either.status, "blocked");
  assert.equal(either.reason, "either");
});

/**
 * En lille supabase-attrap: app_config, race_entries og races.
 * @param {{ config: any[], configError?: any, entries?: any[], races?: any[] }} opts
 * @returns {any}
 */
function fakeSupabase({ config, configError = null, entries = [], races = [] }) {
  return {
    from(table) {
      const rows = table === "app_config" ? config : table === "race_entries" ? entries : races;
      const q = {
        select() { return q; }, in() { return q; }, eq() { return q; }, order() { return q; },
        range() { return Promise.resolve({ data: rows, error: null }); },
        then(resolve) { return Promise.resolve({ data: rows, error: table === "app_config" ? configError : null }).then(resolve); },
      };
      return q;
    },
  };
}

test("#9479 loadLoanGate: fejlet konfig = ukendt; spærre slået fra = tilladt; nye hold tælles", async () => {
  assert.equal((await loadLoanGate(fakeSupabase({ config: [], configError: { message: "x" } }), "t1", daysAgo(0), NOW)).status, "unknown");
  assert.equal((await loadLoanGate(fakeSupabase({ config: [] }), "t1", daysAgo(0), NOW)).status, "allowed");
  const gated = fakeSupabase({
    config: [{ key: "loan_gate_min_race_days", value: 2 }],
    entries: [{ race_id: "r1" }, { race_id: "r1" }, { race_id: "r2" }],
    races: [{ id: "r1", game_day_start: 5, status: "completed" }, { id: "r2", game_day_start: 5, status: "completed" }],
  });
  const result = await loadLoanGate(gated, "t1", daysAgo(0), NOW);
  assert.equal(result.status, "blocked");
  assert.equal(result.params?.raceDaysRun, 1);
});
