// Slice 07h · Pure helpers for /api/teams/:teamId/finance-report.
// Holdes ude af api.js så aggregeringen kan unit-testes uden HTTP/Supabase.
//
// Privatlivs-invariant: alle helpers opererer på rows der allerede er filtreret
// til ÉT specifikt team_id + season_id. Endpoint'et håndhæver auth-gaten;
// helperne stoler på at input er pre-filtered.

import { FINANCE_REASON } from "./economyConstants.js";
import { summarizeSeasonToDate } from "./seasonSwitchPreview.js";

// Mapping fra reason_code → menneskelæsbar label til donut-segmenter.
// #2174 · EN-first fallback (ingen rå dansk i backend): frontend resolver den
// locale-aware via finance.json report.reasonCode.<code>; disse værdier vises
// kun hvis en kode mangler en frontend-oversættelse. Holdes her (ikke kun i UI)
// så backend-output er self-describing i logs/admin.
export const REASON_LABEL = Object.freeze({
  [FINANCE_REASON.SEASON_START_SPONSOR]: "Sponsor",
  // #3730: egen label frem for at falde sammen med "Sponsor" — et hold der kom ind midt
  // i sæsonen skal kunne se HVORFOR dets sponsor er mindre end de andres.
  [FINANCE_REASON.MIDSEASON_SPONSOR_PRORATA]: "Sponsor (joined mid-season)",
  [FINANCE_REASON.SPONSOR_RACE_DAY]: "Sponsor (race day)",
  [FINANCE_REASON.SEASON_END_SALARY]: "Salaries",
  [FINANCE_REASON.SEASON_END_DIVISION_BONUS]: "Division bonus",
  [FINANCE_REASON.SEASON_END_NEGATIVE_INTEREST]: "Negative interest",
  [FINANCE_REASON.SEASON_END_LOAN_INTEREST]: "Loan interest",
  [FINANCE_REASON.STARTING_BUDGET]: "Starting budget",
  [FINANCE_REASON.RACE_PRIZE_PAYOUT]: "Prize money",
  [FINANCE_REASON.AUCTION_WINNER_PAYMENT]: "Auction purchase",
  [FINANCE_REASON.AUCTION_SELLER_PAYOUT]: "Auction sale",
  [FINANCE_REASON.AUCTION_GUARANTEED_BANK_SALE]: "Bank-guaranteed sale",
  [FINANCE_REASON.INTAKE_EXPIRY_AUCTION_COMPENSATION]: "Intake expiry compensation",
  [FINANCE_REASON.TRANSFER_PURCHASE]: "Transfer purchase",
  [FINANCE_REASON.TRANSFER_SALE]: "Transfer sale",
  [FINANCE_REASON.SWAP_CASH_DELTA]: "Swap (cash difference)",
  [FINANCE_REASON.RIDER_RELEASE_BUYOUT]: "Release fee",
  [FINANCE_REASON.STAFF_RELEASE_SEVERANCE]: "Staff severance",
  [FINANCE_REASON.LOAN_FEE_PAID]: "Loan fee paid",
  [FINANCE_REASON.LOAN_FEE_RECEIVED]: "Loan fee received",
  [FINANCE_REASON.LOAN_FEE_REFUNDED]: "Loan fee refunded",
  [FINANCE_REASON.LOAN_PRINCIPAL_RECEIVED]: "Loan taken out",
  [FINANCE_REASON.LOAN_REPAYMENT]: "Loan repayment",
  [FINANCE_REASON.FORCED_DEBT_REPAYMENT]: "Forced debt repayment (sale)",
  [FINANCE_REASON.LOAN_BUYOUT]: "Loan bought out",
  [FINANCE_REASON.LOAN_ORIGINATION_FEE]: "Loan origination fee",
  [FINANCE_REASON.EMERGENCY_LOAN_RECEIVED]: "Emergency loan",
  [FINANCE_REASON.SQUAD_AUTO_PURCHASE]: "Forced rider purchase",
  [FINANCE_REASON.SQUAD_AUTO_SALE]: "Forced rider sale",
  [FINANCE_REASON.SQUAD_VIOLATION_FINE]: "Squad-composition fine",
  [FINANCE_REASON.BOARD_BONUS_ACCEPTED]: "Board bonus",
  [FINANCE_REASON.ADMIN_BALANCE_ADJUSTMENT]: "Admin adjustment",
  [FINANCE_REASON.ADMIN_FORCE_PRIZE]: "Admin prize award",
  [FINANCE_REASON.ADMIN_BETA_RESET]: "Beta reset",
  [FINANCE_REASON.SEASON_START_UPKEEP]: "Upkeep & maintenance",
  // #4385 · upkeep pr. seniorløbsdag (flag upkeep_per_race_day).
  [FINANCE_REASON.RACE_DAY_TRAVEL_STAFF]: "Travel & staff",
  // #1980 · nedrykningsfaldskærm — engangs-sponsor-kompensation ved sæson-start.
  [FINANCE_REASON.SEASON_START_PARACHUTE]: "Relegation parachute",
  // #4376: egen label, ikke slået sammen med "Sponsor" — hele pointen med tillægget er
  // at manageren kan se korrektionen for sig selv, adskilt fra selve aftalen.
  [FINANCE_REASON.SEASON_START_DIVISION_ADJUSTMENT]: "Division adjustment",
  // #4376 · repair-4376-sponsor-division-correction.js's éngangs-efterbetaling for
  // sæson 3 (timing-hul + tillæg). Egen label, ikke slået sammen med den løbende
  // "Division adjustment" ovenfor, så manageren kan se det var en engangsreparation.
  [FINANCE_REASON.SPONSOR_DIVISION_CORRECTION]: "Division adjustment (one-time correction)",
  // #4376 · tilbageførsel af den for meget udbetalte garanterede base for de 29
  // timing-hul-hold (ejer-beslutning 4/9). Egen label — nedad, ikke slået sammen
  // med tillægget ovenfor.
  [FINANCE_REASON.SPONSOR_DIVISION_CORRECTION_CLAWBACK]: "Sponsor overpayment clawback (one-time correction)",
  [FINANCE_REASON.SEASON_START_ACADEMY_DRIFT]: "Academy drift",
  // #1441 Fase 3 A1: facilitets-upkeep + staff-sæsonløn (payroll gold sinks)
  [FINANCE_REASON.SEASON_START_FACILITY_UPKEEP]: "Facility upkeep",
  [FINANCE_REASON.SEASON_START_STAFF_SALARY]: "Staff salaries",
  // #2948 Sponsorvalg 2.0: bonusklausuler (signing ved aktivering, sejr/podie
  // pr. completet løb, sæsonmål ved sæsonafslutning)
  [FINANCE_REASON.SPONSOR_SIGNING_BONUS]: "Sponsor — underskriftsbonus",
  [FINANCE_REASON.SPONSOR_RESULT_BONUS]: "Sponsor — resultatbonus",
  [FINANCE_REASON.SPONSOR_OBJECTIVE_BONUS]: "Sponsor — sæsonmålsbonus",
  // #3198-fund-8: manglede reason_code helt før denne PR — grupperet sammen
  // som ét udifferentieret "unknown"/"Other"-segment i donuten.
  [FINANCE_REASON.FACILITY_PURCHASE]: "Facility purchases",
  [FINANCE_REASON.SCOUT_TRAVEL]: "Scout travel",
});

