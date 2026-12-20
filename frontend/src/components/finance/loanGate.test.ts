import { test } from "node:test";
import assert from "node:assert/strict";
import { countRaceDaysRun, evaluateLoanGate, loadLoanGate, loanGateConfig } from "./loanGate.ts";
import { READ_PAGE_SIZE } from "../../lib/readAll.ts";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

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
  const short = evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 0, raceDaysRun: 1, teamCreatedAt: daysAgo(30), now: NOW });
  assert.equal(short.status, "blocked");
  assert.equal(short.reason, "raceDaysOnly");
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 0, raceDaysRun: 2, teamCreatedAt: daysAgo(0), now: NOW }).status, "allowed");
  // Begge: én af dem er nok (ELLER).
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 3, raceDaysRun: null, teamCreatedAt: daysAgo(4), now: NOW }).status, "allowed");
  assert.equal(evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 3, raceDaysRun: 2, teamCreatedAt: daysAgo(0), now: NOW }).status, "allowed");
  const either = evaluateLoanGate({ minRaceDays: 2, minAccountAgeDays: 3, raceDaysRun: 1, teamCreatedAt: daysAgo(1), now: NOW });
  assert.equal(either.status, "blocked");
  assert.equal(either.reason, "either");
});

function fakeSupabase({ config, configError = null, entries = [], races = [] }: {
  config: { key: string; value: unknown }[];
  configError?: { message: string } | null;
  entries?: { race_id: string }[];
  races?: { id: string; game_day_start: number; status: string }[];
}) {
  return {
    from(table: string) {
      let rows: Record<string, unknown>[] = table === "app_config" ? config : table === "race_entries" ? entries : races;
      const q = {
        select() { return q; }, eq() { return q; }, order() { return q; },
        in(key: string, ids: string[]) {
          rows = rows.filter((row) => ids.includes(String(row[key])));
          return q;
        },
        gt(key: string, after: string) {
          rows = rows.filter((row) => String(row[key]) > after);
          return q;
        },
        limit(count: number) { return Promise.resolve({ data: rows.slice(0, count), error: null }); },
        then(resolve: (result: unknown) => void) { return Promise.resolve({ data: rows, error: table === "app_config" ? configError : null }).then(resolve); },
      };
      return q;
    },
  } as unknown as Parameters<typeof loadLoanGate>[0];
}

test("#9479: en sidegrænse midt i et løb taber ikke den næste løbsdag", async () => {
  const entries = Array.from({ length: READ_PAGE_SIZE + 2 }, (_, i) => ({
    race_id: String(Math.floor((i + 1) / 8)).padStart(4, "0"),
  }));
  const races = [...new Set(entries.map((entry) => entry.race_id))].map((id, i) => ({
    id, game_day_start: i, status: "completed",
  }));
  // Sidste tilmelding er det eneste løb på den sidste dag.
  entries.push({ race_id: "9999" });
  races.push({ id: "9999", game_day_start: races.length, status: "completed" });
  assert.equal(await countRaceDaysRun(fakeSupabase({ config: [], entries, races }), "t1"), races.length);
});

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
