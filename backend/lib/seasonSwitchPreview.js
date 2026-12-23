// #4011 — Saesonskifte-afregningen (Finance-siden, ny sektion "C").
//
// Rene, testbare byggeklodser bag GET /api/finance/season-switch-preview.
// INTET HER RØRER EN DATABASE — route-handleren i backend/routes/api.js står
// for al I/O (samme opdeling som backend/scripts/lib/cutover3645.js).
//
// #3989-genbrug (ejer-krav 20/8, #4011): lønprojektionen for sæson 3 må ALDRIG
// have sin egen kopi af formlen — den importeres fra contractSeed.js, præcis
// den funktion salaryRecompute3645.mjs (cutover-værktøjet) og
// computeFinanceForecast (forecast-kortet) begge kalder. Der er kun ÉT sted
// lønformlen bor.
//
// REVISION 20/8 (read-only kode-revision, ejer-direktiv "perfekt korrekthed
// før merge"), det der stadig gælder:
//   1. S2-sponsor-aggregeringen puttede HELE SEASON_START_SPONSOR-beløbet
//      (kontraktbase ELLER division-flad-base + rang/point-performance-bonus,
//      begge dele i ÉN transaktion, jf. sponsorEngine.computeVariableSponsor)
//      i en "sponsor_base"-bucket der blev sammenlignet med S3's `base`-felt
//      — som UDELUKKENDE er den flade/kontrakt-del, uden performance-bonus.
//      De to tal måler ikke det samme. Et eksakt tilbageregnet split for S2
//      ville kræve forrige sæsons standings OG den kontrakt der reelt var
//      aktiv ved S2's sæsonstart OG den historiske board-modifier på det
//      tidspunkt — ingen af de tre er pålideligt rekonstruerbare fra denne
//      routes tilgængelige data (board_modifier er LIVE, ikke frosset ved
//      sæsonstart, #1187). Løsningen her er derfor bevidst den ÆRLIGE, ikke
//      den nemmeste: S2 vises som ÉT kombineret realiseret sponsor-beløb
//      (samme tal som rent faktisk landede i banken), med en eksplicit UI-
//      fodnote om at S3 splitter beløbet i base/performance-bonus mens S2
//      ikke kan. De løbende løbsdags-/resultat-/mål-/underskriftsbonusser
//      (som slet ikke indgår i S3's forecast, jf. financeForecast.js's
//      FINANCE_FORECAST_TYPE_COVERAGE) får deres EGEN bucket
//      (sponsor_in_season_bonus), aldrig sammenblandet med sponsor-basen.
// Se også: Staff/facilities er to separate linjer overalt. Kvitteringens trin (balancen
// efter skiftet) regnes i seasonStartCash.ts med motorens egne funktioner (#8966).
//
// Refs #4011 #3989 #3899 #3236.

import { FINANCE_REASON } from "./economyConstants.js";
import { computeFrozenSalary } from "./contractSeed.js";