const FALLBACK_LABEL = "Other";

function labelFor(reasonCode) {
  return REASON_LABEL[reasonCode] || FALLBACK_LABEL;
}

/**
 * Hero-kort: totalIn, totalOut, net cashflow.
 * Konvention: amount > 0 = indtægt, amount < 0 = udgift (matcher
 * finance_transactions.amount-konventionen i v2.92+ og pre-v2.92 backfill).
 */
export function computeHeroCashflow(transactions) {
  let totalIn = 0;
  let totalOut = 0;
  for (const tx of transactions) {
    const amount = Number(tx.amount) || 0;
    if (amount > 0) totalIn += amount;
    else if (amount < 0) totalOut += amount; // bevarer negativt fortegn
  }
  return {
    total_in: totalIn,
    total_out: totalOut, // negativt
    net: totalIn + totalOut,
    transaction_count: transactions.length,
  };
}

/**
 * #2304 (finance-audit 10/7): loan_interest-transaktioner var historisk en
 * kontant-lignende ledger-post skrevet ved rente-KAPITALISERING (ingen
 * balance-debitering skete faktisk) — de tælles derfor IKKE med i
 * hero-cashflow-nettet (ville ellers dobbelttælle sammen med den
 * efterfølgende loan_repayment-debitering). Fra og med #2304 skriver
 * processLoanInterest slet ikke længere denne post-type (se loanEngine.js),
 * men historiske rows (før migrationen) og evt. legacy-rows uden reason_code
 * bevares i databasen — de skal blot forblive udenfor "net", markeret som en
 * separat ikke-kontant linje.
 *
 * Matcher på reason_code === SEASON_END_LOAN_INTEREST ELLER (legacy:
 * type === "loan_interest" uden reason_code, fra før reason_code-kolonnen
 * fandtes).
 */
