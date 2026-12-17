import test from "node:test";
import assert from "node:assert/strict";
import { applyLoanBlock, loadLoanBlock } from "./loanAvailability.ts";

/** Minimal klient: ét svar pr. tabel. */
function client(tables: Record<string, unknown[]>) {
  const query = (rows: unknown[]) => {
    const q: any = {
      then: (ok: any, fail: any) => Promise.resolve({ data: rows, error: null }).then(ok, fail),
      single: async () => ({ data: rows[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    };
    for (const name of ["select", "eq", "in", "order", "range", "not", "lte"]) q[name] = () => q;
    return q;
  };
  return { from: (table: string) => query(tables[table] ?? []) };
}

const team = { id: "t", transfer_frozen: false };
const configs = [
  { loan_type: "short", max_principal: 500, max_fee: 10, max_total_debt: 510 },
  { loan_type: "emergency", max_principal: 900, max_fee: 0, max_total_debt: 900 },
];

test("#4025 åbent marked: spillerens lån er urørt, nødlånet giver aldrig et maksimum", async () => {
  const block = await loadLoanBlock({ supabase: client({}), team });
  assert.equal(block, null);
  assert.deepEqual(applyLoanBlock(configs, block).map((c) => c.max_principal), [500, 0]);
});

test("#4025 lukket marked, fastfrosset hold og nyt hold giver 0 og en årsag", async () => {
  const paused = await loadLoanBlock({ supabase: client({ auction_timing_config: [{ market_pause_level: "all" }] }), team });
  assert.equal(paused?.code, "error.loanMarketPaused");
  assert.deepEqual(applyLoanBlock(configs, paused).map((c) => c.max_principal), [0, 0]);

  const frozen = await loadLoanBlock({ supabase: client({}), team: { id: "t", transfer_frozen: true } });
  assert.equal(frozen?.code, "error.loanTeamFrozen");
  const byDebt = await loadLoanBlock({ supabase: client({}), team: { id: "t", transfer_frozen: true, debt_breach_streak: 1 } });
  assert.equal(byDebt?.code, "error.loanTeamFrozenDebt");
  const byEmergency = await loadLoanBlock({
    supabase: client({}), team: { id: "t", transfer_frozen: true, debt_breach_streak: 0, emergency_loan_streak: 2 },
  });
  assert.equal(byEmergency?.code, "error.loanTeamFrozenEmergency");

  const young = await loadLoanBlock({
    supabase: client({
      app_config: [{ key: "loan_gate_min_race_days", value: 3 }],
      teams: [{ created_at: new Date().toISOString() }],
    }),
    team,
  });
  assert.equal(young?.code, "error.loanGateRaceDaysOnly");
  assert.equal(young?.params.minRaceDays, 3);
});