// reason_code → hvilken S2-bucket beløbet hører under. Bruges til at
// aggregere INDEVÆRENDE sæsons (S2) REALISEREDE finance_transactions —
// modsat sæson 3-kolonnen, som er en PROGNOSE (computeFinanceForecast).
//
// `sponsor_season_start` er BEVIDST étt kombineret felt (se REVISION 20/8
// ovenfor) — det er den fulde SEASON_START_SPONSOR(+prorata)-
// transaktion, base og performance-bonus uadskilt. `sponsor_in_season_bonus`
// er en HELT ANDEN indtægtsstrøm (løbsdag/resultat/mål/underskrift), som S3
// slet ikke forecaster — den må ALDRIG stå under samme label som S3's
// "variable" (som er rang/point-performance-bonussen inde i sponsor-basen).
export const S2_SOURCE_REASON_CODES = Object.freeze({
  sponsor_season_start: [FINANCE_REASON.SEASON_START_SPONSOR, FINANCE_REASON.MIDSEASON_SPONSOR_PRORATA],
  sponsor_in_season_bonus: [
    FINANCE_REASON.SPONSOR_RACE_DAY,
    FINANCE_REASON.SPONSOR_RESULT_BONUS,
    FINANCE_REASON.SPONSOR_OBJECTIVE_BONUS,
    FINANCE_REASON.SPONSOR_SIGNING_BONUS,
  ],
  prize: [FINANCE_REASON.RACE_PRIZE_PAYOUT, FINANCE_REASON.SEASON_END_DIVISION_BONUS],
  // #4385: upkeep pr. seniorløbsdag er samme udgift i ny form.
  upkeep: [FINANCE_REASON.SEASON_START_UPKEEP, FINANCE_REASON.RACE_DAY_TRAVEL_STAFF],
  facility_upkeep: [FINANCE_REASON.SEASON_START_FACILITY_UPKEEP],
  staff_salary: [FINANCE_REASON.SEASON_START_STAFF_SALARY],
  academy_drift: [FINANCE_REASON.SEASON_START_ACADEMY_DRIFT],
  // #4025: divisions-tillægget indgår i prognosens net (projected_net), så det
  // skal også være med i summen til i dag.
  division_adjustment: [FINANCE_REASON.SEASON_START_DIVISION_ADJUSTMENT],
});

const S2_SOURCE_KEYS = Object.keys(S2_SOURCE_REASON_CODES);

function buildReasonCodeIndex() {
  const map = new Map();
  for (const [key, codes] of Object.entries(S2_SOURCE_REASON_CODES)) {
    for (const code of codes) map.set(code, key);
  }
  return map;
}
const REASON_TO_SOURCE_KEY = buildReasonCodeIndex();

/**
 * Aggregerer sæsonens REALISEREDE finance_transactions op i buckets.
 * Rytterlønnen er ikke med her; den hentes af sumBookedSalary, fordi et hold uden
 * bogført løn skal kunne skelnes fra et hold med 0 i løn.
 *
 * Ukendte/ikke-klassificerede reason_codes (transfers, lån, admin osv.) tælles
 * bevidst IKKE med — bucketterne er driftsøkonomien, ikke hele ledgeret.
 */
export function aggregateS2RealizedSources(transactions) {
  const sums = Object.fromEntries(S2_SOURCE_KEYS.map((k) => [k, 0]));
  for (const tx of transactions || []) {
    const key = REASON_TO_SOURCE_KEY.get(tx?.reason_code);
    if (!key) continue;
    sums[key] += Number(tx.amount) || 0;
  }
  return sums;
}

/**
 * #4025 · Sæsonens bogførte rytterløn. Trods navnet bogføres SEASON_END_SALARY ved
 * sæsonens START på den nye sæson (economyEngine.processTeamSeasonPayroll), eller
 * løbende ved daglig løn. Returnerer null, når intet er bogført (fx et hold
 * oprettet midt i sæsonen). Kontrakternes løn er aldrig en erstatning.
 */
export function sumBookedSalary(transactions) {
  const rows = (transactions || []).filter((tx) => tx?.reason_code === FINANCE_REASON.SEASON_END_SALARY);
  if (rows.length === 0) return null;
  return rows.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0);
}

/**
 * #4025 · "Denne sæson til i dag": de bogførte driftslinjer, lønnen og deres sum.
 * Ét sted, så season-switch-preview (net_to_date) og finance-report
 * (s2.total_to_date) altid giver samme tal. Handler, lån og andre engangsposter er
 * ikke med (samme afgrænsning som prognosen).
 */
export function summarizeSeasonToDate(transactions) {
  const sources = aggregateS2RealizedSources(transactions);
  const salaryBooked = sumBookedSalary(transactions);
  return {
    sources,
    salaryBooked,
    total: S2_SOURCE_KEYS.reduce((sum, key) => sum + sources[key], salaryBooked ?? 0),
  };
}