function isNonCashLoanInterestTx(tx) {
  if (tx.reason_code === FINANCE_REASON.SEASON_END_LOAN_INTEREST) return true;
  return tx.type === "loan_interest" && !tx.reason_code;
}

/**
 * Splitter transaktionslisten i "cash" (tæller med i hero-nettet) og
 * "non-cash loan interest" (rente tilskrevet gæld, vises separat).
 */
export function partitionCashflowTransactions(transactions) {
  const cash = [];
  const nonCashLoanInterest = [];
  for (const tx of transactions) {
    if (isNonCashLoanInterestTx(tx)) nonCashLoanInterest.push(tx);
    else cash.push(tx);
  }
  return { cash, nonCashLoanInterest };
}

/**
 * Ikke-kontant-linjen til hero-kortet: "Rente tilskrevet gæld" — summen af de
 * ekskluderede loan_interest-rows (negativt fortegn, matcher amount-
 * konventionen ovenfor) + antal.
 */
export function summarizeNonCashLoanInterest(nonCashLoanInterest) {
  let total = 0;
  for (const tx of nonCashLoanInterest) total += Number(tx.amount) || 0;
  return { total, transaction_count: nonCashLoanInterest.length };
}

/**
 * Donut-data: aggregér rows per reason_code, separat for indtægt og udgift.
 * Returnerer to lister sorteret descending efter abs(value) — så største skive
 * kommer først i recharts-rendering.
 */
export function aggregateByReason(transactions) {
  const incomeMap = new Map();
  const expenseMap = new Map();

  for (const tx of transactions) {
    const amount = Number(tx.amount) || 0;
    if (amount === 0) continue;
    const code = tx.reason_code || "unknown";
    const target = amount > 0 ? incomeMap : expenseMap;
    const prev = target.get(code) || 0;
    target.set(code, prev + Math.abs(amount));
  }

  const toList = (map) =>
    [...map.entries()]
      .map(([reason_code, value]) => ({
        reason_code,
        label: labelFor(reason_code),
        value,
      }))
      .sort((a, b) => b.value - a.value);

  return {
    income: toList(incomeMap),
    expense: toList(expenseMap),
  };
}

/**
 * Top N største transaktioner i hver retning. Klikbart i UI til drill-down.
 * Returnerer kun whitelistede felter — ingen audit-internals lækker.
 */
export function topTransactions(transactions, n = 3) {
  const sorted = [...transactions].sort(
    (a, b) => Math.abs(Number(b.amount) || 0) - Math.abs(Number(a.amount) || 0)
  );
  const top_in = [];
  const top_out = [];
  for (const tx of sorted) {
    const amount = Number(tx.amount) || 0;
    if (amount > 0 && top_in.length < n) {
      top_in.push(toPublicTx(tx));
    } else if (amount < 0 && top_out.length < n) {
      top_out.push(toPublicTx(tx));
    }
    if (top_in.length >= n && top_out.length >= n) break;
  }
  return { top_in, top_out };
}

