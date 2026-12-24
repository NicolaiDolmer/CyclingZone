import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

// Fast ur (regel 16): kontoens alder må ikke afhænge af, hvornår prøven kører.
const NOW = new Date("2026-12-18T12:00:00Z");
const team = { id: "t", transfer_frozen: false };
const configs = [
  { loan_type: "short", max_principal: 500, max_fee: 10, max_total_debt: 510 },
  { loan_type: "emergency", max_principal: 900, max_fee: 0, max_total_debt: 900 },
];

test("#4025 åbent marked: spillerens lån er urørt, nødlånet giver aldrig et maksimum", async () => {
  const block = await loadLoanBlock({ now: NOW, supabase: client({}), team });
  assert.equal(block, null);
  assert.deepEqual(applyLoanBlock(configs, block).map((c) => c.max_principal), [500, 0]);
});

test("#4025 lukket marked, fastfrosset hold og nyt hold giver 0 og en årsag", async () => {
  const paused = await loadLoanBlock({ now: NOW, supabase: client({ auction_timing_config: [{ market_pause_level: "all" }] }), team });
  assert.equal(paused?.code, "error.loanMarketPaused");
  assert.deepEqual(applyLoanBlock(configs, paused).map((c) => c.max_principal), [0, 0]);

  const frozen = await loadLoanBlock({ now: NOW, supabase: client({}), team: { id: "t", transfer_frozen: true } });
  assert.equal(frozen?.code, "error.loanTeamFrozen");
  const byDebt = await loadLoanBlock({ now: NOW, supabase: client({}), team: { id: "t", transfer_frozen: true, debt_breach_streak: 1 } });
  assert.equal(byDebt?.code, "error.loanTeamFrozenDebt");
  const byEmergency = await loadLoanBlock({ now: NOW,
    supabase: client({}), team: { id: "t", transfer_frozen: true, debt_breach_streak: 0, emergency_loan_streak: 2 },
  });
  assert.equal(byEmergency?.code, "error.loanTeamFrozenEmergency");

  const young = await loadLoanBlock({ now: NOW,
    supabase: client({
      app_config: [{ key: "loan_gate_min_race_days", value: 3 }, { key: "loan_gate_min_account_age_days", value: 7 }],
      teams: [{ created_at: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString() }],
    }),
    team,
  });
  // Begge grænser er slået til: kontoens alder regnes fra det faste ur (2 dage).
  assert.equal(young?.code, "error.loanGateEither");
  assert.equal(young?.params.minRaceDays, 3);
  assert.equal(young?.params.accountAgeDays, 2);

  // Samme konto, en uge senere på det faste ur: alderen er nået, og spærringen er væk.
  const later = await loadLoanBlock({ now: new Date(NOW.getTime() + 5 * 24 * 60 * 60 * 1000),
    supabase: client({
      app_config: [{ key: "loan_gate_min_race_days", value: 3 }, { key: "loan_gate_min_account_age_days", value: 7 }],
      teams: [{ created_at: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString() }],
    }),
    team,
  });
  assert.equal(later, null);
});

test("#4025 uden et ur kaster lånespærringen i stedet for at læse væguret (regel 16)", async () => {
  await assert.rejects(
    loadLoanBlock({
      supabase: client({ app_config: [{ key: "loan_gate_min_account_age_days", value: 7 }] }), team,
    } as any),
    /now must be a Date/,
  );
});

test("#9670 gældsteksten siger, at kun lån er lukket; et hold på pause får aldrig at vide, at det må handle", async () => {
  const debt = { id: "t", transfer_frozen: true, debt_breach_streak: 1 };
  const open = await loadLoanBlock({ now: NOW, supabase: client({}), team: { ...debt, is_frozen: false } });
  assert.equal(open?.code, "error.loanTeamFrozenDebt");
  // #8875 tændt: lønmangel spærrer ikke længere, så leddet om løn er væk.
  const crossing = client({ app_config: [{ key: "auctions_cross_season_8875", value: "on" }] });
  assert.equal((await loadLoanBlock({ now: NOW, supabase: crossing, team: { ...debt, is_frozen: false } }))?.code, "error.loanTeamFrozenDebtOnly");
  assert.equal((await loadLoanBlock({ now: NOW, supabase: crossing, team: { ...debt, is_frozen: true } }))?.code, "error.loanTeamFrozen");
  // Kan kontakten ikke læses, må lånesiden ikke fejle: så vises den fulde tekst.
  const unreadable = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "timeout" } }) }) }) }) };
  assert.equal((await loadLoanBlock({ now: NOW, supabase: unreadable, team: { ...debt, is_frozen: false } }))?.code, "error.loanTeamFrozenDebt");
  const paused = await loadLoanBlock({ now: NOW, supabase: client({}), team: { ...debt, is_frozen: true } });
  assert.equal(paused?.code, "error.loanTeamFrozen");

  const TRADE = { en: "You can still buy and sell riders.", da: "Du kan stadig købe og sælge ryttere.", es: "Aún puedes comprar y vender ciclistas.",
    fr: "Tu peux toujours acheter et vendre des coureurs.", nl: "Je kunt nog steeds renners kopen en verkopen." };
  const FROZEN = /frozen|freeze|frys|frosset|congela|gel[ée]|bevr/i;
  for (const [lang, trade] of Object.entries(TRADE)) {
    const { error } = JSON.parse(readFileSync(new URL(`../../frontend/public/locales/${lang}/backendMessages.json`, import.meta.url), "utf8"));
    for (const text of [error.loanTeamFrozenDebt, error.loanTeamFrozenDebtOnly]) {
      assert.ok(text.includes(trade), `${lang}: mangler, at holdet må handle`);
      assert.doesNotMatch(text, FROZEN, `${lang}: siger stadig, at holdet er fastfrosset`);
    }
    const WAGES = /lønnen|wages|salarios|salaires|salarissen/;
    assert.match(error.loanTeamFrozenDebt, WAGES, lang);
    assert.doesNotMatch(error.loanTeamFrozenDebtOnly, WAGES, lang);
    assert.ok(!error.loanTeamFrozen.includes(trade), `${lang}: pauseteksten lover handel`);
  }
});