/**
 * Pr.-rytter løn-tabellen til sektion C ("nuværende kontraktløn vs. S3-
 * projektion"). Genbruger computeFrozenSalary 1:1 — samme kald som
 * salaryRecompute3645.mjs's `salaryFn` og financeForecast.js's S3-gren.
 * Kun ryttere PÅ ET HOLD har en kontraktløn at sammenligne (matcher
 * salaryRecompute3645.mjs's afgrænsning, #3645).
 */
export function buildRiderSalaryRows(riders) {
  return (riders || [])
    .filter((r) => r && r.id != null)
    .map((r) => {
      const contract_salary = Number(r.salary) || 0;
      const s3_salary_projection = computeFrozenSalary({
        current_production_value: r.current_production_value,
      });
      return {
        id: r.id,
        firstname: r.firstname ?? "",
        lastname: r.lastname ?? "",
        contract_salary,
        s3_salary_projection,
        delta: s3_salary_projection - contract_salary,
      };
    });
}

export function summarizeRiderSalaryRows(rows) {
  const totalContract = rows.reduce((sum, r) => sum + r.contract_salary, 0);
  const totalProjection = rows.reduce((sum, r) => sum + r.s3_salary_projection, 0);
  return {
    rider_count: rows.length,
    total_contract_salary: totalContract,
    total_s3_salary_projection: totalProjection,
    total_delta: totalProjection - totalContract,
  };
}

/**
 * @param {object} args
 * @param {ReturnType<typeof import("./seasonSwitchState.ts").buildSeasonSwitchSettlement>} args.settlement
 *   Balancen efter skiftet, regnet med motorens egne funktioner (#8966).
 */
export function buildSeasonSwitchPreview({ transactions, riders, settlement, s3, transitionAt = null }) {
  const { sources: s2Sources, salaryBooked, total: netToDate } = summarizeSeasonToDate(transactions);
  const riderRows = buildRiderSalaryRows(riders);
  const riderSummary = summarizeRiderSalaryRows(riderRows);

  // #8966: null betyder "kan ikke beregnes" og må aldrig blive til 0.
  const orZero = (value) => (value === undefined ? 0 : value);
  const s3Mapped = {
    sponsor_base: orZero(s3?.projected_sponsor_base),
    sponsor_variable: orZero(s3?.projected_sponsor_variable),
    prize_low: orZero(s3?.prize_low),
    prize_high: orZero(s3?.prize_high),
    salary: orZero(s3?.projected_salary),
    loan_interest: orZero(s3?.projected_loan_interest),
    upkeep: orZero(s3?.projected_upkeep),
    // #4385: upkeep der trækkes ved selve skiftet (0 med upkeep_per_race_day on).
    upkeep_at_season_start: orZero(s3?.projected_upkeep_at_season_start ?? s3?.projected_upkeep),
    upkeep_model: s3?.inputs?.upkeep_model ?? "season_start",
    facility_upkeep: orZero(s3?.projected_facility_upkeep),
    staff_salary: orZero(s3?.projected_staff_salary),
    academy_drift: orZero(s3?.projected_academy_drift),
    net: orZero(s3?.projected_net),
  };

  return {
    s2: {
      ...s2Sources,
      // #4025: det, der faktisk er trukket i løn denne sæson. null = intet bogført.
      salary_booked: salaryBooked,
      salary_is_booked: salaryBooked !== null,
      // Summen til i dag af de bogførte driftslinjer her i `s2`. Handler, lån og
      // andre engangsposter er ikke med (samme afgrænsning som prognosen).
      net_to_date: netToDate,
      // Nuværende trups kontraktløn for en hel sæson. IKKE det bogførte: køb, salg
      // og forlængelser flytter den. Kun her for ældre klienter.
      salary: -riderSummary.total_contract_salary,
      salary_is_contract: true,
    },
    s3: s3Mapped,
    settlement: {
      // Hvornår skiftet er planlagt (ISO). null = tidspunktet er ikke kendt.
      transition_at: transitionAt ? transitionAt.toISOString() : null,
      ...settlement,
    },
    riders: {
      rows: riderRows,
      summary: riderSummary,
    },
  };
}