function toPublicTx(tx) {
  return {
    id: tx.id,
    type: tx.type,
    amount: Number(tx.amount) || 0,
    description: tx.description || "",
    // #1483: medsend struktureret metadata { code, params } så UI kan rendere
    // locale-aware (rytternavn) i stedet for den rå danske description.
    metadata: tx.metadata || null,
    reason_code: tx.reason_code || null,
    label: labelFor(tx.reason_code),
    created_at: tx.created_at,
  };
}

/**
 * Loan-portfolio: aktive lån med remaining + estimeret rente næste sæson.
 */
export function summarizeLoans(loans) {
  const active = (loans || []).filter((l) => l.status === "active");
  return active.map((l) => {
    const interest_rate = Number(l.interest_rate) || 0;
    const amount_remaining = Number(l.amount_remaining) || 0;
    return {
      id: l.id,
      loan_type: l.loan_type,
      principal: Number(l.principal) || 0,
      amount_remaining,
      interest_rate,
      seasons_remaining: Number(l.seasons_remaining) || 0,
      next_season_interest: Math.round(amount_remaining * interest_rate),
      // #2304: livstids-sum af rente kapitaliseret på lånet — synlighed for
      // spilleren om hvor meget renten reelt har lagt oveni gælden.
      accrued_interest: Number(l.accrued_interest) || 0,
    };
  });
}

/**
 * #2305 · Præmie-resumé til Finance → Oversigt-kortet.
 * seasonRows: prize/bonus-transaktioner for ÉT team + ÉN sæson (pre-filtered,
 * med evt. embedded race:race_id(name)). allTimeAmounts: { amount }-rækker for
 * samme team på tværs af ALLE sæsoner — summen beregnes her (server-side) så
 * klienten aldrig skal hente den ubegrænsede rækkeliste.
 * breakdowns: Map race_id → buildPrizeBreakdown-form (#4025). Uden den har rækkerne
 * intet prize_breakdown-felt. Med den er feltet null, når posten ikke hører til et
 * løb, eller opdelingen ikke kunne hentes.
 */
export function summarizePrizes(seasonRows = [], allTimeAmounts = [], breakdowns = null) {
  let seasonTotal = 0;
  const raceIds = new Set();
  let rowsWithoutRace = 0;
  const rows = seasonRows.map((tx) => {
    const amount = Number(tx.amount) || 0;
    seasonTotal += amount;
    if (tx.race_id) raceIds.add(tx.race_id);
    else rowsWithoutRace += 1;
    return {
      id: tx.id,
      amount,
      race_id: tx.race_id || null,
      description: tx.description || "",
      created_at: tx.created_at,
      race_name: tx.race?.name || null,
      ...(breakdowns && { prize_breakdown: breakdowns.get(tx.race_id) ?? null }),
    };
  });
  let allTimeTotal = 0;
  for (const r of allTimeAmounts) allTimeTotal += Number(r.amount) || 0;
  return {
    season_total: seasonTotal,
    race_count: raceIds.size + rowsWithoutRace,
    all_time_total: allTimeTotal,
    rows,
  };
}

/**
 * Top-level: kombinerer alt. Tager pre-filtered rows for ÉT team + ÉN sæson
 * og bygger hele rapport-payload'en.
 */
export function buildSeasonFinanceReport({ transactions = [], loans = [] }) {
  // #2304: hero-nettet må ikke medregne ikke-kontant rente-kapitalisering
  // (se partitionCashflowTransactions ovenfor) — donuts/top viser fortsat
  // den FULDE transaktionsliste (inkl. rente) da de er informative
  // drill-down-visninger, ikke et cashflow-net.
  const { cash, nonCashLoanInterest } = partitionCashflowTransactions(transactions);
  const toDate = summarizeSeasonToDate(transactions);
  return {
    // #4025: samme linjer og sum som s2 i /api/finance/season-switch-preview.
    s2: {
      ...toDate.sources,
      salary_booked: toDate.salaryBooked,
      salary_is_booked: toDate.salaryBooked !== null,
      total_to_date: toDate.total,
    },
    hero: {
      ...computeHeroCashflow(cash),
      non_cash_loan_interest: summarizeNonCashLoanInterest(nonCashLoanInterest),
    },
    donuts: aggregateByReason(transactions),
    top: topTransactions(transactions, 3),
    loans: summarizeLoans(loans),
  };
}
